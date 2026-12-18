// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A node no element uses, such as a coupling's reference point, has no
//! recovered value (KOF-565): the recovery gives it NaN, and the folds over a
//! nodal field (the percentiles, the peak, the report's numbers) leave it
//! out. A 0 there would pull an all-compressive σ3 field's maximum up to 0 and
//! put its peak on the reference point.

use kofem_fem::{
    field_peak, nodal_percentiles, nodal_recovery, nodal_recovery_corners, report_stats,
    ElementMesh, PeakInput, ReportStress, StatisticsMesh,
};

/// A 2 × 1 × 1 mm column of two unit cubes along x, each split into six
/// tetrahedra around its diagonal (Kuhn), and a thirteenth point at x = 3 mm
/// that no element uses: the reference point of a coupling on the
/// x = 2 face.
struct Column {
    points: Vec<f64>,
    tets: Vec<u32>,
    reference: usize,
}

fn column() -> Column {
    let index = |i: u32, j: u32, k: u32| i * 4 + j * 2 + k;
    let mut points = Vec::new();
    for i in 0..3_u32 {
        for j in 0..2_u32 {
            for k in 0..2_u32 {
                points.extend([f64::from(i), f64::from(j), f64::from(k)]);
            }
        }
    }
    // The six paths from (0, 0, 0) to (1, 1, 1) along the axes, one
    // tetrahedron each.
    let paths: [[usize; 3]; 6] = [
        [0, 1, 2],
        [0, 2, 1],
        [1, 0, 2],
        [1, 2, 0],
        [2, 0, 1],
        [2, 1, 0],
    ];
    let mut tets = Vec::new();
    for cube in 0..2_u32 {
        for path in paths {
            let mut at = [cube, 0, 0];
            tets.push(index(at[0], at[1], at[2]));
            for axis in path {
                at[axis] += 1;
                tets.push(index(at[0], at[1], at[2]));
            }
        }
    }
    let reference = points.len() / 3;
    points.extend([3.0, 0.5, 0.5]);
    Column {
        points,
        tets,
        reference,
    }
}

fn elements(column: &Column) -> ElementMesh<'_> {
    ElementMesh {
        points: &column.points,
        tets: &column.tets,
        tet_nodes: 4,
        hexes: &[],
        shell_triangles: &[],
        shell_thicknesses: &[],
    }
}

/// An all-compressive σ3 at each tetrahedron corner, −(20 + 5 x + y) in
/// N/mm², −20 at its highest.
fn compressive_corners(column: &Column) -> Vec<f64> {
    column
        .tets
        .iter()
        .map(|&node| {
            let at = 3 * node as usize;
            -(20.0 + 5.0 * column.points[at] + column.points[at + 1])
        })
        .collect()
}

fn used_values(column: &Column, values: &[f64]) -> Vec<f64> {
    (0..values.len())
        .filter(|&node| node != column.reference)
        .map(|node| values[node])
        .collect()
}

#[test]
fn a_node_no_element_uses_has_no_recovered_value() {
    let column = column();
    let sigma3 = nodal_recovery_corners(&elements(&column), &compressive_corners(&column))
        .expect("recovery");
    assert!(
        sigma3[column.reference].is_nan(),
        "the reference point has no recovered value, got {}",
        sigma3[column.reference]
    );
    let von_mises =
        nodal_recovery(&elements(&column), &[30.0; 12]).expect("recovery from centroids");
    assert!(von_mises[column.reference].is_nan());
    for (node, value) in used_values(&column, &sigma3).iter().enumerate() {
        assert!(value.is_finite(), "node {node} has the value {value}");
        assert!(*value < 0.0, "node {node} is not compressive: {value}");
    }
}

#[test]
fn an_all_compressive_field_keeps_its_own_maximum() {
    let column = column();
    let sigma3 = nodal_recovery_corners(&elements(&column), &compressive_corners(&column))
        .expect("recovery");
    let real_max = used_values(&column, &sigma3)
        .into_iter()
        .fold(f64::NEG_INFINITY, f64::max);
    assert!((real_max + 20.0).abs() < 1e-9, "{real_max}");
    // The peak node is the one the field is highest at, not the reference
    // point.
    let element_offsets: Vec<u32> = (0..=12).map(|element| 4 * element).collect();
    let peak = field_peak(&PeakInput {
        points: &column.points,
        values: &sigma3,
        shell_triangles: &[],
        plane_triangles: &[],
        element_nodes: &column.tets,
        element_offsets: &element_offsets,
        groups: &[],
        couplings: &[],
    })
    .expect("a peak over the nodes with a value");
    assert_ne!(peak.node, column.reference);
    assert!((peak.value - real_max).abs() < 1e-12, "{}", peak.value);
}

#[test]
fn the_percentiles_leave_out_a_node_without_a_value() {
    let column = column();
    let sigma3 = nodal_recovery_corners(&elements(&column), &compressive_corners(&column))
        .expect("recovery");
    let [p0, p100] = nodal_percentiles(
        &StatisticsMesh {
            points: &column.points,
            values: &sigma3,
            tets: &column.tets,
            tet_nodes: 4,
            hexes: &[],
            shell_triangles: &[],
            shell_thicknesses: &[],
        },
        &[0.0, 1.0],
    )
    .expect("percentiles")[..] else {
        unreachable!("two quantiles asked")
    };
    assert!((p0 + 31.0).abs() < 1e-9, "{p0}");
    assert!((p100 + 20.0).abs() < 1e-9, "{p100}");
}

#[test]
fn the_report_numbers_leave_out_a_node_without_a_value() {
    let column = column();
    // A von Mises field rising along the column: each element's value at its
    // centroid, 10 to 120 MPa.
    let element_values: Vec<f64> = (1..=12).map(|element| 10.0 * f64::from(element)).collect();
    let von_mises = nodal_recovery(&elements(&column), &element_values).expect("recovery");
    let displacements = vec![0.0; column.points.len()];
    let stats = report_stats(
        &displacements,
        ReportStress::Nodal(&von_mises),
        &elements(&column),
    )
    .expect("report numbers");
    let used = used_values(&column, &von_mises);
    let expected_max = used.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    assert!((stats.max_von_mises - expected_max).abs() < 1e-12);
    let [expected_p99] = nodal_percentiles(
        &StatisticsMesh {
            points: &column.points,
            values: &von_mises,
            tets: &column.tets,
            tet_nodes: 4,
            hexes: &[],
            shell_triangles: &[],
            shell_thicknesses: &[],
        },
        &[0.99],
    )
    .expect("percentile of the used nodes")[..] else {
        unreachable!("one quantile asked")
    };
    assert!(
        (stats.p99_von_mises - expected_p99).abs() < 1e-12,
        "p99 {} over the nodes with a value is {expected_p99}",
        stats.p99_von_mises
    );
}

#[test]
fn a_missing_value_at_a_node_an_element_uses_is_refused() {
    // Only a node no element uses may lack a value: anywhere else NaN is a
    // broken field, and the folds say so.
    let column = column();
    let mut sigma3 = nodal_recovery_corners(&elements(&column), &compressive_corners(&column))
        .expect("recovery");
    sigma3[0] = f64::NAN;
    let element_offsets: Vec<u32> = (0..=12).map(|element| 4 * element).collect();
    assert!(field_peak(&PeakInput {
        points: &column.points,
        values: &sigma3,
        shell_triangles: &[],
        plane_triangles: &[],
        element_nodes: &column.tets,
        element_offsets: &element_offsets,
        groups: &[],
        couplings: &[],
    })
    .is_err());
    let displacements = vec![0.0; column.points.len()];
    assert!(report_stats(
        &displacements,
        ReportStress::Nodal(&sigma3),
        &elements(&column)
    )
    .is_err());
    assert!(nodal_percentiles(
        &StatisticsMesh {
            points: &column.points,
            values: &sigma3,
            tets: &column.tets,
            tet_nodes: 4,
            hexes: &[],
            shell_triangles: &[],
            shell_thicknesses: &[],
        },
        &[0.5],
    )
    .is_err());
}
