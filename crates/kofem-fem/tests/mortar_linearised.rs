// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The mortar integrals on the deformed geometry with their derivatives
//! (finite-deformation contact):
//!
//! * The values are those of [`mortar_integrals`] on the same faces.
//! * The derivatives of D, M, the nodal normals and the weighted gaps with
//!   respect to every node coordinate match central differences, on warped,
//!   non-matching surfaces and next to a change of the segmentation (a slave
//!   corner just inside and just outside a master edge).
//! * Across the segmentation change the integrals are continuous.

#![allow(
    clippy::expect_used,
    clippy::cast_precision_loss,
    clippy::cast_possible_truncation,
    reason = "test fixtures: small structured surfaces whose indices fit any integer type, and a \
              fixture that fails to build should abort the test"
)]

#[allow(
    dead_code,
    reason = "the stacked-blocks fixture serves the contact tests as well; this file uses part \
              of it"
)]
mod stacked;

use kofem_fem::mortar_linearised::{linearised_mortar, Linear, LinearisedSlave};
use kofem_fem::{mortar_integrals, MortarFace};
use stacked::{stacked, Block, Shape};

/// A triangulated grid of `cells` over the unit square, mapped by `place`,
/// its nodes numbered from `first`. Each face is wound so that its normal
/// points up (+z before mapping) when `up`, down otherwise.
fn surface(
    cells: [usize; 2],
    first: usize,
    up: bool,
    place: impl Fn(f64, f64) -> [f64; 3],
    points: &mut Vec<[f64; 3]>,
) -> Vec<[usize; 3]> {
    let [nx, ny] = cells;
    let id = |i: usize, j: usize| first + i + (nx + 1) * j;
    if points.len() < first + (nx + 1) * (ny + 1) {
        points.resize(first + (nx + 1) * (ny + 1), [0.0; 3]);
    }
    for j in 0..=ny {
        for i in 0..=nx {
            points[id(i, j)] = place(i as f64 / nx as f64, j as f64 / ny as f64);
        }
    }
    let mut faces = Vec::new();
    for j in 0..ny {
        for i in 0..nx {
            let corners = [id(i, j), id(i + 1, j), id(i + 1, j + 1), id(i, j + 1)];
            let pair = if (i + j) % 2 == 0 {
                [[0, 1, 2], [0, 2, 3]]
            } else {
                [[0, 1, 3], [1, 2, 3]]
            };
            for [first, second, third] in pair.map(|face| face.map(|corner| corners[corner])) {
                faces.push(if up {
                    [first, second, third]
                } else {
                    [first, third, second]
                });
            }
        }
    }
    faces
}

/// Slave faces, master faces and the node positions.
type Surfaces = (Vec<[usize; 3]>, Vec<[usize; 3]>, Vec<[f64; 3]>);

/// The deformed state of two facing surfaces: a warped slave surface (the
/// top of a lower body) and a master surface above it, meshed differently
/// and turned against it.
fn warped() -> Surfaces {
    let mut points = Vec::new();
    let slave = surface(
        [4, 3],
        0,
        true,
        |along_x, along_y| {
            [
                along_x + 0.03 * (3.0 * along_y).sin(),
                along_y + 0.02 * (2.0 * along_x).cos(),
                0.06 * (along_x - 0.5) * (along_y - 0.3) + 0.01 * (5.0 * along_x).sin(),
            ]
        },
        &mut points,
    );
    let turn = 0.2_f64;
    let master = surface(
        [3, 3],
        100,
        false,
        |along_x, along_y| {
            let (across, up) = (1.3 * along_x - 0.15, 1.3 * along_y - 0.15);
            [
                0.5 + (across - 0.5) * turn.cos() - (up - 0.5) * turn.sin(),
                0.5 + (across - 0.5) * turn.sin() + (up - 0.5) * turn.cos(),
                0.04 + 0.03 * along_x - 0.02 * along_y * along_y,
            ]
        },
        &mut points,
    );
    (slave, master, points)
}

/// The faces as [`mortar_integrals`] takes them: each bounding an element
/// on the side its normal points away from.
fn mortar_faces(faces: &[[usize; 3]], points: &[[f64; 3]]) -> Vec<MortarFace> {
    faces
        .iter()
        .map(|nodes| {
            let corners: Vec<[f64; 3]> = nodes.iter().map(|&node| points[node]).collect();
            let edge = |to: usize| -> [f64; 3] {
                std::array::from_fn(|axis| corners[to][axis] - corners[0][axis])
            };
            let (first, second) = (edge(1), edge(2));
            let normal = [
                first[1] * second[2] - first[2] * second[1],
                first[2] * second[0] - first[0] * second[2],
                first[0] * second[1] - first[1] * second[0],
            ];
            let element_centroid: [f64; 3] = std::array::from_fn(|axis| {
                (corners[0][axis] + corners[1][axis] + corners[2][axis]) / 3.0 - normal[axis]
            });
            MortarFace::linear(nodes.to_vec(), corners, element_centroid)
        })
        .collect()
}

fn close(actual: f64, expected: f64, scale: f64, what: &str) {
    assert!(
        (actual - expected).abs() <= 1e-11 * scale,
        "{what}: {actual} vs {expected}"
    );
}

#[test]
fn the_values_are_the_mortar_integrals_on_the_deformed_faces() {
    let (slave, master, points) = warped();
    let linearised = linearised_mortar(&slave, &master, &points).expect("valid surfaces");
    let reference = mortar_integrals(
        &mortar_faces(&slave, &points),
        &mortar_faces(&master, &points),
        f64::INFINITY,
    )
    .expect("valid surfaces");
    assert!(
        reference.len() >= 12,
        "{} covered slave nodes",
        reference.len()
    );
    assert_eq!(
        linearised.iter().map(|node| node.slave).collect::<Vec<_>>(),
        reference.iter().map(|node| node.slave).collect::<Vec<_>>()
    );
    for (node, expected) in linearised.iter().zip(&reference) {
        let what = |name: &str| format!("node {} {name}", node.slave);
        let scale = expected.diagonal;
        close(node.diagonal.value, expected.diagonal, scale, &what("D"));
        close(node.coverage, expected.coverage, 1.0, &what("coverage"));
        close(
            node.weighted_gap.value,
            expected.weighted_gap,
            scale,
            &what("weighted gap"),
        );
        for axis in 0..3 {
            close(
                node.normal[axis].value,
                expected.normal[axis],
                1.0,
                &what("n"),
            );
        }
        let mut masters: Vec<(usize, f64)> = node
            .masters
            .iter()
            .zip(&node.coupling)
            .map(|(&master, value)| (master, value.value))
            .collect();
        masters.sort_unstable_by_key(|&(master, _)| master);
        let expected_masters: Vec<(usize, f64)> = expected
            .masters
            .iter()
            .copied()
            .zip(expected.coupling.iter().copied())
            .collect();
        assert_eq!(masters.len(), expected_masters.len(), "{}", what("masters"));
        for ((master, value), (expected_master, expected_value)) in
            masters.iter().zip(&expected_masters)
        {
            assert_eq!(master, expected_master);
            close(*value, *expected_value, scale, &what("M"));
        }
    }
}

/// Every scalar a slave node carries, by name, with its master where it has
/// one.
fn quantities(node: &LinearisedSlave) -> Vec<(String, &Linear)> {
    let mut all = vec![
        ("D".to_owned(), &node.diagonal),
        ("gap".to_owned(), &node.weighted_gap),
    ];
    for (axis, value) in node.normal.iter().enumerate() {
        all.push((format!("n{axis}"), value));
    }
    for (master, value) in node.masters.iter().zip(&node.coupling) {
        all.push((format!("M[{master}]"), value));
    }
    all
}

fn value_of(nodes: &[LinearisedSlave], slave: usize, name: &str) -> Option<f64> {
    let node = nodes.iter().find(|node| node.slave == slave)?;
    quantities(node)
        .into_iter()
        .find(|(label, _)| label == name)
        .map(|(_, value)| value.value)
}

/// Compare every derivative of every slave node's integrals with central
/// differences of step `step` over the coordinates of `nodes_to_move`,
/// returning the largest error relative to each quantity's scale.
fn check_derivatives(
    slave: &[[usize; 3]],
    master: &[[usize; 3]],
    points: &[[f64; 3]],
    nodes_to_move: &[usize],
    step: f64,
) -> f64 {
    let base = linearised_mortar(slave, master, points).expect("valid surfaces");
    let mut worst: f64 = 0.0;
    for &node in nodes_to_move {
        for axis in 0..3 {
            let dof = 3 * node + axis;
            let shifted = |sign: f64| {
                let mut moved = points.to_vec();
                moved[node][axis] += sign * step;
                linearised_mortar(slave, master, &moved).expect("valid surfaces")
            };
            let (plus, minus) = (shifted(1.0), shifted(-1.0));
            for slave_node in &base {
                for (name, quantity) in quantities(slave_node) {
                    let ahead = value_of(&plus, slave_node.slave, &name);
                    let behind = value_of(&minus, slave_node.slave, &name);
                    assert!(
                        ahead.is_some() && behind.is_some(),
                        "node {} {name} vanished moving coordinate {dof}: the step crosses a \
                         change of the integrals' support",
                        slave_node.slave
                    );
                    let ahead = ahead.expect("checked above");
                    let behind = behind.expect("checked above");
                    let difference = (ahead - behind) / (2.0 * step);
                    let scale = if name.starts_with('n') {
                        1.0
                    } else {
                        slave_node.diagonal.value
                    };
                    let error = (quantity.derivative(dof) - difference).abs() / scale;
                    assert!(
                        error <= 1e-6,
                        "node {} d{name}/du[{dof}]: {} analytic, {difference} central \
                         difference",
                        slave_node.slave,
                        quantity.derivative(dof)
                    );
                    worst = worst.max(error);
                }
            }
        }
    }
    worst
}

#[test]
fn the_derivatives_match_central_differences() {
    let (slave, master, points) = warped();
    let every: Vec<usize> = slave
        .iter()
        .chain(&master)
        .flatten()
        .copied()
        .collect::<std::collections::BTreeSet<usize>>()
        .into_iter()
        .collect();
    check_derivatives(&slave, &master, &points, &every, 1e-6);
}

/// One slave triangle under one master triangle, the slave corner 0 a
/// distance `offset` inside (> 0) or outside (< 0) the master edge x = 0.6.
fn corner_at_edge(offset: f64) -> Surfaces {
    let points = vec![
        [0.6 - offset, 0.3, 0.0],
        [-0.2, 0.1, 0.01],
        [0.1, 0.8, -0.01],
        [0.6, -1.0, 0.05],
        [0.6, 2.0, 0.07],
        [-2.0, 0.4, 0.04],
    ];
    (vec![[0, 2, 1]], vec![[3, 5, 4]], points)
}

#[test]
fn the_derivatives_match_where_the_segmentation_changes() {
    for offset in [1e-4, -1e-4] {
        let (slave, master, points) = corner_at_edge(offset);
        check_derivatives(&slave, &master, &points, &[0, 1, 2, 3, 4, 5], 1e-7);
    }
}

#[test]
fn the_integrals_are_continuous_across_a_segmentation_change() {
    let inside = corner_at_edge(1e-7);
    let outside = corner_at_edge(-1e-7);
    let first = linearised_mortar(&inside.0, &inside.1, &inside.2).expect("valid");
    let second = linearised_mortar(&outside.0, &outside.1, &outside.2).expect("valid");
    assert_eq!(first.len(), second.len());
    for (one, other) in first.iter().zip(&second) {
        for ((name, value), (_, other_value)) in quantities(one).iter().zip(quantities(other)) {
            assert!(
                (value.value - other_value.value).abs() <= 1e-5 * one.diagonal.value,
                "node {} {name}: {} vs {}",
                one.slave,
                value.value,
                other_value.value
            );
        }
    }
}

/// One slave triangle, (0, 0), (1, 0), (0, 1) in z = 0 facing up, under a
/// flat master that covers it only for x ≤ `edge`: the plane
/// z = 0.1 + 0.05 x + 0.02 y, two triangles facing down over
/// x ∈ [−1, `edge`], y ∈ [−1, 2].
fn partly_covered(edge: f64) -> Surfaces {
    let height = |along: f64, across: f64| 0.1 + 0.05 * along + 0.02 * across;
    let corner = |along: f64, across: f64| [along, across, height(along, across)];
    let points = vec![
        [0.0, 0.0, 0.0],
        [1.0, 0.0, 0.0],
        [0.0, 1.0, 0.0],
        corner(-1.0, -1.0),
        corner(edge, -1.0),
        corner(edge, 2.0),
        corner(-1.0, 2.0),
    ];
    (vec![[0, 1, 2]], vec![[3, 5, 4], [3, 6, 5]], points)
}

/// Over a flat master the gap is linear, and the dual basis is
/// biorthogonal over the part of the slave face the master covers: the
/// weighted gap is the gap at the node times ∫ Nⱼ over that part, so
/// g̃ⱼ / Dⱼⱼ is the gap at the node exactly, however much of the face the
/// master leaves out, and Dⱼⱼ is that integral.
#[test]
fn over_a_flat_master_a_partly_covered_node_measures_its_own_gap() {
    let edge: f64 = 0.4;
    let (slave, master, points) = partly_covered(edge);
    let nodes = linearised_mortar(&slave, &master, &points).expect("valid");
    assert_eq!(
        nodes.len(),
        3,
        "the master covers part of every node's support"
    );
    for node in &nodes {
        let [along, across, _] = points[node.slave];
        let expected = 0.1 + 0.05 * along + 0.02 * across;
        close(
            node.weighted_gap.value / node.diagonal.value,
            expected,
            expected,
            &format!("node {} gap", node.slave),
        );
    }
    // ∫ Nⱼ over the covered part x ≤ a of the triangle (a the edge): N₀ =
    // 1 − x − y and N₂ = y integrate to (1 − (1 − a)³)/6, N₁ = x to
    // a²/2 − a³/3.
    let side = (1.0 - (1.0 - edge).powi(3)) / 6.0;
    let covered = [side, edge * edge / 2.0 - edge.powi(3) / 3.0, side];
    for node in &nodes {
        close(
            node.diagonal.value,
            covered[node.slave],
            0.1,
            &format!("node {} D", node.slave),
        );
    }
}

#[test]
fn the_derivatives_match_on_a_partly_covered_face() {
    let (slave, master, points) = partly_covered(0.6);
    check_derivatives(&slave, &master, &points, &[0, 1, 2, 3, 4, 5, 6], 1e-7);
}

/// The facing surfaces of two blocks of tetrahedra over one square, meshed
/// differently, the upper one moved down by `down` past touching: their
/// outer edges lie on each other in projection (bodies with flush edges).
fn flush(down: f64) -> Surfaces {
    let model = stacked(
        Block {
            cells: [2, 2, 1],
            height: 10.0,
            shape: Shape::Tet,
            young: 1.0,
        },
        Block {
            cells: [3, 3, 1],
            height: 10.0,
            shape: Shape::Tet,
            young: 1.0,
        },
        0.0,
    );
    let mut points = model.vertices.clone();
    for point in &mut points[model.first_upper..] {
        point[2] -= down;
    }
    let outward = |faces: &[MortarFace]| -> Vec<[usize; 3]> {
        faces
            .iter()
            .map(|face| {
                let [first, second, third] = [face.nodes[0], face.nodes[1], face.nodes[2]];
                let edge = |to: usize| -> [f64; 3] {
                    std::array::from_fn(|axis| face.points[to][axis] - face.points[0][axis])
                };
                let (one, two) = (edge(1), edge(2));
                let up = one[0] * two[1] - one[1] * two[0];
                let below = face.points[0][2] > face.element_centroid[2];
                if (up > 0.0) == below {
                    [first, second, third]
                } else {
                    [first, third, second]
                }
            })
            .collect()
    };
    (
        outward(&model.upper_bottom),
        outward(&model.lower_top),
        points,
    )
}

/// Where the edges lie on each other the clipped polygon's corners are
/// where the edges meet, not crossings of two edges along each other, whose
/// position round-off decides: the derivatives stay of the order of the
/// face's size, touching or overlapping.
#[test]
fn flush_edges_have_bounded_derivatives() {
    for down in [0.0, 0.2, 0.4] {
        let (slave, master, points) = flush(down);
        let nodes = linearised_mortar(&slave, &master, &points).expect("valid");
        assert_eq!(nodes.len(), 16, "every node covered");
        for node in &nodes {
            for (name, value) in quantities(node) {
                let largest = value
                    .gradient
                    .iter()
                    .map(|(_, derivative)| derivative.abs())
                    .fold(0.0, f64::max);
                assert!(
                    largest <= 10.0,
                    "down {down}: node {} d{name} reaches {largest:e}",
                    node.slave
                );
            }
        }
    }
}

#[test]
fn a_contact_without_master_faces_is_refused() {
    let (slave, _, points) = warped();
    assert!(matches!(
        linearised_mortar(&slave, &[], &points),
        Err(kofem_fem::FemError::Contact { .. })
    ));
}
