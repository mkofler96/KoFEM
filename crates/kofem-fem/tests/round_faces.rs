// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The CAD faces a joint or a bolt sits on (`kofem_fem::round_faces`).

#![allow(
    clippy::expect_used,
    reason = "a fixture that is refused should abort the test"
)]

use kofem_fem::round_faces::{bolt_holes, faces_around, Bolt, LooseBody, RoundFace, RoundKind};

const HOLE: bool = true;
const OUTSIDE: bool = false;

/// A face around the line through `x`, along z from `from` to `to`.
fn face(
    id: u32,
    body: u32,
    across: f64,
    along: [f64; 2],
    radii: [f64; 2],
    hollow: bool,
) -> RoundFace {
    RoundFace {
        id,
        kind: if (radii[0] - radii[1]).abs() > 0.0 {
            RoundKind::Cone
        } else {
            RoundKind::Cylinder
        },
        from: [across, 0.0, along[0]],
        to: [across, 0.0, along[1]],
        radii,
        hollow,
        bodies: vec![body],
    }
}

fn hole(id: u32, body: u32, across: f64, along: [f64; 2], radius: f64) -> RoundFace {
    face(id, body, across, along, [radius, radius], HOLE)
}

/// An M8 along z from 0 to 30.
fn bolt() -> Bolt {
    Bolt {
        from: [0.0, 0.0, 0.0],
        to: [0.0, 0.0, 30.0],
        radius: 4.0,
    }
}

fn held(faces: &[RoundFace]) -> (Vec<u32>, Vec<LooseBody>) {
    let found = bolt_holes(faces, &bolt()).expect("a valid bolt");
    (found.faces, found.loose)
}

#[test]
fn a_joint_is_on_the_innermost_cylinder_around_its_axis() {
    let faces = [
        face(1, 1, 0.0, [0.0, 10.0], [58.0, 58.0], OUTSIDE),
        face(2, 1, 475.0, [0.0, 10.0], [48.0, 48.0], OUTSIDE),
        // One bore in two halves, and its chamfer.
        hole(3, 1, 475.0, [0.0, 10.0], 24.0),
        hole(4, 1, 475.0, [0.0, 10.0], 24.0),
        face(5, 1, 475.0, [10.0, 12.0], [10.0, 26.0], HOLE),
        hole(6, 1, 470.0, [0.0, 10.0], 5.0),
    ];
    let around = |across: f64, axis: [f64; 3]| {
        faces_around(&faces, [across, 0.0, 40.0], axis).expect("an axis")
    };
    assert_eq!(around(0.0, [0.0, 0.0, 2.0]), [1]);
    assert_eq!(around(475.0, [0.0, 0.0, -1.0]), [3, 4]);
    // A host rounds its numbers.
    assert_eq!(around(475.005, [0.0, 0.0, 1.0]), [3, 4]);
    assert_eq!(around(476.0, [0.0, 0.0, 1.0]), Vec::<u32>::new());
    assert_eq!(around(0.0, [1.0, 0.0, 0.0]), Vec::<u32>::new());
    assert!(faces_around(&faces, [0.0; 3], [0.0; 3]).is_err());
}

#[test]
fn a_bolt_is_held_by_its_holes_and_not_by_a_counterbore() {
    let faces = [
        hole(1, 1, 0.0, [0.0, 8.0], 7.0),
        hole(2, 1, 0.0, [8.0, 15.0], 4.5),
        // The core hole of the thread.
        hole(3, 2, 0.0, [15.0, 40.0], 3.4),
        hole(4, 2, 30.0, [15.0, 40.0], 3.4),
        // Along the same line, past the bolt's end.
        hole(5, 3, 0.0, [30.0, 60.0], 4.5),
    ];
    assert_eq!(held(&faces), (vec![2, 3], vec![]));
}

#[test]
fn a_countersunk_head_holds_the_part_its_cone_is_in() {
    let sheet = |across: f64, wide: f64| {
        held(&[
            face(1, 1, across, [0.0, 4.0], [wide, 4.5], HOLE),
            hole(2, 2, 0.0, [4.0, 25.0], 4.0),
        ])
    };
    assert_eq!(sheet(0.0, 8.0), (vec![1, 2], vec![]));
    assert_eq!(sheet(0.005, 8.0), (vec![1, 2], vec![]));
    // The part itself is conical there: no head fills it.
    let conical = LooseBody {
        body: 1,
        radius: 40.0,
    };
    assert_eq!(sheet(0.0, 40.0), (vec![2], vec![conical]));
    // A cone of something else, beside the bolt.
    assert_eq!(sheet(9.0, 6.0), (vec![2], vec![]));
}

#[test]
fn a_body_the_bolt_goes_through_and_does_not_fit_is_named() {
    let with = |radius: f64, across: f64| {
        held(&[
            hole(1, 1, 0.0, [0.0, 10.0], 4.5),
            hole(2, 7, across, [10.0, 30.0], radius),
        ])
    };
    let loose = |radius: f64| vec![LooseBody { body: 7, radius }];
    assert_eq!(with(6.0, 0.0), (vec![1], loose(6.0)));
    assert_eq!(with(2.0, 0.0), (vec![1], loose(2.0)));
    // It fits, but is not around the bolt.
    assert_eq!(with(4.5, 0.4), (vec![1], loose(4.5)));
    // Wider than the head: the bolt goes through without touching it.
    assert_eq!(with(20.0, 0.0), (vec![1], vec![]));
    assert_eq!(with(4.5, 9.0), (vec![1], vec![]));
}

#[test]
fn a_bolt_is_in_a_hole_not_around_a_pin_or_between_two_parts() {
    let mut shared = hole(2, 1, 0.0, [0.0, 10.0], 5.0);
    shared.bodies.push(2);
    let faces = [
        // A bush: its bore holds the bolt, its outside is in the plate.
        hole(1, 1, 0.0, [0.0, 10.0], 4.2),
        shared,
        face(3, 3, 0.0, [10.0, 20.0], [4.8, 4.8], OUTSIDE),
    ];
    assert_eq!(held(&faces), (vec![1], vec![]));
}

#[test]
fn a_bolt_without_length_or_radius_is_refused() {
    for wrong in [
        Bolt {
            to: [0.0; 3],
            ..bolt()
        },
        Bolt {
            radius: 0.0,
            ..bolt()
        },
        Bolt {
            radius: f64::NAN,
            ..bolt()
        },
    ] {
        assert!(bolt_holes(&[], &wrong).is_err());
    }
}
