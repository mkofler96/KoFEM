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

/// The section-force diagram of `input`.
///
/// # Errors
/// As [`crate::beam::beam_shape`]: fewer than two axis nodes, dofs that are
/// not six per axis node, or a section face that is not a valid section.
pub fn beam_force_diagram(
    input: &SolvedBeam,
    settings: CgSettings,
) -> Result<ForceDiagram, FemError> {
    let AxisBeam {
        axes,
        mesh,
        stations,
        ..
    } = axis_beam(input, settings)?;
    Ok(ForceDiagram {
        forces: beam_section_forces(&mesh, input.dofs)?,
        stations,
        axes,
    })
}
