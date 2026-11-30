// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Patch recovery of a shell field at the nodes (KOF-532): a linear fit to the
//! facet-centroid values around each node, not the mean of the facets' own
//! corner values, whose error depends on how many facets meet at the node.

#![allow(
    clippy::expect_used,
    clippy::cast_precision_loss,
    reason = "test fixtures: a fixture that fails to build should abort the test, and grid \
              indices are small"
)]

use kofem_fem::{nodal_average_corners, nodal_recovery, nodal_recovery_corners, ElementMesh};

fn assert_close(actual: f64, expected: f64, what: &str) {
    assert!(
        (actual - expected).abs() <= 1e-9 * expected.abs().max(1.0),
        "{what}: {actual}, expected {expected}"
    );
}

/// A flat n × n grid of unit squares in the plane z = 0, each split into two
/// triangles, the diagonals alternating so the mesh has no single direction.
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
            if (column + row) % 2 == 0 {
                triangles.extend([low_left, low_right, up_right, low_left, up_right, up_left]);
            } else {
                triangles.extend([low_left, low_right, up_left, low_right, up_right, up_left]);
            }
        }
    }
    (points, triangles)
}

fn shells<'a>(points: &'a [f64], triangles: &'a [u32], thicknesses: &'a [f64]) -> ElementMesh<'a> {
    ElementMesh {
        points,
        tets: &[],
        tet_nodes: 4,
        hexes: &[],
        shell_triangles: triangles,
        shell_thicknesses: thicknesses,
    }
}

fn point(points: &[f64], node: u32) -> [f64; 3] {
    let at = 3 * node as usize;
    [points[at], points[at + 1], points[at + 2]]
}

/// A linear field.
fn field([along_x, along_y, along_z]: [f64; 3]) -> f64 {
    10.0 + 3.0 * along_x - 2.0 * along_y + 0.5 * along_z
}

/// Each facet's corner values: the field plus an error that sums to zero over
/// the facet, as a facet's corner extrapolation scatters about its centroid
/// value.
fn corner_values(points: &[f64], triangles: &[u32]) -> Vec<f64> {
    triangles
        .as_chunks::<3>()
        .0
        .iter()
        .enumerate()
        .flat_map(|(facet, nodes)| {
            let scatter = if facet % 2 == 0 { 4.0 } else { 3.0 };
            [scatter, -0.25 * scatter, -0.75 * scatter]
                .into_iter()
                .zip(nodes)
                .map(|(error, &node)| field(point(points, node)) + error)
                .collect::<Vec<_>>()
        })
        .collect()
}

/// Every node of a flat sheet, corners and edges included, recovers a linear
/// field exactly from corner values that scatter about it.
#[test]
fn corner_values_recover_a_linear_field_at_every_node() {
    let (points, triangles) = grid(4);
    let thicknesses = vec![2.0; triangles.len() / 3];
    let recovered = nodal_recovery_corners(
        &shells(&points, &triangles, &thicknesses),
        &corner_values(&points, &triangles),
    )
    .expect("recovered");
    for (node, &value) in recovered.iter().enumerate() {
        let node = u32::try_from(node).expect("small grid");
        assert_close(value, field(point(&points, node)), &format!("node {node}"));
    }
}

/// The corner average does not: at the grid's corner node, where one or two
/// facets meet, it keeps their scatter. This is what the recovery is for.
#[test]
fn corner_average_keeps_the_scatter_at_a_corner_node() {
    let (points, triangles) = grid(4);
    let thicknesses = vec![2.0; triangles.len() / 3];
    let averaged = nodal_average_corners(
        &shells(&points, &triangles, &thicknesses),
        &corner_values(&points, &triangles),
    )
    .expect("averaged");
    assert!((averaged[0] - field(point(&points, 0))).abs() > 1.0);
}

/// One value per facet, taken at its centroid, recovers a linear field too.
#[test]
fn facet_values_recover_a_linear_field_at_every_node() {
    let (points, triangles) = grid(3);
    let thicknesses = vec![1.0; triangles.len() / 3];
    let values: Vec<f64> = triangles
        .as_chunks::<3>()
        .0
        .iter()
        .map(|nodes| {
            let corners = [0, 1, 2].map(|k| point(&points, nodes[k]));
            field(
                [0, 1, 2].map(|axis| corners.iter().map(|corner| corner[axis]).sum::<f64>() / 3.0),
            )
        })
        .collect();
    let recovered =
        nodal_recovery(&shells(&points, &triangles, &thicknesses), &values).expect("recovered");
    for (node, &value) in recovered.iter().enumerate() {
        let node = u32::try_from(node).expect("small grid");
        assert_close(value, field(point(&points, node)), &format!("node {node}"));
    }
}

/// Two 3 × 3 plates meeting at a right angle along x = 0 (one in z = 0 for
/// x ≥ 0, one in x = 0 for z ≥ 0), each carrying its own linear field: a
/// patch never reaches across the fold, so the nodes next to it recover their
/// own plate's field.
#[test]
fn a_patch_does_not_reach_across_a_fold() {
    let (flat, flat_triangles) = grid(3);
    // The second plate: the grid's (x, y) turned up to (0, y, x), sharing the
    // grid's column x = 0 with the first plate.
    let mut points = flat.clone();
    let mut wall_id = Vec::new();
    for node in 0..flat.len() / 3 {
        let [along_x, along_y, _] = point(&flat, u32::try_from(node).expect("small"));
        if along_x == 0.0 {
            wall_id.push(u32::try_from(node).expect("small"));
        } else {
            wall_id.push(u32::try_from(points.len() / 3).expect("small"));
            points.extend([0.0, along_y, along_x]);
        }
    }
    let mut triangles = flat_triangles.clone();
    triangles.extend(flat_triangles.iter().map(|&node| wall_id[node as usize]));
    let floor_facets = flat_triangles.len() / 3;
    let thicknesses = vec![1.0; triangles.len() / 3];
    let floor = field;
    let wall = |[along_x, along_y, along_z]: [f64; 3]| -5.0 + 7.0 * along_z + along_y + along_x;
    let values: Vec<f64> = triangles
        .as_chunks::<3>()
        .0
        .iter()
        .enumerate()
        .flat_map(|(facet, nodes)| {
            nodes
                .iter()
                .map(|&node| {
                    let at = point(&points, node);
                    if facet < floor_facets {
                        floor(at)
                    } else {
                        wall(at)
                    }
                })
                .collect::<Vec<_>>()
        })
        .collect();
    let recovered = nodal_recovery_corners(&shells(&points, &triangles, &thicknesses), &values)
        .expect("recovered");
    for (node, &value) in recovered.iter().enumerate() {
        let at = point(&points, u32::try_from(node).expect("small"));
        if at[0] > 0.0 {
            assert_close(value, floor(at), &format!("floor node {node}"));
        } else if at[2] > 0.0 {
            assert_close(value, wall(at), &format!("wall node {node}"));
        }
    }
}

/// A sheet of two facets has too few centroids for any linear fit: its nodes
/// keep the weighted average of the facets' corner values.
#[test]
fn a_sheet_too_small_to_fit_is_averaged() {
    let points = [0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 1.0, 0.0];
    let triangles = [0, 1, 2, 0, 2, 3];
    let thicknesses = [1.0, 3.0];
    let values = [1.0, 2.0, 3.0, 10.0, 30.0, 40.0];
    let mesh = shells(&points, &triangles, &thicknesses);
    assert_eq!(
        nodal_recovery_corners(&mesh, &values).expect("recovered"),
        nodal_average_corners(&mesh, &values).expect("averaged"),
    );
}

/// A node shared with a solid element keeps the volume-weighted average: the
/// recovery is for shell nodes.
#[test]
fn a_node_shared_with_a_solid_is_averaged() {
    let (mut points, triangles) = grid(3);
    let apex = u32::try_from(points.len() / 3).expect("small");
    points.extend([0.0, 0.0, 1.0]);
    let tets = [0, 1, 4, apex];
    let thicknesses = vec![1.0; triangles.len() / 3];
    let mesh = ElementMesh {
        points: &points,
        tets: &tets,
        tet_nodes: 4,
        hexes: &[],
        shell_triangles: &triangles,
        shell_thicknesses: &thicknesses,
    };
    let mut values = vec![100.0; 4];
    values.extend(corner_values(&points, &triangles));
    let recovered = nodal_recovery_corners(&mesh, &values).expect("recovered");
    let averaged = nodal_average_corners(&mesh, &values).expect("averaged");
    for node in [0, 1, 4, apex as usize] {
        assert_close(recovered[node], averaged[node], &format!("node {node}"));
    }
    let interior = 10;
    assert_close(
        recovered[interior],
        field(point(&points, 10)),
        "interior shell node",
    );
}
