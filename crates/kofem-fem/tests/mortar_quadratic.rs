// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The mortar integrals over second-order faces (KOF-505): 6-node triangles
//! (10-node tetrahedra) and 9-node quadrilaterals (27-node hexahedra), on
//! either side and against linear faces.
//!
//! * Patch test: over two parallel, non-matching surfaces every slave node
//!   reproduces a linear field through its integrals,
//!   Σₖ Mⱼₖ f(xₖ) = Dⱼⱼ f̃ⱼ, with f̃ⱼ the field in the slave node's
//!   transformed basis; a quadratic field too where both sides are
//!   quadratic. The weighted gap is g·Dⱼⱼ and Σⱼ Dⱼⱼ is the area.
//! * A node the master surface covers only in part passes the same patch
//!   test: its dual basis is biorthogonal over the covered part (KOF-597),
//!   on faces of either order and on one integrated adaptively.
//! * Every node of a 6-node triangle has a positive weight Dⱼⱼ: the corner
//!   shape functions integrate to zero, so the slave basis is transformed;
//!   a 9-node quadrilateral's edges alike, so a shared edge has one basis.
//! * Ties keep the node-to-surface projection on quadratic faces (KOF-317),
//!   and a curved or malformed second-order face is refused.

#![allow(
    clippy::expect_used,
    clippy::cast_precision_loss,
    reason = "test fixtures: small structured surfaces, and a fixture that fails to build should \
              abort the test"
)]

use kofem_fem::{mortar_integrals, mortar_weights, FemError, MortarFace, SlaveIntegrals};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Order {
    Linear,
    Quadratic,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Cells {
    /// Two triangles per cell.
    Triangles,
    /// Quadrilaterals and triangle pairs in a checkerboard.
    Mixed,
}

/// A flat grid of `cells` over [0, `size`]² at height `height`, its nodes
/// numbered from `first` on the lattice of half cells (corners on even
/// lattice points, second-order nodes between them), bounding elements on
/// the `below` side.
fn grid(
    cells: [usize; 2],
    layout: Cells,
    order: Order,
    size: f64,
    height: f64,
    first: usize,
    below: bool,
) -> Vec<MortarFace> {
    let [nx, ny] = cells;
    // Lattice point (i, j) in half cells.
    let point = |i: usize, j: usize| {
        [
            size * i as f64 / (2 * nx) as f64,
            size * j as f64 / (2 * ny) as f64,
            height,
        ]
    };
    let id = |i: usize, j: usize| first + i + (2 * nx + 1) * j;
    let outward = if below { -1.0 } else { 1.0 };
    let mut faces = Vec::new();
    for j in 0..ny {
        for i in 0..nx {
            let corners = [
                [2 * i, 2 * j],
                [2 * i + 2, 2 * j],
                [2 * i + 2, 2 * j + 2],
                [2 * i, 2 * j + 2],
            ];
            let face = |local: &[usize]| {
                let lattice: Vec<[usize; 2]> = local.iter().map(|&k| corners[k]).collect();
                let points: Vec<[f64; 3]> =
                    lattice.iter().map(|spot| point(spot[0], spot[1])).collect();
                let mut centroid = [0.0; 3];
                for point in &points {
                    for axis in 0..3 {
                        centroid[axis] += point[axis] / points.len() as f64;
                    }
                }
                centroid[2] += outward * size / nx as f64;
                let mut face = MortarFace::linear(
                    lattice.iter().map(|spot| id(spot[0], spot[1])).collect(),
                    points,
                    centroid,
                );
                if order == Order::Quadratic {
                    let count = lattice.len();
                    let mut second: Vec<[usize; 2]> = (0..count)
                        .map(|edge| {
                            let [start, end] = [lattice[edge], lattice[(edge + 1) % count]];
                            [
                                usize::midpoint(start[0], end[0]),
                                usize::midpoint(start[1], end[1]),
                            ]
                        })
                        .collect();
                    if count == 4 {
                        second.push([2 * i + 1, 2 * j + 1]);
                    }
                    face.second_order = second.iter().map(|spot| id(spot[0], spot[1])).collect();
                    face.second_order_points =
                        second.iter().map(|spot| point(spot[0], spot[1])).collect();
                }
                face
            };
            if layout == Cells::Mixed && (i + j) % 2 == 0 {
                faces.push(face(&[0, 1, 2, 3]));
            } else {
                faces.push(face(&[0, 1, 2]));
                faces.push(face(&[0, 2, 3]));
            }
        }
    }
    faces
}

const GAP: f64 = 0.25;
const SIZE: f64 = 2.0;

fn positions(faces: &[MortarFace]) -> std::collections::BTreeMap<usize, [f64; 3]> {
    faces
        .iter()
        .flat_map(|face| {
            face.nodes
                .iter()
                .chain(&face.second_order)
                .copied()
                .zip(face.points.iter().chain(&face.second_order_points).copied())
        })
        .collect()
}

/// `field` through node `node`'s integrals: Σₖ Mⱼₖ f(xₖ) and Dⱼⱼ f̃ⱼ.
fn both_sides(
    node: &SlaveIntegrals,
    at: &std::collections::BTreeMap<usize, [f64; 3]>,
    field: &impl Fn([f64; 3]) -> f64,
) -> (f64, f64) {
    let master: f64 = node
        .masters
        .iter()
        .zip(&node.coupling)
        .map(|(master, value)| value * field(at[master]))
        .sum();
    let transformed: f64 = node
        .slave_basis
        .iter()
        .map(|&(slave, coefficient)| coefficient * field(at[&slave]))
        .sum();
    (master, node.diagonal * transformed)
}

/// A scalar field over the surfaces.
type Field = fn([f64; 3]) -> f64;

#[test]
fn second_order_faces_pass_the_mortar_patch_test() {
    let fields: [(&str, Field); 4] = [
        ("1", |_| 1.0),
        ("x", |at| at[0]),
        ("2x − 3y", |at| 2.0 * at[0] - 3.0 * at[1]),
        ("x² + xy − y²", |at| {
            at[0] * at[0] + at[0] * at[1] - at[1] * at[1]
        }),
    ];
    for layout in [Cells::Triangles, Cells::Mixed] {
        for (slave_order, master_order) in [
            (Order::Quadratic, Order::Quadratic),
            (Order::Linear, Order::Quadratic),
            (Order::Quadratic, Order::Linear),
        ] {
            let slave = grid([5, 4], layout, slave_order, SIZE, 0.0, 0, true);
            let master = grid([3, 3], layout, master_order, SIZE, GAP, 1000, false);
            let integrals = mortar_integrals(&slave, &master, f64::INFINITY).expect("integrals");
            let mut at = positions(&slave);
            at.extend(positions(&master));
            let label = format!("{layout:?}, {slave_order:?} slave on {master_order:?} master");
            assert_eq!(
                integrals.len(),
                at.len() - positions(&master).len(),
                "{label}: every slave node"
            );
            let area: f64 = integrals.iter().map(|node| node.diagonal).sum();
            assert!((area - SIZE * SIZE).abs() < 1e-12, "{label}: Σ D = {area}");
            for node in &integrals {
                assert!(
                    node.diagonal > 0.0,
                    "{label}: D of node {} is {}",
                    node.slave,
                    node.diagonal
                );
                assert!(
                    (node.coverage - 1.0).abs() < 1e-12,
                    "{label}: coverage {}",
                    node.coverage
                );
                assert!(
                    (node.normal[2] - 1.0).abs() < 1e-12,
                    "{label}: normal {:?}",
                    node.normal
                );
                let gap = GAP * node.diagonal;
                assert!(
                    (node.weighted_gap - gap).abs() < 1e-12,
                    "{label}: node {} weighted gap {} for {gap}",
                    node.slave,
                    node.weighted_gap
                );
                let quadratic_reproduced =
                    slave_order == Order::Quadratic && master_order == Order::Quadratic;
                for (name, field) in &fields {
                    if name.contains('²') && !quadratic_reproduced {
                        continue;
                    }
                    let (master_side, slave_side) = both_sides(node, &at, field);
                    assert!(
                        (master_side - slave_side).abs() < 1e-12,
                        "{label}: node {} field {name}: Σ M f = {master_side}, D f̃ = {slave_side}",
                        node.slave
                    );
                }
            }
        }
    }
}

/// One face against a copy of itself `GAP` above.
fn matched(order: Order, layout: Cells) -> Vec<SlaveIntegrals> {
    let slave = grid([1, 1], layout, order, 1.0, 0.0, 0, true);
    let slave: Vec<MortarFace> = slave.into_iter().take(1).collect();
    let master = grid([1, 1], layout, order, 1.0, GAP, 1000, false)
        .into_iter()
        .take(1)
        .collect::<Vec<_>>();
    mortar_integrals(&slave, &master, f64::INFINITY).expect("integrals")
}

#[test]
fn every_node_of_a_six_node_triangle_carries_a_positive_weight() {
    // The corner shape functions of a 6-node triangle integrate to zero; in
    // the transformed basis (α = 1/4) each of the six nodes carries A/6.
    let integrals = matched(Order::Quadratic, Cells::Triangles);
    assert_eq!(integrals.len(), 6);
    for node in &integrals {
        assert!(
            (node.diagonal - 0.5 / 6.0).abs() < 1e-14,
            "node {}: D = {}",
            node.slave,
            node.diagonal
        );
    }
    // A corner is its own transformed displacement; an edge node is
    // 2·u_e − (u_a + u_b)/2, and its displacement spreads back as u_e/2.
    let corner = integrals
        .iter()
        .find(|node| node.slave == 0)
        .expect("corner 0");
    assert_eq!(corner.slave_basis, vec![(0, 1.0)]);
    let edge = integrals
        .iter()
        .find(|node| node.slave == 1)
        .expect("edge node 1");
    assert_eq!(edge.slave_basis, vec![(1, 2.0), (0, -0.5), (2, -0.5)]);
    assert_eq!(edge.slave_spread, vec![(1, 0.5)]);
    let mut spread = corner.slave_spread.clone();
    spread.sort_by_key(|&(node, _)| node);
    // Corner 0 (lattice 0, 0) meets the edge nodes at lattice (1, 0) and
    // (1, 1) of the first triangle (corners 0, 2, 2·3 + 2).
    assert_eq!(spread, vec![(0, 1.0), (1, 0.25), (4, 0.25)]);
}

#[test]
fn a_nine_node_quadrilateral_transforms_its_edges_alike() {
    // An edge node a 6-node triangle and a 9-node quadrilateral share needs
    // one slave basis, so the quadrilateral's edges are transformed as the
    // triangle's: A/36 + 2α·A/9 = A/12 at a corner, (1 − 2α)·A/9 = A/18 at
    // an edge, 4A/9 at the untouched centre.
    let integrals = matched(Order::Quadratic, Cells::Mixed);
    assert_eq!(integrals.len(), 9);
    for node in &integrals {
        let expected = match node.slave {
            0 | 2 | 6 | 8 => 1.0 / 12.0,
            4 => 4.0 / 9.0,
            _ => 1.0 / 18.0,
        };
        assert!(
            (node.diagonal - expected).abs() < 1e-14,
            "node {}: D = {}, expected {expected}",
            node.slave,
            node.diagonal
        );
    }
    let centre = integrals
        .iter()
        .find(|node| node.slave == 4)
        .expect("centre");
    assert_eq!(centre.slave_basis, vec![(4, 1.0)]);
    assert_eq!(centre.slave_spread, vec![(4, 1.0)]);
    let edge = integrals
        .iter()
        .find(|node| node.slave == 5)
        .expect("edge node 5");
    assert_eq!(edge.slave_basis, vec![(5, 2.0), (2, -0.5), (8, -0.5)]);
}

#[test]
fn mortar_ties_refuse_second_order_faces() {
    let slave = grid(
        [2, 2],
        Cells::Triangles,
        Order::Quadratic,
        SIZE,
        0.0,
        0,
        true,
    );
    let master = grid(
        [2, 2],
        Cells::Triangles,
        Order::Linear,
        SIZE,
        0.0,
        1000,
        false,
    );
    let result = mortar_weights(&slave, &master, f64::INFINITY);
    assert!(
        matches!(&result, Err(FemError::Tie { reason }) if reason.contains("second-order")),
        "got {result:?}"
    );
}

#[test]
fn a_curved_or_malformed_second_order_face_is_refused() {
    let master = grid(
        [2, 2],
        Cells::Triangles,
        Order::Quadratic,
        SIZE,
        GAP,
        1000,
        false,
    );
    let mut curved = grid(
        [2, 2],
        Cells::Triangles,
        Order::Quadratic,
        SIZE,
        0.0,
        0,
        true,
    );
    curved[0].second_order_points[0][2] += 0.01;
    let result = mortar_integrals(&curved, &master, f64::INFINITY);
    assert!(
        matches!(&result, Err(FemError::Tie { reason }) if reason.contains("straight")),
        "got {result:?}"
    );
    let mut short = grid(
        [2, 2],
        Cells::Triangles,
        Order::Quadratic,
        SIZE,
        0.0,
        0,
        true,
    );
    short[0].second_order.pop();
    short[0].second_order_points.pop();
    let result = mortar_integrals(&short, &master, f64::INFINITY);
    assert!(
        matches!(result, Err(FemError::Tie { .. })),
        "got {result:?}"
    );
}

/// A planar quadrilateral that is no parallelogram (Codex's case on PR #760):
/// corners (0, 0), (1, 0), (0.2, 1), (0, 1), with its 9-node face's edge and
/// centre nodes, at height `height`, numbered from `first`.
fn trapezoid(height: f64, first: usize, below: bool) -> MortarFace {
    let corners = [[0.0, 0.0], [1.0, 0.0], [0.2, 1.0], [0.0, 1.0]];
    let at = |planar: [f64; 2]| [planar[0], planar[1], height];
    let side = if below { -1.0 } else { 1.0 };
    let mut face = MortarFace::linear(
        (first..first + 4).collect(),
        corners.iter().map(|&corner| at(corner)).collect(),
        [0.3, 0.5, height + side],
    );
    let mut second: Vec<[f64; 3]> = (0..4)
        .map(|edge| {
            let [start, end] = [corners[edge], corners[(edge + 1) % 4]];
            at([
                f64::midpoint(start[0], end[0]),
                f64::midpoint(start[1], end[1]),
            ])
        })
        .collect();
    second.push(at([0.3, 0.5]));
    face.second_order = (first + 4..first + 9).collect();
    face.second_order_points = second;
    face
}

/// The trapezoid split along its diagonal from corner 0 to corner 2 into two
/// 6-node triangles, numbered from `first`.
fn trapezoid_triangles(height: f64, first: usize) -> Vec<MortarFace> {
    let quad = trapezoid(height, first, false);
    let point = |node: usize| {
        let local = node - first;
        if local < 4 {
            quad.points[local]
        } else if local < 9 {
            quad.second_order_points[local - 4]
        } else {
            // The diagonal's midpoint, node first + 9.
            let [start, end] = [quad.points[0], quad.points[2]];
            std::array::from_fn(|axis| f64::midpoint(start[axis], end[axis]))
        }
    };
    let triangle = |corners: [usize; 3], edges: [usize; 3]| {
        let mut face = MortarFace::linear(
            corners.iter().map(|&local| first + local).collect(),
            corners.iter().map(|&local| point(first + local)).collect(),
            [0.3, 0.5, height + 1.0],
        );
        face.second_order = edges.iter().map(|&local| first + local).collect();
        face.second_order_points = edges.iter().map(|&local| point(first + local)).collect();
        face
    };
    vec![
        triangle([0, 1, 2], [4, 5, 9]),
        triangle([0, 2, 3], [9, 6, 7]),
    ]
}

#[test]
fn a_nine_node_face_that_is_no_parallelogram_passes_the_patch_test() {
    let slave = vec![trapezoid(0.0, 0, true)];
    for (label, master) in [
        ("matched", vec![trapezoid(GAP, 100, false)]),
        (
            "against two 6-node triangles",
            trapezoid_triangles(GAP, 100),
        ),
    ] {
        let integrals = mortar_integrals(&slave, &master, f64::INFINITY).expect("integrals");
        let mut at = positions(&slave);
        at.extend(positions(&master));
        assert_eq!(integrals.len(), 9, "{label}: every slave node");
        for node in &integrals {
            assert!(
                (node.coverage - 1.0).abs() < 1e-11,
                "{label}: node {} coverage {}",
                node.slave,
                node.coverage
            );
            for (name, field) in [("x", 0), ("y", 1)] {
                let (master_side, slave_side) = both_sides(node, &at, &|point| point[field]);
                assert!(
                    (master_side - slave_side).abs() < 1e-11,
                    "{label}: node {} field {name}: Σ M f = {master_side}, D f̃ = {slave_side}",
                    node.slave
                );
            }
        }
    }
}

/// `faces` moved by `shift` along x.
fn shifted(faces: Vec<MortarFace>, shift: f64) -> Vec<MortarFace> {
    let moved = |point: &mut [f64; 3]| point[0] += shift;
    faces
        .into_iter()
        .map(|mut face| {
            face.points.iter_mut().for_each(moved);
            face.second_order_points.iter_mut().for_each(moved);
            moved(&mut face.element_centroid);
            face
        })
        .collect()
}

/// Every node of `integrals` reproduces the linear fields along the
/// surfaces through its integrals, Σₖ Mⱼₖ f(xₖ) = Dⱼⱼ f̃ⱼ, and at least one
/// of them is only partly covered.
fn assert_partly_covered_nodes_reproduce_linear_fields(
    label: &str,
    integrals: &[SlaveIntegrals],
    at: &std::collections::BTreeMap<usize, [f64; 3]>,
) {
    let fields: [(&str, Field); 2] = [
        ("x", |at| at[0]),
        ("2x − 3y", |at| 2.0 * at[0] - 3.0 * at[1]),
    ];
    for node in integrals {
        for (name, field) in &fields {
            let (master_side, slave_side) = both_sides(node, at, field);
            assert!(
                (master_side - slave_side).abs() < 1e-12,
                "{label}: node {} (coverage {}) field {name}: Σ M f = {master_side}, D f̃ = \
                 {slave_side}",
                node.slave,
                node.coverage
            );
        }
    }
    assert!(
        integrals.iter().any(|node| node.coverage < 1.0 - 1e-9),
        "{label}: a partly covered node"
    );
}

/// Where the master surface covers only part of a slave face, the dual
/// basis is biorthogonal over that part (KOF-597): a slave node then
/// measures the master at its own place, so a linear field passes through
/// its integrals as over a whole face. Biorthogonal over the whole face but
/// integrated over part of it, the basis takes a linear field's average
/// over the covered part with the wrong weights.
#[test]
fn a_partly_covered_node_passes_the_patch_test() {
    for layout in [Cells::Triangles, Cells::Mixed] {
        for (slave_order, master_order) in [
            (Order::Linear, Order::Linear),
            (Order::Quadratic, Order::Quadratic),
            (Order::Linear, Order::Quadratic),
            (Order::Quadratic, Order::Linear),
        ] {
            let slave = grid([2, 2], layout, slave_order, SIZE, 0.0, 0, true);
            // Over x ≤ 0.6: the first column of slave faces in part.
            let master = shifted(
                grid([3, 3], layout, master_order, SIZE, GAP, 1000, false),
                -1.4,
            );
            let integrals = mortar_integrals(&slave, &master, f64::INFINITY).expect("integrals");
            let mut at = positions(&slave);
            at.extend(positions(&master));
            let label = format!("{layout:?}, {slave_order:?} slave on {master_order:?} master");
            assert_partly_covered_nodes_reproduce_linear_fields(&label, &integrals, &at);
        }
    }
}

/// As [`a_partly_covered_node_passes_the_patch_test`], on a 9-node face that
/// is no parallelogram, whose overlaps are integrated adaptively.
#[test]
fn a_partly_covered_nine_node_face_that_is_no_parallelogram_passes_the_patch_test() {
    let slave = vec![trapezoid(0.0, 0, true)];
    let master = shifted(trapezoid_triangles(GAP, 100), -0.6);
    let integrals = mortar_integrals(&slave, &master, f64::INFINITY).expect("integrals");
    let mut at = positions(&slave);
    at.extend(positions(&master));
    assert_partly_covered_nodes_reproduce_linear_fields("trapezoid", &integrals, &at);
}
