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
    /// The lowest and highest cell holding an item, per axis: a ring is
    /// walked only where it crosses that box, so a search from far away or
    /// out to a whole model's extent costs what the items' cells do, not
    /// the cube of the ring.
    occupied: [(i64, i64); 3],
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
        let mut occupied = [(i64::MAX, i64::MIN); 3];
        for item in items {
            let cell = cell_of(position(item), cell_size);
            for (range, index) in occupied.iter_mut().zip(cell) {
                *range = (range.0.min(index), range.1.max(index));
            }
            buckets.entry(cell).or_default().push(item);
        }
        Ok(Self {
            cell_size,
            buckets,
            occupied,
        })
    }

    /// The Chebyshev distance from `point`'s cell to the farthest cell that
    /// can hold an item: once [`Self::candidates`] has walked the rings up to
    /// it, every item has been seen. `None` when the grid holds no item.
    #[must_use]
    pub fn outermost_ring(&self, point: [f64; 3]) -> Option<i64> {
        let centre = cell_of(point, self.cell_size);
        (0..3)
            .map(|axis| {
                let (low, high) = self.occupied[axis];
                (low <= high).then(|| {
                    centre[axis]
                        .saturating_sub(low)
                        .max(high.saturating_sub(centre[axis]))
                        .max(0)
                })
            })
            .try_fold(0, |farthest, reach| reach.map(|reach| reach.max(farthest)))
    }

    /// Every item in the cells whose Chebyshev distance from `point`'s cell
    /// lies in `inner..=outer`.
    pub fn candidates(
        &self,
        point: [f64; 3],
        outer: i64,
        inner: i64,
    ) -> impl Iterator<Item = usize> + '_ {
        let centre = cell_of(point, self.cell_size);
        // The offsets along each axis that stay within `outer` and reach an
        // occupied cell; empty where the grid holds nothing.
        let [xs, ys, zs] = std::array::from_fn(|axis| {
            let (low, high) = self.occupied[axis];
            low.saturating_sub(centre[axis]).max(-outer)
                ..=high.saturating_sub(centre[axis]).min(outer)
        });
        xs.flat_map(move |dx| ys.clone().map(move |dy| (dx, dy)))
            .flat_map(move |(dx, dy)| zs.clone().map(move |dz| [dx, dy, dz]))
            .filter(move |offset| {
                offset.iter().map(|value| value.abs()).max().unwrap_or(0) >= inner
            })
            .filter_map(move |offset| {
                self.buckets
                    .get(&std::array::from_fn(|axis| centre[axis] + offset[axis]))
            })
            .flat_map(|bucket| bucket.iter().copied())
    }
}
