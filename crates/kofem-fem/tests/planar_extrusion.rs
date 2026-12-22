// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A planar surface extruded through a thickness to a closed solid (KOF-666):
//! what a 2D topology design exports as. A closed, outward-wound triangle
//! surface uses every edge exactly once in each direction, and by the
//! divergence theorem its signed volume, Σ a·(b×c)/6 over its triangles, is
//! the enclosed volume (positive when the normals point out).

#![allow(
    clippy::expect_used,
    clippy::float_cmp,
    reason = "test fixtures: a fixture that fails to build should abort the test, and the \
              extruded corners are the exact input coordinates offset by exact sums"
)]

use std::collections::HashMap;

use kofem_fem::{extrude_planar_surface, FemError};

type Point = [f64; 3];

fn triangles(soup: &[f64]) -> Vec<[Point; 3]> {
    soup.as_chunks::<9>()
        .0
        .iter()
        .map(|tri| {
            [
                [tri[0], tri[1], tri[2]],
                [tri[3], tri[4], tri[5]],
                [tri[6], tri[7], tri[8]],
            ]
        })
        .collect()
}

fn key(point: Point) -> [u64; 3] {
    point.map(f64::to_bits)
}

/// Directed edges not used exactly once, or whose reverse is not: none for a
/// closed and consistently wound surface.
fn open_edges(soup: &[f64]) -> usize {
    let mut uses: HashMap<([u64; 3], [u64; 3]), i32> = HashMap::new();
    for tri in triangles(soup) {
        for corner in 0..3 {
            let edge = (key(tri[corner]), key(tri[(corner + 1) % 3]));
            *uses.entry(edge).or_default() += 1;
        }
    }
    uses.iter()
        .filter(|((start, end), &count)| {
            count != 1 || uses.get(&(*end, *start)).copied() != Some(1)
        })
        .count()
}

fn signed_volume(soup: &[f64]) -> f64 {
    triangles(soup)
        .iter()
        .map(|[first, second, third]| {
            let normal = [
                second[1] * third[2] - second[2] * third[1],
                second[2] * third[0] - second[0] * third[2],
                second[0] * third[1] - second[1] * third[0],
            ];
            (first[0] * normal[0] + first[1] * normal[1] + first[2] * normal[2]) / 6.0
        })
        .sum()
}

fn z_extent(soup: &[f64]) -> (f64, f64) {
    soup.as_chunks::<3>()
        .0
        .iter()
        .fold((f64::INFINITY, f64::NEG_INFINITY), |(low, high), point| {
            (low.min(point[2]), high.max(point[2]))
        })
}

/// The unit square at `height`, as two triangles counter-clockwise about +z.
fn unit_square(height: f64) -> Vec<f64> {
    vec![
        0.0, 0.0, height, 1.0, 0.0, height, 1.0, 1.0, height, //
        0.0, 0.0, height, 1.0, 1.0, height, 0.0, 1.0, height,
    ]
}

#[test]
fn a_square_extrudes_to_a_closed_box_of_its_area_times_the_thickness() {
    let solid = extrude_planar_surface(&unit_square(5.0), [0.0, 0.0, 1.0], -5.0, 0.0)
        .expect("a square extrudes");
    // Two caps of two triangles, four walls of two.
    assert_eq!(solid.len() / 9, 12);
    assert_eq!(open_edges(&solid), 0);
    assert!((signed_volume(&solid) - 5.0).abs() < 1e-12);
    assert_eq!(z_extent(&solid), (0.0, 5.0));
}

#[test]
fn a_slab_centred_on_the_plane_runs_half_the_thickness_to_each_side() {
    let solid = extrude_planar_surface(&unit_square(5.0), [0.0, 0.0, 1.0], -2.0, 2.0)
        .expect("a square extrudes");
    assert_eq!(z_extent(&solid), (3.0, 7.0));
    assert!((signed_volume(&solid) - 4.0).abs() < 1e-12);
}

#[test]
fn triangles_wound_either_way_give_an_outward_solid() {
    let mut mixed = unit_square(0.0);
    // The second triangle clockwise about +z, as a mesh may list it.
    mixed.swap(12, 15);
    mixed.swap(13, 16);
    mixed.swap(14, 17);
    let solid =
        extrude_planar_surface(&mixed, [0.0, 0.0, 1.0], 0.0, 2.0).expect("a square extrudes");
    assert_eq!(open_edges(&solid), 0);
    assert!((signed_volume(&solid) - 2.0).abs() < 1e-12);
}

#[test]
fn a_frame_around_a_hole_gets_walls_inside_and_out() {
    // A 3 × 3 square of unit squares without the middle one.
    let mut frame = Vec::new();
    for column in 0..3 {
        for row in 0..3 {
            if column == 1 && row == 1 {
                continue;
            }
            let (left, bottom) = (f64::from(column), f64::from(row));
            let (right, top) = (left + 1.0, bottom + 1.0);
            frame.extend_from_slice(&[
                left, bottom, 0.0, right, bottom, 0.0, right, top, 0.0, //
                left, bottom, 0.0, right, top, 0.0, left, top, 0.0,
            ]);
        }
    }
    let solid =
        extrude_planar_surface(&frame, [0.0, 0.0, 1.0], 0.0, 0.5).expect("the frame extrudes");
    assert_eq!(open_edges(&solid), 0);
    assert!((signed_volume(&solid) - 8.0 * 0.5).abs() < 1e-12);
    // 16 cap triangles each side; 12 outer and 4 inner boundary edges.
    assert_eq!(solid.len() / 9, 16 * 2 + 16 * 2);
}

#[test]
fn a_tilted_plane_extrudes_along_its_own_normal() {
    // The unit square in the plane x = 2, extruded along +x.
    let square: Vec<f64> = unit_square(0.0)
        .as_chunks::<3>()
        .0
        .iter()
        .flat_map(|point| [2.0, point[0], point[1]])
        .collect();
    let solid =
        extrude_planar_surface(&square, [1.0, 0.0, 0.0], 0.0, 3.0).expect("the square extrudes");
    assert_eq!(open_edges(&solid), 0);
    assert!((signed_volume(&solid) - 3.0).abs() < 1e-12);
}

#[test]
fn a_degenerate_triangle_of_a_clipped_polygon_is_left_out() {
    let mut surface = unit_square(0.0);
    // A sliver with two equal corners, as clipping at a node exactly on the
    // cutoff gives.
    surface.extend_from_slice(&[1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 1.0, 0.0]);
    let solid =
        extrude_planar_surface(&surface, [0.0, 0.0, 1.0], 0.0, 1.0).expect("the square extrudes");
    assert_eq!(open_edges(&solid), 0);
    assert_eq!(solid.len() / 9, 12);
}

#[test]
fn input_that_is_no_planar_surface_is_refused() {
    let normal = [0.0, 0.0, 1.0];
    assert!(matches!(
        extrude_planar_surface(&[0.0; 8], normal, 0.0, 1.0),
        Err(FemError::ExtrusionInput { .. })
    ));
    assert!(matches!(
        extrude_planar_surface(&unit_square(0.0), [0.0, 0.0, 0.0], 0.0, 1.0),
        Err(FemError::ExtrusionInput { .. })
    ));
    assert!(matches!(
        extrude_planar_surface(&unit_square(0.0), normal, 1.0, 1.0),
        Err(FemError::ExtrusionInput { .. })
    ));
    assert!(matches!(
        extrude_planar_surface(&unit_square(0.0), normal, 0.0, f64::NAN),
        Err(FemError::ExtrusionInput { .. })
    ));
    // A triangle standing across the plane.
    assert!(matches!(
        extrude_planar_surface(
            &[0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0],
            normal,
            0.0,
            1.0
        ),
        Err(FemError::ExtrusionInput { .. })
    ));
    // Nothing to extrude.
    assert!(matches!(
        extrude_planar_surface(&[], normal, 0.0, 1.0),
        Err(FemError::ExtrusionInput { .. })
    ));
}
