// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The curvature of the CAD faces, from their tessellation.

use std::collections::BTreeMap;

use super::vector::{angle, cross, distance_from_line, norm, scale, sub, Vector};
use super::Triangle;

fn normal(triangle: &Triangle) -> Vector {
    let [first, second, third] = triangle.corners;
    cross(sub(second, first), sub(third, first))
}

/// How far the corner of `triangle` off the line through `origin` along
/// `along` lies from it: the triangle's width across that side.
fn width(triangle: &Triangle, origin: Vector, along: Vector) -> f64 {
    triangle
        .corners
        .iter()
        .map(|&corner| distance_from_line(corner, origin, along))
        .fold(0.0, f64::max)
}

/// The curvature between two triangles of a face on either side of the
/// side `first`–`second` (point indices): the turn of the normal over the
/// mean width of the two across that side. On a polygon around a circle of
/// radius R that is the turn over the chord, 1/R.
fn curvature_across(one: &Triangle, other: &Triangle, [first, second]: [u32; 2]) -> Option<f64> {
    let turn = angle(normal(one), normal(other));
    if turn == 0.0 {
        return None;
    }
    let corner = |point: u32| {
        one.points
            .iter()
            .position(|&own| own == point)
            .map(|at| one.corners[at])
    };
    let (start, end) = (corner(first)?, corner(second)?);
    let length = norm(sub(end, start));
    if length == 0.0 {
        return None;
    }
    let along = scale(sub(end, start), 1.0 / length);
    let across = f64::midpoint(width(one, start, along), width(other, start, along));
    (across > 0.0).then_some(turn / across)
}

/// The curvature of each triangle: the largest to a neighbour of the same
/// face.
pub(super) fn face_curvatures(triangles: &[Triangle]) -> Vec<f64> {
    let mut sides: BTreeMap<(u32, u32, u32), Vec<usize>> = BTreeMap::new();
    for (index, triangle) in triangles.iter().enumerate() {
        for corner in 0..3 {
            let first = triangle.points[corner];
            let second = triangle.points[(corner + 1) % 3];
            sides
                .entry((triangle.face, first.min(second), first.max(second)))
                .or_default()
                .push(index);
        }
    }
    let mut curvature = vec![0.0f64; triangles.len()];
    for (&(_, first, second), neighbours) in &sides {
        let &[one, other] = neighbours.as_slice() else {
            continue;
        };
        if let Some(kappa) = curvature_across(&triangles[one], &triangles[other], [first, second]) {
            curvature[one] = curvature[one].max(kappa);
            curvature[other] = curvature[other].max(kappa);
        }
    }
    curvature
}
