// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The 2D path against closed-form elasticity (KOF-520). This path has no C++
//! reference, so these cases are its record:
//!
//! * Kirsch: an infinite plate with a circular hole of radius a under remote
//!   tension S, plane stress. The model is the quarter annulus a ≤ r ≤ 10a
//!   with the exact Kirsch traction on the outer arc, so the only error is
//!   the discretisation's. σθθ reaches 3S at the hole on the axis
//!   perpendicular to the load and −S on the load axis.
//! * Lamé: a thick cylinder a ≤ r ≤ b under internal pressure p, plane
//!   strain. σθθ(a) = p(b² + a²)/(b² − a²), σzz = 2νpa²/(b² − a²).
//!
//! Stresses at a boundary node are the mean of the corner stresses of the
//! triangles that meet there, as the app shows a nodal field.

#![allow(
    clippy::expect_used,
    reason = "a fixture or a recovery that fails should abort the test"
)]

mod plane_support;

use kofem_fem::plane::{plane_corner_stresses, Idealisation, PlaneLoadCase, PlaneStress};
use kofem_fem::ElementOrder;
use plane_support::{
    force, group, pressure, quarter_annulus, relative, support, Grid, Model, Solved,
};

const YOUNG: f64 = 210_000.0;
const POISSON: f64 = 0.3;
const THICKNESS: f64 = 5.0;

/// The mean corner stress at vertex `vertex` over the triangles using it.
fn nodal_stress(solved: &Solved, grid: &Grid, vertex: u32) -> PlaneStress {
    let corners =
        plane_corner_stresses(&solved.mesh, &solved.solution.displacements).expect("stresses");
    let mut sum = [0.0; 5];
    let mut count = 0.0;
    for (triangle, nodes) in grid.triangles.chunks(3).enumerate() {
        for (corner, &node) in nodes.iter().enumerate() {
            if node == vertex {
                let state = &corners[3 * triangle + corner];
                for (total, value) in sum
                    .iter_mut()
                    .zip([state.sxx, state.syy, state.txy, state.szz, state.ezz])
                {
                    *total += value;
                }
                count += 1.0;
            }
        }
    }
    assert!(count > 0.0, "vertex {vertex} is in no triangle");
    PlaneStress {
        sxx: sum[0] / count,
        syy: sum[1] / count,
        txy: sum[2] / count,
        szz: sum[3] / count,
        ezz: sum[4] / count,
    }
}

/// The vertex at (u, v), on the structured grid.
fn vertex_at(grid: &Grid, point: [f64; 2]) -> u32 {
    let index = grid
        .points
        .iter()
        .position(|candidate| {
            (candidate[0] - point[0]).abs() < 1e-9 && (candidate[1] - point[1]).abs() < 1e-9
        })
        .expect("a vertex lies there");
    u32::try_from(index).expect("small mesh")
}

mod kirsch {
    use super::{
        force, group, nodal_stress, quarter_annulus, support, vertex_at, ElementOrder,
        Idealisation, Model, PlaneLoadCase, POISSON, THICKNESS, YOUNG,
    };

    pub const HOLE: f64 = 10.0;
    pub const OUTER: f64 = 100.0;
    pub const TENSION: f64 = 100.0;

    /// Kirsch's stresses (σrr, σθθ, τrθ) at (r, θ), tension S along u.
    pub fn polar_stress(radius: f64, angle: f64) -> [f64; 3] {
        let ratio = (HOLE / radius).powi(2);
        let half = TENSION / 2.0;
        let (sin, cos) = (2.0 * angle).sin_cos();
        [
            half * (1.0 - ratio) + half * (1.0 - 4.0 * ratio + 3.0 * ratio * ratio) * cos,
            half * (1.0 + ratio) - half * (1.0 + 3.0 * ratio * ratio) * cos,
            -half * (1.0 + 2.0 * ratio - 3.0 * ratio * ratio) * sin,
        ]
    }

    /// Kirsch's displacements (ur, uθ) at (r, θ), plane stress.
    pub fn polar_displacement(radius: f64, angle: f64) -> [f64; 2] {
        let mu = YOUNG / (2.0 * (1.0 + POISSON));
        let kappa = (3.0 - POISSON) / (1.0 + POISSON);
        let scale = TENSION / (4.0 * mu);
        let (a2, a4) = (HOLE * HOLE, HOLE.powi(4));
        let (sin, cos) = (2.0 * angle).sin_cos();
        [
            scale
                * (radius * ((kappa - 1.0) / 2.0 + cos)
                    + a2 / radius * (1.0 + (1.0 + kappa) * cos)
                    - a4 / radius.powi(3) * cos),
            scale * ((1.0 - kappa) * a2 / radius - radius - a4 / radius.powi(3)) * sin,
        ]
    }

    /// The exact traction σ·n on the outer arc at angle θ, in (u, v).
    fn outer_traction(angle: f64) -> [f64; 2] {
        let [srr, _, srt] = polar_stress(OUTER, angle);
        let (sin, cos) = angle.sin_cos();
        [srr * cos - srt * sin, srr * sin + srt * cos]
    }

    pub struct Result {
        /// σθθ at (0, a), against 3S.
        pub peak: f64,
        /// σθθ at (a, 0), against −S.
        pub trough: f64,
        /// Largest nodal displacement error over the largest displacement.
        pub displacement_error: f64,
    }

    pub fn solve(order: ElementOrder, radial: usize, around: usize) -> Result {
        let grid = quarter_annulus(HOLE, OUTER, radial, around, 12.0);
        let model = Model::new(&grid, Idealisation::PlaneStress, order);
        let mut groups = vec![group(&grid.sides.bottom), group(&grid.sides.left)];
        let mut loads = Vec::new();
        // One group per outer edge, carrying the exact traction integrated
        // over the edge (5-point Gauss in θ) times the thickness.
        let nodes: [(f64, f64); 5] = [
            (0.0, 0.568_888_888_888_888_9),
            (-0.538_469_310_105_683, 0.478_628_670_499_366_5),
            (0.538_469_310_105_683, 0.478_628_670_499_366_5),
            (-0.906_179_845_938_664, 0.236_926_885_056_189_1),
            (0.906_179_845_938_664, 0.236_926_885_056_189_1),
        ];
        for edge in &grid.sides.right {
            let angle_of = |vertex: u32| {
                let [along_u, along_v] = grid.points[vertex as usize];
                along_v.atan2(along_u)
            };
            let (first, second) = (angle_of(edge[0]), angle_of(edge[1]));
            let half = (second - first) / 2.0;
            let mut total = [0.0; 2];
            for (abscissa, weight) in nodes {
                let traction = outer_traction(first + half * (1.0 + abscissa));
                for (sum, value) in total.iter_mut().zip(traction) {
                    *sum += weight * value * OUTER * half.abs() * THICKNESS;
                }
            }
            groups.push(group(&[*edge]));
            loads.push(force(groups.len() - 1, total));
        }
        let solved = model.solve(PlaneLoadCase {
            groups,
            supports: vec![support(0, None, Some(0.0)), support(1, Some(0.0), None)],
            loads,
        });
        let peak = nodal_stress(&solved, &grid, vertex_at(&grid, [0.0, HOLE]));
        let trough = nodal_stress(&solved, &grid, vertex_at(&grid, [HOLE, 0.0]));
        let mut worst: f64 = 0.0;
        let mut largest: f64 = 0.0;
        for (node, point) in solved.mesh.node_coordinates().iter().enumerate() {
            let radius = point[0].hypot(point[1]);
            let angle = point[1].atan2(point[0]);
            let [ur, ut] = polar_displacement(radius, angle);
            let (sin, cos) = angle.sin_cos();
            let exact = [ur * cos - ut * sin, ur * sin + ut * cos];
            let measured = [
                solved.solution.displacements[2 * node],
                solved.solution.displacements[2 * node + 1],
            ];
            largest = largest.max(exact[0].hypot(exact[1]));
            worst = worst.max((measured[0] - exact[0]).hypot(measured[1] - exact[1]));
        }
        Result {
            // σθθ = σuu at θ = 90°, σvv at θ = 0.
            peak: peak.sxx,
            trough: trough.syy,
            displacement_error: worst / largest,
        }
    }
}

/// Tolerances on the refined meshes. Quadratic: σθθ within 2 % at both
/// points, displacements within 0.5 % of the largest. Linear: σθθ within 3 %
/// at the peak and 6 % at the trough, displacements within 1 %. A linear
/// triangle's stress is constant, so its corner value is the value at its
/// centre, a third of an element inside the hole; at (a, 0) σθθ rises by 5S/a
/// per mm, so that offset costs a few per cent and halves with the element.
#[test]
fn kirsch_plate_with_a_hole_plane_stress() {
    for (order, radial, around, peak_tolerance, trough_tolerance, displacement_tolerance) in [
        (ElementOrder::Quadratic, 24, 32, 0.02, 0.02, 0.005),
        (ElementOrder::Linear, 96, 128, 0.03, 0.06, 0.01),
    ] {
        let result = kirsch::solve(order, radial, around);
        let peak = relative(result.peak, 3.0 * kirsch::TENSION);
        let trough = relative(result.trough, -kirsch::TENSION);
        println!(
            "Kirsch {order:?} {radial}×{around}: σθθ(0, a) = {:.3} (3S = {:.1}, error {:.3} %), \
             σθθ(a, 0) = {:.3} (−S = {:.1}, error {:.3} %), displacement error {:.4} %",
            result.peak,
            3.0 * kirsch::TENSION,
            100.0 * peak,
            result.trough,
            -kirsch::TENSION,
            100.0 * trough,
            100.0 * result.displacement_error
        );
        assert!(peak < peak_tolerance, "{order:?}: σθθ(0, a) off by {peak}");
        assert!(
            trough < trough_tolerance,
            "{order:?}: σθθ(a, 0) off by {trough}"
        );
        assert!(
            result.displacement_error < displacement_tolerance,
            "{order:?}: displacements off by {}",
            result.displacement_error
        );
    }
}

/// Refining the mesh brings σθθ closer to Kirsch's: the error is the
/// discretisation's, not a modelling one. Halving the element size cuts the
/// linear triangles' error at the trough by about two (first order); four
/// times finer cuts the quadratic peak error by more than four.
#[test]
fn kirsch_stress_converges() {
    let coarse = kirsch::solve(ElementOrder::Quadratic, 6, 8);
    let fine = kirsch::solve(ElementOrder::Quadratic, 24, 32);
    let coarse_error = relative(coarse.peak, 3.0 * kirsch::TENSION);
    let fine_error = relative(fine.peak, 3.0 * kirsch::TENSION);
    assert!(
        fine_error < coarse_error / 4.0,
        "quadratic: {coarse_error} on the coarse mesh, {fine_error} on the fine"
    );
    let coarse = kirsch::solve(ElementOrder::Linear, 48, 64);
    let fine = kirsch::solve(ElementOrder::Linear, 96, 128);
    let coarse_error = relative(coarse.trough, -kirsch::TENSION);
    let fine_error = relative(fine.trough, -kirsch::TENSION);
    assert!(
        fine_error < coarse_error / 1.8,
        "linear: {coarse_error} on the coarse mesh, {fine_error} on the fine"
    );
}

mod lame {
    pub const INNER: f64 = 50.0;
    pub const OUTER: f64 = 100.0;
    pub const PRESSURE: f64 = 10.0;

    /// A = pa²/(b² − a²), B = pa²b²/(b² − a²): σrr = A − B/r², σθθ = A + B/r².
    pub fn constants() -> (f64, f64) {
        let denominator = OUTER * OUTER - INNER * INNER;
        (
            PRESSURE * INNER * INNER / denominator,
            PRESSURE * INNER * INNER * OUTER * OUTER / denominator,
        )
    }
}

/// Tolerances on the refined meshes: σθθ and σrr at the bore within 1 %
/// (quadratic) and 3 % (linear) of p(b² + a²)/(b² − a²) and −p, σzz within
/// the same, and the radial displacement of the bore within 0.2 % and 0.5 %.
/// The thickness (depth) does not change any of them under a pressure.
#[test]
fn lame_thick_cylinder_plane_strain() {
    let (a_const, b_const) = lame::constants();
    let hoop = a_const + b_const / (lame::INNER * lame::INNER);
    let axial = 2.0 * POISSON * a_const;
    let radial_displacement = (1.0 + POISSON) / YOUNG
        * ((1.0 - 2.0 * POISSON) * a_const * lame::INNER + b_const / lame::INNER);
    for (order, radial, around, stress_tolerance, displacement_tolerance) in [
        (ElementOrder::Quadratic, 16, 32, 0.01, 0.002),
        (ElementOrder::Linear, 32, 64, 0.03, 0.005),
    ] {
        for thickness in [THICKNESS, 1.0] {
            let grid = quarter_annulus(lame::INNER, lame::OUTER, radial, around, 3.0);
            let mut model = Model::new(&grid, Idealisation::PlaneStrain, order);
            model.thickness = thickness;
            let solved = model.solve(PlaneLoadCase {
                groups: vec![
                    group(&grid.sides.bottom),
                    group(&grid.sides.left),
                    group(&grid.sides.top),
                ],
                supports: vec![support(0, None, Some(0.0)), support(1, Some(0.0), None)],
                loads: vec![pressure(2, lame::PRESSURE)],
            });
            // At (a, 0): σθθ = σvv, σrr = σuu, ur = ux.
            let bore = vertex_at(&grid, [lame::INNER, 0.0]);
            let state = nodal_stress(&solved, &grid, bore);
            let ur = solved.solution.displacements[2 * bore as usize];
            println!(
                "Lamé {order:?} {radial}×{around}, t = {thickness}: σθθ(a) = {:.4} (exact {:.4}), \
                 σrr(a) = {:.4} (exact {:.1}), σzz(a) = {:.4} (exact {:.4}), ur(a) = {:.6e} \
                 (exact {:.6e})",
                state.syy,
                hoop,
                state.sxx,
                -lame::PRESSURE,
                state.szz,
                axial,
                ur,
                radial_displacement
            );
            assert!(
                relative(state.syy, hoop) < stress_tolerance,
                "σθθ {}",
                state.syy
            );
            assert!(
                relative(state.sxx, -lame::PRESSURE) < stress_tolerance,
                "σrr {}",
                state.sxx
            );
            assert!(
                relative(state.szz, axial) < stress_tolerance,
                "σzz {}",
                state.szz
            );
            assert!(state.ezz.abs() < 1e-15, "plane strain: εzz = {}", state.ezz);
            assert!(
                relative(ur, radial_displacement) < displacement_tolerance,
                "ur {ur}"
            );
        }
    }
}
