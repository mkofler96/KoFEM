// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The nearest shell mid-surface node to a point. A Shell body's supports,
//! loads, displacements and stresses are moved between its solid nodes and
//! the mid-surface, which lies about half a wall thickness away, by this
//! search.

use crate::error::ShellizeError;
use crate::geometry::{checked_groups, checked_vertices, dist2, Vec3};
use crate::grid::SpatialGrid;

/// Nearest-node search over a shell's mid-surface nodes.
#[derive(Debug)]
pub struct ShellNodeLocator {
    grid: SpatialGrid,
    cell_size: f64,
    points: Vec<Vec3>,
}

impl ShellNodeLocator {
    /// Over the mid-surface `points`, with a grid cell as long as the mean
    /// edge of the facets `triangles`, so the search costs the same in any
    /// unit.
    ///
    /// # Errors
    /// No node or no facet, a facet naming a node `points` lacks, or facets
    /// all collapsed to a point.
    pub fn new(points: Vec<Vec3>, triangles: &[[usize; 3]]) -> Result<Self, ShellizeError> {
        if triangles.is_empty() {
            return Err(ShellizeError::EmptyMidSurface { what: "facet" });
        }
        let mut total = 0.0;
        for triangle in triangles {
            for (corner, &vertex) in triangle.iter().enumerate() {
                let next = triangle[(corner + 1) % 3];
                for node in [vertex, next] {
                    if node >= points.len() {
                        return Err(ShellizeError::VertexOutOfRange {
                            what: "shell facet",
                            vertex: node,
                            count: points.len(),
                        });
                    }
                }
                total += dist2(points[vertex], points[next]).sqrt();
            }
        }
        #[allow(clippy::cast_precision_loss, reason = "an edge count, far below 2^52")]
        let mean_edge = total / (3 * triangles.len()) as f64;
        if !(mean_edge.is_finite() && mean_edge > 0.0) {
            return Err(ShellizeError::NotPositive {
                what: "mean shell facet edge",
                value: mean_edge,
            });
        }
        Self::with_cell_size(points, mean_edge)
    }

    /// Over a mid-surface given flat: `vertices` holds x, y, z per node and
    /// `triangles` three node indices per facet.
    ///
    /// # Errors
    /// As [`Self::new`], and a malformed or non-finite array.
    pub fn from_flat(vertices: &[f64], triangles: &[u32]) -> Result<Self, ShellizeError> {
        let points = checked_vertices(vertices)?;
        let triangles = checked_groups::<3>(triangles, points.len(), "shell triangle array")?;
        Self::new(points, &triangles)
    }

    /// Over the mid-surface `points`, with a grid cell `cell_size` long.
    ///
    /// # Errors
    /// No node, or a cell size that is not positive and finite.
    pub fn with_cell_size(points: Vec<Vec3>, cell_size: f64) -> Result<Self, ShellizeError> {
        if points.is_empty() {
            return Err(ShellizeError::EmptyMidSurface { what: "node" });
        }
        let grid = SpatialGrid::new(0..points.len(), |index| points[index], cell_size)?;
        Ok(Self {
            grid,
            cell_size,
            points,
        })
    }

    /// The index of the node nearest `point`; of equally near nodes, the
    /// first the rings reach.
    ///
    /// The rings around `point` are walked outward until the best node is no
    /// farther than the rings reach: every node not yet seen lies in a cell
    /// at least one ring further out, so at least that far away (KOF-636).
    /// The same rule pairs tie nodes in `web/src/lib/tie.ts`.
    ///
    /// # Errors
    /// A coordinate of `point` that is not finite, or a locator without
    /// nodes (the constructors refuse one).
    pub fn nearest(&self, point: Vec3) -> Result<usize, ShellizeError> {
        if let Some(&value) = point.iter().find(|value| !value.is_finite()) {
            return Err(ShellizeError::NonFinite {
                what: "a point mapped onto the shell mid-surface",
                value,
            });
        }
        let Some(outermost) = self.grid.outermost_ring(point) else {
            return Err(ShellizeError::EmptyMidSurface { what: "node" });
        };
        let mut best = (0, f64::INFINITY);
        for ring in 0..=outermost {
            for node in self.grid.candidates(point, ring, ring) {
                let distance = dist2(point, self.points[node]);
                if distance < best.1 {
                    best = (node, distance);
                }
            }
            #[allow(clippy::cast_precision_loss, reason = "a ring count, far below 2^52")]
            let reach = ring as f64 * self.cell_size;
            if best.1 <= reach * reach {
                break;
            }
        }
        Ok(best.0)
    }

    /// The nearest node to each point of `points`, x, y, z per point.
    ///
    /// # Errors
    /// A malformed or non-finite array.
    pub fn nearest_to_each(&self, points: &[f64]) -> Result<Vec<usize>, ShellizeError> {
        checked_vertices(points)?
            .into_iter()
            .map(|point| self.nearest(point))
            .collect()
    }
}
