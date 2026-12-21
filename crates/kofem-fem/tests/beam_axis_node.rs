// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A coupling's reference point on a beam's axis becomes a node of that beam
//! (KOF-658): where a point lies on an axis, the axis point nearest a
//! surface, and the beam's elements split to pass through the point.

#![allow(
    clippy::expect_used,
    reason = "a fixture that fails to build should abort the test"
)]

use kofem_fem::beam::{axis_station, nearest_axis_point, thread_axis_node, AxisNode};
use kofem_fem::FemError;

const TOLERANCE: f64 = 1e-6;
const START: [f64; 3] = [0.0, 5.0, 5.0];
const END: [f64; 3] = [30.0, 5.0, 5.0];

/// A beam from x = 0 to 30 in `count` equal elements, oriented start to end.
fn beam(count: u32) -> (Vec<[f64; 3]>, Vec<[usize; 2]>) {
    let step = 30.0 / f64::from(count);
    let nodes = (0..=count)
        .map(|k| [f64::from(k) * step, 5.0, 5.0])
        .collect();
    let last = usize::try_from(count).expect("a small count");
    let elements = (0..last).map(|k| [k, k + 1]).collect();
    (nodes, elements)
}

fn close(actual: [f64; 3], expected: [f64; 3]) -> bool {
    actual
        .iter()
        .zip(expected)
        .all(|(value, wanted)| (value - wanted).abs() < 1e-12)
}

#[test]
fn a_point_on_the_axis_between_the_ends_has_a_station() {
    let station = |point| axis_station(START, END, point, TOLERANCE).expect("an axis");
    assert_eq!(station([12.5, 5.0, 5.0]), Some(12.5));
    assert_eq!(station([12.5, 5.0 + 1e-9, 5.0]), Some(12.5));
    assert_eq!(station([12.5, 5.1, 5.0]), None, "off the axis");
    assert_eq!(station([0.0, 5.0, 5.0]), None, "at the start");
    assert_eq!(station([30.0, 5.0, 5.0]), None, "at the end");
    assert_eq!(station([-1.0, 5.0, 5.0]), None, "before the start");
}

#[test]
fn the_axis_point_nearest_a_surface_is_offered_within_its_reach() {
    let nearest =
        |point, reach| nearest_axis_point(START, END, point, reach, TOLERANCE).expect("an axis");
    let foot = nearest([12.0, 2.0, 5.0], 4.0).expect("within reach");
    assert!(close(foot, [12.0, 5.0, 5.0]), "{foot:?}");
    assert_eq!(
        nearest([12.0, 2.0, 5.0], 2.0),
        None,
        "3 mm away, 2 mm reach"
    );
    assert_eq!(nearest([31.0, 5.0, 5.0], 4.0), None, "past the end");
}

#[test]
fn an_axis_of_no_length_is_refused() {
    let error = axis_station(START, START, [1.0, 5.0, 5.0], TOLERANCE).expect_err("no length");
    assert!(matches!(error, FemError::Beam { .. }), "{error:?}");
}

#[test]
fn a_point_between_beam_nodes_splits_the_run_between_the_ends_again() {
    let (nodes, elements) = beam(6);
    let AxisNode {
        removed_nodes,
        removed_elements,
        new_nodes,
        new_elements,
    } = thread_axis_node(&nodes, &elements, [12.5, 5.0, 5.0], &[], TOLERANCE)
        .expect("a point on the axis");
    // The whole beam is one run; its 5 mm elements are meshed again either
    // side of the point: 12.5 mm in 3 elements, 17.5 mm in 4.
    assert_eq!(removed_nodes, vec![1, 2, 3, 4, 5]);
    assert_eq!(removed_elements, vec![0, 1, 2, 3, 4, 5]);
    let xs: Vec<f64> = new_nodes.iter().map(|node| node[0]).collect();
    let expected = [12.5 / 3.0, 25.0 / 3.0, 16.875, 21.25, 25.625];
    assert_eq!(xs.len(), expected.len(), "{xs:?}");
    for (position, wanted) in xs.iter().zip(expected) {
        assert!((position - wanted).abs() < 1e-12, "{xs:?}");
    }
    // Nodes: 0..=6 the beam's, 7 the reference point, 8.. the new ones.
    assert_eq!(
        new_elements,
        vec![[0, 8], [8, 9], [9, 7], [7, 10], [10, 11], [11, 12], [12, 6]]
    );
}

#[test]
fn a_point_at_a_plain_beam_node_takes_its_place() {
    let (nodes, elements) = beam(6);
    let threaded = thread_axis_node(&nodes, &elements, [10.0, 5.0, 5.0], &[], TOLERANCE)
        .expect("a point on the axis");
    assert_eq!(threaded.removed_nodes, vec![2]);
    assert_eq!(threaded.removed_elements, vec![1, 2]);
    assert_eq!(threaded.new_nodes, Vec::<[f64; 3]>::new());
    assert_eq!(threaded.new_elements, vec![[1, 7], [7, 3]]);
}

#[test]
fn a_pinned_node_bounds_the_run_that_is_meshed_again() {
    let (nodes, elements) = beam(6);
    // Node 4 (x = 20) is another coupling's: only the run from 0 to 20 changes.
    let threaded = thread_axis_node(&nodes, &elements, [7.0, 5.0, 5.0], &[4], TOLERANCE)
        .expect("a point on the axis");
    assert_eq!(threaded.removed_nodes, vec![1, 2, 3]);
    assert_eq!(threaded.removed_elements, vec![0, 1, 2, 3]);
    assert_eq!(threaded.new_elements.first(), Some(&[0, 8]));
    assert_eq!(
        threaded.new_elements.last().map(|element| element[1]),
        Some(4)
    );
}

#[test]
fn a_point_at_a_node_that_stays_is_refused() {
    let (nodes, elements) = beam(6);
    for pinned in [vec![4], vec![]] {
        let point = if pinned.is_empty() {
            [0.0, 5.0, 5.0]
        } else {
            [20.0, 5.0, 5.0]
        };
        let error = thread_axis_node(&nodes, &elements, point, &pinned, TOLERANCE)
            .expect_err("a node that stays");
        assert!(matches!(error, FemError::Beam { .. }), "{error:?}");
    }
}

#[test]
fn a_beam_that_is_not_one_chain_is_refused() {
    let (nodes, mut elements) = beam(6);
    elements.remove(2);
    let error = thread_axis_node(&nodes, &elements, [12.5, 5.0, 5.0], &[], TOLERANCE)
        .expect_err("two chains");
    assert!(matches!(error, FemError::Beam { .. }), "{error:?}");
}
