// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

#![allow(
    clippy::expect_used,
    reason = "test fixtures: a valid surface that is refused should abort the test"
)]

//! The area shares of the part of a triangulated surface between two planes:
//! how a screw's engaged length grips the wall of its hole, whatever the
//! mesh's rings. Each corner of a facet gets the clipped area times its
//! linear shape function at the clipped centroid (the consistent share of a
//! uniform load), so the shares' total and first moment are the band's exact
//! area and first moment, and their weighted centroid is the band's.

use kofem_fem::{count_as_f64, index_as_u32, slab_area_shares, FemError};

const SIDES: usize = 12;
const RADIUS: f64 = 6.0;
// Rings that do not line up with the slab's planes.
const RINGS: [f64; 4] = [0.0, 3.0, 6.0, 9.0];

/// A faceted cylinder about the z axis: `SIDES` nodes per ring, two
/// triangles per quad between rings.
fn cylinder() -> (Vec<[f64; 3]>, Vec<[u32; 3]>) {
    let mut points = Vec::new();
    for &height in &RINGS {
        for side in 0..SIDES {
            let angle = std::f64::consts::TAU * count_as_f64(side) / count_as_f64(SIDES);
            points.push([RADIUS * angle.cos(), RADIUS * angle.sin(), height]);
        }
    }
    let node = |ring: usize, side: usize| index_as_u32(ring * SIDES + side % SIDES);
    let mut triangles = Vec::new();
    for ring in 0..RINGS.len() - 1 {
        for side in 0..SIDES {
            triangles.push([
                node(ring, side),
                node(ring, side + 1),
                node(ring + 1, side + 1),
            ]);
            triangles.push([
                node(ring, side),
                node(ring + 1, side + 1),
                node(ring + 1, side),
            ]);
        }
    }
    (points, triangles)
}

fn total_and_centroid(points: &[[f64; 3]], shares: &[(usize, f64)]) -> (f64, [f64; 3]) {
    let total: f64 = shares.iter().map(|&(_, share)| share).sum();
    let mut centroid = [0.0; 3];
    for &(node, share) in shares {
        for (axis, value) in centroid.iter_mut().enumerate() {
            *value += share * points[node][axis] / total;
        }
    }
    (total, centroid)
}

#[test]
fn a_band_of_a_faceted_cylinder_has_its_exact_area_and_centroid() {
    let (points, triangles) = cylinder();
    let shares = slab_area_shares(&points, &triangles, [0.0; 3], [0.0, 0.0, 1.0], [0.0, 4.0])
        .expect("the band is valid");
    let sides = count_as_f64(SIDES);
    let perimeter = 2.0 * sides * RADIUS * (std::f64::consts::PI / sides).sin();
    let (total, centroid) = total_and_centroid(&points, &shares);
    assert!((total - 4.0 * perimeter).abs() < 1e-9 * total, "{total}");
    assert!(
        centroid[0].abs() < 1e-9 && centroid[1].abs() < 1e-9,
        "{centroid:?}"
    );
    assert!((centroid[2] - 2.0).abs() < 1e-9, "{centroid:?}");
    // The ring at z = 6 holds corners of facets the plane z = 4 cuts; the
    // ring at z = 9 none.
    assert!(shares.iter().all(|&(_, share)| share > 0.0));
    assert!(shares
        .iter()
        .any(|&(node, _)| (points[node][2] - 6.0).abs() < 1e-12));
    assert!(shares.iter().all(|&(node, _)| points[node][2] < 9.0));
}

#[test]
fn a_facet_inside_the_slab_gives_a_third_of_its_area_to_each_corner() {
    let points = [[0.0, 0.0, 1.0], [4.0, 0.0, 1.0], [0.0, 3.0, 2.0]];
    let shares = slab_area_shares(&points, &[[0, 1, 2]], [0.0; 3], [0.0, 0.0, 2.0], [0.5, 2.5])
        .expect("the facet is valid");
    let doubled = [0.0f64, -4.0, 12.0]; // (b − a) × (c − a)
    let area = 0.5
        * doubled
            .iter()
            .map(|value| value * value)
            .sum::<f64>()
            .sqrt();
    assert_eq!(shares.len(), 3);
    for (node, share) in shares {
        assert!(node < 3);
        assert!((share - area / 3.0).abs() < 1e-12, "{share}");
    }
}

#[test]
fn a_slab_without_area_or_with_bad_input_is_refused() {
    let (points, triangles) = cylinder();
    let refused = |result: Result<Vec<(usize, f64)>, FemError>| {
        let Err(FemError::CouplingInput { reason }) = result else {
            unreachable!("not refused: {result:?}");
        };
        reason
    };
    let up = [0.0, 0.0, 1.0];
    let reason = refused(slab_area_shares(
        &points,
        &triangles,
        [0.0; 3],
        up,
        [20.0, 30.0],
    ));
    assert!(reason.contains("no area"), "{reason}");
    let reason = refused(slab_area_shares(
        &points,
        &triangles,
        [0.0; 3],
        [0.0; 3],
        [0.0, 4.0],
    ));
    assert!(reason.contains("axis"), "{reason}");
    let reason = refused(slab_area_shares(
        &points,
        &triangles,
        [0.0; 3],
        up,
        [4.0, 4.0],
    ));
    assert!(reason.contains("depth"), "{reason}");
    let reason = refused(slab_area_shares(
        &points,
        &[[0, 1, 999]],
        [0.0; 3],
        up,
        [0.0, 4.0],
    ));
    assert!(reason.contains("999"), "{reason}");
}
