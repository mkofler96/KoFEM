// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Shell stress recovery: von Mises and the stress tensor of each facet on its
//! top, middle and bottom surfaces.

use crate::error::FemError;
use crate::extremum::largest;
use crate::mesh::dot;
use crate::shell::assembly::SHELL_NODE_DOFS;
use crate::shell::element::{
    constitutive, corner_transforms, dkt_curvature_b, FacetFrame, RigidProjector, FACET_DOFS,
};
use crate::shell::membrane::{OptMembrane, MEMBRANE_DOFS};
use crate::shell::mesh::ShellMesh;

/// One value per facet: plane-stress von Mises at the worse of the two
/// surfaces z = ±t/2, from the membrane strain and the DKT curvature at the
/// facet centroid, σ(z) = D·(`ε_m` + z·κ), with each facet's own (E, ν).
/// Taking the worse surface makes the result independent of the curvature's
/// sign convention.
///
/// # Errors
/// [`FemError::DisplacementLength`] when `dofs` is not 6 per vertex,
/// [`FemError::NonFiniteStress`] when a facet's stress is not finite, and
/// [`FemError::LaminateStress`] for a laminate facet.
pub fn shell_von_mises(mesh: &ShellMesh, dofs: &[f64]) -> Result<Vec<f64>, FemError> {
    check_length(mesh, dofs)?;
    let axes = mesh.drilling_normals();
    (0..mesh.triangles().len())
        .map(|triangle| {
            let facet = FacetStrain::new(mesh, &axes, dofs, triangle)?;
            let worse = largest(
                0.0,
                [facet.half, -facet.half].into_iter().map(|depth| {
                    let [sx, sy, txy] = facet.stress_at(depth);
                    (sx * sx - sx * sy + sy * sy + 3.0 * txy * txy).sqrt()
                }),
            );
            if worse.is_finite() {
                Ok(worse)
            } else {
                Err(FemError::NonFiniteStress {
                    triangle,
                    value: worse,
                })
            }
        })
        .collect()
}

/// The surface of a shell a stress is read on: z = +t/2 along the facet
/// normal (the right-hand normal of its corner order), the mid-surface, or
/// z = −t/2.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShellSurface {
    Top,
    Middle,
    Bottom,
}

/// One value per facet: the plane-stress tensor on `surface` at the facet
/// centroid, rotated into global axes as `[σxx, σyy, σzz, τxy, τyz, τzx]`.
/// The bending part follows the physical sign: a facet curving towards its
/// normal is shortened on its top surface.
///
/// # Errors
/// [`FemError::DisplacementLength`] when `dofs` is not 6 per vertex, and
/// [`FemError::LaminateStress`] for a laminate facet.
pub fn shell_stress_tensors(
    mesh: &ShellMesh,
    dofs: &[f64],
    surface: ShellSurface,
) -> Result<Vec<[f64; 6]>, FemError> {
    check_length(mesh, dofs)?;
    let axes = mesh.drilling_normals();
    (0..mesh.triangles().len())
        .map(|triangle| {
            FacetStrain::new(mesh, &axes, dofs, triangle).map(|facet| facet.global_tensor(surface))
        })
        .collect()
}

/// Three values per facet, at its corners in its node order: the plane-stress
/// tensor on `surface` from the facet's own field (its membrane strain and
/// its DKT curvature at the corner), in global axes as for
/// [`shell_stress_tensors`].
///
/// # Errors
/// [`FemError::DisplacementLength`] when `dofs` is not 6 per vertex, and
/// [`FemError::LaminateStress`] for a laminate facet.
pub fn shell_corner_stress_tensors(
    mesh: &ShellMesh,
    dofs: &[f64],
    surface: ShellSurface,
) -> Result<Vec<[f64; 6]>, FemError> {
    check_length(mesh, dofs)?;
    let axes = mesh.drilling_normals();
    (0..mesh.triangles().len())
        .flat_map(|triangle| {
            [[0.0, 0.0], [1.0, 0.0], [0.0, 1.0]].map(|point| {
                FacetStrain::at(mesh, &axes, dofs, triangle, point)
                    .map(|facet| facet.global_tensor(surface))
            })
        })
        .collect()
}

pub(crate) fn check_length(mesh: &ShellMesh, dofs: &[f64]) -> Result<(), FemError> {
    let count = SHELL_NODE_DOFS * mesh.vertex_count();
    if dofs.len() == count {
        Ok(())
    } else {
        Err(FemError::DisplacementLength {
            len: dofs.len(),
            count,
        })
    }
}

/// A facet's membrane strain and DKT curvature at a point, in its own frame,
/// with its plane-stress law and half thickness.
struct FacetStrain {
    strain: FacetKinematics,
    law: [[f64; 3]; 3],
    half: f64,
}

impl FacetStrain {
    fn new(
        mesh: &ShellMesh,
        axes: &[[[f64; 3]; 3]],
        dofs: &[f64],
        triangle: usize,
    ) -> Result<Self, FemError> {
        Self::at(mesh, axes, dofs, triangle, [1.0 / 3.0, 1.0 / 3.0])
    }

    fn at(
        mesh: &ShellMesh,
        axes: &[[[f64; 3]; 3]],
        dofs: &[f64],
        triangle: usize,
        point: [f64; 2],
    ) -> Result<Self, FemError> {
        // Ply stresses follow the laminate (`shell_ply_stresses`); one
        // isotropic law through a laminate's thickness would be wrong.
        let material = mesh
            .material(triangle)
            .ok_or(FemError::LaminateStress { triangle })?;
        let poisson = material.poisson();
        Ok(Self {
            strain: FacetKinematics::at(mesh, axes, dofs, triangle, point),
            law: constitutive(material.young() / (1.0 - poisson * poisson), poisson),
            half: 0.5 * mesh.thickness(triangle),
        })
    }

    /// The stress on `surface`, rotated into global axes:
    /// σ = sx·e1⊗e1 + sy·e2⊗e2 + txy·(e1⊗e2 + e2⊗e1).
    fn global_tensor(&self, surface: ShellSurface) -> [f64; 6] {
        let depth = match surface {
            ShellSurface::Top => self.half,
            ShellSurface::Middle => 0.0,
            ShellSurface::Bottom => -self.half,
        };
        let [sx, sy, txy] = self.stress_at(depth);
        let [e1, e2, _] = self.strain.axes;
        let entry = |i: usize, j: usize| {
            sx * e1[i] * e1[j] + sy * e2[i] * e2[j] + txy * (e1[i] * e2[j] + e2[i] * e1[j])
        };
        [
            entry(0, 0),
            entry(1, 1),
            entry(2, 2),
            entry(0, 1),
            entry(1, 2),
            entry(2, 0),
        ]
    }

    /// The plane stress [σx, σy, τxy] at height `depth` along the facet
    /// normal: `σ(z) = D·(ε_m + z·κ)`.
    fn stress_at(&self, depth: f64) -> [f64; 3] {
        let strain: [f64; 3] =
            std::array::from_fn(|i| self.strain.membrane[i] + depth * self.strain.curvature[i]);
        apply(&self.law, &strain)
    }
}

/// A facet's membrane strain ε⁰ and DKT curvature κ at a point, in its own
/// frame (e1, e2, normal), whatever its section: ε(z) = ε⁰ + z·κ with z
/// along the normal.
pub(crate) struct FacetKinematics {
    pub axes: [[f64; 3]; 3],
    pub membrane: [f64; 3],
    pub curvature: [f64; 3],
}

impl FacetKinematics {
    /// The strains at the facet's parametric point (ξ, η): both the OPT
    /// membrane strain and the DKT curvature vary over the facet. `dofs` must
    /// hold 6 per vertex ([`check_length`]).
    pub(crate) fn at(
        mesh: &ShellMesh,
        axes: &[[[f64; 3]; 3]],
        dofs: &[f64],
        triangle: usize,
        [xi, eta]: [f64; 2],
    ) -> Self {
        let drilling_axes = &axes[triangle];
        let nodes = mesh.triangles()[triangle];
        let corners = mesh.corners(triangle);
        let frame = FacetFrame::new(&corners);
        // The facet's DOFs less their rigid motion, as the stiffness sees
        // them (`RigidProjector`).
        let mut element = [0.0; FACET_DOFS];
        for (local, &node) in nodes.iter().enumerate() {
            let base = SHELL_NODE_DOFS * node as usize;
            element[SHELL_NODE_DOFS * local..SHELL_NODE_DOFS * (local + 1)]
                .copy_from_slice(&dofs[base..base + SHELL_NODE_DOFS]);
        }
        let element = RigidProjector::new(&corners).deformation(&element);
        // Nodal DOFs in the facet frame: (u, v, θz) for the membrane, (w,
        // θx, θy) for bending.
        let transforms = corner_transforms(&frame, drilling_axes);
        let mut membrane_dofs = [0.0; MEMBRANE_DOFS];
        let mut bending_dofs = [0.0; 9];
        for local in 0..3 {
            let base = SHELL_NODE_DOFS * local;
            let translation = [element[base], element[base + 1], element[base + 2]];
            let rotation = [element[base + 3], element[base + 4], element[base + 5]];
            let [e1, e2, e3] = transforms[2 * local];
            let [_, _, drilling] = transforms[2 * local + 1];
            membrane_dofs[3 * local] = dot(e1, translation);
            membrane_dofs[3 * local + 1] = dot(e2, translation);
            membrane_dofs[3 * local + 2] = dot(drilling, rotation);
            bending_dofs[3 * local] = dot(e3, translation);
            bending_dofs[3 * local + 1] = dot(e1, rotation);
            bending_dofs[3 * local + 2] = dot(e2, rotation);
        }
        Self {
            axes: frame.axes,
            membrane: OptMembrane::new(&frame).strain(&membrane_dofs, [1.0 - xi - eta, xi, eta]),
            curvature: apply(&dkt_curvature_b(&frame, xi, eta), &bending_dofs),
        }
    }
}

/// matrix · vector for a 3-row matrix.
fn apply<const N: usize>(matrix: &[[f64; N]; 3], vector: &[f64; N]) -> [f64; 3] {
    matrix.map(|row| {
        row.iter()
            .zip(vector)
            .map(|(entry, value)| entry * value)
            .sum()
    })
}
