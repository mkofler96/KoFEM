// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The uniform-grid neighbour search ([`kofem_fem::grid::SpatialGrid`]).

use kofem_fem::grid::{CellSizeError, SpatialGrid};

fn grid(points: &[[f64; 3]]) -> Result<SpatialGrid, CellSizeError> {
    SpatialGrid::new(0..points.len(), |item| points[item], 1.0)
}

/// A ring holds the items of the cells at exactly that Chebyshev distance,
/// in x, y, z order.
#[test]
fn a_ring_holds_the_items_at_its_distance() -> Result<(), CellSizeError> {
    let points = [
        [0.5, 0.5, 0.5],
        [1.5, 0.5, 0.5],
        [-0.5, 2.5, 0.5],
        [3.5, 0.5, 0.5],
    ];
    let grid = grid(&points)?;
    let ring = |outer, inner| -> Vec<usize> { grid.candidates([0.5; 3], outer, inner).collect() };
    assert_eq!(ring(0, 0), vec![0]);
    assert_eq!(ring(1, 1), vec![1]);
    assert_eq!(ring(2, 2), vec![2]);
    assert_eq!(ring(3, 0), vec![2, 0, 1, 3]);
    Ok(())
}

/// Rings far beyond the items scan only the cells that hold items: a
/// search from far away, or out to a whole model's extent, costs what the
/// items' cells do, not the cube of the ring.
#[test]
fn a_far_ring_scans_only_the_cells_that_hold_items() -> Result<(), CellSizeError> {
    let points = [[0.5, 0.5, 0.5], [1.5, 0.5, 0.5]];
    let grid = grid(&points)?;
    let far = [1.0e6 + 0.5, 0.5, 0.5];
    let rings: Vec<Vec<usize>> = (999_998..=1_000_000)
        .map(|ring| grid.candidates(far, ring, ring).collect())
        .collect();
    assert_eq!(rings, vec![vec![], vec![1], vec![0]]);
    let everything: Vec<usize> = grid.candidates([0.5; 3], 1 << 40, 0).collect();
    assert_eq!(everything, vec![0, 1]);
    Ok(())
}

/// Past the outermost ring around a point no cell holds an item, so a search
/// that has scanned it has seen every item.
#[test]
fn the_outermost_ring_reaches_the_farthest_occupied_cell() -> Result<(), CellSizeError> {
    let points = [[0.5, 0.5, 0.5], [3.5, -1.5, 0.5]];
    let grid = grid(&points)?;
    assert_eq!(grid.outermost_ring([0.5; 3]), Some(3));
    assert_eq!(grid.outermost_ring([-10.5, 0.5, 0.5]), Some(14));
    assert_eq!(grid.outermost_ring([2.5, 0.5, 0.5]), Some(2));
    let empty = SpatialGrid::new(0..0, |_| [0.0; 3], 1.0)?;
    assert_eq!(empty.outermost_ring([0.5; 3]), None);
    Ok(())
}
