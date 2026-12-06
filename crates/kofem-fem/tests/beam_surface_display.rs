// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A beam region drawn as its own shape (KOF-552): each vertex of the CAD
//! shape gets the displacement and the stress tensor the beam carries there.
//!
//! The beam is bent at constant curvature κ about z: v(x) = κx²/2 and
//! θz = κx, with no shear strain. Euler–Bernoulli then gives the exact field
//! the element reproduces: Mz = E·Iz·κ, σx = −E·κ·y at a fibre y from the
//! centroid, and a point (x, y, z) of the section moves by
//! (−κ·x·y, κx²/2, 0).

#![allow(
    clippy::expect_used,
    clippy::cast_precision_loss,
    reason = "test assertions; small structured meshes"
)]

mod cross_section_support;

use cross_section_support::{rectangle, SETTINGS};
use kofem_fem::beam::{beam_surface, BeamSurfaceInput};

const YOUNG: f64 = 210_000.0;
const POISSON: f64 = 0.3;
const CURVATURE: f64 = 1e-5;
const LENGTH: f64 = 100.0;
const ELEMENTS: usize = 10;

/// The 20 (y) × 10 (z) section on the end face x = 0, its corner at the
/// origin: the centroid, and so the axis, at y = 10, z = 5.
fn section() -> (Vec<f64>, Vec<u32>) {
    let flat = rectangle([0.0, 0.0], 20.0, 10.0, 20, 10);
    let vertices = flat
        .points
        .as_chunks::<2>()
        .0
        .iter()
        .flat_map(|&[across, up]| [0.0, across, up])
        .collect();
    (vertices, flat.triangles)
}

fn axis_points() -> Vec<f64> {
    (0..=ELEMENTS)
        .flat_map(|node| [LENGTH * node as f64 / ELEMENTS as f64, 10.0, 5.0])
        .collect()
}

/// u, v, w, θx, θy, θz of the constant-curvature field at every axis node.
fn bending_dofs() -> Vec<f64> {
    (0..=ELEMENTS)
        .flat_map(|node| {
            let along = LENGTH * node as f64 / ELEMENTS as f64;
            [
                0.0,
                CURVATURE * along * along / 2.0,
                0.0,
                0.0,
                0.0,
                CURVATURE * along,
            ]
        })
        .collect()
}

fn close(actual: f64, expected: f64, absolute: f64) {
    assert!(
        (actual - expected).abs() <= absolute,
        "expected {expected}, got {actual}"
    );
}

#[test]
fn a_bent_beam_has_the_bending_stress_and_displacement_at_its_surface() {
    let (section_vertices, section_triangles) = section();
    let axis = axis_points();
    let dofs = bending_dofs();
    // On the top and bottom faces y = 20 and y = 0, and on the side z = 10,
    // at axis node stations, where the interpolated displacement is exact.
    let positions = [
        40.0, 20.0, 5.0, //
        40.0, 0.0, 5.0, //
        70.0, 15.0, 10.0, //
        100.0, 20.0, 0.0,
    ];
    let points = beam_surface(
        &BeamSurfaceInput {
            axis_points: &axis,
            section_vertices: &section_vertices,
            section_triangles: &section_triangles,
            young: YOUNG,
            poisson: POISSON,
            dofs: &dofs,
            positions: &positions,
            tolerance: 0.01,
        },
        SETTINGS,
    )
    .expect("a valid beam and surface");
    assert_eq!(points.len(), 4);
    for (point, position) in points.iter().zip(positions.as_chunks::<3>().0) {
        let [along, height, _] = *position;
        let fibre = height - 10.0;
        let sigma = -YOUNG * CURVATURE * fibre;
        let [sxx, syy, szz, txy, tyz, tzx] = point.stress;
        close(sxx, sigma, 1e-6 * YOUNG * CURVATURE * 10.0);
        for other in [syy, szz, tyz] {
            close(other, 0.0, 1e-9);
        }
        // No shear force: the section's shear stresses vanish.
        close(txy, 0.0, 1e-6);
        close(tzx, 0.0, 1e-6);
        let [ux, uy, uz] = point.displacement;
        close(ux, -CURVATURE * along * fibre, 1e-12);
        close(uy, CURVATURE * along * along / 2.0, 1e-12);
        close(uz, 0.0, 1e-12);
    }
}

#[test]
fn a_vertex_outside_the_beam_is_refused() {
    let (section_vertices, section_triangles) = section();
    let axis = axis_points();
    let dofs = bending_dofs();
    let positions = [50.0, 30.0, 5.0];
    let refused = beam_surface(
        &BeamSurfaceInput {
            axis_points: &axis,
            section_vertices: &section_vertices,
            section_triangles: &section_triangles,
            young: YOUNG,
            poisson: POISSON,
            dofs: &dofs,
            positions: &positions,
            tolerance: 0.01,
        },
        SETTINGS,
    );
    assert!(refused.is_err());
}

#[test]
fn dofs_that_are_not_six_per_axis_node_are_refused() {
    let (section_vertices, section_triangles) = section();
    let axis = axis_points();
    let dofs = vec![0.0; 6 * ELEMENTS];
    let refused = beam_surface(
        &BeamSurfaceInput {
            axis_points: &axis,
            section_vertices: &section_vertices,
            section_triangles: &section_triangles,
            young: YOUNG,
            poisson: POISSON,
            dofs: &dofs,
            positions: &[50.0, 20.0, 5.0],
            tolerance: 0.01,
        },
        SETTINGS,
    );
    assert!(refused.is_err());
}
