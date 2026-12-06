// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The section-force diagram of a solved beam region (KOF-552): N, Vy, Vz,
//! T, My and Mz at both ends of every element along its axis, as the
//! Results panel draws them and the analysis report lists them.
//!
//! The forces are the elements' own ([`beam_section_forces`]), so a jump
//! between two elements where a load acts stays a jump. Each element's
//! forces vary linearly between its ends (loads act at nodes only), so the
//! two ends of every element are the whole diagram.
//!
//! The solve stops once its residual is below its relative tolerance,
//! ‖K·u − f‖ ≤ tol·‖f‖, so every end force K·u carries an error of that
//! share of the forces the beam carries. A section force below it is the
//! solve's rounding, not an effect of the loads, and the diagram gives it
//! as zero. Moments are compared with the largest force times the beam's
//! length.

use crate::beam::element::beam_error;
use crate::beam::section_forces::{beam_section_forces, SectionForces};
use crate::beam::surface_display::{axis_beam, AxisBeam, SolvedBeam};
use crate::cg::CgSettings;
use crate::error::FemError;

/// A beam region's section forces along its axis.
#[derive(Debug, Clone, PartialEq)]
pub struct ForceDiagram {
    /// Each axis node's distance from the first, along the axis.
    pub stations: Vec<f64>,
    /// The section forces at the start and end of each element, element k
    /// running from station k to station k + 1.
    pub forces: Vec<[SectionForces; 2]>,
    /// The beam axis x and the section's y and z, as rows in model axes:
    /// the axes the forces are given in.
    pub axes: [[f64; 3]; 3],
}

/// The section-force diagram of `input`, solved to the relative
/// `solve_tolerance`.
///
/// # Errors
/// [`FemError::Beam`] for a `solve_tolerance` outside (0, 1);
/// as [`crate::beam::beam_shape`]: fewer than two axis nodes, dofs that are
/// not six per axis node, or a section face that is not a valid section.
pub fn beam_force_diagram(
    input: &SolvedBeam,
    settings: CgSettings,
    solve_tolerance: f64,
) -> Result<ForceDiagram, FemError> {
    if !(solve_tolerance > 0.0 && solve_tolerance < 1.0) {
        return Err(beam_error(format!(
            "the solve tolerance must be a relative tolerance between 0 and 1, got {solve_tolerance}"
        )));
    }
    let AxisBeam {
        axes,
        length,
        mesh,
        stations,
        ..
    } = axis_beam(input, settings)?;
    let forces = beam_section_forces(&mesh, input.dofs)?;
    let force_scale = forces
        .iter()
        .flatten()
        .flat_map(|end| {
            let [axial, shear_y, shear_z, torque, moment_y, moment_z] = end.to_array();
            [
                axial,
                shear_y,
                shear_z,
                torque / length,
                moment_y / length,
                moment_z / length,
            ]
        })
        .fold(0.0, |largest: f64, value| largest.max(value.abs()));
    let force_floor = solve_tolerance * force_scale;
    let moment_floor = force_floor * length;
    let above = |value: f64, floor: f64| if value.abs() < floor { 0.0 } else { value };
    let forces = forces
        .into_iter()
        .map(|ends| {
            ends.map(|end| SectionForces {
                axial: above(end.axial, force_floor),
                shear_y: above(end.shear_y, force_floor),
                shear_z: above(end.shear_z, force_floor),
                torque: above(end.torque, moment_floor),
                moment_y: above(end.moment_y, moment_floor),
                moment_z: above(end.moment_z, moment_floor),
            })
        })
        .collect();
    Ok(ForceDiagram {
        stations,
        forces,
        axes,
    })
}
