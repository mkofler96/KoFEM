// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The vector arithmetic of the size field.

pub(super) use crate::mesh::{cross, dot, sub};

pub(super) type Vector = [f64; 3];

pub(super) fn norm(vector: Vector) -> f64 {
    dot(vector, vector).sqrt()
}

pub(super) fn scale(vector: Vector, factor: f64) -> Vector {
    vector.map(|component| component * factor)
}

pub(super) fn add(lhs: Vector, rhs: Vector) -> Vector {
    [lhs[0] + rhs[0], lhs[1] + rhs[1], lhs[2] + rhs[2]]
}

pub(super) fn centroid(corners: &[Vector; 3]) -> Vector {
    scale(add(add(corners[0], corners[1]), corners[2]), 1.0 / 3.0)
}

pub(super) fn area(corners: &[Vector; 3]) -> f64 {
    0.5 * norm(cross(
        sub(corners[1], corners[0]),
        sub(corners[2], corners[0]),
    ))
}

/// The angle between two vectors, 0 if either is zero.
pub(super) fn angle(lhs: Vector, rhs: Vector) -> f64 {
    let lengths = norm(lhs) * norm(rhs);
    if lengths == 0.0 {
        return 0.0;
    }
    (dot(lhs, rhs) / lengths).clamp(-1.0, 1.0).acos()
}

/// How far `point` lies from the line through `origin` along the unit vector
/// `along`.
pub(super) fn distance_from_line(point: Vector, origin: Vector, along: Vector) -> f64 {
    let offset = sub(point, origin);
    norm(sub(offset, scale(along, dot(offset, along))))
}

/// The two halves of a triangle across the midpoint of its longest side, and
/// that side's length.
pub(super) fn halves(corners: &[Vector; 3]) -> ([Vector; 3], [Vector; 3], f64) {
    let side = |start: usize| norm(sub(corners[(start + 1) % 3], corners[start]));
    let (longest, length) =
        (0..3)
            .map(|start| (start, side(start)))
            .fold(
                (0, side(0)),
                |best, next| if next.1 > best.1 { next } else { best },
            );
    let [first, second, opposite] = [0, 1, 2].map(|offset| corners[(longest + offset) % 3]);
    let middle = scale(add(first, second), 0.5);
    (
        [first, middle, opposite],
        [middle, second, opposite],
        length,
    )
}

/// The low and high corner of the box around `points`.
pub(super) fn bounds(points: impl IntoIterator<Item = Vector>) -> (Vector, Vector) {
    points.into_iter().fold(
        ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]),
        |(low, high), point| {
            (
                std::array::from_fn(|axis| low[axis].min(point[axis])),
                std::array::from_fn(|axis| high[axis].max(point[axis])),
            )
        },
    )
}
