// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Quadratic triangles on a curved boundary (KOF-635). A mesh edge on a CAD
//! curve takes its midside node from the curve, and the 6-node triangle maps
//! its geometry with its own shape functions (isoparametric), so a hole is
//! a curve and not the polygon of the corners. Zienkiewicz, Taylor & Zhu,
//! The Finite Element Method: Its Basis and Fundamentals, 7th ed. (2013),
//! §6.2 and §6.5 (a closed book), give the element; Ciarlet & Raviart,
//! "The combined effect of curved boundaries and numerical integration in
//! isoparametric finite element methods" (1972, closed), the rate it keeps
//! on a curved domain: a straight-sided boundary costs an O(h²) error in
//! the geometry that caps a quadratic element at that.
//!
//! The cases are the quarter annuli of `plane_analytical.rs`: Lamé's thick
//! cylinder under internal pressure, whose bore displacement is closed-form,
//! and an annulus held at its bore and twisted at its rim.

#![allow(
    clippy::expect_used,
    clippy::cast_possible_truncation,
    reason = "a fixture or a recovery that fails should abort the test; the meshes are small"
)]

mod plane_support;

use kofem_fem::plane::{
    assemble_plane_stiffness, plane_reactions, EdgeMidpoint, Idealisation, PlaneLoadCase, PlaneMesh,
};
use kofem_fem::{ElementOrder, FemError};
use plane_support::{
    arc_midpoints, embed, force, frame, group, pressure, quarter_annulus, relative, support, Grid,
    Model,
};

const INNER: f64 = 50.0;
const OUTER: f64 = 100.0;
const PRESSURE: f64 = 10.0;
const YOUNG: f64 = 210_000.0;
const POISSON: f64 = 0.3;

/// The node a mesh puts on the edge between `ends`: its midpoint on a
/// quadratic mesh.
fn midpoint_node(mesh: &PlaneMesh, ends: [u32; 2]) -> usize {
    edge_midpoint(mesh, ends).expect("a triangle has the edge")
}

fn edge_midpoint(mesh: &PlaneMesh, ends: [u32; 2]) -> Option<usize> {
    for triangle in 0..mesh.triangle_count() {
        let nodes = mesh.element_nodes(triangle);
        for (local, [from, to]) in [[0, 1], [1, 2], [2, 0]].into_iter().enumerate() {
            let pair = [nodes[from], nodes[to]];
            if pair == ends || pair == [ends[1], ends[0]] {
                return Some(nodes[3 + local] as usize);
            }
        }
    }
    None
}

/// Both arcs of the quarter annulus on their circles.
fn curved(grid: &Grid) -> Vec<EdgeMidpoint> {
    let mut midpoints = arc_midpoints(grid, &grid.sides.top, INNER);
    midpoints.extend(arc_midpoints(grid, &grid.sides.right, OUTER));
    midpoints
}

#[test]
fn a_midpoint_on_an_arc_lies_on_the_arc() {
    let grid = quarter_annulus(INNER, OUTER, 2, 4, 1.0);
    let mut model = Model::new(&grid, Idealisation::PlaneStrain, ElementOrder::Quadratic);
    model.edge_midpoints = curved(&grid);
    let mesh = model.mesh();
    let points = mesh.node_coordinates();
    for (edges, radius) in [(&grid.sides.top, INNER), (&grid.sides.right, OUTER)] {
        for &ends in edges {
            let [along_u, along_v] = points[midpoint_node(&mesh, ends)];
            assert!(
                (along_u.hypot(along_v) - radius).abs() < 1e-9 * radius,
                "the midpoint of {ends:?} is at r = {}, off the arc r = {radius}",
                along_u.hypot(along_v)
            );
        }
    }
    // A straight edge keeps the middle of its chord.
    for &ends in &grid.sides.bottom {
        let [first, second] = ends.map(|vertex| grid.points[vertex as usize]);
        let at = points[midpoint_node(&mesh, ends)];
        for axis in 0..2 {
            let middle = f64::midpoint(first[axis], second[axis]);
            assert!((at[axis] - middle).abs() < 1e-12 * OUTER);
        }
    }
}

#[test]
fn a_linear_mesh_takes_the_curve_points_and_adds_no_nodes() {
    let grid = quarter_annulus(INNER, OUTER, 2, 4, 1.0);
    let mut model = Model::new(&grid, Idealisation::PlaneStrain, ElementOrder::Linear);
    model.edge_midpoints = curved(&grid);
    let mesh = model.mesh();
    assert_eq!(mesh.node_count(), mesh.vertex_count());
}

fn refusal(grid: &Grid, edge_midpoints: Vec<EdgeMidpoint>) -> FemError {
    let mut model = Model::new(grid, Idealisation::PlaneStrain, ElementOrder::Quadratic);
    model.edge_midpoints = edge_midpoints;
    PlaneMesh::new(
        &embed(&grid.points),
        &grid.triangles,
        &model.edge_midpoints,
        &model.material_of_triangle,
        &model.materials,
        frame(),
        model.section(),
    )
    .expect_err("the midpoints are refused")
}

#[test]
fn midpoints_that_fit_no_edge_or_no_plane_are_refused() {
    let grid = quarter_annulus(INNER, OUTER, 2, 4, 1.0);
    let good = curved(&grid);
    let first = good[0].clone();

    // Vertices 0 and 14 are opposite corners of the annulus.
    let message = refusal(
        &grid,
        vec![EdgeMidpoint {
            ends: [0, 14],
            point: first.point,
        }],
    )
    .to_string();
    assert!(
        message.contains("0 and 14") && message.contains("no edge"),
        "{message}"
    );

    let message = refusal(&grid, vec![first.clone(), first.clone()]).to_string();
    assert!(message.contains("twice"), "{message}");

    let mut lifted = first.clone();
    for (axis, offset) in plane_support::NORMAL.iter().enumerate() {
        lifted.point[axis] += 0.1 * offset;
    }
    let message = refusal(&grid, vec![lifted]).to_string();
    assert!(message.contains("off the model's plane"), "{message}");

    let mut broken = first;
    broken.point[1] = f64::NAN;
    assert!(matches!(
        refusal(&grid, vec![broken]),
        FemError::NonFinite { .. }
    ));
}

#[test]
fn a_midpoint_that_folds_its_triangle_is_refused() {
    let grid = quarter_annulus(INNER, OUTER, 2, 4, 1.0);
    // The inner arc's first edge, with its midpoint pulled out past the
    // triangle's far side: the element maps part of itself inside out.
    let mut folded = arc_midpoints(&grid, &grid.sides.top[..1], INNER);
    let point = arc_midpoints(&grid, &grid.sides.top[..1], OUTER + 30.0)[0].point;
    folded[0].point = point;
    let message = refusal(&grid, folded).to_string();
    assert!(
        message.contains("triangle") && message.contains("inside out"),
        "{message}"
    );
}

/// Lamé's radial displacement of the bore under internal pressure, plane
/// strain: u(a) = (1 + ν)/E · ((1 − 2ν)·A·a + B/a), A = pa²/(b² − a²),
/// B = pa²b²/(b² − a²).
fn bore_displacement() -> f64 {
    let denominator = OUTER * OUTER - INNER * INNER;
    let a_const = PRESSURE * INNER * INNER / denominator;
    let b_const = PRESSURE * INNER * INNER * OUTER * OUTER / denominator;
    (1.0 + POISSON) / YOUNG * ((1.0 - 2.0 * POISSON) * a_const * INNER + b_const / INNER)
}

/// The bore's radial displacement error of a quadratic mesh of `radial` ×
/// `around` cells, its arcs curved or the polygons of their corners.
fn lame_error(radial: usize, around: usize, arcs_curved: bool) -> f64 {
    let grid = quarter_annulus(INNER, OUTER, radial, around, 1.0);
    let mut model = Model::new(&grid, Idealisation::PlaneStrain, ElementOrder::Quadratic);
    if arcs_curved {
        model.edge_midpoints = curved(&grid);
    }
    let solved = model.solve(PlaneLoadCase {
        groups: vec![
            group(&grid.sides.bottom),
            group(&grid.sides.left),
            group(&grid.sides.top),
        ],
        supports: vec![support(0, None, Some(0.0)), support(1, Some(0.0), None)],
        loads: vec![pressure(2, PRESSURE)],
    });
    // (a, 0): ur = ux.
    let bore = grid
        .points
        .iter()
        .position(|point| (point[0] - INNER).abs() < 1e-9 && point[1].abs() < 1e-9)
        .expect("the bore vertex on θ = 0");
    relative(solved.solution.displacements[2 * bore], bore_displacement())
}

/// On the polygon the bore is a smaller, stiffer hole: the error stays
/// O(h²) whatever the element, about a quarter per mesh doubling. On the
/// curve the 6-node triangle keeps its own rate, O(h³) in displacement, an
/// eighth per doubling once the mesh is past the coarsest (measured: 5.4,
/// 6.9 and 7.5 from 2 × 4 to 16 × 32 cells; on the polygon 4.3, 4.2, 4.1).
#[test]
fn quadratic_triangles_on_the_curve_converge_at_their_own_rate() {
    let polygon = [lame_error(4, 8, false), lame_error(8, 16, false)];
    let curve = [lame_error(4, 8, true), lame_error(8, 16, true)];
    println!("Lamé bore displacement error, polygon {polygon:?}, curve {curve:?}");
    assert!(
        curve[0] < polygon[0] / 10.0,
        "4 × 8: {} on the curve, {} on the polygon",
        curve[0],
        polygon[0]
    );
    assert!(
        curve[1] < curve[0] / 6.0,
        "on the curve, halving h took the error from {} to {}",
        curve[0],
        curve[1]
    );
    assert!(
        polygon[1] > polygon[0] / 5.0,
        "on the polygon, halving h took the error from {} to {}",
        polygon[0],
        polygon[1]
    );
}

/// An annulus held at its curved bore and twisted at its rim: the support's
/// moment balances the applied one exactly. A curved edge's midpoint lies off
/// the middle of its chord, so the reaction folded onto the edge's ends
/// carries the couple of that offset.
#[test]
fn a_held_curved_edge_balances_the_moment() {
    let grid = quarter_annulus(INNER, OUTER, 2, 4, 1.0);
    let mut model = Model::new(&grid, Idealisation::PlaneStress, ElementOrder::Quadratic);
    model.edge_midpoints = curved(&grid);
    // 100 N on each rim edge along the tangent at the edge's middle angle.
    let mut groups = vec![group(&grid.sides.top)];
    let mut loads = Vec::new();
    for &edge in &grid.sides.right {
        let [first, second] = edge.map(|vertex| {
            let [along_u, along_v] = grid.points[vertex as usize];
            along_v.atan2(along_u)
        });
        let angle = f64::midpoint(first, second);
        groups.push(group(&[edge]));
        loads.push(force(
            groups.len() - 1,
            [-100.0 * angle.sin(), 100.0 * angle.cos()],
        ));
    }
    let solved = model.solve(PlaneLoadCase {
        groups,
        supports: vec![support(0, Some(0.0), Some(0.0))],
        loads,
    });
    let stiffness = assemble_plane_stiffness(&solved.mesh);
    let summary = plane_reactions(
        &solved.mesh,
        &stiffness,
        &solved.case,
        &solved.solution.displacements,
    )
    .expect("reactions");
    let [reaction] = &summary.supports[..] else {
        unreachable!("one support")
    };
    // The centroid in (u, v), and the moment of the nodal loads about it.
    let offset: Vec<f64> = (0..3)
        .map(|axis| reaction.centroid[axis] - plane_support::ORIGIN[axis])
        .collect();
    let dot = |axis: [f64; 3]| (0..3).map(|k| offset[k] * axis[k]).sum::<f64>();
    let centroid = [dot(plane_support::U_AXIS), dot(plane_support::V_AXIS)];
    let forces = solved
        .case
        .apply(&solved.mesh)
        .expect("the case applies")
        .forces;
    let applied: f64 = solved
        .mesh
        .node_coordinates()
        .iter()
        .enumerate()
        .map(|(node, at)| {
            (at[0] - centroid[0]) * forces[2 * node + 1] - (at[1] - centroid[1]) * forces[2 * node]
        })
        .sum();
    let normal_moment: f64 = (0..3)
        .map(|axis| reaction.moment[axis] * plane_support::NORMAL[axis])
        .sum();
    assert!(
        (normal_moment + applied).abs() < 1e-9 * applied.abs(),
        "the support's moment {normal_moment} does not balance the applied {applied}"
    );
}

/// A uniform pressure on a curved edge pushes with p·t times its chord
/// turned a quarter, whatever the curve between the ends: the resultant of
/// a constant pressure on any curve.
#[test]
fn a_pressure_on_the_curved_bore_sums_to_the_chord() {
    let grid = quarter_annulus(INNER, OUTER, 2, 4, 1.0);
    let mut model = Model::new(&grid, Idealisation::PlaneStrain, ElementOrder::Quadratic);
    model.edge_midpoints = curved(&grid);
    let case = PlaneLoadCase {
        groups: vec![
            group(&grid.sides.bottom),
            group(&grid.sides.left),
            group(&grid.sides.top),
        ],
        supports: vec![support(0, None, Some(0.0)), support(1, Some(0.0), None)],
        loads: vec![pressure(2, PRESSURE)],
    };
    let mesh = model.mesh();
    let applied = case.apply(&mesh).expect("the case applies");
    let mut total = [0.0; 2];
    for (dof, value) in applied.forces.iter().enumerate() {
        total[dof % 2] += value;
    }
    // The bore pushes outward on the quarter arc: p·t·a along u and v.
    let expected = PRESSURE * model.thickness * INNER;
    for component in total {
        assert!(
            relative(component, expected) < 1e-12,
            "total {total:?}, expected {expected} each"
        );
    }
}
