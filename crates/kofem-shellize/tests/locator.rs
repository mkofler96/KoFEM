// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The nearest mid-surface node a Shell body's supports, loads and results
//! are moved to (KOF-636).

#![allow(
    clippy::expect_used,
    reason = "test fixtures: a locator that fails to build should abort the test"
)]

use kofem_shellize::geometry::{dist2, Vec3};
use kofem_shellize::{ShellNodeLocator, ShellizeError};

// The reproduction of KOF-636: the query lies 0.2 short of a cell boundary,
// so the node 0.4 away is one cell further out than the node 62.8 away.
#[test]
fn finds_the_nearest_node_across_a_cell_boundary() {
    let points = vec![
        [0.0, 0.0, 0.0],
        [63.2, 0.0, 0.0],
        [100.0, 100.0, 100.0],
        [100.0, 0.0, 100.0],
    ];
    let locator = ShellNodeLocator::with_cell_size(points, 62.996).expect("locator");
    assert_eq!(locator.nearest([62.8, 0.0, 0.0]), Ok(1));
}

// However far the query lies from the shell, the nearest node is found: the
// search does not stop at a fixed number of cells.
#[test]
fn finds_a_node_far_from_the_query() {
    let locator = ShellNodeLocator::with_cell_size(vec![[0.0, 0.0, 0.0], [0.0, 3.0, 0.0]], 1.0)
        .expect("locator");
    assert_eq!(locator.nearest([500.0, 2.0, -40.0]), Ok(1));
}

// A deterministic scatter (a linear congruential generator, Numerical
// Recipes §7.1 constants) over a box `size` wide.
fn scatter(count: usize, size: f64, seed: u64) -> Vec<Vec3> {
    let mut state = seed;
    let mut next = || {
        state = state
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        #[allow(
            clippy::cast_precision_loss,
            reason = "the top 53 bits of the state, exactly representable"
        )]
        let unit = (state >> 11) as f64 / (1_u64 << 53) as f64;
        unit * size
    };
    (0..count).map(|_| [next(), next(), next()]).collect()
}

fn brute_force_distance(points: &[Vec3], query: Vec3) -> f64 {
    points
        .iter()
        .map(|&point| dist2(point, query))
        .fold(f64::INFINITY, f64::min)
}

// The cell comes from the facets' edges, so the answer is the same in
// millimetres as in metres, and always the nearest node.
#[test]
fn matches_a_brute_force_search_in_any_unit() {
    for scale in [1e-3, 1.0, 1e3] {
        let points: Vec<Vec3> = scatter(300, 100.0, 7)
            .into_iter()
            .map(|point| point.map(|value| value * scale))
            .collect();
        let triangles: Vec<[usize; 3]> = (0..points.len() - 2).map(|i| [i, i + 1, i + 2]).collect();
        let locator = ShellNodeLocator::new(points.clone(), &triangles).expect("locator");
        for query in scatter(500, 140.0, 11) {
            let query = query.map(|value| (value - 20.0) * scale);
            let found = locator.nearest(query).expect("a finite query");
            assert_eq!(
                dist2(points[found], query),
                brute_force_distance(&points, query),
                "query {query:?} at scale {scale}"
            );
        }
    }
}

#[test]
fn refuses_a_shell_without_nodes() {
    assert!(matches!(
        ShellNodeLocator::with_cell_size(Vec::new(), 1.0),
        Err(ShellizeError::EmptyMidSurface { what: "node" })
    ));
}

#[test]
fn refuses_a_facet_that_names_a_missing_node() {
    assert!(matches!(
        ShellNodeLocator::new(vec![[0.0; 3], [1.0, 0.0, 0.0]], &[[0, 1, 2]]),
        Err(ShellizeError::VertexOutOfRange { vertex: 2, .. })
    ));
}

#[test]
fn refuses_a_shell_without_facets() {
    assert!(matches!(
        ShellNodeLocator::new(vec![[0.0; 3]], &[]),
        Err(ShellizeError::EmptyMidSurface { what: "facet" })
    ));
}

#[test]
fn refuses_a_point_that_is_not_finite() {
    let locator = ShellNodeLocator::with_cell_size(vec![[0.0; 3]], 1.0).expect("locator");
    assert!(matches!(
        locator.nearest([0.0, f64::NAN, 0.0]),
        Err(ShellizeError::NonFinite { .. })
    ));
}

// The flat form the app passes: facets as node triples, points as x, y, z.
#[test]
fn maps_each_point_of_a_flat_array() {
    let locator =
        ShellNodeLocator::from_flat(&[0.0, 0.0, 0.0, 10.0, 0.0, 0.0, 0.0, 10.0, 0.0], &[0, 1, 2])
            .expect("locator");
    assert_eq!(
        locator.nearest_to_each(&[9.0, 1.0, 0.0, 0.2, 8.0, 0.0]),
        Ok(vec![1, 2])
    );
    assert!(matches!(
        locator.nearest_to_each(&[1.0, 2.0]),
        Err(ShellizeError::ArrayLength { .. })
    ));
}

#[test]
fn refuses_facets_collapsed_to_a_point() {
    assert!(matches!(
        ShellNodeLocator::new(vec![[1.0; 3]; 3], &[[0, 1, 2]]),
        Err(ShellizeError::NotPositive { .. })
    ));
}
