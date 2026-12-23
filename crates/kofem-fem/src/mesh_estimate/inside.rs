// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Which body a point lies in, by the parity of the body's surface crossings
//! above it along a ray in +z (the Jordan curve theorem; e.g. O'Rourke,
//! "Computational Geometry in C", 2nd ed., section 7.5). The triangles are
//! binned by their xy extent, so a ray meets only the triangles of its bin,
//! and the points on one vertical line share a ray.
//!
//! A ray through a side shared by two triangles must cross exactly one of
//! them, or the parity flips twice. The top-left fill rule of rasterisers
//! (Direct3D 10's rasterization rules,
//! <https://learn.microsoft.com/en-us/windows/win32/direct3d11/d3d10-graphics-programming-guide-rasterizer-stage-rules>)
//! gives each projected side to one triangle only.

use std::cmp::Ordering;

use super::vector::{bounds, Vector};
use super::Triangle;

type Plane = [f64; 2];

/// A ray-parity locator over the surface triangles of the meshed bodies.
pub(super) struct Locator<'a> {
    triangles: &'a [Triangle],
    origin: Plane,
    cell: f64,
    columns: usize,
    rows: usize,
    // Triangle indices per bin, row by row.
    bins: Vec<Vec<usize>>,
}

/// Twice the signed area of the triangle `first`, `second`, `third`:
/// positive when `third` lies left of `first` → `second`.
fn orient(first: Plane, second: Plane, third: Plane) -> f64 {
    (second[0] - first[0]) * (third[1] - first[1]) - (second[1] - first[1]) * (third[0] - first[0])
}

/// Whether the counter-clockwise side `from` → `to` owns the points on it: a
/// top side (horizontal, running in −x) or a left side (running in −y).
fn top_left(from: Plane, to: Plane) -> bool {
    match to[1].partial_cmp(&from[1]) {
        Some(Ordering::Less) => true,
        Some(Ordering::Equal) => to[0] < from[0],
        _ => false,
    }
}

fn plane(point: Vector) -> Plane {
    [point[0], point[1]]
}

/// The height over `at` of the triangle `corners`, or `None` where its
/// projection does not cover `at`.
fn height_over(corners: &[Vector; 3], at: Plane) -> Option<f64> {
    let [first, second, third] = corners.map(plane);
    let doubled = orient(first, second, third);
    if doubled == 0.0 {
        return None;
    }
    // Counter-clockwise, as the fill rule expects.
    let (second, third) = if doubled > 0.0 {
        (second, third)
    } else {
        (third, second)
    };
    let covers = |from: Plane, to: Plane| {
        let side = orient(from, to, at);
        side > 0.0 || (side == 0.0 && top_left(from, to))
    };
    if !(covers(first, second) && covers(second, third) && covers(third, first)) {
        return None;
    }
    // The plane's height, from barycentric weights.
    let [corner_a, corner_b, corner_c] = *corners;
    let weights = [
        orient(plane(corner_b), plane(corner_c), at),
        orient(plane(corner_c), plane(corner_a), at),
        orient(plane(corner_a), plane(corner_b), at),
    ];
    let total: f64 = weights.iter().sum();
    Some((weights[0] * corner_a[2] + weights[1] * corner_b[2] + weights[2] * corner_c[2]) / total)
}

impl<'a> Locator<'a> {
    pub(super) fn new(triangles: &'a [Triangle]) -> Self {
        let (low, high) = bounds(triangles.iter().flat_map(|triangle| triangle.corners));
        // About one bin per triangle, on a square grid.
        let extent = (high[0] - low[0])
            .max(high[1] - low[1])
            .max(f64::MIN_POSITIVE);
        let per_side = f64::from(u32::try_from(triangles.len()).unwrap_or(u32::MAX))
            .sqrt()
            .ceil()
            .max(1.0);
        let cell = extent / per_side;
        let mut locator = Self {
            triangles,
            origin: plane(low),
            cell,
            columns: 1,
            rows: 1,
            bins: Vec::new(),
        };
        let (last_column, last_row) = locator.bin_of(plane(high));
        locator.columns = last_column + 1;
        locator.rows = last_row + 1;
        locator.bins = vec![Vec::new(); locator.columns * locator.rows];
        for (index, triangle) in triangles.iter().enumerate() {
            let (low, high) = bounds(triangle.corners);
            let (first_column, first_row) = locator.bin_of(plane(low));
            let (end_column, end_row) = locator.bin_of(plane(high));
            for row in first_row..=end_row {
                for column in first_column..=end_column {
                    locator.bins[row * locator.columns + column].push(index);
                }
            }
        }
        locator
    }

    /// The bin holding `at`, clamped to the grid once it is made.
    fn bin_of(&self, at: Plane) -> (usize, usize) {
        let index = |axis: usize, count: usize| {
            let cells = ((at[axis] - self.origin[axis]) / self.cell).floor();
            if cells <= 0.0 {
                0
            } else {
                #[expect(
                    clippy::cast_possible_truncation,
                    clippy::cast_sign_loss,
                    reason = "a positive cell count, clamped to the grid"
                )]
                let cells = cells as usize;
                if count == 0 {
                    cells
                } else {
                    cells.min(count - 1)
                }
            }
        };
        let (columns, rows) = if self.bins.is_empty() {
            (0, 0)
        } else {
            (self.columns, self.rows)
        };
        (index(0, columns), index(1, rows))
    }

    /// Where a ray in +z from `at` crosses the surface: the height and body
    /// of each crossing, highest first.
    pub(super) fn crossings(&self, at: Plane) -> Vec<(f64, u32)> {
        let mut found = Vec::new();
        if at[0] < self.origin[0] || at[1] < self.origin[1] {
            return found;
        }
        let (column, row) = self.bin_of(at);
        for &index in &self.bins[row * self.columns + column] {
            let triangle = &self.triangles[index];
            if let Some(height) = height_over(&triangle.corners, at) {
                found.push((height, triangle.body));
            }
        }
        found.sort_by(|first, second| second.0.total_cmp(&first.0));
        found
    }
}

/// The body each of `heights` lies in on a ray with `crossings` (both
/// highest first): the one whose surface lies an odd number of times above.
pub(super) fn bodies_along(crossings: &[(f64, u32)], heights: &[f64]) -> Vec<Option<u32>> {
    let mut odd: Vec<u32> = Vec::new();
    let mut next = 0;
    heights
        .iter()
        .map(|&height| {
            while next < crossings.len() && crossings[next].0 > height {
                let body = crossings[next].1;
                match odd.iter().position(|&own| own == body) {
                    Some(at) => {
                        odd.swap_remove(at);
                    }
                    None => odd.push(body),
                }
                next += 1;
            }
            odd.iter().copied().min()
        })
        .collect()
}
