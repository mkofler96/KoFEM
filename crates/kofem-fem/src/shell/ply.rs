// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Ply stresses and failure indices of laminate facets (KOF-439): what a
//! composite engineer checks in place of von Mises, which does not apply to
//! a layup.
//!
//! Each ply's stress follows classical lamination theory: the facet's
//! membrane strain ε⁰ and curvature κ at its centroid (as
//! [`shell_von_mises`](crate::shell::shell_von_mises) samples them) give
//! ε(z) = ε⁰ + z·κ, turned into the ply's material axes, ε₁₂ = Tᵀ·ε, and
//! σ₁₂ = Q·ε₁₂ with the ply's reduced stiffness (R. M. Jones, *Mechanics of
//! Composite Materials*, 2nd ed., 1999, §4.2, a closed source; the same
//! relations are in the open NASA RP-1351, M. Nettles, "Basic mechanics of
//! laminated composite plates", 1994, <https://ntrs.nasa.gov/citations/19950009349>,
//! and D. Roylance, "Laminated composite plates", MIT 2000,
//! <https://web.mit.edu/course/3/3.11/www/modules/laminates.pdf>). The
//! criteria are in [`Strengths`].
//!
//! Results are flat for the WASM side: facet × ply × surface × component,
//! with `ply_start[f]..ply_start[f + 1]` the plies of facet `f` in the flat
//! ply numbering. A homogeneous facet has no plies; its stress is
//! [`shell_von_mises`](crate::shell::shell_von_mises)'s.

use crate::count::index_as_u32;
use crate::error::{FemError, SectionError};
use crate::shell::laminate::{Laminate, Strengths};
use crate::shell::mesh::ShellMesh;
use crate::shell::stress::{check_length, FacetKinematics};

/// The bottom or top surface of a ply: its lower or upper z along the facet
/// normal. Results list the bottom first.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlySurface {
    Bottom,
    Top,
}

const SURFACES: [PlySurface; 2] = [PlySurface::Bottom, PlySurface::Top];

/// Ply stresses of a whole mesh.
#[derive(Debug, Clone, PartialEq)]
pub struct PlyStresses {
    /// One entry per facet and one more: facet `f` holds the flat plies
    /// `ply_start[f]..ply_start[f + 1]`, the first at the bottom.
    pub ply_start: Vec<u32>,
    /// [σ1, σ2, τ12] in the ply's material axes, at index
    /// `((ply_start[f] + ply)·2 + surface)·3 + component`, the bottom surface
    /// first.
    pub values: Vec<f64>,
}

/// The worst ply and surface of one facet under one criterion.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Worst {
    /// The largest max-stress index, or the least Tsai–Wu reserve factor.
    pub value: f64,
    /// The ply within the facet, 0 at the bottom.
    pub ply: u32,
    pub surface: PlySurface,
}

/// A laminate facet's worst ply and surface under each criterion.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct FailureEnvelope {
    pub max_stress: Worst,
    /// By the reserve factor, the margin the load has to the Tsai–Wu
    /// surface: the polynomial itself does not rank states by that margin.
    pub tsai_wu: Worst,
}

/// Failure indices of a whole mesh.
#[derive(Debug, Clone, PartialEq)]
pub struct PlyFailure {
    /// As in [`PlyStresses::ply_start`].
    pub ply_start: Vec<u32>,
    /// [max-stress index, Tsai–Wu index, Tsai–Wu reserve factor] at the
    /// same index as [`PlyStresses::values`]: index 0 is no stress and 1
    /// failure, and the reserve factor is +∞ for no stress.
    pub values: Vec<f64>,
    /// Per facet; `None` for a homogeneous facet, which has no plies.
    pub envelope: Vec<Option<FailureEnvelope>>,
}

/// σ1, σ2 and τ12 at the bottom and top of every ply of every laminate facet,
/// in the ply's material axes, from the facet's membrane strain and
/// curvature at its centroid.
///
/// # Errors
/// [`FemError::DisplacementLength`] when `dofs` is not 6 per vertex,
/// [`FemError::PlyCount`] when the plies of all facets do not fit in `u32`,
/// and [`FemError::NonFiniteStress`] naming the first facet with a stress that
/// is not finite.
pub fn shell_ply_stresses(mesh: &ShellMesh, dofs: &[f64]) -> Result<PlyStresses, FemError> {
    check_length(mesh, dofs)?;
    let axes = mesh.drilling_normals();
    let mut ply_start = Vec::with_capacity(mesh.triangles().len() + 1);
    let mut values = Vec::new();
    let mut plies = 0_usize;
    for triangle in 0..mesh.triangles().len() {
        ply_start.push(u32::try_from(plies).map_err(|_| FemError::PlyCount { count: plies })?);
        let Some((laminate, angle)) = mesh.laminate(triangle) else {
            continue;
        };
        let strain = FacetKinematics::at(mesh, &axes, dofs, triangle, [1.0 / 3.0, 1.0 / 3.0]);
        for stress in facet_ply_stresses(laminate, angle, &strain) {
            if let Some(&value) = stress.iter().find(|value| !value.is_finite()) {
                return Err(FemError::NonFiniteStress { triangle, value });
            }
            values.extend(stress);
        }
        plies += laminate.plies().len();
    }
    ply_start.push(u32::try_from(plies).map_err(|_| FemError::PlyCount { count: plies })?);
    Ok(PlyStresses { ply_start, values })
}

/// The max-stress index, the Tsai–Wu index and the Tsai–Wu reserve factor at
/// the bottom and top of every ply of every laminate facet, with each
/// facet's worst ply and surface.
///
/// # Errors
/// [`SectionError::MissingStrengths`] naming the first ply, in facet order,
/// whose lamina has no strengths, and the errors of [`shell_ply_stresses`].
pub fn shell_ply_failure(mesh: &ShellMesh, dofs: &[f64]) -> Result<PlyFailure, FemError> {
    let strengths = ply_strengths(mesh)?;
    let PlyStresses { ply_start, values } = shell_ply_stresses(mesh, dofs)?;
    let mut criteria = Vec::with_capacity(values.len());
    for (stress, strength) in values
        .as_chunks::<3>()
        .0
        .iter()
        .zip(strengths.iter().flat_map(|&strength| [strength; 2]))
    {
        criteria.extend([
            strength.max_stress(*stress),
            strength.tsai_wu(*stress),
            strength.tsai_wu_reserve(*stress),
        ]);
    }
    let envelope = ply_start
        .windows(2)
        .map(|span| envelope(&criteria, span[0] as usize, span[1] as usize))
        .collect();
    Ok(PlyFailure {
        ply_start,
        values: criteria,
        envelope,
    })
}

/// The strengths of every ply of every laminate facet, in the flat ply
/// order, refusing a ply without them.
fn ply_strengths(mesh: &ShellMesh) -> Result<Vec<Strengths>, FemError> {
    let mut strengths = Vec::new();
    for triangle in 0..mesh.triangles().len() {
        let Some((laminate, _)) = mesh.laminate(triangle) else {
            continue;
        };
        for (ply, layer) in laminate.plies().iter().enumerate() {
            let strength = layer
                .lamina
                .strengths()
                .ok_or(SectionError::MissingStrengths {
                    lamina: layer.lamina.index(),
                    triangle,
                    ply,
                })?;
            strengths.push(*strength);
        }
    }
    Ok(strengths)
}

/// The worst entry of the flat plies `start..end`; ties go to the first, the
/// lower ply and surface.
fn envelope(criteria: &[f64], start: usize, end: usize) -> Option<FailureEnvelope> {
    if start == end {
        return None;
    }
    let entries = criteria[6 * start..6 * end].as_chunks::<3>().0;
    let locate = |entry: usize, value: f64| Worst {
        value,
        // Below the flat ply count, which `shell_ply_stresses` held to u32.
        ply: index_as_u32(entry / 2),
        surface: SURFACES[entry % 2],
    };
    let mut max_stress = locate(0, entries[0][0]);
    let mut tsai_wu = locate(0, entries[0][2]);
    for (entry, &[index, _, reserve]) in entries.iter().enumerate().skip(1) {
        if index > max_stress.value {
            max_stress = locate(entry, index);
        }
        if reserve < tsai_wu.value {
            tsai_wu = locate(entry, reserve);
        }
    }
    Some(FailureEnvelope {
        max_stress,
        tsai_wu,
    })
}

/// [σ1, σ2, τ12] at the bottom and top of each ply, bottom ply first. The
/// first ply starts at z = −h/2, on the side opposite the facet normal, and
/// each ply's fibre lies at `angle` plus its own angle from the facet's e1.
fn facet_ply_stresses(laminate: &Laminate, angle: f64, strain: &FacetKinematics) -> Vec<[f64; 3]> {
    let mut stresses = Vec::with_capacity(2 * laminate.plies().len());
    let mut below = -0.5 * laminate.thickness();
    for ply in laminate.plies() {
        let above = below + ply.thickness;
        let law = ply.lamina.reduced_stiffness();
        let (sin, cos) = (angle + ply.angle.to_radians()).sin_cos();
        for depth in [below, above] {
            let [ex, ey, gxy] =
                std::array::from_fn(|i| strain.membrane[i] + depth * strain.curvature[i]);
            // Tᵀ·ε, engineering shear strain (Jones eq. 2.85, the transpose
            // of the stress transformation in `laminate::rotate`).
            let local = [
                cos * cos * ex + sin * sin * ey + cos * sin * gxy,
                sin * sin * ex + cos * cos * ey - cos * sin * gxy,
                2.0 * cos * sin * (ey - ex) + (cos * cos - sin * sin) * gxy,
            ];
            stresses.push(law.map(|row| (0..3).map(|k| row[k] * local[k]).sum()));
        }
        below = above;
    }
    stresses
}
