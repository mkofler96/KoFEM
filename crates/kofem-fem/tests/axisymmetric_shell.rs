// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The axisymmetric Kirchhoff shell, the reference NAFEMS LE8 is checked
//! against (KOF-479), against closed forms, and its value at LE8's point D.

#![allow(
    clippy::expect_used,
    reason = "test fixtures: a fixture that fails to solve should abort the test"
)]

use kofem_fem::axisymmetric_shell::{joint_hoop_stress, AxisymmetricShell, MeridianSegment};
use kofem_fem::FemError;

fn relative(got: f64, want: f64) -> f64 {
    (got / want - 1.0).abs()
}

fn hemisphere(radius: f64, thickness: f64) -> AxisymmetricShell {
    AxisymmetricShell {
        start: [radius, 0.0],
        segments: vec![MeridianSegment::Arc {
            to: [0.0, radius],
            center: [0.0, 0.0],
            counter_clockwise: true,
        }],
        thickness,
        young: 2.0e5,
        poisson: 0.3,
        pressure: 1.0,
    }
}

#[test]
fn a_hemisphere_under_pressure_is_a_membrane_at_pr_over_2t() {
    let (radius, thickness) = (100.0, 1.0);
    let solved = hemisphere(radius, thickness)
        .solve(0.5)
        .expect("hemisphere solves");
    let membrane = radius / (2.0 * thickness);
    // Away from the equator, where the axial support's discrete edge acts.
    for element in [50, 150, 300] {
        for zeta in [thickness / 2.0, -thickness / 2.0] {
            let stress = solved.stress_at(element, 0.5, zeta);
            assert!(relative(stress.hoop, membrane) < 1e-4, "hoop {stress:?}");
            assert!(
                relative(stress.meridional, membrane) < 1e-4,
                "meridional {stress:?}"
            );
        }
    }
}

#[test]
fn a_simply_supported_circular_plate_bends_as_timoshenko_gives() {
    // Timoshenko and Woinowsky-Krieger, Theory of Plates and Shells, §16:
    // M_r = M_θ = (3 + ν)·p·a²/16 at the centre, M_θ = (1 − ν)·p·a²/8 at the
    // edge (a the radius, p the pressure), and the stress on the surface
    // 6·M/t².
    let (radius, thickness, poisson, pressure) = (100.0, 1.0, 0.3, 0.01);
    let plate = AxisymmetricShell {
        start: [radius, 0.0],
        segments: vec![MeridianSegment::Line { to: [0.0, 0.0] }],
        thickness,
        young: 2.0e5,
        poisson,
        pressure,
    };
    let solved = plate.solve(0.25).expect("plate solves");
    let last = solved.element_count() - 1;
    // n = (s, −c) = (0, 1): the pressure pushes along +z, and ζ = +t/2 is the
    // top, the convex side of the bulge it makes, in tension.
    let centre = solved.stress_at(last, 1.0 - 1e-9, thickness / 2.0).hoop;
    let edge = solved.stress_at(0, 0.0, thickness / 2.0).hoop;
    let surface = |moment: f64| 6.0 * moment / (thickness * thickness);
    let squared = pressure * radius * radius;
    assert!(relative(centre, surface((3.0 + poisson) * squared / 16.0)) < 2e-3);
    assert!(relative(edge, surface((1.0 - poisson) * squared / 8.0)) < 2e-3);
}

/// NAFEMS LE8's mid-surface meridian A → B → D → E (mm): cylinder radius 250
/// to z = 500, knuckle of radius 62.5 about (187.5, 500) to D = (150, 550),
/// dished end of radius 250 about (0, 750) to the pole E = (0, 500).
fn nafems_le8() -> AxisymmetricShell {
    AxisymmetricShell {
        start: [250.0, 0.0],
        segments: vec![
            MeridianSegment::Line { to: [250.0, 500.0] },
            MeridianSegment::Arc {
                to: [150.0, 550.0],
                center: [187.5, 500.0],
                counter_clockwise: true,
            },
            MeridianSegment::Arc {
                to: [0.0, 500.0],
                center: [0.0, 750.0],
                counter_clockwise: false,
            },
        ],
        thickness: 10.0,
        young: 210_000.0,
        poisson: 0.3,
        pressure: 1.0,
    }
}

#[test]
fn the_joint_value_converges_at_first_order() {
    let joint = joint_hoop_stress(&nafems_le8(), 1, 5.0, 0.5).expect("LE8 converges");
    assert!((0.8..2.2).contains(&joint.order), "order {}", joint.order);
    assert!((joint.extrapolated - joint.values[2]).abs() < 0.05);
}

#[test]
fn nafems_le8_thin_shell_hoop_stress_at_d_is_87_9_mpa() {
    // The issue's 88.0 MPa, "converged to 0.1 MPa" (KOF-479).
    let joint = joint_hoop_stress(&nafems_le8(), 1, 5.0, 0.5).expect("LE8 converges");
    assert!(
        (87.85..87.95).contains(&joint.extrapolated),
        "{}",
        joint.extrapolated
    );
}

#[test]
fn a_meridian_that_does_not_end_on_the_axis_is_refused() {
    let mut open = hemisphere(100.0, 1.0);
    open.segments = vec![MeridianSegment::Line { to: [50.0, 100.0] }];
    assert!(matches!(
        open.solve(1.0),
        Err(FemError::AxisymmetricMeridianOffAxis { .. })
    ));
}

#[test]
fn an_arc_whose_ends_lie_at_different_radii_is_refused() {
    let mut skew = hemisphere(100.0, 1.0);
    skew.segments = vec![MeridianSegment::Arc {
        to: [0.0, 90.0],
        center: [0.0, 0.0],
        counter_clockwise: true,
    }];
    assert!(matches!(
        skew.solve(1.0),
        Err(FemError::AxisymmetricArcRadii { .. })
    ));
}
