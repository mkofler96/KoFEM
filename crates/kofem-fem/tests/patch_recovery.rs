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

use kofem_fem::mesh::signed_volume;
use kofem_fem::{
    element_nodal_field, nodal_recovery, nodal_recovery_corners, AveragingOptions, ElementMesh,
    NodalAveraging,
};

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

/// Every node of a flat sheet, corners and edges included, recovers a linear
/// field exactly from each facet's constant value, the field at its centroid,
/// which the corner average cannot at the sheet's edges.
#[test]
fn corner_values_recover_a_linear_field_at_every_node() {
    let (points, triangles) = grid(4);
    let thicknesses = vec![2.0; triangles.len() / 3];
    let recovered = nodal_recovery_corners(
        &shells(&points, &triangles, &thicknesses),
        &constant(&points, &triangles, 3, 3),
    )
    .expect("recovered");
    for (node, &value) in recovered.iter().enumerate() {
        let node = u32::try_from(node).expect("small grid");
        assert_close(value, field(point(&points, node)), &format!("node {node}"));
    }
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

/// Corner (3, 0) of the 3 × 3 grid lies on one facet only. That facet's
/// three samples lie on its own linear field, so a fit to them alone would
/// give back its corner value whatever the facets around it carry: the
/// corner's patch takes in more than that one facet.
#[test]
fn a_node_on_one_element_is_recovered_from_more_than_that_element() {
    let (points, triangles) = grid(3);
    let thicknesses = vec![1.0; triangles.len() / 3];
    let corner = 3;
    let facets = triangles.as_chunks::<3>().0;
    let lone: Vec<usize> = (0..facets.len())
        .filter(|&facet| facets[facet].contains(&corner))
        .collect();
    assert_eq!(lone.len(), 1, "the corner lies on one facet");
    let recovered_at_corner = |offset: f64| {
        let values: Vec<f64> = facets
            .iter()
            .enumerate()
            .flat_map(|(facet, nodes)| {
                let shift = if facet == lone[0] { 0.0 } else { offset };
                nodes.map(|node| field(point(&points, node)) + shift)
            })
            .collect();
        nodal_recovery_corners(&shells(&points, &triangles, &thicknesses), &values)
            .expect("recovered")[corner as usize]
    };
    let alone = recovered_at_corner(0.0);
    let raised = recovered_at_corner(6.0);
    assert!(
        raised > alone,
        "raising the other facets by 6 moves the corner from {alone} to {raised}"
    );
}

/// A sheet of two facets of constant value has two samples, too few for any
/// linear fit: its nodes take the volume-weighted mean of the facets' values.
#[test]
fn a_sheet_too_small_to_fit_is_averaged() {
    let points = [0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 1.0, 0.0];
    let triangles = [0, 1, 2, 0, 2, 3];
    let thicknesses = [1.0, 3.0];
    let values = [2.0, 2.0, 2.0, 30.0, 30.0, 30.0];
    let recovered = nodal_recovery_corners(&shells(&points, &triangles, &thicknesses), &values)
        .expect("recovered");
    // Equal areas, thicknesses 1 and 3: nodes 0 and 2 lie on both facets,
    // node 1 on the first only, node 3 on the second only.
    let shared = (2.0 + 3.0 * 30.0) / 4.0;
    for (node, expected) in [shared, 2.0, shared, 30.0].into_iter().enumerate() {
        assert_close(recovered[node], expected, &format!("node {node}"));
    }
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

fn solids<'a>(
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

/// A body of one tetrahedron, or a sheet of one facet, has no elements around
/// it to fit: it keeps its own linear field, as a fit to that field would.
#[test]
fn a_lone_element_keeps_its_own_linear_field() {
    let points = [0.0, 0.0, 0.0, 2.0, 0.0, 0.0, 0.5, 1.5, 0.0, 0.3, 0.4, 1.0];
    let own: Vec<f64> = (0..4).map(|node| field(point(&points, node))).collect();
    let solid =
        nodal_recovery_corners(&solids(&points, &[0, 1, 2, 3], 4, &[]), &own).expect("recovered");
    let sheet =
        nodal_recovery_corners(&shells(&points, &[0, 1, 2], &[1.0]), &own[..3]).expect("recovered");
    for (node, &expected) in own.iter().enumerate() {
        assert_close(solid[node], expected, &format!("solid node {node}"));
    }
    for (node, &expected) in own[..3].iter().enumerate() {
        assert_close(sheet[node], expected, &format!("sheet node {node}"));
    }
}

/// Four linear tetrahedra around one edge give four samples, as many as the
/// fit has terms, but their centroids share a plane wherever the nodes lie:
/// each node takes the volume-weighted mean of the elements at it.
#[test]
fn four_tetrahedra_around_one_edge_are_averaged() {
    // The edge is 4–5; the ring 0–3 around it is neither flat nor regular.
    let points = [
        1.0, 0.0, 0.2, 0.0, 2.0, 0.0, -1.0, 0.0, -0.1, 0.0, -1.0, 0.3, 0.0, 0.0, 1.0, 0.0, 0.0,
        -1.0,
    ];
    let tets = [0, 1, 4, 5, 1, 2, 4, 5, 2, 3, 4, 5, 3, 0, 4, 5];
    let stresses = [10.0, 40.0, -20.0, 70.0];
    let values: Vec<f64> = stresses.iter().flat_map(|&stress| [stress; 4]).collect();
    let recovered =
        nodal_recovery_corners(&solids(&points, &tets, 4, &[]), &values).expect("recovered");
    // Each volume is a third of the area the tetrahedron spans across the
    // edge, 1, 1, 1/2 and 1/2, times the edge's length 2.
    let expected = [
        (2.0 * 10.0 + 70.0) / 3.0,
        f64::midpoint(10.0, 40.0),
        (2.0 * 40.0 - 20.0) / 3.0,
        f64::midpoint(-20.0, 70.0),
        (2.0 * 10.0 + 2.0 * 40.0 - 20.0 + 70.0) / 6.0,
        (2.0 * 10.0 + 2.0 * 40.0 - 20.0 + 70.0) / 6.0,
    ];
    for (node, &value) in expected.iter().enumerate() {
        assert_close(recovered[node], value, &format!("node {node}"));
    }
}

/// Two linear tetrahedra standing on a block as a body of their own: kept to
/// their body, they are too few to fit and each of their nodes takes their
/// volume-weighted mean; averaged across bodies, they join the block's
/// patches and recover its linear field.
#[test]
fn a_body_of_two_tetrahedra_is_averaged_unless_it_joins_its_neighbour() {
    let (mut points, mut tets) = tet_block(2);
    let block = tets.len() / 4;
    // On the block's x = 2 face: nodes 2 (2, 0, 0), 5 (2, 1, 0) and 11
    // (2, 0, 1); two new nodes beyond it.
    let first = u32::try_from(points.len() / 3).expect("small block");
    points.extend([3.0, 0.3, 0.2, 2.8, 0.9, 1.1]);
    let (outer, far) = (first, first + 1);
    tets.extend([2, 5, 11, outer, 5, 11, outer, far]);
    let bodies: Vec<u32> = (0..tets.len() / 4)
        .map(|tet| u32::from(tet >= block))
        .collect();
    let values = constant(&points, &tets, 4, 4);
    let recover = |across_bodies| {
        element_nodal_field(
            &solids(&points, &tets, 4, &[]),
            &bodies,
            &values,
            AveragingOptions {
                method: NodalAveraging::PatchRecovery,
                threshold: 1.0,
                across_bodies,
            },
        )
        .expect("recovered")
    };
    let volume =
        |tet: usize| signed_volume(&[0, 1, 2, 3].map(|k| point(&points, tets[4 * tet + k]))).abs();
    let (lower, upper) = (block, block + 1);
    let (on_lower, on_upper) = (values[4 * lower], values[4 * upper]);
    let mean =
        (volume(lower) * on_lower + volume(upper) * on_upper) / (volume(lower) + volume(upper));
    let kept = recover(false);
    for (tet, k, expected) in [
        (lower, 0, on_lower),
        (lower, 1, mean),
        (lower, 2, mean),
        (lower, 3, mean),
        (upper, 3, on_upper),
    ] {
        assert_close(
            kept[4 * tet + k],
            expected,
            &format!("kept, tet {tet} node {k}"),
        );
    }
    let joined = recover(true);
    for tet in [lower, upper] {
        for k in 0..4 {
            let at = point(&points, tets[4 * tet + k]);
            assert_close(
                joined[4 * tet + k],
                field(at),
                &format!("joined, tet {tet} node {k}"),
            );
        }
    }
}

/// Each element's centroid value of the field at each of its nodes: the
/// constant stress of a linear element.
fn constant(points: &[f64], connectivity: &[u32], vertices: usize, per: usize) -> Vec<f64> {
    connectivity
        .chunks_exact(per)
        .flat_map(|nodes| {
            let at: Vec<[f64; 3]> = nodes[..vertices]
                .iter()
                .map(|&node| point(points, node))
                .collect();
            let centroid = [0, 1, 2]
                .map(|axis| at.iter().map(|corner| corner[axis]).sum::<f64>() / vertices as f64);
            vec![field(centroid); per]
        })
        .collect()
}

/// Every node of a block of linear tetrahedra, surface and corner nodes
/// included, recovers a linear field in x, y and z from the elements'
/// constant values, which the corner average cannot.
#[test]
fn linear_tetrahedra_recover_a_linear_field_at_every_node() {
    let (points, tets) = tet_block(3);
    let recovered = nodal_recovery_corners(
        &solids(&points, &tets, 4, &[]),
        &constant(&points, &tets, 4, 4),
    )
    .expect("recovered");
    for (node, &value) in recovered.iter().enumerate() {
        let node = u32::try_from(node).expect("small block");
        assert_close(value, field(point(&points, node)), &format!("node {node}"));
    }
}

/// A quadratic solve lists its tetrahedra by their four corners, each
/// carrying its linear stress there: from four samples per element along
/// those fields, every node recovers the field.
#[test]
fn tetrahedra_with_linear_fields_recover_at_every_node() {
    let (points, tets) = tet_block(3);
    let values: Vec<f64> = tets
        .iter()
        .map(|&node| field(point(&points, node)))
        .collect();
    let recovered =
        nodal_recovery_corners(&solids(&points, &tets, 4, &[]), &values).expect("recovered");
    for (node, &value) in recovered.iter().enumerate() {
        let node = u32::try_from(node).expect("small block");
        assert_close(value, field(point(&points, node)), &format!("node {node}"));
    }
}

/// The same block as 10-node tetrahedra, the mid-side nodes in the order 01
/// 12 20 03 13 23, each element carrying the field (linear, as a quadratic
/// tetrahedron's stress is) at its nodes: its four samples at the points of
/// its integration rule fit a quadratic, and corner and mid-side nodes alike
/// recover the field.
#[test]
fn quadratic_tetrahedra_recover_a_linear_field_at_every_node() {
    let (mut points, corners) = tet_block(2);
    let mut middle: std::collections::HashMap<(u32, u32), u32> = std::collections::HashMap::new();
    let mut tets = Vec::new();
    for tet in corners.as_chunks::<4>().0 {
        tets.extend_from_slice(tet);
        for (first, second) in [(0, 1), (1, 2), (2, 0), (0, 3), (1, 3), (2, 3)] {
            let key = (tet[first].min(tet[second]), tet[first].max(tet[second]));
            let node = *middle.entry(key).or_insert_with(|| {
                let [one, two] = [key.0, key.1].map(|node| point(&points, node));
                points.extend([0, 1, 2].map(|axis| f64::midpoint(one[axis], two[axis])));
                u32::try_from(points.len() / 3 - 1).expect("small block")
            });
            tets.push(node);
        }
    }
    let recovered = nodal_recovery_corners(
        &solids(&points, &tets, 10, &[]),
        &tets
            .iter()
            .map(|&node| field(point(&points, node)))
            .collect::<Vec<_>>(),
    )
    .expect("recovered");
    for (node, &value) in recovered.iter().enumerate() {
        let node = u32::try_from(node).expect("small block");
        assert_close(value, field(point(&points, node)), &format!("node {node}"));
    }
}

/// A block of 3 × 3 × 3 unit hexahedra carrying a linear field at their
/// corners recovers it at every node, sampled at their Gauss points.
#[test]
fn hexahedra_recover_a_linear_field_at_every_node() {
    let cells = 3;
    let side = cells + 1;
    let (points, _) = tet_block(cells);
    let id = |column: usize, row: usize, layer: usize| {
        u32::try_from(column + side * (row + side * layer)).expect("small block")
    };
    let mut hexes = Vec::new();
    for layer in 0..cells {
        for row in 0..cells {
            for column in 0..cells {
                for level in [layer, layer + 1] {
                    hexes.extend([
                        id(column, row, level),
                        id(column + 1, row, level),
                        id(column + 1, row + 1, level),
                        id(column, row + 1, level),
                    ]);
                }
            }
        }
    }
    let recovered = nodal_recovery_corners(
        &solids(&points, &[], 4, &hexes),
        &hexes
            .iter()
            .map(|&node| field(point(&points, node)))
            .collect::<Vec<_>>(),
    )
    .expect("recovered");
    for (node, &value) in recovered.iter().enumerate() {
        let node = u32::try_from(node).expect("small block");
        assert_close(value, field(point(&points, node)), &format!("node {node}"));
    }
}

/// A 10-node tetrahedron's samples follow its linear field through its vertex
/// values: what its mid-side nodes carry does not enter them.
#[test]
fn quadratic_tetrahedra_sample_their_vertex_field() {
    let (mut points, corners) = tet_block(2);
    let mut middle: std::collections::HashMap<(u32, u32), u32> = std::collections::HashMap::new();
    let mut tets = Vec::new();
    for tet in corners.as_chunks::<4>().0 {
        tets.extend_from_slice(tet);
        for (first, second) in [(0, 1), (1, 2), (2, 0), (0, 3), (1, 3), (2, 3)] {
            let key = (tet[first].min(tet[second]), tet[first].max(tet[second]));
            let node = *middle.entry(key).or_insert_with(|| {
                let [one, two] = [key.0, key.1].map(|node| point(&points, node));
                points.extend([0, 1, 2].map(|axis| f64::midpoint(one[axis], two[axis])));
                u32::try_from(points.len() / 3 - 1).expect("small block")
            });
            tets.push(node);
        }
    }
    let mesh = solids(&points, &tets, 10, &[]);
    let exact: Vec<f64> = tets
        .iter()
        .map(|&node| field(point(&points, node)))
        .collect();
    let mut disturbed = exact.clone();
    for (index, value) in disturbed.iter_mut().enumerate() {
        if index % 10 >= 4 {
            *value += 7.0;
        }
    }
    let recovered = nodal_recovery_corners(&mesh, &disturbed).expect("recovered");
    for (node, &value) in recovered.iter().enumerate() {
        let node = u32::try_from(node).expect("small block");
        assert_close(value, field(point(&points, node)), &format!("node {node}"));
    }
}
