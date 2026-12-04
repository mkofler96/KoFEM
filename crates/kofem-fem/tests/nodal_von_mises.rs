// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Von Mises stress at the nodes, as the result is plotted: each element's
//! stress tensor at its centroid, the stress it is most accurate in, is
//! fitted component by component at each node (patch recovery, KOF-532), and
//! the von Mises stress is taken of the recovered tensor. A fit to the von Mises
//! values themselves, a non-negative, non-linear function of the components,
//! undershoots where the stress passes through zero and returns negative
//! values (KOF-555).

#![allow(
    clippy::expect_used,
    clippy::cast_precision_loss,
    reason = "test fixtures: a fixture that fails to build should abort the test, and grid \
              indices are small"
)]

use kofem_fem::{nodal_recovery, nodal_von_mises, ElementMesh};

fn assert_close(actual: f64, expected: f64, what: &str) {
    assert!(
        (actual - expected).abs() <= 1e-9 * expected.abs().max(1.0),
        "{what}: {actual}, expected {expected}"
    );
}

fn point(points: &[f64], node: u32) -> [f64; 3] {
    let at = 3 * node as usize;
    [points[at], points[at + 1], points[at + 2]]
}

/// Von Mises stress of `[σxx, σyy, σzz, τxy, τyz, τzx]`.
fn von_mises([xx, yy, zz, xy, yz, zx]: [f64; 6]) -> f64 {
    (0.5 * ((xx - yy).powi(2) + (yy - zz).powi(2) + (zz - xx).powi(2))
        + 3.0 * (xy * xy + yz * yz + zx * zx))
        .sqrt()
}

/// A cube of n³ unit cells, each split into six tetrahedra about its main
/// diagonal (Kuhn), nodes on the integer lattice.
fn tet_block(cells: usize) -> (Vec<f64>, Vec<u32>) {
    const KUHN: [[usize; 4]; 6] = [
        [0, 1, 3, 7],
        [0, 3, 2, 7],
        [0, 2, 6, 7],
        [0, 6, 4, 7],
        [0, 4, 5, 7],
        [0, 5, 1, 7],
    ];
    let side = cells + 1;
    let mut points = Vec::new();
    for layer in 0..side {
        for row in 0..side {
            for column in 0..side {
                points.extend([column as f64, row as f64, layer as f64]);
            }
        }
    }
    let id = |column: usize, row: usize, layer: usize| {
        u32::try_from(column + side * (row + side * layer)).expect("small block")
    };
    let mut tets = Vec::new();
    for layer in 0..cells {
        for row in 0..cells {
            for column in 0..cells {
                let corner =
                    |bits: usize| id(column + bits % 2, row + (bits / 2) % 2, layer + bits / 4);
                for tet in KUHN {
                    tets.extend(tet.map(corner));
                }
            }
        }
    }
    (points, tets)
}

fn solids<'a>(points: &'a [f64], tets: &'a [u32]) -> ElementMesh<'a> {
    ElementMesh {
        points,
        tets,
        tet_nodes: 4,
        hexes: &[],
        shell_triangles: &[],
        shell_thicknesses: &[],
    }
}

/// A bending stress through a block, linear in x, its neutral plane at
/// x = 0.5 inside the first layer of cells next to the surface x = 0, with a
/// shear that varies along y.
fn bending([along_x, along_y, _]: [f64; 3]) -> [f64; 6] {
    [
        40.0 * (along_x - 0.5),
        0.0,
        0.0,
        5.0 * (along_y - 1.0),
        0.0,
        0.0,
    ]
}

/// Each element's tensor at each of its corners, six values per corner.
fn corner_tensors(
    points: &[f64],
    connectivity: &[u32],
    stress: fn([f64; 3]) -> [f64; 6],
) -> Vec<f64> {
    connectivity
        .iter()
        .flat_map(|&node| stress(point(points, node)))
        .collect()
}

/// Every node, the neutral plane and the block's surface included, gets the
/// von Mises stress of the exact tensor there: the recovered components of a
/// linear field are exact, and the von Mises stress follows from them.
#[test]
fn recovers_the_von_mises_stress_of_a_linear_tensor_field_at_every_node() {
    let (points, tets) = tet_block(3);
    let tensors = corner_tensors(&points, &tets, bending);
    let recovered = nodal_von_mises(&solids(&points, &tets), &[&tensors]).expect("recovered");
    assert_eq!(recovered.len(), points.len() / 3);
    for (node, &value) in recovered.iter().enumerate() {
        let node = u32::try_from(node).expect("small block");
        let expected = von_mises(bending(point(&points, node)));
        assert_close(value, expected, &format!("node {node}"));
    }
}

/// The same field fitted as von Mises values, one per element at its
/// centroid, as the plot did before (KOF-555): near the surface the fit is
/// linear across the kink of |σxx| at the neutral plane and, extrapolated to
/// the surface nodes, dips below zero, a stress no state has. Recovered from
/// the components, no node is negative.
#[test]
fn never_negative_where_a_fit_to_von_mises_values_is() {
    let (points, tets) = tet_block(3);
    let mesh = solids(&points, &tets);
    let centroid_von_mises: Vec<f64> = tets
        .as_chunks::<4>()
        .0
        .iter()
        .map(|tet| {
            let corners = tet.iter().map(|&node| point(&points, node));
            let centroid = corners.fold([0.0; 3], |sum, corner| {
                [0, 1, 2].map(|axis| sum[axis] + corner[axis] / 4.0)
            });
            von_mises(bending(centroid))
        })
        .collect();
    let fitted = nodal_recovery(&mesh, &centroid_von_mises).expect("fitted");
    assert!(
        fitted.iter().any(|&value| value < 0.0),
        "the fixture should show the defect of fitting von Mises values"
    );
    let tensors = corner_tensors(&points, &tets, bending);
    let recovered = nodal_von_mises(&mesh, &[&tensors]).expect("recovered");
    assert!(recovered.iter().all(|&value| value >= 0.0), "{recovered:?}");
}

/// Each element's corner tensors scatter about its centroid tensor, the way
/// a linear shell triangle's extrapolated corner stresses do: the scatter
/// sums to zero over the element, so its centroid tensor, the sample the fit
/// takes, is the field's there, and every node still recovers the field.
#[test]
fn corner_scatter_about_the_centroid_does_not_move_a_node() {
    const SCATTER: [f64; 4] = [30.0, -10.0, -10.0, -10.0];
    let (points, tets) = tet_block(3);
    let tensors: Vec<f64> = tets
        .as_chunks::<4>()
        .0
        .iter()
        .flat_map(|tet| {
            let corners = tet.iter().map(|&node| point(&points, node));
            let centroid = corners.fold([0.0; 3], |sum, corner| {
                [0, 1, 2].map(|axis| sum[axis] + corner[axis] / 4.0)
            });
            let at_centroid = bending(centroid);
            SCATTER.into_iter().flat_map(move |scatter| {
                let mut tensor = at_centroid;
                tensor[0] += scatter;
                tensor
            })
        })
        .collect();
    let recovered = nodal_von_mises(&solids(&points, &tets), &[&tensors]).expect("recovered");
    for (node, &value) in recovered.iter().enumerate() {
        let node = u32::try_from(node).expect("small block");
        let expected = von_mises(bending(point(&points, node)));
        assert_close(value, expected, &format!("node {node}"));
    }
}

/// A flat n × n grid of unit squares in z = 0, each split into two triangles.
fn grid(cells: usize) -> (Vec<f64>, Vec<u32>) {
    let mut points = Vec::new();
    for row in 0..=cells {
        for column in 0..=cells {
            points.extend([column as f64, row as f64, 0.0]);
        }
    }
    let id =
        |column: usize, row: usize| u32::try_from(row * (cells + 1) + column).expect("small grid");
    let mut triangles = Vec::new();
    for row in 0..cells {
        for column in 0..cells {
            let [low_left, low_right, up_right, up_left] = [
                id(column, row),
                id(column + 1, row),
                id(column + 1, row + 1),
                id(column, row + 1),
            ];
            triangles.extend([low_left, low_right, up_right, low_left, up_right, up_left]);
        }
    }
    (points, triangles)
}

fn top([along_x, along_y, _]: [f64; 3]) -> [f64; 6] {
    [30.0 + 10.0 * along_x, 5.0 * along_y, 0.0, 2.0, 0.0, 0.0]
}

fn bottom([along_x, along_y, _]: [f64; 3]) -> [f64; 6] {
    [
        -(10.0 + 20.0 * along_x),
        -5.0 * along_y,
        0.0,
        -2.0,
        0.0,
        0.0,
    ]
}

/// A shell node takes the worse of its two surfaces, as a facet's own von
/// Mises stress does: each surface's tensor is recovered, and the larger of
/// the two von Mises stresses is the node's.
#[test]
fn a_shell_node_takes_the_worse_of_its_two_surfaces() {
    let (points, triangles) = grid(3);
    let thicknesses = vec![1.0; triangles.len() / 3];
    let mesh = ElementMesh {
        points: &points,
        tets: &[],
        tet_nodes: 4,
        hexes: &[],
        shell_triangles: &triangles,
        shell_thicknesses: &thicknesses,
    };
    let upper = corner_tensors(&points, &triangles, top);
    let lower = corner_tensors(&points, &triangles, bottom);
    let recovered = nodal_von_mises(&mesh, &[&upper, &lower]).expect("recovered");
    for (node, &value) in recovered.iter().enumerate() {
        let node = u32::try_from(node).expect("small grid");
        let at = point(&points, node);
        let expected = von_mises(top(at)).max(von_mises(bottom(at)));
        assert_close(value, expected, &format!("node {node}"));
    }
}

#[test]
fn refuses_a_tensor_count_that_does_not_fit_the_mesh() {
    let (points, tets) = tet_block(1);
    let short = vec![0.0; 6 * tets.len() - 1];
    let error = nodal_von_mises(&solids(&points, &tets), &[&short]).expect_err("refused");
    assert!(error.to_string().contains("stress tensors"), "{error}");
}

#[test]
fn refuses_no_surface() {
    let (points, tets) = tet_block(1);
    let error = nodal_von_mises(&solids(&points, &tets), &[]).expect_err("refused");
    assert!(error.to_string().contains("surface"), "{error}");
}
