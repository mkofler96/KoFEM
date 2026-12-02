// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Structured triangulations of beam cross-sections in their (y, z) plane:
//! rectangles, a disc and a tube on a polar grid, and thin-walled shapes made
//! of the cells of a grid.

#![allow(
    dead_code,
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    clippy::expect_used,
    reason = "shared by several test crates, each using part of it; structured meshes whose \
              indices fit any integer type, and a fixture that fails to build should abort the \
              test"
)]

use std::f64::consts::TAU;

use kofem_fem::beam::{cross_section_properties, CrossSectionMesh, CrossSectionProperties};
use kofem_fem::{CgSettings, ElementOrder, StoppingRule};

pub const SETTINGS: CgSettings = CgSettings {
    relative_tolerance: 1e-12,
    max_iterations: 100_000,
    stopping: StoppingRule::ResidualNorm,
};

/// A triangulation: y, z per vertex and three vertex indices per triangle.
pub struct Section {
    pub points: Vec<f64>,
    pub triangles: Vec<u32>,
}

impl Section {
    /// The properties on quadratic triangles.
    pub fn properties(&self, poisson: f64) -> CrossSectionProperties {
        let mesh = CrossSectionMesh::new(&self.points, &self.triangles, ElementOrder::Quadratic)
            .expect("the test section is a valid mesh");
        cross_section_properties(&mesh, poisson, SETTINGS).expect("the test section solves")
    }

    /// The same section moved by `offset`, so that its centroid is not the
    /// origin.
    pub fn shifted(&self, offset: [f64; 2]) -> Self {
        let points = self
            .points
            .as_chunks::<2>()
            .0
            .iter()
            .flat_map(|point| [point[0] + offset[0], point[1] + offset[1]])
            .collect();
        Self {
            points,
            triangles: self.triangles.clone(),
        }
    }
}

/// The rectangle y0 ≤ y ≤ y0 + width, z0 ≤ z ≤ z0 + height on a
/// `cells_y` × `cells_z` grid, each cell split into two triangles along
/// alternating diagonals.
pub fn rectangle(
    [y0, z0]: [f64; 2],
    width: f64,
    height: f64,
    cells_y: usize,
    cells_z: usize,
) -> Section {
    let mut points = Vec::new();
    for row in 0..=cells_z {
        for column in 0..=cells_y {
            points.push(y0 + width * column as f64 / cells_y as f64);
            points.push(z0 + height * row as f64 / cells_z as f64);
        }
    }
    let index = |column: usize, row: usize| (row * (cells_y + 1) + column) as u32;
    let mut triangles = Vec::new();
    for row in 0..cells_z {
        for column in 0..cells_y {
            let [lower_left, lower_right, upper_right, upper_left] = [
                index(column, row),
                index(column + 1, row),
                index(column + 1, row + 1),
                index(column, row + 1),
            ];
            if (row + column) % 2 == 0 {
                triangles.extend_from_slice(&[
                    lower_left,
                    lower_right,
                    upper_right,
                    lower_left,
                    upper_right,
                    upper_left,
                ]);
            } else {
                triangles.extend_from_slice(&[
                    lower_left,
                    lower_right,
                    upper_left,
                    lower_right,
                    upper_right,
                    upper_left,
                ]);
            }
        }
    }
    Section { points, triangles }
}

/// The annulus inner ≤ r ≤ outer about the origin on a polar grid of
/// `rings` × `segments` cells; `inner` = 0 gives a disc, whose innermost
/// cells are triangles about the centre.
pub fn annulus(inner: f64, outer: f64, rings: usize, segments: usize) -> Section {
    let disc = inner == 0.0;
    let mut points = Vec::new();
    if disc {
        points.extend_from_slice(&[0.0, 0.0]);
    }
    let first = usize::from(disc);
    for ring in first..=rings {
        let radius = inner + (outer - inner) * ring as f64 / rings as f64;
        for segment in 0..segments {
            let angle = TAU * segment as f64 / segments as f64;
            points.extend_from_slice(&[radius * angle.cos(), radius * angle.sin()]);
        }
    }
    // Vertex of ring `ring` (counted from `first`) at `segment`, after the
    // disc's centre.
    let index = |ring: usize, segment: usize| {
        (usize::from(disc) + (ring - first) * segments + segment % segments) as u32
    };
    let mut triangles = Vec::new();
    if disc {
        for segment in 0..segments {
            triangles.extend_from_slice(&[0, index(1, segment), index(1, segment + 1)]);
        }
    }
    for ring in first..rings {
        for segment in 0..segments {
            let [inner_first, inner_next, outer_next, outer_first] = [
                index(ring, segment),
                index(ring, segment + 1),
                index(ring + 1, segment + 1),
                index(ring + 1, segment),
            ];
            triangles.extend_from_slice(&[
                inner_first,
                inner_next,
                outer_next,
                inner_first,
                outer_next,
                outer_first,
            ]);
        }
    }
    Section { points, triangles }
}

/// The square cells of side `cell` whose centres lie inside `inside`, on the
/// grid from `corner` spanning `cells_y` × `cells_z` cells; vertices no kept
/// cell uses are dropped.
pub fn cells(
    corner: [f64; 2],
    cell: f64,
    cells_y: usize,
    cells_z: usize,
    inside: impl Fn(f64, f64) -> bool,
) -> Section {
    let grid = rectangle(
        corner,
        cell * cells_y as f64,
        cell * cells_z as f64,
        cells_y,
        cells_z,
    );
    let mut kept = Vec::new();
    for triangle in grid.triangles.as_chunks::<3>().0 {
        let centre = |axis: usize| {
            triangle
                .iter()
                .map(|&vertex| grid.points[2 * vertex as usize + axis])
                .sum::<f64>()
                / 3.0
        };
        if inside(centre(0), centre(1)) {
            kept.extend_from_slice(triangle);
        }
    }
    let mut renumber = vec![u32::MAX; grid.points.len() / 2];
    let mut points = Vec::new();
    for vertex in &mut kept {
        let old = *vertex as usize;
        if renumber[old] == u32::MAX {
            renumber[old] = (points.len() / 2) as u32;
            points.extend_from_slice(&grid.points[2 * old..2 * old + 2]);
        }
        *vertex = renumber[old];
    }
    Section {
        points,
        triangles: kept,
    }
}

/// |actual − expected| / |expected|.
pub fn relative(actual: f64, expected: f64) -> f64 {
    ((actual - expected) / expected).abs()
}
