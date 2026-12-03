// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Section forces at the ends of every beam element, and the support
//! reactions of a beam solve.
//!
//! An element's end forces are its stiffness times its end displacements,
//! f = K·u (C. A. Felippa, *Introduction to Finite Element Methods*, ch. 13,
//! University of Colorado,
//! <https://www.colorado.edu/engineering/CAS/courses.d/IFEM.d/>). The
//! section forces are the stress resultants on the face whose outward normal
//! is +x, in the section's (y, z) axes: at end 1 that face is the element's
//! own, so they are the end force there; at end 0 the element's face points
//! along −x, so they are minus the end force. With loads only at the nodes
//! the element is exact and its section forces vary linearly between its
//! ends (N, V and T constant, M linear).

use crate::beam::element::checked_axes;
use crate::beam::element::checked_stiffness;
use crate::beam::mesh::BeamMesh;
use crate::beam::solve::{assemble_beam_stiffness, BEAM_NODE_DOFS};
use crate::beam::PrincipalAxes;
use crate::error::FemError;
use crate::reactions::{nodal_residual, summarize_reactions, ReactionSummary};

/// The stress resultants on a cut through a beam, on the face whose outward
/// normal is +x, in the section's axes.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SectionForces {
    /// N = ∫σx dA, positive in tension.
    pub axial: f64,
    /// Vy = ∫τxy dA.
    pub shear_y: f64,
    /// Vz = ∫τxz dA.
    pub shear_z: f64,
    /// T about the beam axis x.
    pub torque: f64,
    /// My = ∫z σx dA, about y.
    pub moment_y: f64,
    /// Mz = −∫y σx dA, about z.
    pub moment_z: f64,
}

impl SectionForces {
    fn from_array([axial, shear_y, shear_z, torque, moment_y, moment_z]: [f64; 6]) -> Self {
        Self {
            axial,
            shear_y,
            shear_z,
            torque,
            moment_y,
            moment_z,
        }
    }

    fn to_array(self) -> [f64; 6] {
        [
            self.axial,
            self.shear_y,
            self.shear_z,
            self.torque,
            self.moment_y,
            self.moment_z,
        ]
    }

    /// The section forces at `fraction` (0 at `self`, 1 at `other`) along an
    /// element loaded only at its ends, where every one varies linearly.
    #[must_use]
    pub fn interpolate(self, other: Self, fraction: f64) -> Self {
        let [from, to] = [self.to_array(), other.to_array()];
        Self::from_array(std::array::from_fn(|k| {
            from[k] + fraction * (to[k] - from[k])
        }))
    }
}

/// The axes of `element` as rows: the beam axis x, the section's y and z.
pub(crate) fn section_axes(mesh: &BeamMesh, element: usize) -> [[f64; 3]; 3] {
    // The section's own axes are its principal axes turned back by their
    // angle, so a zero angle gives (x, y, z).
    let unturned = PrincipalAxes {
        angle: 0.0,
        ..mesh.section(element).principal()
    };
    checked_axes(mesh.ends(element), mesh.section_y(element), unturned)
}

/// The section forces at end 0 and end 1 of every element of `mesh` from
/// the solved `dofs` (six per vertex: u, v, w, θx, θy, θz).
///
/// # Errors
/// [`FemError::DisplacementLength`] when `dofs` is not six per vertex;
/// [`FemError::NonFinite`] for a displacement that is not finite.
pub fn beam_section_forces(
    mesh: &BeamMesh,
    dofs: &[f64],
) -> Result<Vec<[SectionForces; 2]>, FemError> {
    let count = BEAM_NODE_DOFS * mesh.vertex_count();
    if dofs.len() != count {
        return Err(FemError::DisplacementLength {
            len: dofs.len(),
            count,
        });
    }
    if let Some(&value) = dofs.iter().find(|value| !value.is_finite()) {
        return Err(FemError::NonFinite {
            what: "a beam displacement",
            value,
        });
    }
    Ok(mesh
        .elements()
        .iter()
        .enumerate()
        .map(|(element, nodes)| {
            let stiffness = checked_stiffness(
                mesh.ends(element),
                mesh.section_y(element),
                mesh.section(element),
                mesh.material(element),
            );
            let displacement: Vec<f64> = nodes
                .iter()
                .flat_map(|&node| {
                    let at = BEAM_NODE_DOFS * node as usize;
                    dofs[at..at + BEAM_NODE_DOFS].iter().copied()
                })
                .collect();
            let end_force: Vec<f64> = stiffness
                .iter()
                .map(|row| {
                    row.iter()
                        .zip(&displacement)
                        .map(|(stiffness, value)| stiffness * value)
                        .sum()
                })
                .collect();
            let axes = section_axes(mesh, element);
            let local = |end: usize, sign: f64| {
                let at = BEAM_NODE_DOFS * end;
                let project = |offset: usize, axis: &[f64; 3]| {
                    sign * (0..3)
                        .map(|k| axis[k] * end_force[at + offset + k])
                        .sum::<f64>()
                };
                SectionForces::from_array([
                    project(0, &axes[0]),
                    project(0, &axes[1]),
                    project(0, &axes[2]),
                    project(3, &axes[0]),
                    project(3, &axes[1]),
                    project(3, &axes[2]),
                ])
            };
            [local(0, -1.0), local(1, 1.0)]
        })
        .collect())
}

/// The reaction of every support of a beam solve, summed per support as for
/// the solid and shell paths ([`summarize_reactions`]): `forces` holds the
/// applied loads (six per vertex), `owners` the support (0..`supports`) that
/// holds each DOF or −1.
///
/// # Errors
/// As [`nodal_residual`] and [`summarize_reactions`]: vectors that are not
/// six per vertex, or an owner outside −1..`supports`.
pub fn beam_reactions(
    mesh: &BeamMesh,
    dofs: &[f64],
    forces: &[f64],
    owners: &[i32],
    supports: usize,
) -> Result<ReactionSummary, FemError> {
    let reactions = nodal_residual(&assemble_beam_stiffness(mesh), dofs, forces)?;
    summarize_reactions(mesh.vertices(), &reactions, forces, owners, supports)
}
