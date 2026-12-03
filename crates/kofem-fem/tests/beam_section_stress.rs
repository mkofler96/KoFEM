// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Stress at a point of a beam section from its section forces (KOF-551),
//! against closed forms:
//!
//! * Disc under torque T: the section does not warp and τ = T r / J at the
//!   surface, J = π r⁴/2 (Saint-Venant torsion of a circular shaft).
//! * Rectangle a × b (a the long, b the short side) under torque T: the peak
//!   sits at the middle of each long side. With Prandtl's stress function
//!   φ = (32 G θ b²/π³) Σ_{n odd} (−1)^((n−1)/2)/n³ ·
//!   [1 − cosh(nπy/b)/cosh(nπa/(2b))] · cos(nπz/b) (y along the long side,
//!   |z| ≤ b/2), the torque is T = G θ J with the series
//!   J = (b³a/3)·[1 − (192 b/(π⁵ a)) Σ_{n odd} tanh(nπa/(2b))/n⁵], and the
//!   shear stress at the middle of the long side, τ = |∂φ/∂z| at y = 0,
//!   z = b/2, is τmax = G θ b·[1 − (8/π²) Σ_{n odd} 1/(n² cosh(nπa/(2b)))]
//!   (S. P. Timoshenko and J. N. Goodier, *Theory of Elasticity*, 3rd ed.,
//!   McGraw-Hill 1970, §109, a closed book; the J series is also in
//!   <https://en.wikipedia.org/wiki/Torsion_constant>, and τmax follows from
//!   the same stress function by the differentiation above). The two limits
//!   check it: a square gives τmax = T/(0.208 b³) and a thin strip
//!   τmax = 3T/(a b²).
//! * Biaxial bending of a rectangle turned in the section plane: in the
//!   rectangle's own principal axes (u, v) the normal stress is
//!   σ = Mu v/Iu − Mv u/Iv, so the zero-stress line passes through the
//!   centroid along the direction (Mu Iv, Mv Iu) in (u, v) (the
//!   unsymmetric-bending formula of Euler–Bernoulli beam theory).
//! * Shear force: the shear stresses from Pilkey's shear functions
//!   (*sectionproperties*, R. van Leeuwen, MIT licence,
//!   <https://sectionproperties.readthedocs.io/en/stable/user_guide/theory.html>)
//!   integrate to the shear force, and on a rectangle with ν = 0 they are
//!   the parabola of beam theory, 3V/(2A) at the centroid.

#![allow(
    clippy::expect_used,
    clippy::cast_precision_loss,
    reason = "a fixture or a solve that fails should abort the test; sample counts are small"
)]

mod beam_support;
mod cross_section_support;

use std::f64::consts::{PI, TAU};

use beam_support::{assert_close, section_stress, POISSON};
use cross_section_support::{annulus, rectangle, relative};
use kofem_fem::beam::SectionForces;
use kofem_fem::FemError;

const NONE: SectionForces = SectionForces {
    axial: 0.0,
    shear_y: 0.0,
    shear_z: 0.0,
    torque: 0.0,
    moment_y: 0.0,
    moment_z: 0.0,
};

fn torque(moment: f64) -> SectionForces {
    SectionForces {
        torque: moment,
        ..NONE
    }
}

#[test]
fn torsion_of_a_disc_gives_t_r_over_j_at_its_surface() {
    let radius = 10.0;
    let disc = annulus(0.0, radius, 12, 96);
    let stress = section_stress(&disc.points, &disc.triangles, POISSON);
    let torsion_constant = stress.properties().torsion_constant;
    let exact = PI * radius.powi(4) / 2.0;
    assert!(
        relative(torsion_constant, exact) < 2e-3,
        "J = {torsion_constant}, πr⁴/2 = {exact}"
    );
    let moment = 1.0e5;
    for segment in [0, 7, 24, 61] {
        // On the mesh's own boundary vertices, which lie on the circle.
        let angle = TAU * f64::from(segment) / 96.0;
        let at = [radius * angle.cos(), radius * angle.sin()];
        let point = stress
            .stress_at(&torque(moment), at, 1e-9)
            .expect("a point on the surface");
        let [along_y, along_z] = point.shear;
        let magnitude = along_y.hypot(along_z);
        assert!(
            relative(magnitude, moment * radius / torsion_constant) < 5e-3,
            "|τ| = {magnitude} at {at:?}, T r/J = {}",
            moment * radius / torsion_constant
        );
        assert!(
            relative(magnitude, moment * radius / exact) < 5e-3,
            "|τ| = {magnitude} against the exact J"
        );
        // Tangential, turning with the torque: τ = (T/J)(−z, y).
        let tangential = (-along_y * at[1] + along_z * at[0]) / radius;
        assert!(
            relative(tangential, magnitude) < 1e-3,
            "τ is tangential, not radial"
        );
        assert_close(point.normal, 0.0, 1e-12, magnitude, "σ under pure torque");
        assert_close(
            point.von_mises,
            3.0_f64.sqrt() * magnitude,
            1e-12,
            magnitude,
            "von Mises of pure shear",
        );
    }
}

/// τmax / (T b / J) of a rectangle with sides `long` ≥ `short` (module docs).
fn rectangle_peak_factor(long: f64, short: f64) -> f64 {
    let series: f64 = (0..50)
        .map(|k| f64::from(2 * k + 1))
        .map(|n| 1.0 / (n * n * (n * PI * long / (2.0 * short)).cosh()))
        .sum();
    1.0 - 8.0 / (PI * PI) * series
}

/// Saint-Venant torsion constant of a solid rectangle by the series.
fn rectangle_torsion(long: f64, short: f64) -> f64 {
    let series: f64 = (0..50)
        .map(|k| f64::from(2 * k + 1))
        .map(|n| (n * PI * long / (2.0 * short)).tanh() / n.powi(5))
        .sum();
    short.powi(3) * long / 3.0 * (1.0 - 192.0 * short / (PI.powi(5) * long) * series)
}

#[test]
fn the_rectangle_series_has_the_classical_limits() {
    // Square: τmax = T/(α b³) with α = 0.208; thin strip: 3T/(a b²).
    let square = 1.0 / (rectangle_peak_factor(1.0, 1.0) / rectangle_torsion(1.0, 1.0));
    assert!((square - 0.208).abs() < 5e-4, "α = {square}");
    let strip = rectangle_peak_factor(1000.0, 1.0) / rectangle_torsion(1000.0, 1.0);
    assert!(relative(strip, 3.0 / 1000.0) < 1e-3, "{strip}");
}

#[test]
fn torsion_of_a_rectangle_peaks_at_the_middle_of_the_long_side() {
    let (long, short) = (30.0, 10.0);
    let section = rectangle([-long / 2.0, -short / 2.0], long, short, 48, 16);
    let stress = section_stress(&section.points, &section.triangles, POISSON);
    let moment = 1.0e5;
    let forces = torque(moment);
    // Walk the boundary: the long sides at z = ±b/2, the short ones at
    // y = ±a/2.
    let samples = 240;
    let mut boundary = Vec::new();
    for step in 0..=samples {
        let fraction = f64::from(step) / f64::from(samples);
        let along_long = -long / 2.0 + long * fraction;
        let along_short = -short / 2.0 + short * fraction;
        boundary.extend([
            [along_long, short / 2.0],
            [along_long, -short / 2.0],
            [long / 2.0, along_short],
            [-long / 2.0, along_short],
        ]);
    }
    let (peak_at, peak) = boundary
        .iter()
        .map(|&at| {
            let point = stress.stress_at(&forces, at, 1e-9).expect("on the edge");
            (at, point.shear[0].hypot(point.shear[1]))
        })
        .max_by(|lhs, rhs| lhs.1.total_cmp(&rhs.1))
        .expect("samples");
    assert!(
        peak_at[0].abs() <= long / f64::from(samples) + 1e-9
            && (peak_at[1].abs() - short / 2.0).abs() < 1e-9,
        "the peak sits at {peak_at:?}, not at the middle of a long side"
    );
    let expected =
        moment * short / rectangle_torsion(long, short) * rectangle_peak_factor(long, short);
    assert!(
        relative(peak, expected) < 0.02,
        "τmax = {peak}, the series gives {expected} (error {:.3} %)",
        100.0 * relative(peak, expected)
    );
}

#[test]
fn biaxial_bending_of_a_turned_rectangle_has_its_neutral_axis_at_the_theory_angle() {
    let (width, height) = (24.0, 8.0);
    let turn: f64 = 0.4;
    let (sin, cos) = turn.sin_cos();
    let mut section = rectangle([-width / 2.0, -height / 2.0], width, height, 24, 8);
    for point in section.points.as_chunks_mut::<2>().0 {
        let [along_u, along_v] = *point;
        *point = [cos * along_u - sin * along_v, sin * along_u + cos * along_v];
    }
    let stress = section_stress(&section.points, &section.triangles, POISSON);
    let forces = SectionForces {
        moment_y: 3.0e5,
        moment_z: -1.2e5,
        ..NONE
    };
    // The moment in the rectangle's axes u = (cos, sin), v = (−sin, cos),
    // and the zero-stress direction (Mu Iv, Mv Iu) turned back to (y, z).
    let moment_u = cos * forces.moment_y + sin * forces.moment_z;
    let moment_v = -sin * forces.moment_y + cos * forces.moment_z;
    let (inertia_u, inertia_v) = (width * height.powi(3) / 12.0, height * width.powi(3) / 12.0);
    let [du, dv] = [moment_u * inertia_v, moment_v * inertia_u];
    let length = du.hypot(dv);
    let direction = [
        (cos * du - sin * dv) / length,
        (sin * du + cos * dv) / length,
    ];
    let across = [-direction[1], direction[0]];

    let scale = (forces.moment_y.hypot(forces.moment_z) * width / inertia_v).abs();
    let at_centroid = stress.stress_at(&forces, [0.0, 0.0], 1e-9).expect("inside");
    assert_close(at_centroid.normal, 0.0, 1e-9, scale, "σ at the centroid");
    for distance in [-3.5, -1.0, 2.0, 3.5] {
        let on_line = [distance * direction[0], distance * direction[1]];
        let point = stress.stress_at(&forces, on_line, 1e-9).expect("inside");
        assert_close(point.normal, 0.0, 1e-9, scale, &format!("σ at {on_line:?}"));
        let off_line = [distance * across[0], distance * across[1]];
        let point = stress.stress_at(&forces, off_line, 1e-9).expect("inside");
        assert!(
            point.normal.abs() > 1e-3 * scale,
            "σ off the neutral axis at {off_line:?} is {}",
            point.normal
        );
    }
}

#[test]
fn shear_stresses_of_a_shear_force_integrate_to_it() {
    let (width, height) = (12.0, 20.0);
    let section = rectangle([-width / 2.0, -height / 2.0], width, height, 24, 40);
    let area = width * height;
    for poisson in [0.0, POISSON] {
        let stress = section_stress(&section.points, &section.triangles, poisson);
        for (forces, component) in [
            (
                SectionForces {
                    shear_y: 1_000.0,
                    ..NONE
                },
                0,
            ),
            (
                SectionForces {
                    shear_z: 1_000.0,
                    ..NONE
                },
                1,
            ),
        ] {
            // Midpoint rule on a 60 × 100 grid of cells.
            let (cells_y, cells_z) = (60, 100);
            let cell = area / f64::from(cells_y * cells_z);
            let mut total = [0.0; 2];
            for row in 0..cells_z {
                for column in 0..cells_y {
                    let at = [
                        -width / 2.0 + width * (f64::from(column) + 0.5) / f64::from(cells_y),
                        -height / 2.0 + height * (f64::from(row) + 0.5) / f64::from(cells_z),
                    ];
                    let point = stress.stress_at(&forces, at, 1e-9).expect("inside");
                    total[0] += cell * point.shear[0];
                    total[1] += cell * point.shear[1];
                }
            }
            assert!(
                relative(total[component], 1_000.0) < 2e-3,
                "ν = {poisson}: ∫τ dA = {total:?} for V = 1000 along {component}"
            );
            assert!(
                total[1 - component].abs() < 2.0,
                "ν = {poisson}: no shear across the force, got {total:?}"
            );
            if poisson == 0.0 {
                let centre = stress.stress_at(&forces, [0.0, 0.0], 1e-9).expect("inside");
                assert!(
                    relative(centre.shear[component], 1.5 * 1_000.0 / area) < 5e-3,
                    "τ at the centroid = {}, 3V/2A = {}",
                    centre.shear[component],
                    1.5 * 1_000.0 / area
                );
            }
        }
    }
}

#[test]
fn a_point_outside_the_section_is_refused() {
    let section = rectangle([-5.0, -5.0], 10.0, 10.0, 4, 4);
    let stress = section_stress(&section.points, &section.triangles, POISSON);
    let error = stress
        .stress_at(&torque(1.0), [5.5, 0.0], 0.1)
        .expect_err("refused");
    assert!(
        matches!(&error, FemError::Beam { reason } if reason.contains("outside the section")),
        "got {error:?}"
    );
    // Within the tolerance of the edge it is the edge's stress.
    let near = stress
        .stress_at(&torque(1.0), [5.05, 0.0], 0.1)
        .expect("within tolerance");
    let edge = stress
        .stress_at(&torque(1.0), [5.0, 0.0], 0.1)
        .expect("on the edge");
    assert_close(
        near.von_mises,
        edge.von_mises,
        1e-12,
        edge.von_mises,
        "von Mises",
    );
    for axis in 0..2 {
        assert_close(
            near.shear[axis],
            edge.shear[axis],
            1e-12,
            edge.von_mises,
            "τ",
        );
    }
}

/// Every resultant of the recovered stress over the section, about its
/// centroid: N, Vy, Vz, T, My, Mz, by the degree-2 triangle rule with interior
/// points (area coordinates (2/3, 1/6, 1/6) and permutations, weight 1/3),
/// exact for the quadratic integrands of a straight-sided triangle.
fn resultants(
    section: &cross_section_support::Section,
    stress: &kofem_fem::beam::SectionStress,
    forces: &SectionForces,
) -> [f64; 6] {
    let [y0, z0] = stress.properties().centroid;
    let mut total = [0.0; 6];
    for triangle in section.triangles.as_chunks::<3>().0 {
        let corners = triangle.map(|vertex| {
            [
                section.points[2 * vertex as usize],
                section.points[2 * vertex as usize + 1],
            ]
        });
        let area = 0.5
            * ((corners[1][0] - corners[0][0]) * (corners[2][1] - corners[0][1])
                - (corners[2][0] - corners[0][0]) * (corners[1][1] - corners[0][1]))
                .abs();
        for heavy in 0..3 {
            let weights: [f64; 3] = std::array::from_fn(|corner| {
                if corner == heavy {
                    2.0 / 3.0
                } else {
                    1.0 / 6.0
                }
            });
            let at: [f64; 2] = std::array::from_fn(|axis| {
                (0..3)
                    .map(|corner| weights[corner] * corners[corner][axis])
                    .sum::<f64>()
                    - [y0, z0][axis]
            });
            let point = stress.stress_at(forces, at, 1e-9).expect("inside");
            let [along_y, along_z] = at;
            let weight = area / 3.0;
            total[0] += weight * point.normal;
            total[1] += weight * point.shear[0];
            total[2] += weight * point.shear[1];
            total[3] += weight * (along_y * point.shear[1] - along_z * point.shear[0]);
            total[4] += weight * along_z * point.normal;
            total[5] -= weight * along_y * point.normal;
        }
    }
    total
}

#[test]
fn the_stress_of_an_unsymmetric_section_integrates_back_to_its_section_forces() {
    // An equal-leg angle, 12 × 12 with 2 mm legs: its shear centre sits at
    // the legs' corner, away from the centroid, so a shear force through the
    // centroid also twists the section about the shear centre.
    let angle = cross_section_support::cells([0.0, 0.0], 0.5, 24, 24, |along_y, along_z| {
        along_y < 2.0 || along_z < 2.0
    });
    let stress = section_stress(&angle.points, &angle.triangles, POISSON);
    let cases = [
        SectionForces {
            shear_y: 1_000.0,
            ..NONE
        },
        SectionForces {
            shear_z: -700.0,
            ..NONE
        },
        SectionForces {
            torque: 5_000.0,
            ..NONE
        },
        SectionForces {
            axial: 2_000.0,
            shear_y: 300.0,
            shear_z: 400.0,
            torque: -1_500.0,
            moment_y: 8_000.0,
            moment_z: -6_000.0,
        },
    ];
    for forces in cases {
        let expected = [
            forces.axial,
            forces.shear_y,
            forces.shear_z,
            forces.torque,
            forces.moment_y,
            forces.moment_z,
        ];
        let measured = resultants(&angle, &stress, &forces);
        let force_scale = 1_000.0_f64;
        for (component, name) in ["N", "Vy", "Vz", "T", "My", "Mz"].iter().enumerate() {
            // Forces against 1000 N, moments against 1000 N times the 12 mm leg.
            let scale = if (1..3).contains(&component) || component == 0 {
                force_scale
            } else {
                force_scale * 12.0
            };
            assert_close(
                measured[component],
                expected[component],
                0.01,
                scale,
                &format!("{name} for {forces:?}"),
            );
        }
    }
}
