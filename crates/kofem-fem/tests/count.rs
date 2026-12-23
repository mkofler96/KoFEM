// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

use kofem_fem::count_as_f64;
use kofem_fem::mesh::MAX_NODES;

#[test]
fn small_counts_convert_exactly() {
    assert_eq!(count_as_f64(0), 0.0);
    assert_eq!(count_as_f64(8), 8.0);
    assert_eq!(count_as_f64(400), 400.0);
}

#[test]
fn the_largest_mesh_count_converts_exactly() {
    let degrees_of_freedom = 3 * MAX_NODES;
    assert_eq!(count_as_f64(degrees_of_freedom), f64::from(u32::MAX));
}

#[test]
fn floor_index_takes_the_cell_below_and_stays_on_the_grid() {
    use kofem_fem::floor_index;
    assert_eq!(floor_index(0.0, 4), 0);
    assert_eq!(floor_index(2.999, 4), 2);
    assert_eq!(floor_index(3.0, 4), 3);
    assert_eq!(floor_index(-0.5, 4), 0, "below the grid: its first cell");
    assert_eq!(floor_index(17.2, 4), 4, "beyond the grid: its last cell");
}

#[test]
#[should_panic(expected = "not finite")]
fn floor_index_refuses_a_position_that_is_not_finite() {
    let _ = kofem_fem::floor_index(f64::NAN, 4);
}
