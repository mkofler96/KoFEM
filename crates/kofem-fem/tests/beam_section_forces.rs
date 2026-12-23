// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Section forces of a solved beam (KOF-551) against statics. A cantilever
//! is statically determinate, so its internal forces follow from equilibrium
//! of the part beyond the cut: under a tip force F along y the shear is
//! Vy = F and the bending moment Mz(x) = F (L − x), and the bending stress at
//! the clamp's extreme fibre is M c / I (Euler–Bernoulli beam theory; C. A.
//! Felippa, *Introduction to Finite Element Methods*, ch. 12 "Variational
//! Formulation of Bar Element" and ch. 13, University of Colorado,
//! <https://www.colorado.edu/engineering/CAS/courses.d/IFEM.d/>).
//!
//! Sign convention: the forces and moments act on the face whose outward
//! normal is +x, in the section's (y, z) axes, so My = ∫ z σ dA and
//! Mz = −∫ y σ dA.

#![allow(
    clippy::expect_used,
    clippy::cast_precision_loss,
    reason = "a fixture or a solve that fails should abort the test; element counts are small"
)]

mod beam_support;
mod cross_section_support;

use beam_support::{assert_close, section_stress, Cantilever, POISSON};
use cross_section_support::rectangle;
use kofem_fem::beam::{beam_section_forces, SectionForces, BEAM_NODE_DOFS};
use kofem_fem::FemError;

/// A 20 × 10 rectangle (20 along y) centred on the origin.
fn plank() -> kofem_fem::beam::SectionStress {
    let section = rectangle([-10.0, -5.0], 20.0, 10.0, 16, 8);
    section_stress(&section.points, &section.triangles, POISSON)
}

#[test]
fn a_cantilever_under_tip_shear_has_m_of_x_equal_to_f_times_l_minus_x() {
    let (length, force, count) = (100.0, 250.0, 5);
    let stress = plank();
    let beam = Cantilever::solve(&stress, length, count, [0.0, force, 0.0, 0.0, 0.0, 0.0]);
    let forces = beam_section_forces(&beam.mesh, &beam.dofs).expect("section forces");
    assert_eq!(forces.len(), count);
    let scale = force * length;
    for (element, ends) in forces.iter().enumerate() {
        for (end, section) in ends.iter().enumerate() {
            let station = length * (element + end) as f64 / count as f64;
            let what = format!("element {element}, end {end} (x = {station})");
            assert_close(
                section.shear_y,
                force,
                1e-9,
                force,
                &format!("Vy at {what}"),
            );
            assert_close(
                section.moment_z,
                force * (length - station),
                1e-9,
                scale,
                &format!("Mz at {what}"),
            );
            for (value, name) in [
                (section.axial, "N"),
                (section.shear_z, "Vz"),
                (section.torque, "T"),
                (section.moment_y, "My"),
            ] {
                assert_close(value, 0.0, 1e-9, scale, &format!("{name} at {what}"));
            }
        }
    }
}

#[test]
fn a_tip_force_along_z_gives_vz_and_a_negative_my() {
    // The part beyond the cut carries F e_z at lever (L − x) e_x, so the face
    // takes the moment (L − x) e_x × F e_z = −F (L − x) e_y.
    let (length, force) = (80.0, 40.0);
    let beam = Cantilever::solve(&plank(), length, 4, [0.0, 0.0, force, 0.0, 0.0, 0.0]);
    let forces = beam_section_forces(&beam.mesh, &beam.dofs).expect("section forces");
    let clamp = forces[0][0];
    assert_close(clamp.shear_z, force, 1e-9, force, "Vz at the clamp");
    assert_close(
        clamp.moment_y,
        -force * length,
        1e-9,
        force * length,
        "My at the clamp",
    );
    assert_close(clamp.moment_z, 0.0, 1e-9, force * length, "Mz at the clamp");
}

#[test]
fn axial_force_and_torque_are_constant_along_the_beam() {
    let (axial, torque) = (1_000.0, 5_000.0);
    let beam = Cantilever::solve(&plank(), 60.0, 3, [axial, 0.0, 0.0, torque, 0.0, 0.0]);
    let forces = beam_section_forces(&beam.mesh, &beam.dofs).expect("section forces");
    for ends in &forces {
        for section in ends {
            assert_close(section.axial, axial, 1e-9, axial, "N");
            assert_close(section.torque, torque, 1e-9, torque, "T");
        }
    }
}

#[test]
fn the_extreme_fibre_stress_at_the_clamp_is_m_c_over_i() {
    let (length, force) = (100.0, 250.0);
    let stress = plank();
    let beam = Cantilever::solve(&stress, length, 5, [0.0, force, 0.0, 0.0, 0.0, 0.0]);
    let forces = beam_section_forces(&beam.mesh, &beam.dofs).expect("section forces");
    let clamp: SectionForces = forces[0][0];
    let inertia = 10.0 * 20.0_f64.powi(3) / 12.0;
    let expected = force * length * 10.0 / inertia;
    // σ = −Mz y / Iz: tension on the side away from the load (y = −c).
    let tension = stress
        .stress_at(&clamp, [-10.0, 0.0], 1e-9)
        .expect("a point on the section's edge");
    let compression = stress
        .stress_at(&clamp, [10.0, 3.0], 1e-9)
        .expect("a point on the section's edge");
    assert_close(tension.normal, expected, 1e-9, expected, "σ at y = −c");
    assert_close(compression.normal, -expected, 1e-9, expected, "σ at y = +c");
}

#[test]
fn the_clamp_reaction_balances_the_section_forces_at_the_clamp() {
    // The reaction is the support's force on the beam: minus the section
    // forces on the clamp's +x face, so it carries the whole tip load.
    let (length, force) = (100.0, 250.0);
    let beam = Cantilever::solve(&plank(), length, 5, [0.0, force, -force, 0.0, 0.0, 0.0]);
    let summary = kofem_fem::beam::beam_reactions(
        &beam.mesh,
        &beam.dofs,
        &beam.forces,
        &owners(beam.mesh.vertex_count(), &beam.fixed),
        1,
    )
    .expect("reactions");
    let clamp = &summary.supports[0];
    let forces = beam_section_forces(&beam.mesh, &beam.dofs).expect("section forces")[0][0];
    let scale = force * length;
    assert_close(
        clamp.force[1],
        -forces.shear_y,
        1e-9,
        force,
        "reaction along y",
    );
    assert_close(
        clamp.force[2],
        -forces.shear_z,
        1e-9,
        force,
        "reaction along z",
    );
    assert_close(
        clamp.moment[1],
        -forces.moment_y,
        1e-9,
        scale,
        "reaction moment about y",
    );
    assert_close(
        clamp.moment[2],
        -forces.moment_z,
        1e-9,
        scale,
        "reaction moment about z",
    );
    assert_close(
        clamp.force[1],
        -force,
        1e-9,
        force,
        "the clamp carries the tip load",
    );
    assert_eq!(summary.applied, [0.0, force, -force]);
}

#[test]
fn section_forces_refuse_a_displacement_vector_of_the_wrong_length() {
    let beam = Cantilever::solve(&plank(), 10.0, 2, [0.0, 1.0, 0.0, 0.0, 0.0, 0.0]);
    let short = &beam.dofs[..beam.dofs.len() - 1];
    let error = beam_section_forces(&beam.mesh, short).expect_err("refused");
    assert!(
        matches!(error, FemError::DisplacementLength { .. }),
        "got {error:?}"
    );
}

/// The support index (0) of each fixed DOF, −1 elsewhere.
fn owners(vertex_count: usize, fixed: &[u32]) -> Vec<i32> {
    let mut owners = vec![-1; BEAM_NODE_DOFS * vertex_count];
    for &dof in fixed {
        owners[dof as usize] = 0;
    }
    owners
}
