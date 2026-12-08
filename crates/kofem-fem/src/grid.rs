// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Uniform-grid neighbour search over points, shared by the shell
//! idealisation (`kofem-shellize`) and the general contact search
//! ([`crate::general_contact`]).

use std::collections::HashMap;

type Cell = [i64; 3];

/// A grid cell size that is not positive and finite.
#[derive(Debug, Clone, Copy, PartialEq, thiserror::Error)]
#[error("{what} must be positive and finite, got {value}")]
pub struct CellSizeError {
    pub what: &'static str,
    pub value: f64,
}

#[allow(
    clippy::cast_possible_truncation,
    reason = "grid cell coordinates: floor(x / cell) of a finite model coordinate"
)]
fn cell_of(point: [f64; 3], cell_size: f64) -> Cell {
    point.map(|value| (value / cell_size).floor() as i64)
}

/// Points filed by grid cell. Candidate traversal only: callers own distance
/// limits, nearest-neighbour selection and stopping rules. Chebyshev rings are
/// walked in x, y, z order and each cell in insertion order, the same order as
/// the TS `SpatialGrid`, so ties between equidistant points break the same way.
#[derive(Debug)]
pub struct SpatialGrid {
    cell_size: f64,
    buckets: HashMap<Cell, Vec<usize>>,
}

impl SpatialGrid {
    /// # Errors
    /// A cell size that is not positive and finite.
    pub fn new(
        items: impl IntoIterator<Item = usize>,
        position: impl Fn(usize) -> [f64; 3],
        cell_size: f64,
    ) -> Result<Self, CellSizeError> {
        if !(cell_size.is_finite() && cell_size > 0.0) {
            return Err(CellSizeError {
                what: "spatial grid cell size",
                value: cell_size,
            });
        }
        let mut buckets: HashMap<Cell, Vec<usize>> = HashMap::new();
        for item in items {
            buckets
                .entry(cell_of(position(item), cell_size))
                .or_default()
                .push(item);
        }
        Ok(Self { cell_size, buckets })
    }

    /// Every item in the cells whose Chebyshev distance from `point`'s cell
    /// lies in `inner..=outer`.
    pub fn candidates(
        &self,
        point: [f64; 3],
        outer: i64,
        inner: i64,
    ) -> impl Iterator<Item = usize> + '_ {
        let [cx, cy, cz] = cell_of(point, self.cell_size);
        (-outer..=outer)
            .flat_map(move |dx| (-outer..=outer).map(move |dy| (dx, dy)))
            .flat_map(move |(dx, dy)| (-outer..=outer).map(move |dz| [dx, dy, dz]))
            .filter(move |offset| {
                offset.iter().map(|value| value.abs()).max().unwrap_or(0) >= inner
            })
            .filter_map(move |[dx, dy, dz]| self.buckets.get(&[cx + dx, cy + dy, cz + dz]))
            .flat_map(|bucket| bucket.iter().copied())
    }
}
