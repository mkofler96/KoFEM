// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A beam region drawn as its own shape (KOF-552): its section swept along
//! the axis, each vertex with the displacement and the stress tensor the
//! beam carries there.
//!
//! The beam is bent at constant curvature κ about z: v(x) = κx²/2 and
//! θz = κx, with no shear strain. Euler–Bernoulli then gives the exact field
//! the element reproduces: Mz = E·Iz·κ, σx = −E·κ·y at a fibre y from the
//! centroid, and a point (x, y, z) of the section moves by
//! (−κ·x·y, κx²/2, 0).

#![allow(
    clippy::expect_used,
    clippy::cast_precision_loss,
    clippy::cast_possible_truncation,
    reason = "test assertions; small structured meshes, coordinates rounded to keys"
)]

mod cross_section_support;

use cross_section_support::{rectangle, SETTINGS};
use kofem_fem::beam::{beam_shape, BeamShape, SolvedBeam};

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

fn dot(left: [f64; 3], right: [f64; 3]) -> f64 {
    left[0] * right[0] + left[1] * right[1] + left[2] * right[2]
}

fn cross(left: [f64; 3], right: [f64; 3]) -> [f64; 3] {
    [
        left[1] * right[2] - left[2] * right[1],
        left[2] * right[0] - left[0] * right[2],
        left[0] * right[1] - left[1] * right[0],
    ]
}

fn close(actual: f64, expected: f64, absolute: f64) {
    assert!(
        (actual - expected).abs() <= absolute,
        "expected {expected}, got {actual}"
    );
}

fn solved<'a>(
    axis: &'a [f64],
    section: &'a (Vec<f64>, Vec<u32>),
    dofs: &'a [f64],
) -> SolvedBeam<'a> {
    SolvedBeam {
        axis_points: axis,
        section_vertices: &section.0,
        section_triangles: &section.1,
        young: YOUNG,
        poisson: POISSON,
        dofs,
    }
}

fn bent_shape() -> BeamShape {
    let section = section();
    let axis = axis_points();
    let dofs = bending_dofs();
    beam_shape(&solved(&axis, &section, &dofs), SETTINGS).expect("a valid beam")
}

#[test]
fn a_bent_beam_has_the_bending_stress_and_displacement_at_its_surface() {
    let shape = bent_shape();
    let positions = shape.positions.as_chunks::<3>().0;
    assert_eq!(positions.len(), shape.points.len());
    for (point, &[along, height, _]) in shape.points.iter().zip(positions) {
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
fn the_side_faces_are_sampled_across_the_section_down_to_the_neutral_axis() {
    let shape = bent_shape();
    let positions = shape.positions.as_chunks::<3>().0;
    let heights: Vec<f64> = positions
        .iter()
        .filter(|&&[along, _, across]| (across - 10.0).abs() < 1e-9 && (along - 50.0).abs() < 1e-9)
        .map(|&[_, height, _]| height)
        .collect();
    // The section mesh's 1 mm spacing, every height from the bottom to the top.
    for expected in 0..=20 {
        assert!(
            heights
                .iter()
                .any(|&height| (height - f64::from(expected)).abs() < 1e-9),
            "no vertex at height {expected} on the side face"
        );
    }
}

#[test]
fn the_shape_is_closed_and_faces_outward() {
    let shape = bent_shape();
    let positions = shape.positions.as_chunks::<3>().0;
    let key = |vertex: u32| positions[vertex as usize].map(|value| (value * 1e6).round() as i64);
    let mut open = std::collections::HashMap::<([i64; 3], [i64; 3]), i64>::new();
    let mut volume = 0.0;
    for &triangle in shape.triangles.as_chunks::<3>().0 {
        for side in 0..3 {
            let [from, to] = [triangle[side], triangle[(side + 1) % 3]];
            *open.entry((key(from), key(to))).or_default() += 1;
            *open.entry((key(to), key(from))).or_default() -= 1;
        }
        // The divergence theorem: each triangle adds its tetrahedron to the origin.
        let [first, second, third] = triangle.map(|vertex| positions[vertex as usize]);
        volume += dot(first, cross(second, third)) / 6.0;
    }
    assert!(
        open.values().all(|&count| count == 0),
        "the shape has an open edge"
    );
    close(volume, 20.0 * 10.0 * LENGTH, 1e-6);
}

#[test]
fn dofs_that_are_not_six_per_axis_node_are_refused() {
    let section = section();
    let axis = axis_points();
    let dofs = vec![0.0; 6 * ELEMENTS];
    assert!(beam_shape(&solved(&axis, &section, &dofs), SETTINGS).is_err());
}
