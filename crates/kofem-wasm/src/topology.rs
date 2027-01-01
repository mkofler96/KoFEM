// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Topology optimization (`kofem_fem::topology`) — SIMP on a solid, shell,
//! coupled shell/solid or 2D model, or the level-set method on a solid one — as a
//! run the caller advances one iteration at a time, to log each iteration and
//! draw the emerging design between them.

use kofem_fem::topology::{
    self, Aggregation, KeepSolid, LevelSetOptimizer, LevelSetSettings, MixedSimpModel, MixedSolver,
    Objective, PlaneSimpModel, ProjectionSettings, SimpModel, SimpOptimizer, SimpSettings,
    SimpSolver, StepReport, StressConstraint,
};
use kofem_fem::{AmgSettings, MixedPreconditioner, PreconditionerChoice};
use wasm_bindgen::prelude::*;

use crate::{to_js, Couplings, ElasticModel, MixedModel, PlaneModel, ShellModel};

/// The settings of one run. Defaults are the caller's: every value is given.
#[wasm_bindgen]
pub struct TopologySettings {
    settings: SimpSettings,
}

#[wasm_bindgen]
impl TopologySettings {
    /// `objective`: `"min_compliance"` (needs `volumeFraction`) or
    /// `"min_volume"` (needs `complianceLimit`, a stress limit, or both).
    /// `filterRadius`: > 0, or undefined for the default (1.5 mean element
    /// sizes, 2 with the projection). `rhoMin`
    /// is the design lower bound (> 0 with a stress limit). The run checks the
    /// remaining settings when it starts.
    ///
    /// # Errors
    /// An unknown objective, or one without the bound it needs.
    #[wasm_bindgen(constructor)]
    #[allow(
        clippy::too_many_arguments,
        reason = "one argument per setting of the Optimize panel's wire contract"
    )]
    pub fn new(
        objective: &str,
        volume_fraction: Option<f64>,
        compliance_limit: Option<f64>,
        penalty: f64,
        filter_radius: Option<f64>,
        move_limit: f64,
        max_iterations: usize,
        tolerance: f64,
        rho_min: f64,
        stream_every: usize,
    ) -> Result<TopologySettings, JsError> {
        let objective = match objective {
            "min_compliance" => Objective::MinCompliance,
            "min_volume" => Objective::MinVolume,
            other => {
                return Err(JsError::new(&format!(
                    "unknown topology-optimization objective \"{other}\" — expected \
                     \"min_compliance\" or \"min_volume\""
                )))
            }
        };
        let volume_fraction = match (objective, volume_fraction) {
            (Objective::MinCompliance, Some(fraction)) => fraction,
            (Objective::MinCompliance, None) => {
                return Err(JsError::new(
                    "the min_compliance objective requires a volume fraction",
                ))
            }
            // Unused by min_volume.
            (Objective::MinVolume, _) => 1.0,
        };
        Ok(TopologySettings {
            settings: SimpSettings {
                objective,
                volume_fraction,
                compliance_limit,
                penalty,
                filter_radius,
                move_limit,
                max_iterations,
                tolerance,
                rho_min,
                stream_every,
                ..SimpSettings::default()
            },
        })
    }

    /// Add a maximum von Mises stress `limit` (`σ_allow`, in the model's stress
    /// units) on the qp-relaxed element stress: `aggregation` `"pnorm"` or
    /// `"ks"` with parameter P, relaxation exponent q (0 ≤ q < penalty).
    ///
    /// # Errors
    /// An unknown aggregation.
    #[wasm_bindgen(js_name = setStressLimit)]
    pub fn set_stress_limit(
        &mut self,
        limit: f64,
        aggregation: &str,
        parameter: f64,
        relaxation: f64,
    ) -> Result<(), JsError> {
        let aggregation = match aggregation {
            "pnorm" => Aggregation::PNorm,
            "ks" => Aggregation::Ks,
            other => {
                return Err(JsError::new(&format!(
                    "unknown stress aggregation \"{other}\" — expected \"pnorm\" or \"ks\""
                )))
            }
        };
        self.settings.stress = Some(StressConstraint {
            aggregation,
            parameter,
            relaxation,
            ..StressConstraint::new(limit)
        });
        Ok(())
    }

    /// Elements kept solid and kept void: tets, then hexes, of a solid model;
    /// tets, then facets, of a shell or coupled one.
    #[wasm_bindgen(js_name = setPassive)]
    pub fn set_passive(&mut self, solid: &[u32], void: &[u32]) {
        self.settings.passive_solid = solid.iter().map(|&element| element as usize).collect();
        self.settings.passive_void = void.iter().map(|&element| element as usize).collect();
    }

    /// Keep the elements with a node at a support or an applied load solid,
    /// except those `setPassive` already keeps solid or empty: for a model
    /// whose loads all act at their nodes.
    #[wasm_bindgen(js_name = setKeepSolidAtLoadsAndSupports)]
    pub fn set_keep_solid_at_loads_and_supports(&mut self) {
        self.settings.keep_solid = Some(KeepSolid::AtLoadsAndSupports);
    }

    /// Keep the elements with a node in `nodes` (the model's node numbering)
    /// solid, except those `setPassive` already keeps solid or empty: the
    /// nodes where the supports and the loads that do not act on the design
    /// itself are applied.
    #[wasm_bindgen(js_name = setKeepSolidAtNodes)]
    pub fn set_keep_solid_at_nodes(&mut self, nodes: &[u32]) {
        self.settings.keep_solid = Some(KeepSolid::AtNodes(
            nodes.iter().map(|&node| node as usize).collect(),
        ));
    }

    /// Project the density-filtered design toward void and solid, with η =
    /// 0.5 and β doubling from 1 to 32 ([`ProjectionSettings::default`]).
    #[wasm_bindgen(js_name = setHeavisideProjection)]
    pub fn set_heaviside_projection(&mut self) {
        self.settings.projection = Some(ProjectionSettings::default());
    }

    /// β of the first iteration; undefined without the projection.
    #[wasm_bindgen(getter, js_name = projectionBetaStart)]
    #[must_use]
    pub fn projection_beta_start(&self) -> Option<f64> {
        self.settings
            .projection
            .as_ref()
            .map(|projection| projection.beta_start)
    }

    /// β at which a projected run may converge; undefined without the
    /// projection.
    #[wasm_bindgen(getter, js_name = projectionBetaMax)]
    #[must_use]
    pub fn projection_beta_max(&self) -> Option<f64> {
        self.settings
            .projection
            .as_ref()
            .map(|projection| projection.beta_max)
    }
}

/// The load cases of a run, added one by one: what the design has to carry,
/// one at a time, on the same supports.
#[wasm_bindgen]
#[derive(Default)]
pub struct LoadCases {
    cases: Vec<(f64, Vec<f64>)>,
}

#[wasm_bindgen]
impl LoadCases {
    #[wasm_bindgen(constructor)]
    #[must_use]
    pub fn new() -> LoadCases {
        LoadCases::default()
    }

    /// Add a case: its weight (> 0) in the mean compliance a
    /// minimum-compliance run minimizes, and its nodal forces in the model's
    /// DOF numbering. The run checks both when it starts.
    pub fn add(&mut self, weight: f64, forces: Vec<f64>) {
        self.cases.push((weight, forces));
    }

    fn build(&self) -> Result<topology::LoadCases, JsError> {
        topology::LoadCases::new(self.cases.clone()).map_err(|error| to_js(&error))
    }
}

/// The design domain of a run.
enum Optimizer {
    Solid(SimpOptimizer<SimpModel>),
    Mixed(SimpOptimizer<MixedSimpModel>),
    Plane(SimpOptimizer<PlaneSimpModel>),
    LevelSet(Box<LevelSetOptimizer>),
}

/// A topology optimization in progress.
#[wasm_bindgen]
pub struct TopologyRun {
    optimizer: Optimizer,
}

/// The compliance objective needs homogeneous supports: every fixed value 0.
fn check_homogeneous(fixed_dofs: &[u32], fixed_values: &[f64]) -> Result<(), JsError> {
    if fixed_values.len() != fixed_dofs.len() {
        return Err(JsError::new(&format!(
            "{} constraint values given for {} constrained degrees of freedom",
            fixed_values.len(),
            fixed_dofs.len()
        )));
    }
    if fixed_values.iter().any(|&value| value != 0.0) {
        return Err(JsError::new(
            "topology optimization does not support prescribed (non-zero) displacements \
             — the minimum-compliance objective assumes homogeneous supports (u = 0). Use \
             fixed supports plus applied loads instead.",
        ));
    }
    Ok(())
}

#[wasm_bindgen]
impl TopologyRun {
    /// Optimize `model` (linear elements, one design density per element)
    /// with the DOFs `fixedDofs` (3·node + component) held under the
    /// load `cases`, solved with multigrid CG. The compliance objective needs
    /// homogeneous supports, so every `fixedValues` entry must be 0.
    ///
    /// # Errors
    /// A prescribed (non-zero) displacement, a model SIMP cannot take
    /// (quadratic, unsupported, unloaded), or settings out of range.
    #[wasm_bindgen(constructor)]
    pub fn new(
        model: &ElasticModel,
        fixed_dofs: &[u32],
        fixed_values: &[f64],
        cases: &LoadCases,
        settings: &TopologySettings,
    ) -> Result<TopologyRun, JsError> {
        check_homogeneous(fixed_dofs, fixed_values)?;
        let simp = SimpModel::new(
            model.mesh.clone(),
            fixed_dofs,
            cases.build()?,
            SimpSolver::default(),
        )
        .map_err(|error| to_js(&error))?;
        let optimizer =
            SimpOptimizer::new(simp, &settings.settings).map_err(|error| to_js(&error))?;
        Ok(TopologyRun {
            optimizer: Optimizer::Solid(optimizer),
        })
    }

    /// Optimize the facets of a shell `model` (one design density per
    /// facet) with the DOFs `fixedDofs` (6·vertex + component) held under
    /// the load `cases` (forces and moments, 6 per vertex), solved with IC(0)
    /// CG to ‖f − K·u‖/‖f‖ ≤ `relativeTolerance`.
    ///
    /// # Errors
    /// As [`TopologyRun::new`], or a stress limit (all-solid models only).
    pub fn shell(
        model: &ShellModel,
        fixed_dofs: &[u32],
        fixed_values: &[f64],
        cases: &LoadCases,
        settings: &TopologySettings,
        relative_tolerance: f64,
    ) -> Result<TopologyRun, JsError> {
        check_homogeneous(fixed_dofs, fixed_values)?;
        let simp = MixedSimpModel::new(
            None,
            Some(model.mesh.clone()),
            Vec::new(),
            fixed_dofs,
            cases.build()?,
            MixedSolver {
                preconditioner: MixedPreconditioner::IncompleteCholesky,
                relative_tolerance,
            },
        )
        .map_err(|error| to_js(&error))?;
        Self::mixed(simp, settings)
    }

    /// Optimize the tets and shell facets of a coupled `model` (one design
    /// density per element, tets first, then facets) joined by `couplings`,
    /// which are not design variables. DOFs, load cases and the tolerance as for
    /// [`TopologyRun::shell`]; `preconditioner` is `"incomplete-cholesky"` (the
    /// default), `"amg"` or `"gauss-seidel"`.
    ///
    /// # Errors
    /// As [`TopologyRun::shell`], or an unknown preconditioner.
    #[allow(
        clippy::too_many_arguments,
        reason = "the coupled load case's parts, as MixedModel.startSolve takes them"
    )]
    pub fn coupled(
        model: &MixedModel,
        couplings: &Couplings,
        fixed_dofs: &[u32],
        fixed_values: &[f64],
        cases: &LoadCases,
        settings: &TopologySettings,
        relative_tolerance: f64,
        preconditioner: &str,
    ) -> Result<TopologyRun, JsError> {
        check_homogeneous(fixed_dofs, fixed_values)?;
        if model.has_beams() {
            return Err(JsError::new(
                "topology optimization does not take beam elements: optimize a model without them",
            ));
        }
        let preconditioner = match preconditioner {
            "incomplete-cholesky" => MixedPreconditioner::IncompleteCholesky,
            "amg" => MixedPreconditioner::Choice(PreconditionerChoice::SmoothedAggregation(
                AmgSettings::topology_optimization(),
            )),
            "gauss-seidel" => {
                MixedPreconditioner::Choice(PreconditionerChoice::SymmetricGaussSeidel)
            }
            other => {
                return Err(JsError::new(&format!(
                    "unknown preconditioner \"{other}\"; expected \"incomplete-cholesky\", \
                     \"amg\" or \"gauss-seidel\""
                )))
            }
        };
        let simp = MixedSimpModel::new(
            Some(model.solid.clone()),
            model.shell().cloned(),
            couplings.couplings.clone(),
            fixed_dofs,
            cases.build()?,
            MixedSolver {
                preconditioner,
                relative_tolerance,
            },
        )
        .map_err(|error| to_js(&error))?;
        Self::mixed(simp, settings)
    }

    /// Optimize the triangles of a 2D `model` (one design density per
    /// triangle, linear or quadratic) under the supports and load cases
    /// added to it, solved with IC(0) CG to ‖f − K·u‖/‖f‖ ≤ `relativeTolerance`.
    ///
    /// # Errors
    /// A load case the plane solve refuses, a prescribed (non-zero)
    /// displacement, no load, a stress limit (all-solid models only), or
    /// settings out of range.
    pub fn plane(
        model: &PlaneModel,
        settings: &TopologySettings,
        relative_tolerance: f64,
    ) -> Result<TopologyRun, JsError> {
        let simp = PlaneSimpModel::with_load_cases(
            model.mesh().clone(),
            &model.load_cases()?,
            relative_tolerance,
        )
        .map_err(|error| to_js(&error))?;
        let optimizer =
            SimpOptimizer::new(simp, &settings.settings).map_err(|error| to_js(&error))?;
        Ok(TopologyRun {
            optimizer: Optimizer::Plane(optimizer),
        })
    }

    /// Optimize `model` (linear tetrahedra and hexahedra) with the
    /// reaction–diffusion level-set method, minimum compliance at
    /// `volumeFraction`. Supports and load cases as for [`TopologyRun::new`].
    /// `regularizationLength`: > 0, or undefined for the mean element size.
    /// Elements `passiveSolid` / `passiveVoid` (tets, then hexes) keep their
    /// vertices at φ = +1 / −1.
    /// `keepLoadsAndSupportsSolid` pins the vertices of the other elements
    /// with a node at a support or an applied load to φ = +1.
    ///
    /// # Errors
    /// As [`TopologyRun::new`], settings out of range, contradictory passive
    /// regions, or a volume fraction they put out of reach.
    #[wasm_bindgen(js_name = levelSetMethod)]
    #[allow(
        clippy::too_many_arguments,
        reason = "the load case and one argument per level-set setting of the wire contract"
    )]
    pub fn level_set(
        model: &ElasticModel,
        fixed_dofs: &[u32],
        fixed_values: &[f64],
        cases: &LoadCases,
        volume_fraction: f64,
        regularization_length: Option<f64>,
        max_iterations: usize,
        tolerance: f64,
        stream_every: usize,
        passive_solid: &[u32],
        passive_void: &[u32],
        keep_loads_and_supports_solid: bool,
    ) -> Result<TopologyRun, JsError> {
        check_homogeneous(fixed_dofs, fixed_values)?;
        let simp = SimpModel::new(
            model.mesh.clone(),
            fixed_dofs,
            cases.build()?,
            SimpSolver::default(),
        )
        .map_err(|error| to_js(&error))?;
        let settings = LevelSetSettings {
            volume_fraction,
            regularization_length,
            max_iterations,
            tolerance,
            stream_every,
            passive_solid: passive_solid
                .iter()
                .map(|&element| element as usize)
                .collect(),
            passive_void: passive_void
                .iter()
                .map(|&element| element as usize)
                .collect(),
            keep_loads_and_supports_solid,
            ..LevelSetSettings::default()
        };
        let optimizer = LevelSetOptimizer::new(simp, &settings).map_err(|error| to_js(&error))?;
        Ok(TopologyRun {
            optimizer: Optimizer::LevelSet(Box::new(optimizer)),
        })
    }

    fn mixed(model: MixedSimpModel, settings: &TopologySettings) -> Result<TopologyRun, JsError> {
        let optimizer =
            SimpOptimizer::new(model, &settings.settings).map_err(|error| to_js(&error))?;
        Ok(TopologyRun {
            optimizer: Optimizer::Mixed(optimizer),
        })
    }

    /// Analyse the current design and take one MMA step.
    ///
    /// # Errors
    /// The run has finished, a solve fails, or a limit turns out infeasible.
    pub fn step(&mut self) -> Result<TopologyStep, JsError> {
        let report = match &mut self.optimizer {
            Optimizer::Solid(optimizer) => optimizer.step(),
            Optimizer::Mixed(optimizer) => optimizer.step(),
            Optimizer::Plane(optimizer) => optimizer.step(),
            Optimizer::LevelSet(optimizer) => optimizer.step(),
        }
        .map_err(|error| to_js(&error))?;
        Ok(TopologyStep { report })
    }

    /// The design the last step analysed — once finished, the returned one.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn density(&self) -> Vec<f64> {
        match &self.optimizer {
            Optimizer::Solid(optimizer) => optimizer.density().to_vec(),
            Optimizer::Mixed(optimizer) => optimizer.density().to_vec(),
            Optimizer::Plane(optimizer) => optimizer.density().to_vec(),
            Optimizer::LevelSet(optimizer) => optimizer.density().to_vec(),
        }
    }

    /// φ per mesh vertex of the design in `density` (level-set runs only;
    /// undefined for SIMP). The design boundary is φ = 0.
    #[wasm_bindgen(getter, js_name = levelSet)]
    #[must_use]
    pub fn level_set_values(&self) -> Option<Vec<f64>> {
        match &self.optimizer {
            Optimizer::LevelSet(optimizer) => Some(optimizer.level_set().to_vec()),
            Optimizer::Solid(_) | Optimizer::Mixed(_) | Optimizer::Plane(_) => None,
        }
    }

    /// The compliance of the full part (KOF-629), in its worst load case: one
    /// solve per case with every design element solid, the passive regions as pinned.
    ///
    /// # Errors
    /// A failed solve.
    #[wasm_bindgen(js_name = fullCompliance)]
    pub fn full_compliance(&mut self) -> Result<f64, JsError> {
        match &mut self.optimizer {
            Optimizer::Solid(optimizer) => optimizer.full_compliance(),
            Optimizer::Mixed(optimizer) => optimizer.full_compliance(),
            Optimizer::Plane(optimizer) => optimizer.full_compliance(),
            Optimizer::LevelSet(optimizer) => optimizer.full_compliance(),
        }
        .map_err(|error| to_js(&error))
    }

    /// Whether the design does not carry its load to the supports: on a
    /// level-set run, the void's ersatz stiffness carries it (KOF-629); on a
    /// converged projected SIMP run, a load lacks material joined to a support
    /// through shared faces (KOF-249). Undefined on a SIMP run without
    /// projection, on one that did not converge, and before a SIMP run
    /// ends.
    #[wasm_bindgen(getter, js_name = loadPathBroken)]
    #[must_use]
    pub fn load_path_broken(&self) -> Option<bool> {
        match &self.optimizer {
            Optimizer::LevelSet(optimizer) => Some(optimizer.load_path_broken()),
            Optimizer::Solid(optimizer) => optimizer.load_path_broken(),
            Optimizer::Mixed(optimizer) => optimizer.load_path_broken(),
            Optimizer::Plane(optimizer) => optimizer.load_path_broken(),
        }
    }

    /// Check a design that an earlier run of this model and these settings
    /// returned, without a step (KOF-671): whether it does not carry its load
    /// to the supports, as `loadPathBroken` says of this run's own. A SIMP
    /// design must be a converged projected one: the check reads only a crisp
    /// design.
    ///
    /// # Errors
    /// A density field that does not fit the model, or a failed solve.
    #[wasm_bindgen(js_name = breaksLoadPath)]
    pub fn breaks_load_path(&mut self, density: &[f64]) -> Result<bool, JsError> {
        match &mut self.optimizer {
            Optimizer::Solid(optimizer) => optimizer.breaks_load_path(density),
            Optimizer::Mixed(optimizer) => optimizer.breaks_load_path(density),
            Optimizer::Plane(optimizer) => optimizer.breaks_load_path(density),
            Optimizer::LevelSet(optimizer) => optimizer.breaks_load_path(density),
        }
        .map_err(|error| to_js(&error))
    }

    /// The level-set update's settings the header logs: time step, volume
    /// step and `E_min/E₀`, or undefined for SIMP.
    #[wasm_bindgen(getter, js_name = levelSetUpdate)]
    #[must_use]
    pub fn level_set_update(&self) -> Option<Vec<f64>> {
        match &self.optimizer {
            Optimizer::LevelSet(optimizer) => {
                let settings = optimizer.settings();
                Some(vec![
                    settings.time_step,
                    settings.volume_step,
                    settings.emin_rel,
                ])
            }
            Optimizer::Solid(_) | Optimizer::Mixed(_) | Optimizer::Plane(_) => None,
        }
    }

    /// Entries in the history: once finished, the length to keep of the
    /// recorded steps (a capped run that fell back drops its last ones).
    #[wasm_bindgen(getter, js_name = historyLength)]
    #[must_use]
    pub fn history_length(&self) -> usize {
        match &self.optimizer {
            Optimizer::Solid(optimizer) => optimizer.history().len(),
            Optimizer::Mixed(optimizer) => optimizer.history().len(),
            Optimizer::Plane(optimizer) => optimizer.history().len(),
            Optimizer::LevelSet(optimizer) => optimizer.history().len(),
        }
    }

    #[wasm_bindgen(getter, js_name = elementCount)]
    #[must_use]
    pub fn element_count(&self) -> usize {
        match &self.optimizer {
            Optimizer::Solid(optimizer) => optimizer.element_count(),
            Optimizer::Mixed(optimizer) => optimizer.element_count(),
            Optimizer::Plane(optimizer) => optimizer.element_count(),
            Optimizer::LevelSet(optimizer) => optimizer.element_count(),
        }
    }

    #[wasm_bindgen(getter, js_name = dofCount)]
    #[must_use]
    pub fn dof_count(&self) -> usize {
        match &self.optimizer {
            Optimizer::Solid(optimizer) => optimizer.dof_count(),
            Optimizer::Mixed(optimizer) => optimizer.dof_count(),
            Optimizer::Plane(optimizer) => optimizer.dof_count(),
            Optimizer::LevelSet(optimizer) => optimizer.dof_count(),
        }
    }

    /// The filter radius in use (the default when the settings name none);
    /// for the level-set method, the regularization length ℓ.
    #[wasm_bindgen(getter, js_name = filterRadius)]
    #[must_use]
    pub fn filter_radius(&self) -> f64 {
        match &self.optimizer {
            Optimizer::Solid(optimizer) => optimizer.filter_radius(),
            Optimizer::Mixed(optimizer) => optimizer.filter_radius(),
            Optimizer::Plane(optimizer) => optimizer.filter_radius(),
            Optimizer::LevelSet(optimizer) => optimizer.regularization_length(),
        }
    }
}

/// What one `TopologyRun.step` did.
#[wasm_bindgen]
pub struct TopologyStep {
    report: StepReport,
}

#[wasm_bindgen]
impl TopologyStep {
    /// The iteration this step analysed, from 1.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn iteration(&self) -> usize {
        self.report.entry.iteration
    }

    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn compliance(&self) -> f64 {
        self.report.entry.compliance
    }

    /// Volume fraction of the analysed design.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn volume(&self) -> f64 {
        self.report.entry.volume
    }

    /// max|Δρ| of the step that followed.
    #[wasm_bindgen(getter, js_name = maxChange)]
    #[must_use]
    pub fn max_change(&self) -> f64 {
        self.report.entry.max_change
    }

    /// The normalized stress aggregate (stress units); undefined without a
    /// stress limit.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn stress(&self) -> Option<f64> {
        self.report.entry.stress
    }

    /// The true max relaxed von Mises stress; undefined without a limit.
    #[wasm_bindgen(getter, js_name = maxStress)]
    #[must_use]
    pub fn max_stress(&self) -> Option<f64> {
        self.report.entry.max_stress
    }

    /// The projection sharpness β the design was analysed at; undefined
    /// without a projection.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn beta(&self) -> Option<f64> {
        self.report.entry.beta
    }

    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn finished(&self) -> bool {
        self.report.finished
    }

    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn converged(&self) -> bool {
        self.report.converged
    }

    /// Whether to show `TopologyRun.density` now.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn stream(&self) -> bool {
        self.report.stream
    }

    /// The iteration whose design `TopologyRun.density` now holds.
    #[wasm_bindgen(getter, js_name = densityIteration)]
    #[must_use]
    pub fn density_iteration(&self) -> usize {
        self.report.density_iteration
    }

    /// Why the returned design is not this step's, for the log.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn note(&self) -> Option<String> {
        self.report.note.clone()
    }
}
