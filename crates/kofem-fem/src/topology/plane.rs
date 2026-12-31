// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! SIMP on a 2D design domain (KOF-611): the triangles of a plane stress or
//! plane strain model ([`crate::plane`]), one design density per triangle,
//! linear or quadratic.
//!
//! Each triangle's stiffness t·∫BᵀDB dA is linear in its modulus, so
//! `k_e(ρ_e) = s(ρ_e)·k0_e` as on the solid domain, and the compliance is
//! self-adjoint: `dc/dρ_e = −s'(ρ_e)·uₑᵀk0ₑuₑ` over the triangle's (ux, uy).
//! A quadratic triangle keeps one density: its stiffness scales as a whole.
//! The element measure is area × thickness, and the filter measures the
//! distance between triangle centres in the 3D model.

use std::borrow::Cow;

use crate::cg::{solve_pcg_with, CgSettings, StoppingRule};
use crate::constraints::Dirichlet;
use crate::count::count_as_f64;
use crate::error::FemError;
use crate::plane::element::{triangle_stiffness, Geometry};
use crate::plane::load_case::PlaneLoadCase;
use crate::plane::mesh::PlaneMesh;
use crate::plane::solve::{assemble_plane_elements, PLANE_NODE_DOFS};
use crate::static_solve::prepare_ic_static;

use super::load_cases::{only_case, LoadCases};
use super::optimize::DesignModel;
use super::simp::{simp_scale, simp_scale_deriv, ComplianceEvaluation, SimpModel};
use super::topology_error;

/// The CG budget of one solve. κ(K) of a 2D mesh grows as n, so IC(0) CG
/// needs O(√n) iterations (planeRust.ts measures 2.7·√n to 4.2·√n at full
/// material); void regions at `E_min` worsen it, so the floor is the mixed
/// SIMP solve's.
fn cg_budget(dofs: usize) -> usize {
    #[allow(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "a positive iteration count far below 2^52"
    )]
    let scaled = (200.0 * count_as_f64(dofs).sqrt()) as usize;
    scaled.max(20_000)
}

/// A 2D model prepared for SIMP: the full-material triangle stiffnesses,
/// measures and centres, the supports and the load, built once and reused
/// by every iteration.
pub struct PlaneSimpModel {
    mesh: PlaneMesh,
    constraints: Dirichlet,
    load_cases: LoadCases,
    /// k0 of every triangle over its nodes' (ux, uy), row-major.
    stiffness: Vec<Vec<f64>>,
    volumes: Vec<f64>,
    centroids: Vec<[f64; 3]>,
    relative_tolerance: f64,
}

impl PlaneSimpModel {
    /// [`PlaneSimpModel::with_load_cases`] under the one load case `case`.
    ///
    /// # Errors
    /// As [`PlaneSimpModel::with_load_cases`].
    pub fn new(
        mesh: PlaneMesh,
        case: &PlaneLoadCase,
        relative_tolerance: f64,
    ) -> Result<Self, FemError> {
        Self::with_load_cases(mesh, &[(1.0, case.clone())], relative_tolerance)
    }

    /// Prepare the design domain of `mesh` under `cases`, each with its
    /// weight and all on the same supports, solved with IC(0) CG to
    /// ‖f − K·u‖/‖f‖ ≤ `relative_tolerance`.
    ///
    /// The compliance objective and its self-adjoint sensitivity hold only
    /// for homogeneous supports and a design-independent load, so a
    /// prescribed displacement cannot be expressed here.
    ///
    /// # Errors
    /// A load case the plane solve refuses, a prescribed (non-zero)
    /// displacement, cases on different supports, a case without a load, a
    /// weight or a tolerance that is not finite and positive.
    pub fn with_load_cases(
        mesh: PlaneMesh,
        cases: &[(f64, PlaneLoadCase)],
        relative_tolerance: f64,
    ) -> Result<Self, FemError> {
        if !(relative_tolerance.is_finite() && relative_tolerance > 0.0) {
            return Err(topology_error(
                "the CG tolerance must be finite and positive",
            ));
        }
        let mut supports: Option<Dirichlet> = None;
        let mut weighted = Vec::with_capacity(cases.len());
        for (weight, case) in cases {
            let applied = case.apply(&mesh)?;
            if supports
                .as_ref()
                .is_some_and(|first| *first != applied.constraints)
            {
                return Err(topology_error(
                    "every load case of an optimization needs the same supports",
                ));
            }
            supports.get_or_insert(applied.constraints);
            weighted.push((*weight, applied.forces));
        }
        let load_cases = LoadCases::new(weighted)?;
        let constraints = supports
            .unwrap_or_else(|| unreachable!("LoadCases::new refuses an empty list of cases"));
        if constraints.prescribed().any(|(_, value)| value != 0.0) {
            return Err(topology_error(
                "topology optimization does not support prescribed (non-zero) displacements \
                 — the minimum-compliance objective assumes homogeneous supports (u = 0). Use \
                 fixed supports plus applied loads instead.",
            ));
        }
        let load_cases = load_cases.onto_free_dofs(|dof| constraints.value(dof).is_some())?;
        let points = mesh.global_coordinates();
        let (stiffness, (volumes, centroids)) = (0..mesh.triangle_count())
            .map(|triangle| {
                let corners = &mesh.element_nodes(triangle)[..3];
                let centre = std::array::from_fn(|axis| {
                    corners
                        .iter()
                        .map(|&node| points[3 * node as usize + axis])
                        .sum::<f64>()
                        / 3.0
                });
                let measure = Geometry::of(&mesh, triangle).area() * mesh.thickness();
                (triangle_stiffness(&mesh, triangle), (measure, centre))
            })
            .unzip();
        Ok(Self {
            mesh,
            constraints,
            load_cases,
            stiffness,
            volumes,
            centroids,
            relative_tolerance,
        })
    }

    #[must_use]
    pub fn element_count(&self) -> usize {
        self.volumes.len()
    }

    /// Element measures: triangle area × thickness.
    #[must_use]
    pub fn volumes(&self) -> &[f64] {
        &self.volumes
    }

    /// Triangle centres in the 3D model.
    #[must_use]
    pub fn centroids(&self) -> &[[f64; 3]] {
        &self.centroids
    }

    /// Two DOFs per node.
    #[must_use]
    pub fn dof_count(&self) -> usize {
        PLANE_NODE_DOFS * self.mesh.node_count()
    }

    /// [`PlaneSimpModel::evaluate_load_cases`] of a model with one load case.
    ///
    /// # Errors
    /// As [`PlaneSimpModel::evaluate_load_cases`], or a model with several
    /// load cases.
    pub fn evaluate_compliance(
        &mut self,
        rho: &[f64],
        penalty: f64,
        emin_rel: f64,
    ) -> Result<ComplianceEvaluation, FemError> {
        only_case(self.evaluate_load_cases(rho, penalty, emin_rel)?)
    }

    /// Solve K(ρ)·u = f for every load case, on one assembly and
    /// preconditioner, and return each one's compliance and element
    /// sensitivities (see [`ComplianceEvaluation`]); the displacements are
    /// the x, y, z translations per node.
    ///
    /// # Errors
    /// A density field that does not fit the model, or a failed solve.
    pub fn evaluate_load_cases(
        &mut self,
        rho: &[f64],
        penalty: f64,
        emin_rel: f64,
    ) -> Result<Vec<ComplianceEvaluation>, FemError> {
        let count = self.element_count();
        if rho.len() != count {
            return Err(topology_error(format!(
                "the density field has {} entries, but the design domain has {count} elements",
                rho.len()
            )));
        }
        if let Some(&value) = rho.iter().find(|value| !value.is_finite()) {
            return Err(FemError::NonFinite {
                what: "a design density",
                value,
            });
        }
        let scale: Vec<f64> = rho
            .iter()
            .map(|&density| simp_scale(density, penalty, emin_rel))
            .collect();
        let matrix = assemble_plane_elements(&self.mesh, |triangle| {
            (scale[triangle], Cow::Borrowed(&self.stiffness[triangle]))
        });
        let mut prepared = prepare_ic_static(
            matrix,
            &self.load_cases.forces()[0],
            &self.constraints,
            self.mesh.unused_vertex_count(),
        )
        .prepared;
        let settings = CgSettings {
            relative_tolerance: self.relative_tolerance,
            max_iterations: cg_budget(self.dof_count()),
            stopping: StoppingRule::ResidualNorm,
        };
        // The cases hold no force on a held DOF, and the supports hold at
        // zero, so each case's forces are its right-hand side.
        self.load_cases
            .forces()
            .iter()
            .map(|forces| {
                let (dofs, outcome) = solve_pcg_with(prepared.system.as_mut(), forces, settings)?;
                let slope = |density| simp_scale_deriv(density, penalty, emin_rel);
                self.evaluation(rho, &scale, slope, &dofs, outcome.iterations)
            })
            .collect()
    }

    /// The compliance and sensitivities of the solution `dofs` (2 per node)
    /// at the element scales `scale` with the derivative `slope`.
    fn evaluation(
        &self,
        rho: &[f64],
        scale: &[f64],
        slope: impl Fn(f64) -> f64,
        dofs: &[f64],
        cg_iterations: usize,
    ) -> Result<ComplianceEvaluation, FemError> {
        let count = self.element_count();
        let mut compliance = 0.0;
        let mut dcompliance = Vec::with_capacity(count);
        let mut strain_energy = Vec::with_capacity(count);
        for (triangle, &density) in rho.iter().enumerate() {
            let element_dofs: Vec<usize> = self
                .mesh
                .element_nodes(triangle)
                .iter()
                .flat_map(|&node| {
                    (0..PLANE_NODE_DOFS)
                        .map(move |component| PLANE_NODE_DOFS * node as usize + component)
                })
                .collect();
            let width = element_dofs.len();
            let stiffness = &self.stiffness[triangle];
            let energy: f64 = element_dofs
                .iter()
                .enumerate()
                .map(|(row, &row_dof)| {
                    let product: f64 = stiffness[row * width..(row + 1) * width]
                        .iter()
                        .zip(&element_dofs)
                        .map(|(entry, &column_dof)| entry * dofs[column_dof])
                        .sum();
                    dofs[row_dof] * product
                })
                .sum();
            strain_energy.push(energy);
            compliance += scale[triangle] * energy;
            dcompliance.push(-slope(density) * energy);
        }
        Ok(ComplianceEvaluation {
            compliance,
            dcompliance,
            strain_energy,
            displacements: self.mesh.translations(dofs)?,
            cg_iterations,
        })
    }
}

impl DesignModel for PlaneSimpModel {
    fn element_count(&self) -> usize {
        Self::element_count(self)
    }

    fn volumes(&self) -> &[f64] {
        Self::volumes(self)
    }

    fn centroids(&self) -> &[[f64; 3]] {
        Self::centroids(self)
    }

    fn dof_count(&self) -> usize {
        Self::dof_count(self)
    }

    fn node_count(&self) -> usize {
        self.mesh.node_count()
    }

    fn element_nodes(&self, triangle: usize) -> impl Iterator<Item = usize> + '_ {
        self.mesh
            .element_nodes(triangle)
            .iter()
            .map(|&node| node as usize)
    }

    /// A quadratic triangle lists its 3 corners first.
    fn element_corners(&self, triangle: usize) -> Vec<usize> {
        self.mesh.element_nodes(triangle)[..3]
            .iter()
            .map(|&node| node as usize)
            .collect()
    }

    fn loaded_and_held_nodes(&self) -> (Vec<bool>, Vec<bool>) {
        super::loaded_and_held(
            self.mesh.node_count(),
            PLANE_NODE_DOFS,
            |dof| self.constraints.value(dof).is_some(),
            self.load_cases.forces(),
        )
    }

    /// The square root of the mean triangle area: a length in the plane,
    /// whatever the thickness.
    fn mean_element_size(&self) -> Result<f64, FemError> {
        let mean_area = self.volumes.iter().sum::<f64>()
            / count_as_f64(self.volumes.len())
            / self.mesh.thickness();
        if !(mean_area > 0.0 && mean_area.is_finite()) {
            return Err(topology_error(format!(
                "the mean triangle area is {mean_area}, not a positive number"
            )));
        }
        Ok(mean_area.sqrt())
    }

    fn load_case_weights(&self) -> &[f64] {
        self.load_cases.weights()
    }

    fn evaluate_load_cases(
        &mut self,
        rho: &[f64],
        penalty: f64,
        emin_rel: f64,
    ) -> Result<Vec<ComplianceEvaluation>, FemError> {
        Self::evaluate_load_cases(self, rho, penalty, emin_rel)
    }

    fn stress_model(&mut self) -> Option<&mut SimpModel> {
        None
    }
}
