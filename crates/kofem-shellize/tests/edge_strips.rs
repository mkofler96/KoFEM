// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The edge faces of a narrow wall are no wall of their own: a plate whose
//! width is below the thickest wall is still one wall, its thickness thick.

#![allow(
    clippy::expect_used,
    clippy::cast_possible_truncation,
    reason = "test fixtures: a mesh that fails to extract should abort the test, and \
              thicknesses compare as whole nanometres"
)]

mod support;

use kofem_shellize::{extract_thin_wall_shells, ExtractOptions, ShellExtraction, MAX_WALL};
use support::{boxes, boxes_labelled, BoxSpec};

/// A plate 200 mm long and 4 mm thick, marked Shell. The thickest wall of this
/// body is a tenth of its diagonal, 20.1 mm.
fn plate(width: f64) -> ShellExtraction {
    let mesh = boxes(&[BoxSpec {
        min: [0.0, 0.0, -2.0],
        max: [200.0, width, 2.0],
        cells: [20, 2, 1],
        body: 1,
        face_base: 1,
    }]);
    extract_thin_wall_shells(
        &mesh,
        &ExtractOptions {
            max_wall: MAX_WALL,
            shell_body_ids: Some(vec![1]),
        },
    )
    .expect("the plate extracts")
}

#[test]
fn a_plate_narrower_than_the_thickest_wall_is_one_wall() {
    for width in [30.0, 20.0, 12.0, 6.0] {
        let shells = plate(width);
        let thicknesses: Vec<f64> = shells.walls.iter().map(|wall| wall.thickness).collect();
        assert_eq!(thicknesses, [4.0], "walls of the {width} mm wide plate");
        for vertex in &shells.vertices {
            assert!(vertex[2].abs() < 1e-12, "{width} mm: node at {vertex:?}");
        }
    }
}

/// A T-section 200 mm long: a 14 × 3 mm flange on a 3 mm web. The web splits
/// the flange's inner side in two, and each long edge face of the flange
/// borders the outer side and one of those halves.
#[test]
fn the_edges_of_a_flange_split_by_its_web_are_no_wall() {
    let at = |corners: [[f64; 3]; 3], axis: usize, value: f64| {
        corners
            .iter()
            .all(|point| (point[axis] - value).abs() < 1e-9)
    };
    let label = |corners: [[f64; 3]; 3]| -> i32 {
        let right = corners.iter().all(|point| point[1] > 1.0);
        let planes = [
            (1, at(corners, 0, 0.0)),
            (2, at(corners, 0, 200.0)),
            (3, at(corners, 2, 3.0)),
            (4, at(corners, 2, 0.0) && right),
            (5, at(corners, 2, 0.0)),
            (6, at(corners, 2, -40.0)),
            (7, at(corners, 1, -7.0)),
            (8, at(corners, 1, 7.0)),
            (9, at(corners, 1, -1.5)),
            (10, at(corners, 1, 1.5)),
        ];
        planes
            .iter()
            .find(|plane| plane.1)
            .expect("a face of the T-section")
            .0
    };
    let piece = |span_y: [f64; 2], span_z: [f64; 2], cells: [usize; 3]| BoxSpec {
        min: [0.0, span_y[0], span_z[0]],
        max: [200.0, span_y[1], span_z[1]],
        cells,
        body: 1,
        face_base: 0,
    };
    let mesh = boxes_labelled(
        &[
            piece([-7.0, -1.5], [0.0, 3.0], [20, 2, 1]),
            piece([-1.5, 1.5], [0.0, 3.0], [20, 1, 1]),
            piece([1.5, 7.0], [0.0, 3.0], [20, 2, 1]),
            piece([-1.5, 1.5], [-40.0, 0.0], [20, 1, 8]),
        ],
        label,
    );
    let shells = extract_thin_wall_shells(&mesh, &ExtractOptions::default()).expect("a T-section");
    let mut walls: Vec<(i32, i64)> = shells
        .walls
        .iter()
        .map(|wall| (wall.keep.min(wall.partner), (wall.thickness * 1e6).round()))
        .map(|(face, thickness)| (face, thickness as i64))
        .collect();
    walls.sort_unstable();
    assert_eq!(walls, [(3, 3_000_000), (9, 3_000_000)], "flange and web");
}

/// A plate with a tongue narrower than it is thick is still a wall: the
/// tongue's close sides border the plate's faces, but they are the smaller ones.
#[test]
fn a_narrow_tongue_does_not_turn_the_plate_into_an_edge() {
    let side = |axis: usize, value: f64, id: i32| (axis, value, id);
    let planes = [
        side(2, 0.0, 1),
        side(2, 4.0, 2),
        side(0, 0.0, 3),
        side(0, 120.0, 4),
        side(1, 0.0, 5),
        side(1, 60.0, 6),
        side(0, 100.0, 7),
        side(1, 20.0, 8),
        side(1, 23.0, 9),
    ];
    let label = |corners: [[f64; 3]; 3]| -> i32 {
        planes
            .iter()
            .find(|(axis, value, _)| {
                corners
                    .iter()
                    .all(|point| (point[*axis] - value).abs() < 1e-9)
            })
            .expect("a face of the plate")
            .2
    };
    let piece = |span_x: [f64; 2], span_y: [f64; 2], cells: [usize; 3]| BoxSpec {
        min: [span_x[0], span_y[0], 0.0],
        max: [span_x[1], span_y[1], 4.0],
        cells,
        body: 1,
        face_base: 0,
    };
    let mesh = boxes_labelled(
        &[
            piece([0.0, 100.0], [0.0, 20.0], [10, 2, 1]),
            piece([0.0, 100.0], [20.0, 23.0], [10, 1, 1]),
            piece([0.0, 100.0], [23.0, 60.0], [10, 4, 1]),
            piece([100.0, 120.0], [20.0, 23.0], [2, 1, 1]),
        ],
        label,
    );
    let shells = extract_thin_wall_shells(&mesh, &ExtractOptions::default()).expect("a plate");
    assert!(
        shells
            .walls
            .iter()
            .any(|wall| (wall.thickness - 4.0).abs() < 1e-12),
        "{:?}",
        shells.walls
    );
}
