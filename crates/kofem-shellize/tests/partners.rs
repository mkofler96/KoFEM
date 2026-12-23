// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

#![allow(
    clippy::expect_used,
    reason = "test fixtures: a search that fails to run should abort the test"
)]

//! A coupling's patch must span a surface: a patch on one line cannot measure
//! the spin about its line, and a reference node off that line would lose a
//! force's moment about it (kofem-fem refuses such a coupling).

use kofem_fem::patch_spans_a_surface;
use kofem_shellize::geometry::Vec3;
use kofem_shellize::partners::auto_detect_couplings;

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
fn the_third_partner_spans_a_surface_with_the_first_two() {
    // The nearest node (0) and the farthest from it (1) set a line. Node 2,
    // the farthest from both, lies on it; node 3, close to the nearest, is
    // the only candidate off it, so it is the third pick.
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
    assert!(patch_spans_a_surface(&patch), "{:?}", coupling.partners(0));
}
