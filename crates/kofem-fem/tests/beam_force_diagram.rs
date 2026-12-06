// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The section-force diagram of a solved beam region (KOF-552): N, Vy, Vz,
//! T, My and Mz at both ends of every element along the axis, from the
//! region's axis nodes, its section face and its displacements, as the
//! Results panel draws it.
//!
//! The model is a cantilever along x, 100 long on a 20 (y) × 10 (z)
//! section, clamped at x = 0 and loaded at its tip by a pull, two
//! transverse forces and a torque. Statics of the free part beyond a cut
//! at x (R. C. Hibbeler, *Mechanics of Materials*, ch. 1 and 6, a closed
//! book; the same derivation in the open text of Felippa, *Introduction to
//! Finite Element Methods*, ch. 13,
//! <https://www.colorado.edu/engineering/CAS/courses.d/IFEM.d/>) give the
//! section forces on the face whose outward normal is +x: N, Vy, Vz and T
//! equal the tip loads everywhere, and the moments are the tip forces times
//! their lever arm L − x: My = −Fz·(L − x) and Mz = Fy·(L − x).

#![allow(
    clippy::expect_used,
    clippy::cast_precision_loss,
    reason = "test assertions; small structured meshes"
)]

mod beam_support;
mod cross_section_support;

use beam_support::{assert_close, section_stress, Cantilever, POISSON, YOUNG};
use cross_section_support::{rectangle, SETTINGS};
use kofem_fem::beam::{beam_force_diagram, SolvedBeam};

const LENGTH: f64 = 100.0;
const ELEMENTS: usize = 10;
const PULL: f64 = 300.0;
const SHEAR_Y: f64 = 50.0;
const SHEAR_Z: f64 = -20.0;
const TORQUE: f64 = 1000.0;
/// The relative tolerance the app's beam solve stops at
/// (web/src/lib/solve/coupledRust.ts).
const SOLVE_TOLERANCE: f64 = 1e-10;

/// The 20 × 10 section centred on the axis, as a face at x = 0 and as the
/// cantilever's section.
fn section_face() -> (Vec<f64>, Vec<u32>, Vec<f64>) {
    let flat = rectangle([-10.0, -5.0], 20.0, 10.0, 20, 10);
    let vertices = flat
        .points
        .as_chunks::<2>()
        .0
        .iter()
        .flat_map(|&[across, up]| [0.0, across, up])
        .collect();
    (vertices, flat.triangles, flat.points)
}

#[test]
fn a_tip_loaded_cantilever_has_its_statics_section_forces_along_the_axis() {
    // Centred on the axis y = z = 0.
    let flat = rectangle([-10.0, -5.0], 20.0, 10.0, 20, 10);
    let cantilever = Cantilever::solve(
        &section_stress(&flat.points, &flat.triangles, POISSON),
        LENGTH,
        ELEMENTS,
        [PULL, SHEAR_Y, SHEAR_Z, TORQUE, 0.0, 0.0],
    );
    // The section face at the clamp, x = 0.
    let section_vertices: Vec<f64> = flat
        .points
        .as_chunks::<2>()
        .0
        .iter()
        .flat_map(|&[across, up]| [0.0, across, up])
        .collect();
    let diagram = beam_force_diagram(
        &SolvedBeam {
            axis_points: cantilever.mesh.vertices().as_flattened(),
            section_vertices: &section_vertices,
            section_triangles: &flat.triangles,
            young: YOUNG,
            poisson: POISSON,
            dofs: &cantilever.dofs,
        },
        SETTINGS,
        SOLVE_TOLERANCE,
    )
    .expect("a valid beam");

    assert_eq!(diagram.stations.len(), ELEMENTS + 1);
    assert_eq!(diagram.forces.len(), ELEMENTS);
    assert_eq!(diagram.axes[0], [1.0, 0.0, 0.0]);
    assert_eq!(diagram.axes[1], [0.0, 1.0, 0.0]);
    assert_eq!(diagram.axes[2], [0.0, 0.0, 1.0]);
    let moment_scale = SHEAR_Y.abs() * LENGTH;
    for (element, ends) in diagram.forces.iter().enumerate() {
        for (end, forces) in ends.iter().enumerate() {
            let along = diagram.stations[element + end];
            assert_close(
                along,
                LENGTH * (element + end) as f64 / ELEMENTS as f64,
                1e-12,
                LENGTH,
                "station",
            );
            let arm = LENGTH - along;
            let what = |name: &str| format!("{name} at x = {along}");
            assert_close(forces.axial, PULL, 1e-6, PULL, &what("N"));
            assert_close(forces.shear_y, SHEAR_Y, 1e-6, PULL, &what("Vy"));
            assert_close(forces.shear_z, SHEAR_Z, 1e-6, PULL, &what("Vz"));
            assert_close(forces.torque, TORQUE, 1e-6, TORQUE, &what("T"));
            assert_close(
                forces.moment_y,
                -SHEAR_Z * arm,
                1e-6,
                moment_scale,
                &what("My"),
            );
            assert_close(
                forces.moment_z,
                SHEAR_Y * arm,
                1e-6,
                moment_scale,
                &what("Mz"),
            );
        }
    }
}

#[test]
fn a_diagram_needs_six_displacements_per_axis_node() {
    let flat = rectangle([-10.0, -5.0], 20.0, 10.0, 4, 2);
    let section_vertices: Vec<f64> = flat
        .points
        .as_chunks::<2>()
        .0
        .iter()
        .flat_map(|&[across, up]| [0.0, across, up])
        .collect();
    let axis = [0.0, 0.0, 0.0, LENGTH, 0.0, 0.0];
    let error = beam_force_diagram(
        &SolvedBeam {
            axis_points: &axis,
            section_vertices: &section_vertices,
            section_triangles: &flat.triangles,
            young: YOUNG,
            poisson: POISSON,
            dofs: &[0.0; 6],
        },
        SETTINGS,
        SOLVE_TOLERANCE,
    )
    .expect_err("one node's displacements for two nodes");
    assert!(
        error
            .to_string()
            .contains("6 displacements for 2 axis nodes"),
        "{error}"
    );
}

#[test]
fn forces_the_loads_do_not_cause_are_zero_below_the_solve_tolerance() {
    let (vertices, triangles, points) = section_face();
    // Pushed along y only: N, Vz, T and My are rounding of the solve.
    let cantilever = Cantilever::solve(
        &section_stress(&points, &triangles, POISSON),
        LENGTH,
        ELEMENTS,
        [0.0, SHEAR_Y, 0.0, 0.0, 0.0, 0.0],
    );
    let diagram = beam_force_diagram(
        &SolvedBeam {
            axis_points: cantilever.mesh.vertices().as_flattened(),
            section_vertices: &vertices,
            section_triangles: &triangles,
            young: YOUNG,
            poisson: POISSON,
            dofs: &cantilever.dofs,
        },
        SETTINGS,
        SOLVE_TOLERANCE,
    )
    .expect("a valid beam");
    for forces in diagram.forces.iter().flatten() {
        assert_eq!(
            [forces.axial, forces.shear_z, forces.torque, forces.moment_y],
            [0.0; 4],
            "{forces:?}"
        );
        assert_close(forces.shear_y, SHEAR_Y, 1e-6, SHEAR_Y, "Vy");
    }
    // The tip's own moment is zero by statics, and stays as solved there.
    let clamp = diagram.forces[0][0].moment_z;
    assert_close(clamp, SHEAR_Y * LENGTH, 1e-6, SHEAR_Y * LENGTH, "Mz");
}

#[test]
fn a_solve_tolerance_outside_zero_to_one_is_refused() {
    let (vertices, triangles, _) = section_face();
    let axis = [0.0, 0.0, 0.0, LENGTH, 0.0, 0.0];
    for tolerance in [0.0, -1e-10, 1.0, f64::NAN] {
        let error = beam_force_diagram(
            &SolvedBeam {
                axis_points: &axis,
                section_vertices: &vertices,
                section_triangles: &triangles,
                young: YOUNG,
                poisson: POISSON,
                dofs: &[0.0; 12],
            },
            SETTINGS,
            tolerance,
        )
        .expect_err("not a relative tolerance");
        assert!(
            error.to_string().contains("solve tolerance"),
            "{tolerance}: {error}"
        );
    }
}
