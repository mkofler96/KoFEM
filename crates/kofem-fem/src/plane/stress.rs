// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Stress recovery and reactions of a 2D solve. As on the solid path
//! ([`crate::stress`]), the stress is read from each element's own field at
//! its centre and at its corners, where a quadratic triangle's linear strain
//! reaches the boundary.

use crate::error::FemError;
use crate::plane::element::strain_at;
use crate::plane::frame::PlaneFrame;
use crate::plane::load_case::PlaneLoadCase;
use crate::plane::mesh::{Idealisation, PlaneMesh};
use crate::reactions::nodal_residual;
use crate::sparse::CsrMatrix;

/// The stress state at one point of a 2D model, in the plane's frame, with
/// the out-of-plane component the idealisation implies: σzz under plane
/// strain (εzz = 0), εzz under plane stress (σzz = 0).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PlaneStress {
    pub sxx: f64,
    pub syy: f64,
    pub txy: f64,
    pub szz: f64,
    pub ezz: f64,
}

impl PlaneStress {
    /// Von Mises stress of the full 3D state, σzz included.
    #[must_use]
    pub fn von_mises(&self) -> f64 {
        let Self {
            sxx, syy, txy, szz, ..
        } = *self;
        (0.5 * ((sxx - syy).powi(2) + (syy - szz).powi(2) + (szz - sxx).powi(2)) + 3.0 * txy * txy)
            .sqrt()
    }

    /// The three principal stresses, largest first: the in-plane pair from
    /// Mohr's circle and σzz, which is principal since τxz = τyz = 0.
    #[must_use]
    pub fn principal(&self) -> [f64; 3] {
        let centre = f64::midpoint(self.sxx, self.syy);
        let radius = ((self.sxx - self.syy) / 2.0).hypot(self.txy);
        let mut values = [centre + radius, centre - radius, self.szz];
        values.sort_by(|left, right| right.total_cmp(left));
        values
    }

    /// The stress tensor in the 3D model's x, y, z axes, as the solid
    /// path's `[σxx, σyy, σzz, τxy, τyz, τzx]`: R·σ·Rᵀ with the columns of R
    /// the frame's u, v and normal.
    #[must_use]
    pub fn global_tensor(&self, frame: &PlaneFrame) -> [f64; 6] {
        let [along_u, along_v, normal] = frame.axes();
        let entry = |row: usize, col: usize| {
            self.sxx * along_u[row] * along_u[col]
                + self.syy * along_v[row] * along_v[col]
                + self.szz * normal[row] * normal[col]
                + self.txy * (along_u[row] * along_v[col] + along_v[row] * along_u[col])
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
}

fn state_at(mesh: &PlaneMesh, triangle: usize, at: [f64; 3], displacements: &[f64]) -> PlaneStress {
    let strain = strain_at(mesh, triangle, at, displacements);
    let material = mesh.material(triangle);
    let elasticity = material.d_matrix(mesh.idealisation());
    let [sxx, syy, txy] =
        [0, 1, 2].map(|i| (0..3).map(|j| elasticity[i][j] * strain[j]).sum::<f64>());
    let poisson = material.poisson();
    let (szz, ezz) = match mesh.idealisation() {
        Idealisation::PlaneStrain => (poisson * (sxx + syy), 0.0),
        Idealisation::PlaneStress => (0.0, -poisson / material.young() * (sxx + syy)),
    };
    PlaneStress {
        sxx,
        syy,
        txy,
        szz,
        ezz,
    }
}

/// The stress state of every triangle at its centre.
///
/// # Errors
/// [`FemError::DisplacementLength`] when `displacements` is not two per node.
pub fn plane_stresses(
    mesh: &PlaneMesh,
    displacements: &[f64],
) -> Result<Vec<PlaneStress>, FemError> {
    mesh.check_length(displacements)?;
    Ok((0..mesh.triangle_count())
        .map(|triangle| state_at(mesh, triangle, [1.0 / 3.0; 3], displacements))
        .collect())
}

/// The stress state of every triangle at each of its three corners, in
/// node order, from the triangle's own field.
///
/// # Errors
/// [`FemError::DisplacementLength`] when `displacements` is not two per node.
pub fn plane_corner_stresses(
    mesh: &PlaneMesh,
    displacements: &[f64],
) -> Result<Vec<PlaneStress>, FemError> {
    mesh.check_length(displacements)?;
    Ok((0..mesh.triangle_count())
        .flat_map(|triangle| {
            [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]
                .map(|corner| state_at(mesh, triangle, corner, displacements))
        })
        .collect())
}

/// The reaction force of each support, and the applied load to check it
/// against, both as totals (Fu, Fv) over the thickness.
#[derive(Debug, Clone, PartialEq)]
pub struct PlaneReactions {
    /// One per support of the load case: the force the support exerts on
    /// the part. A DOF two supports hold counts for the first.
    pub supports: Vec<[f64; 2]>,
    pub applied: [f64; 2],
}

/// The support reactions K·u − f of a solution of `case`.
///
/// # Errors
/// As [`PlaneLoadCase::apply`], or a stiffness or solution that does not
/// fit `mesh`.
pub fn plane_reactions(
    mesh: &PlaneMesh,
    stiffness: &CsrMatrix,
    case: &PlaneLoadCase,
    displacements: &[f64],
) -> Result<PlaneReactions, FemError> {
    mesh.check_length(displacements)?;
    let applied_case = case.apply(mesh)?;
    let residual = nodal_residual(stiffness, displacements, &applied_case.forces)?;
    let mut supports = vec![[0.0; 2]; case.supports.len()];
    for (dof, owner) in applied_case.owners.iter().enumerate() {
        if let Some(support) = owner {
            supports[*support][dof % 2] += residual[dof];
        }
    }
    let mut applied = [0.0; 2];
    for (dof, force) in applied_case.forces.iter().enumerate() {
        applied[dof % 2] += force;
    }
    Ok(PlaneReactions { supports, applied })
}
