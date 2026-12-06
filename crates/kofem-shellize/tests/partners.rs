// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

#![allow(
    clippy::expect_used,
    reason = "test fixtures: a search that fails to run should abort the test"
)]

//! A coupling's patch must span a surface: a patch on one line cannot measure
//! the spin about its line, and a reference node off that line would lose a
//! force's moment about it (kofem-fem refuses such a coupling).

use kofem_shellize::geometry::{cross, norm, sub, Vec3};
use kofem_shellize::partners::auto_detect_couplings;

/// Whether `points` span a plane: some point is off the line through the
/// first and the one farthest from it.
fn spans_a_plane(points: &[Vec3]) -> bool {
    let first = points[0];
    let far = points
        .iter()
        .copied()
        .max_by(|lhs, rhs| norm(sub(*lhs, first)).total_cmp(&norm(sub(*rhs, first))))
        .expect("points");
    let axis = sub(far, first);
    points
        .iter()
        .any(|&point| norm(cross(sub(point, first), axis)) > 1e-9 * norm(axis).powi(2))
}

#[test]
fn a_reference_whose_candidates_lie_on_one_line_is_not_coupled() {
    let points: Vec<Vec3> = vec![
        [0.0, 0.0, 0.0],
        [1.0, 0.0, 0.0],
        [2.0, 0.0, 0.0],
        [3.0, 0.0, 0.0],
        [1.5, 0.5, 1.0],
    ];
    let point = |index: usize| points[index];
    let coupling =
        auto_detect_couplings(&point, &[0, 1, 2, 3], &[4], 5.0, 16).expect("search runs");
    assert!(coupling.is_empty(), "{:?}", coupling.partner);
}

#[test]
fn a_spread_patch_that_samples_a_line_takes_the_candidate_off_it() {
    // The nearest node (0), the farthest from it (1), and the farthest from
    // both (2) are on one line; node 3, close to the nearest, is not.
    let points: Vec<Vec3> = vec![
        [0.0, 0.0, 0.0],
        [10.0, 0.0, 0.0],
        [5.0, 0.0, 0.0],
        [0.5, 0.5, 0.0],
        [0.0, 0.0, 1.0],
    ];
    let point = |index: usize| points[index];
    let coupling =
        auto_detect_couplings(&point, &[0, 1, 2, 3], &[4], 11.0, 3).expect("search runs");
    assert_eq!(coupling.len(), 1);
    let patch: Vec<Vec3> = coupling
        .partners(0)
        .iter()
        .map(|&node| points[node])
        .collect();
    assert_eq!(patch.len(), 3);
    assert!(spans_a_plane(&patch), "{:?}", coupling.partners(0));
}
