// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The one place a count of things becomes a float, an index a `u32`, and a
//! float a bounded index.

/// `count` as an `f64`, for averaging divisors, shares and ratios of counts,
/// and for counts and indices carried in a float array.
///
/// The conversion is exact: every count the solver and shell idealisation
/// take is bounded by a mesh, whose nodes are capped at
/// [`MAX_NODES`](crate::mesh::MAX_NODES) (so its DOFs fit in `u32`), far
/// below the 2^53 where an `f64` stops representing every integer.
#[must_use]
pub fn count_as_f64(count: usize) -> f64 {
    debug_assert!(
        u64::try_from(count).is_ok_and(|wide| wide < 1 << 53),
        "a count of {count} has no exact f64"
    );
    #[allow(
        clippy::cast_precision_loss,
        reason = "counts are bounded by MAX_NODES-sized meshes, far below 2^53"
    )]
    let exact = count as f64;
    exact
}

/// A node, DOF, row or aggregate number as the `u32` that sparse matrix
/// columns and the JS interface index with. Exact for every such number of
/// a mesh: [`MAX_NODES`](crate::mesh::MAX_NODES) and
/// [`MAX_SHELL_VERTICES`](crate::shell::MAX_SHELL_VERTICES) cap the nodes so
/// that their DOF numbers fit in `u32`.
#[must_use]
pub fn index_as_u32(index: usize) -> u32 {
    u32::try_from(index)
        .unwrap_or_else(|_| unreachable!("index {index} is past the mesh caps, which fit in u32"))
}

/// The index `floor(value)`, limited to `0..=max`: the cell of a uniform grid
/// that holds `value` measured in cells, the nearest end cell for a value
/// off the grid.
///
/// # Panics
/// For a `value` that is not finite: a coordinate of a validated mesh always
/// is, so such a value is a bug upstream, not a cell.
#[must_use]
pub fn floor_index(value: f64, max: usize) -> usize {
    assert!(value.is_finite(), "the grid position {value} is not finite");
    let bounded = value.floor().clamp(0.0, count_as_f64(max));
    #[allow(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "a whole number clamped to 0..=max above, so it fits usize exactly"
    )]
    let index = bounded as usize;
    index
}
