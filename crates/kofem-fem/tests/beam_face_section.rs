// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A beam region in the app (KOF-552): its section comes from the 2D mesh of
//! its CAD end face, a triangle mesh in space, and its axis between the end
//! faces' centroids is split into elements no longer than the region's
//! element size.

#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    clippy::cast_precision_loss,
    reason = "test assertions; small structured meshes"
)]

mod cross_section_support;

use cross_section_support::{rectangle, SETTINGS};
use kofem_fem::beam::{beam_axis_points, beam_face_section};
use kofem_fem::FemError;

const POISSON: f64 = 0.3;

fn close(actual: f64, expected: f64, relative: f64) {
    assert!(
        (actual - expected).abs() <= relative * expected.abs().max(1e-12),
        "expected {expected}, got {actual}"
    );
}

/// A 2D section (y, z) placed in space: y along `along_y`, z along
/// `along_z`, shifted by `origin`.
fn placed(points: &[f64], origin: [f64; 3], along_y: [f64; 3], along_z: [f64; 3]) -> Vec<f64> {
    points
        .as_chunks::<2>()
        .0
        .iter()
        .flat_map(|&[along, across]| {
            (0..3).map(move |k| origin[k] + along * along_y[k] + across * along_z[k])
        })
        .collect()
}

#[test]
fn a_rectangle_in_the_plane_x_equals_100_gives_its_bending_and_torsion_stiffness() {
    // 20 wide in y, 10 high in z, the end face x = 100 of a beam along +x.
    let section = rectangle([0.0, 0.0], 20.0, 10.0, 40, 20);
    let vertices = placed(
        &section.points,
        [100.0, 3.0, 4.0],
        [0.0, 1.0, 0.0],
        [0.0, 0.0, 1.0],
    );
    let face = beam_face_section(
        &vertices,
        &section.triangles,
        [1.0, 0.0, 0.0],
        POISSON,
        SETTINGS,
    )
    .expect("a planar section across the axis");
    let properties = face.properties();
    close(properties.area, 200.0, 1e-12);
    // The section's y axis is the world axis least along the beam, y here.
    assert_eq!(face.section_y(), [0.0, 1.0, 0.0]);
    let moments = properties.second_moments;
    // Iy = ∫z² dA = b h³ / 12 with b = 20, h = 10; Iz = h b³ / 12.
    close(moments.iy, 20.0 * 1000.0 / 12.0, 1e-9);
    close(moments.iz, 10.0 * 8000.0 / 12.0, 1e-9);
    assert!(moments.iyz.abs() < 1e-6);
    // Saint-Venant torsion of a 2:1 rectangle: J = β b h³, β = 0.229
    // (Timoshenko & Goodier, Theory of Elasticity, §109, table of k₁; a closed book).
    close(properties.torsion_constant, 0.229 * 20.0 * 1000.0, 0.01);
    close_point(face.centroid(), [100.0, 13.0, 9.0]);
}

#[test]
fn the_section_of_a_beam_along_y_has_its_y_axis_along_x_and_a_right_handed_frame() {
    // 10 along x, 4 along z, in the plane y = 0; the beam runs along +y.
    let section = rectangle([0.0, 0.0], 10.0, 4.0, 20, 8);
    let vertices = placed(
        &section.points,
        [0.0, 0.0, 0.0],
        [1.0, 0.0, 0.0],
        [0.0, 0.0, 1.0],
    );
    let face = beam_face_section(
        &vertices,
        &section.triangles,
        [0.0, 1.0, 0.0],
        POISSON,
        SETTINGS,
    )
    .expect("a planar section across the axis");
    assert_eq!(face.section_y(), [1.0, 0.0, 0.0]);
    // z = x × y = ŷ × x̂ = −ẑ: the section's z runs against world z.
    let moments = face.properties().second_moments;
    close(moments.iy, 10.0 * 64.0 / 12.0, 1e-9);
    close(moments.iz, 4.0 * 1000.0 / 12.0, 1e-9);
    close_point(face.centroid(), [5.0, 0.0, 2.0]);
}

#[test]
fn a_face_that_does_not_lie_across_the_axis_is_refused() {
    let section = rectangle([0.0, 0.0], 10.0, 10.0, 4, 4);
    // The face lies in the plane z = 0, but the axis runs along x.
    let vertices = placed(
        &section.points,
        [0.0, 0.0, 0.0],
        [1.0, 0.0, 0.0],
        [0.0, 1.0, 0.0],
    );
    let error = beam_face_section(
        &vertices,
        &section.triangles,
        [1.0, 0.0, 0.0],
        POISSON,
        SETTINGS,
    )
    .expect_err("the face lies along the axis");
    assert!(matches!(error, FemError::CrossSection { .. }), "{error}");
}

#[test]
fn an_axis_that_is_not_a_unit_vector_is_refused() {
    let section = rectangle([0.0, 0.0], 10.0, 10.0, 4, 4);
    let vertices = placed(
        &section.points,
        [0.0, 0.0, 0.0],
        [0.0, 1.0, 0.0],
        [0.0, 0.0, 1.0],
    );
    assert!(beam_face_section(
        &vertices,
        &section.triangles,
        [2.0, 0.0, 0.0],
        POISSON,
        SETTINGS
    )
    .is_err());
}

fn close_point(actual: [f64; 3], expected: [f64; 3]) {
    for k in 0..3 {
        assert!(
            (actual[k] - expected[k]).abs() < 1e-9,
            "expected {expected:?}, got {actual:?}"
        );
    }
}

#[test]
fn an_85_mm_axis_at_5_mm_is_17_equal_elements() {
    let points = beam_axis_points([0.0, 5.0, 5.0], [85.0, 5.0, 5.0], 5.0).expect("a valid axis");
    assert_eq!(points.len(), 18);
    close_point(points[0], [0.0, 5.0, 5.0]);
    close_point(points[17], [85.0, 5.0, 5.0]);
    for pair in points.windows(2) {
        close(pair[1][0] - pair[0][0], 5.0, 1e-12);
    }
}

#[test]
fn an_axis_not_a_whole_number_of_sizes_long_takes_the_next_count_up() {
    let points = beam_axis_points([0.0, 0.0, 0.0], [0.0, 0.0, 11.0], 5.0).expect("a valid axis");
    // 11 / 5 = 2.2 → three elements of 11/3 mm, none longer than 5 mm.
    assert_eq!(points.len(), 4);
    close(points[1][2], 11.0 / 3.0, 1e-12);
}

#[test]
fn an_axis_shorter_than_the_size_is_one_element() {
    let points = beam_axis_points([0.0, 0.0, 0.0], [3.0, 0.0, 0.0], 5.0).expect("a valid axis");
    assert_eq!(points.len(), 2);
}

#[test]
fn an_axis_of_no_length_or_a_size_that_is_not_positive_is_refused() {
    assert!(beam_axis_points([1.0, 1.0, 1.0], [1.0, 1.0, 1.0], 5.0).is_err());
    assert!(beam_axis_points([0.0, 0.0, 0.0], [10.0, 0.0, 0.0], 0.0).is_err());
    assert!(beam_axis_points([0.0, 0.0, 0.0], [10.0, 0.0, 0.0], f64::NAN).is_err());
}
