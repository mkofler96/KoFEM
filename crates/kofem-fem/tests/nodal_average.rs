// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The element volumes the plotted field weighs its elements by (KOF-506):
//! the corner tetrahedron of a 4- or 10-node tetrahedron, six tetrahedra for
//! a hexahedron, area times thickness for a shell facet — the weights the
//! field statistics and the safety factor use. These meshes are too small for
//! patch recovery to fit a field (KOF-532), so each node takes the
//! volume-weighted mean of the elements at it.

use kofem_fem::{
    element_nodal_field, grouped_element_statistics, nodal_recovery, nodal_recovery_corners,
    AveragingOptions, ElementMesh, FemError, NodalAveraging, NodalField,
};

fn close(actual: f64, expected: f64) -> bool {
    (actual - expected).abs() <= 1e-12 * expected.abs().max(1.0)
}

fn assert_close(actual: f64, expected: f64) {
    assert!(close(actual, expected), "{actual}, expected {expected}");
}

fn mesh<'a>(
    points: &'a [f64],
    tets: &'a [u32],
    tet_nodes: usize,
    hexes: &'a [u32],
) -> ElementMesh<'a> {
    ElementMesh {
        points,
        tets,
        tet_nodes,
        hexes,
        shell_triangles: &[],
        shell_thicknesses: &[],
    }
}

/// Two linear tetrahedra on either side of the face 0-1-2, the second twice
/// as tall: volumes 1/6 and 2/6.
const TET_POINTS: [f64; 15] = [
    0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, -2.0,
];
const TETS: [u32; 8] = [0, 1, 2, 3, 0, 2, 1, 4];

#[test]
fn linear_tetrahedra_weigh_by_volume() {
    let averaged = nodal_recovery(&mesh(&TET_POINTS, &TETS, 4, &[]), &[100.0, 40.0])
        .unwrap()
        .values;
    let shared = (100.0 + 2.0 * 40.0) / 3.0;
    for (node, expected) in [shared, shared, shared, 100.0, 40.0]
        .into_iter()
        .enumerate()
    {
        assert_close(averaged[node], expected);
    }
}

/// The two tetrahedra of [`TET_POINTS`] as 10-node elements, the mid-side
/// nodes in the order 01 12 20 03 13 23. The face 0-1-2 and its mid-side
/// nodes 5, 6, 7 are shared.
fn quadratic_pair() -> (Vec<f64>, [u32; 20]) {
    let corners: Vec<[f64; 3]> = TET_POINTS.as_chunks::<3>().0.to_vec();
    let mut points = corners.clone();
    for (first, second) in [
        (0, 1),
        (1, 2),
        (2, 0),
        (0, 3),
        (1, 3),
        (2, 3),
        (0, 4),
        (1, 4),
        (2, 4),
    ] {
        points.push([0, 1, 2].map(|k| f64::midpoint(corners[first][k], corners[second][k])));
    }
    // Second element: corners 0 2 1 4, edges 02 21 10 04 24 14.
    let tets = [
        0, 1, 2, 3, 5, 6, 7, 8, 9, 10, 0, 2, 1, 4, 7, 6, 5, 11, 13, 12,
    ];
    (points.into_iter().flatten().collect(), tets)
}

#[test]
fn quadratic_tetrahedra_weigh_by_their_corner_tetrahedron() {
    let (flat, tets) = quadratic_pair();
    let averaged = nodal_recovery(&mesh(&flat, &tets, 10, &[]), &[100.0, 40.0])
        .unwrap()
        .values;
    let shared = (100.0 + 2.0 * 40.0) / 3.0;
    for (nodes, expected) in [
        (&[0, 1, 2, 5, 6, 7][..], shared),
        (&[3, 8, 9, 10][..], 100.0),
        (&[4, 11, 12, 13][..], 40.0),
    ] {
        for &node in nodes {
            assert_close(averaged[node], expected);
        }
    }
}

#[test]
fn hexahedra_weigh_by_volume() {
    // A unit cube on z ∈ [0, 1] and a 1×1×3 box below it, sharing the face
    // z = 0 (nodes 0–3).
    let mut flat = Vec::new();
    for height in [0.0, 1.0, -3.0] {
        for (across, along) in [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)] {
            flat.extend([across, along, height]);
        }
    }
    let hexes = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 0, 1, 2, 3];
    let averaged = nodal_recovery(&mesh(&flat, &[], 4, &hexes), &[100.0, 40.0])
        .unwrap()
        .values;
    let shared = (100.0 + 3.0 * 40.0) / 4.0;
    for (layer, expected) in averaged
        .as_chunks::<4>()
        .0
        .iter()
        .zip([shared, 100.0, 40.0])
    {
        for &value in layer {
            assert_close(value, expected);
        }
    }
}

#[test]
fn a_sheared_hexahedron_weighs_by_its_six_tetrahedra() {
    // A unit cube whose top face is pushed sideways keeps its unit volume;
    // next to a 1×1×2 box it takes a third of the shared nodes' weight.
    let mut flat = Vec::new();
    for (height, shift) in [(0.0, 0.0), (1.0, 0.5), (-2.0, 0.0)] {
        for (across, along) in [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)] {
            flat.extend([across + shift, along, height]);
        }
    }
    let hexes = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 0, 1, 2, 3];
    let averaged = nodal_recovery(&mesh(&flat, &[], 4, &hexes), &[90.0, 30.0])
        .unwrap()
        .values;
    assert_close(averaged[0], (90.0 + 2.0 * 30.0) / 3.0);
}

#[test]
fn shell_facets_weigh_by_area_times_thickness() {
    // A unit right triangle and one of twice the area sharing the edge 1-2,
    // the second three times thicker.
    let points = [0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 2.0, 2.0, 0.0];
    let elements = ElementMesh {
        points: &points,
        tets: &[],
        tet_nodes: 4,
        hexes: &[],
        shell_triangles: &[0, 1, 2, 1, 3, 2],
        shell_thicknesses: &[1.0, 3.0],
    };
    let averaged = nodal_recovery(&elements, &[100.0, 10.0]).unwrap().values;
    // Areas 1/2 and 3/2: volumes 1/2 and 9/2.
    assert_close(averaged[1], (100.0 + 9.0 * 10.0) / 10.0);
    assert_close(averaged[0], 100.0);
    assert_close(averaged[3], 10.0);
}

#[test]
fn solids_and_shells_weigh_alike_at_a_shared_node() {
    // A tetrahedron of volume 1/6 and a facet of area 1/2 and thickness 1,
    // volume 1/2, sharing node 0.
    let points = [
        0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, -1.0, 0.0, 0.0, 0.0, -1.0, 0.0,
    ];
    let elements = ElementMesh {
        points: &points,
        tets: &[0, 1, 2, 3],
        tet_nodes: 4,
        hexes: &[],
        shell_triangles: &[0, 4, 5],
        shell_thicknesses: &[1.0],
    };
    let averaged = nodal_recovery(&elements, &[100.0, 20.0]).unwrap().values;
    assert_close(averaged[0], (100.0 + 3.0 * 20.0) / 4.0);
}

#[test]
fn the_max_agrees_with_the_grouped_statistics() {
    // The safety factor's max over one body is the max of the plotted field,
    // recovered within that body (KOF-428).
    let (flat, tets) = quadratic_pair();
    let elements = mesh(&flat, &tets, 10, &[]);
    let values: Vec<f64> = [30.0, 120.0]
        .iter()
        .flat_map(|&value| [value; 10])
        .collect();
    let options = AveragingOptions {
        method: NodalAveraging::PatchRecovery,
        threshold: 1.0,
        across_bodies: false,
    };
    let plotted = element_nodal_field(&elements, &[0, 0], &values, options)
        .unwrap()
        .values
        .into_iter()
        .fold(f64::NEG_INFINITY, f64::max);
    let stats = grouped_element_statistics(
        &elements,
        &values,
        &[0, 0],
        AveragingOptions {
            method: NodalAveraging::PatchRecovery,
            threshold: 1.0,
            across_bodies: true,
        },
        &[0, 0],
        1,
        0.99,
    )
    .unwrap();
    assert_close(plotted, stats[0].max);
}

#[test]
fn corner_values_weigh_by_the_element_volume() {
    // One value per element node, in each element's node order: constant in
    // each element, two samples, too few for a fit.
    let corners = [3.0, 3.0, 3.0, 3.0, 30.0, 30.0, 30.0, 30.0];
    let averaged = nodal_recovery_corners(&mesh(&TET_POINTS, &TETS, 4, &[]), &corners)
        .unwrap()
        .values;
    let shared = (3.0 + 2.0 * 30.0) / 3.0;
    for (node, expected) in [shared, shared, shared, 3.0, 30.0].into_iter().enumerate() {
        assert_close(averaged[node], expected);
    }
}

#[test]
fn a_node_no_element_uses_has_no_value() {
    // A coupling's reference point is a node of no element: it has no
    // recovered value (KOF-565), not a 0 that reads as a stress.
    let mut points = TET_POINTS.to_vec();
    points.extend([5.0, 5.0, 5.0]);
    let averaged = nodal_recovery(&mesh(&points, &TETS, 4, &[]), &[100.0, 40.0])
        .unwrap()
        .values;
    assert!(averaged[5].is_nan(), "{}", averaged[5]);
}

/// The message of a statistics input error; none for any other outcome.
fn refusal(result: Result<NodalField, FemError>) -> Option<String> {
    match result {
        Err(error @ FemError::StatisticsInput { .. }) => Some(error.to_string()),
        _ => None,
    }
}

#[test]
fn refuses_an_element_without_volume() {
    // The second tetrahedron's apex lies in the shared face: it has no
    // weight, and no unit weight stands in for it.
    let mut points = TET_POINTS;
    points[14] = 0.0;
    let message = refusal(nodal_recovery(
        &mesh(&points, &TETS, 4, &[]),
        &[100.0, 40.0],
    ))
    .expect("refused");
    assert!(message.contains("element 1"), "{message}");
}

#[test]
fn refuses_a_value_count_other_than_the_element_count() {
    assert!(refusal(nodal_recovery(&mesh(&TET_POINTS, &TETS, 4, &[]), &[100.0])).is_some());
}

#[test]
fn refuses_a_corner_count_other_than_the_element_node_count() {
    assert!(refusal(nodal_recovery_corners(
        &mesh(&TET_POINTS, &TETS, 4, &[]),
        &[1.0; 7],
    ))
    .is_some());
}

#[test]
fn refuses_a_non_finite_value() {
    assert!(refusal(nodal_recovery(
        &mesh(&TET_POINTS, &TETS, 4, &[]),
        &[100.0, f64::NAN],
    ))
    .is_some());
}
