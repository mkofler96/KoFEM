// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The SIMP optimization loop, `min_compliance` or `min_volume`, optionally
//! stress-constrained.
//!
//! One iteration:
//! 1. SIMP-penalized solve → compliance c and dc/dρ;
//! 2. filter the sensitivities for mesh independence;
//! 3. one MMA step on the objective and constraints, within the move limit
//!    and [`ρ_min`, 1];
//! 4. converge on max|Δρ| < tolerance once the design also meets its limits,
//!    or stop at the iteration cap.
//!
//! A stress-constrained run adds the relaxed stress, its aggregate and one
//! adjoint solve after (1), and filters densities instead of sensitivities:
//! the design variable x is smoothed into the analysed density ρ̃ = H·x/Hs,
//! and every gradient is chained back to x exactly. Sigmund's sensitivity
//! filter is a heuristic tuned for compliance; applied to the mixed-sign
//! stress gradient it is no longer a derivative and MMA stalls.
//!
//! A projected run (KOF-249) filters densities too and projects ρ̃ to the
//! analysed ρ̄ ([`super::projection`]), with every gradient, the volume's
//! included, chained back through both. Its β rises in stages, and the run
//! converges only at the last β.
//!
//! [`SimpOptimizer`] runs one iteration per [`SimpOptimizer::step`], so the
//! caller can report progress and show the design between iterations.

use crate::error::FemError;
use crate::extremum::largest;

use super::filter::{
    mean_element_size, DensityFilter, FILTER_RADIUS_IN_ELEMENT_SIZES,
    PROJECTED_FILTER_RADIUS_IN_ELEMENT_SIZES,
};
use super::formulation::{
    constraint_count, formulate, FormulationInputs, Objective, COMPLIANCE_LIMIT_SLACK,
    STRESS_LIMIT_SLACK, VOLUME_LIMIT_SLACK,
};
use super::load_cases::{mean_compliance, mean_field, worst_compliance};
use super::load_path::{load_path_joined, ElementTopology};
use super::mma::Mma;
use super::projection::{
    chain_projected_sensitivity, BetaContinuation, HeavisideProjection, ProjectionSettings,
};
use super::simp::{ComplianceEvaluation, SimpModel};
use super::stress::{StressConstraint, StressEvaluation};
use super::topology_error;

/// A design domain the SIMP loop optimizes: one density per element, a
/// penalized solve with its compliance sensitivity, and — for an all-solid
/// model only — the stress constraint.
pub trait DesignModel {
    fn element_count(&self) -> usize;
    /// Element measures: volume, or facet area × thickness.
    fn volumes(&self) -> &[f64];
    /// Element centres, for the filter.
    fn centroids(&self) -> &[[f64; 3]];
    /// Unknowns of each solve.
    fn dof_count(&self) -> usize;
    /// Nodes of the mesh the elements are numbered over.
    fn node_count(&self) -> usize;
    /// An element's nodes; a node may come more than once.
    fn element_nodes(&self, element: usize) -> impl Iterator<Item = usize> + '_;
    /// An element's corner nodes, each once: what its faces are made of.
    fn element_corners(&self, element: usize) -> Vec<usize>;
    /// Per node: whether an applied load acts there in any load case, and
    /// whether a support holds a DOF there.
    fn loaded_and_held_nodes(&self) -> (Vec<bool>, Vec<bool>);
    /// The node groups couplings tie together, each its reference node and
    /// the nodes it grips; none unless the model has couplings.
    fn coupled_node_groups(&self) -> Vec<Vec<usize>> {
        Vec::new()
    }
    /// Whether each node carries a support or an applied load.
    fn nodes_at_loads_and_supports(&self) -> Vec<bool> {
        let (loaded, held) = self.loaded_and_held_nodes();
        loaded
            .iter()
            .zip(&held)
            .map(|(&loaded, &held)| loaded || held)
            .collect()
    }
    /// The elements' corners and measures, the couplings, and where loads and
    /// supports act: what [`load_path_joined`] reads.
    fn topology(&self) -> ElementTopology {
        let (loaded, held) = self.loaded_and_held_nodes();
        ElementTopology {
            corners: (0..self.element_count())
                .map(|element| self.element_corners(element))
                .collect(),
            measures: self.volumes().to_vec(),
            links: self.coupled_node_groups(),
            loaded,
            held,
        }
    }
    /// The elements with a node that carries a support or an applied load,
    /// in ascending order: what [`KeepSolid::AtLoadsAndSupports`] keeps solid.
    fn elements_at_loads_and_supports(&self) -> Vec<usize> {
        let marked = self.nodes_at_loads_and_supports();
        super::elements_touching(
            self.element_count(),
            |element| self.element_nodes(element),
            |node| marked[node],
        )
    }
    /// The elements with a node in `nodes`, in ascending order: what
    /// [`KeepSolid::AtNodes`] keeps solid.
    ///
    /// # Errors
    /// A node off the mesh.
    fn elements_at_nodes(&self, nodes: &[usize]) -> Result<Vec<usize>, FemError> {
        let marked = super::node_mask(self.node_count(), nodes)?;
        Ok(super::elements_touching(
            self.element_count(),
            |element| self.element_nodes(element),
            |node| marked[node],
        ))
    }
    /// The length the default filter radius is a multiple of: the cube root
    /// of the mean element volume, unless the domain measures its elements
    /// otherwise.
    ///
    /// # Errors
    /// As [`mean_element_size`].
    fn mean_element_size(&self) -> Result<f64, FemError> {
        mean_element_size(self.volumes())
    }
    /// What each load case counts for in the weighted mean compliance; the
    /// weights sum to 1.
    fn load_case_weights(&self) -> &[f64];
    /// Solve K(ρ)·u = f for every load case and return each one's compliance
    /// and its sensitivities, in the order of
    /// [`DesignModel::load_case_weights`].
    ///
    /// # Errors
    /// A density field that does not fit the model, or a failed solve.
    fn evaluate_load_cases(
        &mut self,
        rho: &[f64],
        penalty: f64,
        emin_rel: f64,
    ) -> Result<Vec<ComplianceEvaluation>, FemError>;
    /// [`DesignModel::evaluate_load_cases`] of a design unrelated to the
    /// run's, leaving the solver state the run carries between its designs
    /// as it was. A model that carries none evaluates as usual.
    ///
    /// # Errors
    /// As [`DesignModel::evaluate_load_cases`].
    fn evaluate_load_cases_alone(
        &mut self,
        rho: &[f64],
        penalty: f64,
        emin_rel: f64,
    ) -> Result<Vec<ComplianceEvaluation>, FemError> {
        self.evaluate_load_cases(rho, penalty, emin_rel)
    }
    /// The all-solid model that evaluates the stress constraint, or `None`
    /// where the constraint is not supported.
    fn stress_model(&mut self) -> Option<&mut SimpModel>;
}

impl DesignModel for SimpModel {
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
        self.mesh().dof_count()
    }

    fn node_count(&self) -> usize {
        self.mesh().node_count()
    }

    fn element_nodes(&self, element: usize) -> impl Iterator<Item = usize> + '_ {
        self.mesh()
            .element_nodes(element)
            .iter()
            .map(|&node| node as usize)
    }

    /// A quadratic tet lists 10 nodes and a quadratic hexahedron 20,
    /// corners first.
    fn element_corners(&self, element: usize) -> Vec<usize> {
        let nodes = self.mesh().element_nodes(element);
        let corners = match nodes.len() {
            10 => 4,
            20 => 8,
            count => count,
        };
        nodes[..corners].iter().map(|&node| node as usize).collect()
    }

    fn loaded_and_held_nodes(&self) -> (Vec<bool>, Vec<bool>) {
        Self::loaded_and_held_nodes(self)
    }

    fn load_case_weights(&self) -> &[f64] {
        Self::load_case_weights(self)
    }

    fn evaluate_load_cases(
        &mut self,
        rho: &[f64],
        penalty: f64,
        emin_rel: f64,
    ) -> Result<Vec<ComplianceEvaluation>, FemError> {
        Self::evaluate_load_cases(self, rho, penalty, emin_rel)
    }

    fn evaluate_load_cases_alone(
        &mut self,
        rho: &[f64],
        penalty: f64,
        emin_rel: f64,
    ) -> Result<Vec<ComplianceEvaluation>, FemError> {
        Self::evaluate_load_cases_alone(self, rho, penalty, emin_rel)
    }

    fn stress_model(&mut self) -> Option<&mut SimpModel> {
        Some(self)
    }
}

/// Which elements a run keeps solid where its loads and supports act
/// (KOF-644).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum KeepSolid {
    /// The elements with a node that carries a support or an applied load
    /// ([`DesignModel::elements_at_loads_and_supports`]): every load is
    /// introduced at its nodes, as on a solid or a 2D part.
    AtLoadsAndSupports,
    /// The elements with a node in the list
    /// ([`DesignModel::elements_at_nodes`]), in the model's node numbering:
    /// for a model where a load acts on the design itself, a pressure on a
    /// shell, whose nodes the caller leaves out.
    AtNodes(Vec<usize>),
}

/// The settings of one run; [`SimpSettings::default`] holds the ADR-0002
/// defaults.
#[derive(Debug, Clone, PartialEq)]
pub struct SimpSettings {
    pub objective: Objective,
    /// `min_compliance`: the target `Σρ_e·V_e` / `ΣV_e`, in (0, 1].
    pub volume_fraction: f64,
    /// `min_volume`: `c_allow` (> 0); `None` only together with a stress limit.
    /// `min_compliance` has no compliance row and takes `None`.
    pub compliance_limit: Option<f64>,
    /// SIMP penalty p.
    pub penalty: f64,
    /// `r_min` in model length units (> 0); `None` takes 1.5 mean element sizes
    /// ([`default_filter_radius`]), or 2 on a projected run
    /// ([`PROJECTED_FILTER_RADIUS_IN_ELEMENT_SIZES`]).
    pub filter_radius: Option<f64>,
    pub move_limit: f64,
    pub max_iterations: usize,
    /// Convergence on max|Δρ|.
    pub tolerance: f64,
    /// Stiffness floor `E_min/E₀`.
    pub emin_rel: f64,
    /// Design lower bound (> 0 with a stress limit whose p − q < 1).
    pub rho_min: f64,
    /// Elements kept at density 1 and at `rho_min`. They are not design
    /// variables but count toward the volume and take part in the filter.
    pub passive_solid: Vec<usize>,
    pub passive_void: Vec<usize>,
    /// The elements kept solid where the loads and supports act, except
    /// those the passive lists already pin. `None`: every element is left to
    /// the design.
    pub keep_solid: Option<KeepSolid>,
    pub stress: Option<StressConstraint>,
    /// Project the density-filtered design toward void and solid; `None`
    /// keeps Sigmund's sensitivity filter (or, with a stress limit, the
    /// density filter alone).
    pub projection: Option<ProjectionSettings>,
    /// Report the design for display every this many iterations (and always
    /// the last one).
    pub stream_every: usize,
}

impl Default for SimpSettings {
    fn default() -> Self {
        Self {
            objective: Objective::MinCompliance,
            volume_fraction: 0.5,
            compliance_limit: None,
            penalty: 3.0,
            filter_radius: None,
            move_limit: 0.2,
            max_iterations: 100,
            tolerance: 0.01,
            emin_rel: 1e-9,
            rho_min: 0.0,
            passive_solid: Vec::new(),
            passive_void: Vec::new(),
            keep_solid: None,
            stress: None,
            projection: None,
            stream_every: 1,
        }
    }
}

/// One analysed design in the history. `compliance` is c(ρ) — over several
/// load cases their weighted mean in a minimum-compliance run, and the worst
/// case in a minimum-volume run, whose limit holds in each —, `volume` the
/// volume fraction, `max_change` max|Δρ| of the step that followed (of the
/// analysed density ρ̄ in a projected run, else of the design variable). A
/// stress-constrained run also records the normalized aggregate the
/// constraint bounds (`stress`) and the true max relaxed von Mises stress
/// (`max_stress`), both in stress units and of the worst load case.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct HistoryEntry {
    pub iteration: usize,
    pub compliance: f64,
    pub volume: f64,
    pub max_change: f64,
    pub stress: Option<f64>,
    pub max_stress: Option<f64>,
    /// The projection sharpness β the design was analysed at, in a projected
    /// run.
    pub beta: Option<f64>,
}

/// What one [`SimpOptimizer::step`] did.
#[derive(Debug, Clone, PartialEq)]
pub struct StepReport {
    /// The design this step analysed.
    pub entry: HistoryEntry,
    /// The run is over: converged, at the cap, or fallen back.
    pub finished: bool,
    pub converged: bool,
    /// Show [`SimpOptimizer::density`] now, as the design of iteration
    /// `density_iteration`.
    pub stream: bool,
    pub density_iteration: usize,
    /// Why the returned design is not this step's, for the log.
    pub note: Option<String>,
}

/// The result of a finished run.
#[derive(Debug, Clone, PartialEq)]
pub struct SimpResult {
    /// `ρ_e` per element, the design of the last history entry.
    pub density: Vec<f64>,
    /// Its solution under the first load case, 3 per node.
    pub displacements: Vec<f64>,
    pub history: Vec<HistoryEntry>,
    pub iterations: usize,
    /// Stopped on the tolerance, not the cap.
    pub converged: bool,
    /// On a converged projected run: the returned design does not carry
    /// every load to a support, through shared faces and in the smooth shape
    /// ([`load_path_joined`] at ρ ≥ 0.5). `None` on a run without projection, whose gray band the
    /// check cannot read, and on a run that stopped short of convergence,
    /// still gray at a lower β.
    pub load_path_broken: Option<bool>,
}

/// The density the load-path check counts as material: the app's default
/// display threshold, so the check reads the design the user sees.
pub const LOAD_PATH_DENSITY: f64 = 0.5;

/// Run a whole optimization, handing the design to `on_density` as
/// [`SimpSettings::stream_every`] asks.
///
/// # Errors
/// As [`SimpOptimizer::new`] and [`SimpOptimizer::step`].
pub fn optimize<M: DesignModel>(
    model: M,
    settings: &SimpSettings,
    mut on_density: impl FnMut(usize, &[f64]),
) -> Result<SimpResult, FemError> {
    let mut optimizer = SimpOptimizer::new(model, settings)?;
    loop {
        let report = optimizer.step()?;
        if report.stream {
            on_density(report.density_iteration, optimizer.density());
        }
        if report.finished {
            return Ok(optimizer.into_result());
        }
    }
}

/// Element state in the design domain.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Pin {
    Active,
    Solid,
    Void,
}

/// The last analysed design that met its limits, returned instead of an
/// infeasible one when the cap lands on it.
struct Feasible {
    iteration: usize,
    rho: Vec<f64>,
    displacements: Vec<f64>,
}

/// A SIMP run in progress.
pub struct SimpOptimizer<M: DesignModel = SimpModel> {
    model: M,
    settings: SimpSettings,
    pins: Vec<Pin>,
    active: Vec<usize>,
    filter: DensityFilter,
    filter_radius: f64,
    mma: Mma,
    /// Design variables of the active elements.
    design: Vec<f64>,
    /// Design field over every element (passives pinned).
    xfull: Vec<f64>,
    /// The design the last step analysed (before the first: the start).
    rho: Vec<f64>,
    /// Its density-filtered field ρ̃, in a projected run.
    filtered: Vec<f64>,
    /// The β schedule of a projected run.
    continuation: Option<BetaContinuation>,
    /// The MMA step the last step took, applied when the next one starts.
    next_design: Option<Vec<f64>>,
    total_volume: f64,
    volume_cap: f64,
    /// `c_allow` of a `min_volume` run that has one.
    compliance_limit: Option<f64>,
    stress_excluded: Vec<bool>,
    /// Adaptive normalization `c_k` (Le et al. eq. 17) of each load case;
    /// empty before the first.
    stress_norms: Vec<f64>,
    /// Lowest true max stress of an iterate within the volume budget.
    lowest_stress: Option<(f64, usize)>,
    /// 1/c₀, fixed at the first iteration.
    compliance_scale: Option<f64>,
    history: Vec<HistoryEntry>,
    displacements: Vec<f64>,
    best_feasible: Option<Feasible>,
    finished: bool,
    converged: bool,
    load_path_broken: Option<bool>,
}

impl<M: DesignModel> SimpOptimizer<M> {
    /// Check the settings against the model and set up the run: the design
    /// domain, the filter and MMA. Active elements start at the volume
    /// fraction (`min_compliance`) or at full material (`min_volume`, so the
    /// first solve checks `c_allow` and MMA starts inside the feasible set).
    ///
    /// # Errors
    /// Settings out of range, contradictory passive pins, an infeasible
    /// volume fraction, or no design variables.
    #[allow(
        clippy::too_many_lines,
        reason = "the setting checks, one after the other"
    )]
    pub fn new(mut model: M, settings: &SimpSettings) -> Result<Self, FemError> {
        let settings = settings.clone();
        let count = model.element_count();
        let min_volume = settings.objective == Objective::MinVolume;
        let fraction_ok = settings.volume_fraction > 0.0 && settings.volume_fraction <= 1.0;
        if settings.objective == Objective::MinCompliance && !fraction_ok {
            return Err(topology_error(format!(
                "the volume fraction must be in (0, 1], got {}",
                settings.volume_fraction
            )));
        }
        let compliance_limit = settings.compliance_limit;
        if let Some(limit) = compliance_limit {
            if !min_volume {
                return Err(topology_error(
                    "the min_compliance objective takes no compliance limit — it minimizes \
                     compliance; a limit bounds the min_volume objective",
                ));
            }
            if !(limit.is_finite() && limit > 0.0) {
                return Err(topology_error(format!(
                    "the compliance limit must be finite and positive, got {limit}"
                )));
            }
        } else if min_volume && settings.stress.is_none() {
            return Err(topology_error(
                "the min_volume objective needs a compliance limit, a stress limit, or both",
            ));
        }
        if !(settings.rho_min >= 0.0 && settings.rho_min < 1.0) {
            return Err(topology_error("rho_min must be in [0, 1)"));
        }
        if settings.max_iterations == 0 {
            return Err(topology_error("maxIterations must be a positive integer"));
        }
        if settings.stream_every == 0 {
            return Err(topology_error("streamEvery must be a positive integer"));
        }
        let positive = |value: f64| value.is_finite() && value > 0.0;
        if !positive(settings.penalty) {
            return Err(topology_error(
                "the SIMP penalty must be finite and positive",
            ));
        }
        if let Some(radius) = settings.filter_radius {
            if !positive(radius) {
                return Err(topology_error(format!(
                    "the filter radius must be finite and positive, got {radius}; leave it \
                     unset for 1.5 mean element sizes"
                )));
            }
        }
        if !positive(settings.move_limit) {
            return Err(topology_error("the move limit must be finite and positive"));
        }
        if !positive(settings.tolerance) {
            return Err(topology_error("the tolerance must be finite and positive"));
        }
        if !(positive(settings.emin_rel) && settings.emin_rel < 1.0) {
            return Err(topology_error(
                "the stiffness floor emin_rel must be in (0, 1)",
            ));
        }
        if settings.stress.is_some() && model.stress_model().is_none() {
            return Err(topology_error(
                "the maximum-stress constraint (constraints.maxStress) is supported for \
                 all-solid models only — shell, coupled shell/solid and 2D models cannot be \
                 stress-constrained yet. Remove the stress limit, or optimize an all-solid model",
            ));
        }
        if let Some(stress) = &settings.stress {
            if !positive(stress.limit) {
                return Err(topology_error(
                    "the stress limit sigma_allow must be finite and positive",
                ));
            }
            if !(stress.parameter.is_finite() && stress.parameter >= 1.0) {
                return Err(topology_error(
                    "the stress aggregation parameter P must be >= 1",
                ));
            }
            if !(stress.relaxation.is_finite()
                && stress.relaxation >= 0.0
                && stress.relaxation < settings.penalty)
            {
                return Err(topology_error(format!(
                    "the stress relaxation q must satisfy 0 <= q < p (penalty {})",
                    settings.penalty
                )));
            }
            if !(positive(stress.alpha) && stress.alpha <= 1.0) {
                return Err(topology_error(
                    "the stress normalization alpha must be in (0, 1]",
                ));
            }
            if settings.penalty - stress.relaxation < 1.0 && settings.rho_min <= 0.0 {
                return Err(topology_error(
                    "a stress-constrained run needs rho_min > 0 — the relaxed stress \
                     rho^(p-q) has an unbounded derivative at rho = 0",
                ));
            }
        }

        let continuation = match &settings.projection {
            None => None,
            Some(projection) => {
                HeavisideProjection::new(projection.threshold, projection.beta_start)?;
                Some(BetaContinuation::new(
                    projection.beta_start,
                    projection.beta_max,
                    projection.stage_iterations,
                )?)
            }
        };

        let mut pins = vec![Pin::Active; count];
        for (list, pin, which) in [
            (&settings.passive_solid, Pin::Solid, "solid"),
            (&settings.passive_void, Pin::Void, "void"),
        ] {
            for &element in list {
                let slot = pins.get_mut(element).ok_or_else(|| {
                    topology_error(format!(
                        "passive {which} element index {element} is out of range [0, {count})"
                    ))
                })?;
                if *slot != Pin::Active && *slot != pin {
                    return Err(topology_error(format!(
                        "element {element} is listed as both passive solid and passive void"
                    )));
                }
                *slot = pin;
            }
        }
        let keep = settings.keep_solid.is_some();
        let kept = match &settings.keep_solid {
            None => Vec::new(),
            Some(KeepSolid::AtLoadsAndSupports) => model.elements_at_loads_and_supports(),
            Some(KeepSolid::AtNodes(nodes)) => model.elements_at_nodes(nodes)?,
        };
        for element in kept {
            if pins[element] == Pin::Active {
                pins[element] = Pin::Solid;
            }
        }
        let active: Vec<usize> = (0..count)
            .filter(|&element| pins[element] == Pin::Active)
            .collect();
        if active.is_empty() {
            return Err(topology_error(if keep {
                "every element is pinned — no design variables: every element the regions \
                 leave to the design touches a support or a load. Stop keeping the elements at \
                 loads and supports solid"
            } else {
                "every element is pinned — no design variables"
            }));
        }

        let volumes = model.volumes();
        let total_volume: f64 = volumes.iter().sum();
        if total_volume.is_nan() || total_volume <= 0.0 {
            return Err(topology_error("the mesh has no volume"));
        }
        let volume_cap = settings.volume_fraction * total_volume;
        // The least reachable volume: pinned solid plus rho_min elsewhere.
        let solid_volume: f64 = (0..count)
            .filter(|&element| pins[element] == Pin::Solid)
            .map(|element| volumes[element])
            .sum();
        let least = solid_volume + settings.rho_min * (total_volume - solid_volume);
        if !min_volume && least > volume_cap * (1.0 + 1e-9) {
            let pinned = if keep {
                "the pinned-solid volume, which includes the elements at loads and supports"
            } else {
                "the pinned-solid volume"
            };
            return Err(topology_error(format!(
                "volume fraction {} is infeasible — the minimum reachable volume fraction is \
                 {} given rho_min and {pinned}",
                settings.volume_fraction,
                least / total_volume
            )));
        }

        let filter_radius = match settings.filter_radius {
            Some(radius) => radius,
            None if settings.projection.is_some() => {
                PROJECTED_FILTER_RADIUS_IN_ELEMENT_SIZES * model.mean_element_size()?
            }
            None => FILTER_RADIUS_IN_ELEMENT_SIZES * model.mean_element_size()?,
        };
        let filter = DensityFilter::new(model.centroids(), filter_radius)?;

        let start = if min_volume {
            1.0
        } else {
            settings.volume_fraction
        };
        let xfull: Vec<f64> = pins
            .iter()
            .map(|pin| match pin {
                Pin::Active => start,
                Pin::Solid => 1.0,
                Pin::Void => settings.rho_min,
            })
            .collect();
        let design: Vec<f64> = active.iter().map(|&element| xfull[element]).collect();
        let rows = constraint_count(
            settings.objective,
            compliance_limit.is_some(),
            settings.stress.is_some(),
            model.load_case_weights().len(),
        )?;
        let mma = Mma::new(
            active.len(),
            rows,
            vec![settings.rho_min; active.len()],
            vec![1.0; active.len()],
            settings.move_limit,
        )?;
        let stress_excluded = pins.iter().map(|&pin| pin == Pin::Void).collect();
        let mut optimizer = Self {
            model,
            pins,
            active,
            filter,
            filter_radius,
            mma,
            design,
            rho: Vec::new(),
            filtered: Vec::new(),
            continuation,
            xfull,
            total_volume,
            volume_cap,
            compliance_limit,
            stress_excluded,
            stress_norms: Vec::new(),
            lowest_stress: None,
            compliance_scale: None,
            history: Vec::with_capacity(settings.max_iterations),
            displacements: Vec::new(),
            best_feasible: None,
            finished: false,
            next_design: None,
            converged: false,
            load_path_broken: None,
            settings,
        };
        (optimizer.filtered, optimizer.rho) = optimizer.physical(&optimizer.xfull)?;
        Ok(optimizer)
    }

    /// The projection at the current β of a projected run.
    fn projection(&self) -> Result<Option<HeavisideProjection>, FemError> {
        match (&self.settings.projection, &self.continuation) {
            (Some(projection), Some(continuation)) => Ok(Some(HeavisideProjection::new(
                projection.threshold,
                continuation.beta(),
            )?)),
            _ => Ok(None),
        }
    }

    /// Whether the run filters densities, and chains every gradient back
    /// through the filter, instead of filtering sensitivities.
    fn filters_density(&self) -> bool {
        self.settings.stress.is_some() || self.settings.projection.is_some()
    }

    /// The filtered field ρ̃ of a design field (empty without the density
    /// filter) and its analysed density: the field itself, or its
    /// density-filtered form, projected in a projected run, with the
    /// passives re-pinned.
    fn physical(&self, xfull: &[f64]) -> Result<(Vec<f64>, Vec<f64>), FemError> {
        if !self.filters_density() {
            return Ok((Vec::new(), xfull.to_vec()));
        }
        let (filtered, mut rho) = match self.projection()? {
            None => {
                let filtered = self.filter.filter_density(xfull)?;
                (filtered.clone(), filtered)
            }
            Some(projection) => super::projected_density(&self.filter, &projection, xfull)?,
        };
        for (element, value) in rho.iter_mut().enumerate() {
            if self.pins[element] != Pin::Active {
                *value = xfull[element];
            }
        }
        Ok((filtered, rho))
    }

    /// The compliance of the load cases as the run judges it: the weighted
    /// mean it minimizes, or the worst case, which its limit bounds.
    fn judged_compliance(&self, evaluations: &[ComplianceEvaluation]) -> f64 {
        match self.settings.objective {
            Objective::MinCompliance => {
                mean_compliance(self.model.load_case_weights(), evaluations)
            }
            Objective::MinVolume => worst_compliance(evaluations),
        }
    }

    /// The compliance of the full part, in its worst load case: every design
    /// element solid, the passive regions as pinned (KOF-629). A
    /// minimum-volume run starts from
    /// it; a limit is chosen against it. It is the part itself, so it is not
    /// passed through the run's density filter or projection, which would
    /// lower the elements beside a void region.
    ///
    /// # Errors
    /// A failed solve.
    pub fn full_compliance(&mut self) -> Result<f64, FemError> {
        let rho: Vec<f64> = self
            .pins
            .iter()
            .map(|pin| match pin {
                Pin::Active | Pin::Solid => 1.0,
                Pin::Void => self.settings.rho_min,
            })
            .collect();
        let (penalty, emin) = (self.settings.penalty, self.settings.emin_rel);
        let evaluations = self.model.evaluate_load_cases_alone(&rho, penalty, emin)?;
        Ok(worst_compliance(&evaluations))
    }

    /// The filter radius in use (the default when the settings name none).
    #[must_use]
    pub fn filter_radius(&self) -> f64 {
        self.filter_radius
    }

    #[must_use]
    pub fn element_count(&self) -> usize {
        self.model.element_count()
    }

    /// Unknowns of each solve.
    #[must_use]
    pub fn dof_count(&self) -> usize {
        self.model.dof_count()
    }

    /// The design the last step analysed (once finished: the returned one).
    #[must_use]
    pub fn density(&self) -> &[f64] {
        &self.rho
    }

    #[must_use]
    pub fn history(&self) -> &[HistoryEntry] {
        &self.history
    }

    #[must_use]
    pub fn is_finished(&self) -> bool {
        self.finished
    }

    #[must_use]
    pub fn converged(&self) -> bool {
        self.converged
    }

    /// On a converged projected run: whether the returned design leaves a
    /// load without material joined to a support (see
    /// [`SimpResult::load_path_broken`]). `None` before the run ends, on a
    /// run without projection and on a run that did not converge.
    #[must_use]
    pub fn load_path_broken(&self) -> Option<bool> {
        self.load_path_broken
    }

    /// Record the load-path check of the returned design, on a converged
    /// projected run: convergence needs β at its maximum, so the design is
    /// crisp.
    fn check_load_path(&mut self) {
        if self.converged && self.settings.projection.is_some() {
            self.load_path_broken = Some(self.leaves_load_unjoined(&self.rho));
        }
    }

    fn leaves_load_unjoined(&self, density: &[f64]) -> bool {
        !load_path_joined(&self.model.topology(), density, LOAD_PATH_DENSITY)
    }

    /// [`SimpOptimizer::load_path_broken`] for a crisp design of this model
    /// that an earlier run returned, one density per element (KOF-671). It
    /// takes no solve.
    ///
    /// # Errors
    /// A density field that does not fit the model.
    pub fn breaks_load_path(&self, density: &[f64]) -> Result<bool, FemError> {
        let count = self.model.element_count();
        if density.len() != count {
            return Err(topology_error(format!(
                "the density field has {} entries, but the design domain has {count} elements",
                density.len()
            )));
        }
        Ok(self.leaves_load_unjoined(density))
    }

    #[must_use]
    pub fn into_result(self) -> SimpResult {
        SimpResult {
            load_path_broken: self.load_path_broken,
            iterations: self.history.len(),
            density: self.rho,
            displacements: self.displacements,
            history: self.history,
            converged: self.converged,
        }
    }

    /// The relaxed stress of every load case with its updated normalization
    /// (Le et al. eq. 17), each case with a norm of its own.
    fn evaluate_stresses(
        &mut self,
        stress: &StressConstraint,
        evaluations: &[ComplianceEvaluation],
    ) -> Result<Vec<(f64, StressEvaluation)>, FemError> {
        let (penalty, emin) = (self.settings.penalty, self.settings.emin_rel);
        let mut states = Vec::with_capacity(evaluations.len());
        for (case, evaluation) in evaluations.iter().enumerate() {
            let evaluated = self
                .model
                .stress_model()
                .ok_or_else(|| topology_error("this model has no stress constraint"))?
                .evaluate_stress(
                    &self.rho,
                    &evaluation.displacements,
                    penalty,
                    emin,
                    penalty - stress.relaxation,
                    stress,
                    Some(&self.stress_excluded),
                )?;
            let ratio = if evaluated.aggregate > 0.0 {
                (evaluated.max_relaxed / stress.limit) / evaluated.aggregate
            } else {
                1.0
            };
            let norm = match self.stress_norms.get(case) {
                None => ratio,
                Some(previous) => stress.alpha * ratio + (1.0 - stress.alpha) * previous,
            };
            states.push((norm, evaluated));
        }
        self.stress_norms = states.iter().map(|&(norm, _)| norm).collect();
        Ok(states)
    }

    /// Analyse the current design, record it, and take the MMA step unless
    /// the run ends here.
    ///
    /// # Errors
    /// The run is already finished, a solve fails, the compliance limit is
    /// below what full material reaches, or no iterate met the stress limit
    /// by the cap.
    #[allow(
        clippy::too_many_lines,
        reason = "one iteration, kept whole so its stages read in order"
    )]
    pub fn step(&mut self) -> Result<StepReport, FemError> {
        if self.finished {
            return Err(topology_error("the optimization has already finished"));
        }
        if let Some(next) = self.next_design.take() {
            for (&element, &value) in self.active.iter().zip(&next) {
                self.xfull[element] = value;
            }
            self.design = next;
            (self.filtered, self.rho) = self.physical(&self.xfull)?;
        }
        let iteration = self.history.len() + 1;
        let settings = self.settings.clone();
        let (penalty, emin) = (settings.penalty, settings.emin_rel);
        let min_volume = settings.objective == Objective::MinVolume;
        let count = self.model.element_count();

        // (1) The penalized solve of every load case.
        let mut evaluations = self.model.evaluate_load_cases(&self.rho, penalty, emin)?;
        let compliance = self.judged_compliance(&evaluations);
        let compliance_scale = *self.compliance_scale.get_or_insert(if compliance > 0.0 {
            1.0 / compliance
        } else {
            1.0
        });
        // Compliance falls with every ρ_e, so full material (iteration 1 of
        // min_volume) is the least any design reaches.
        if let Some(limit) = self.compliance_limit {
            if iteration == 1 && compliance > limit * (1.0 + 1e-9) {
                return Err(topology_error(format!(
                    "compliance limit {limit} is infeasible — even the full-material design \
                     has compliance {compliance}; raise the limit above that value"
                )));
            }
        }

        // (1b) The relaxed stress of every load case, its aggregate and the
        // adjoint sensitivity.
        let stress_states = match &settings.stress {
            Some(stress) => self.evaluate_stresses(stress, &evaluations)?,
            None => Vec::new(),
        };

        // (2) Sensitivities: the sensitivity filter on dc/dρ, or with a stress
        // limit or a projection every gradient chained back through the
        // projection and the density filter (the passives do not depend on x).
        let volumes = self.model.volumes();
        let mut compliances: Vec<(f64, Vec<f64>)> = match (min_volume, self.compliance_limit) {
            (false, _) => vec![(
                compliance,
                mean_field(
                    self.model.load_case_weights(),
                    evaluations
                        .iter()
                        .map(|evaluation| evaluation.dcompliance.as_slice()),
                ),
            )],
            (true, Some(_)) => evaluations
                .iter()
                .map(|evaluation| (evaluation.compliance, evaluation.dcompliance.clone()))
                .collect(),
            (true, None) => Vec::new(),
        };
        let mut stresses: Vec<(f64, Vec<f64>)> = stress_states
            .iter()
            .map(|(norm, evaluated)| {
                let gradient = evaluated.daggregate.iter().map(|value| value * norm);
                (norm * evaluated.aggregate, gradient.collect())
            })
            .collect();
        let mut dvolume = Vec::new();
        let filters_density = self.filters_density();
        if filters_density {
            dvolume = volumes.to_vec();
            let projection = self.projection()?;
            for gradient in compliances
                .iter_mut()
                .chain(&mut stresses)
                .map(|(_, gradient)| gradient)
                .chain([&mut dvolume])
            {
                for element in 0..count {
                    if self.pins[element] != Pin::Active {
                        gradient[element] = 0.0;
                    }
                }
                match &projection {
                    None => self.filter.chain_density_sensitivity(gradient)?,
                    Some(projection) => chain_projected_sensitivity(
                        &self.filter,
                        projection,
                        &self.filtered,
                        gradient,
                    )?,
                }
            }
        } else {
            for (_, gradient) in &mut compliances {
                self.filter.filter_sensitivity(&self.rho, gradient)?;
            }
        }
        let used_volume: f64 = self
            .rho
            .iter()
            .zip(volumes)
            .map(|(rho, volume)| rho * volume)
            .sum();
        let volume = used_volume / self.total_volume;
        let step = formulate(&FormulationInputs {
            objective: settings.objective,
            active: &self.active,
            volumes,
            total_volume: self.total_volume,
            used_volume,
            compliances: &compliances,
            dvolume: filters_density.then_some(dvolume.as_slice()),
            volume_cap: self.volume_cap,
            compliance_limit: self.compliance_limit,
            compliance_scale,
            stresses: &stresses,
        })?;

        // (3) One MMA step, and the change it would make.
        let next = self
            .mma
            .update(&self.design, step.f0, &step.df0, &step.fval, &step.dfdx)?;
        let max_change = if self.settings.projection.is_some() {
            // The density filter smooths away part of every step in x, so a
            // projected run measures the step on the analysed density, as
            // Ferrari & Sigmund (2020, section 3.3) take their residual on the
            // physical field.
            let mut stepped = self.xfull.clone();
            for (&element, &value) in self.active.iter().zip(&next) {
                stepped[element] = value;
            }
            let (_, analysed) = self.physical(&stepped)?;
            largest(
                0.0,
                analysed
                    .iter()
                    .zip(&self.rho)
                    .map(|(new, old)| (new - old).abs()),
            )
        } else {
            largest(
                0.0,
                next.iter()
                    .zip(&self.design)
                    .map(|(new, old)| (new - old).abs()),
            )
        };

        // (4) Record the analysed design.
        let max_stress = stress_states
            .iter()
            .map(|(_, evaluated)| evaluated.max_relaxed)
            .reduce(f64::max);
        let stress_measure = stresses
            .iter()
            .map(|&(measure, _)| measure)
            .reduce(f64::max);
        let entry = HistoryEntry {
            iteration,
            compliance,
            volume,
            max_change,
            stress: settings
                .stress
                .zip(stress_measure)
                .map(|(stress, measure)| measure * stress.limit),
            max_stress,
            beta: self.continuation.as_ref().map(BetaContinuation::beta),
        };
        self.history.push(entry);
        self.displacements = evaluations.swap_remove(0).displacements;

        // A constrained design converges only once it honours its limits.
        let compliance_ok = self
            .compliance_limit
            .is_none_or(|limit| compliance <= limit * (1.0 + COMPLIANCE_LIMIT_SLACK));
        let stress_ok = match (&settings.stress, max_stress) {
            (Some(stress), Some(peak)) => peak <= stress.limit * (1.0 + STRESS_LIMIT_SLACK),
            _ => true,
        };
        // The volume is linear in the design variable only without the
        // stress limit and the projection; then MMA keeps it exactly.
        let volume_ok = min_volume
            || (settings.stress.is_none() && settings.projection.is_none())
            || used_volume <= self.volume_cap * (1.0 + VOLUME_LIMIT_SLACK);
        let feasible = compliance_ok && stress_ok && volume_ok;
        if let Some(peak) = max_stress {
            if volume_ok && self.lowest_stress.is_none_or(|(lowest, _)| peak < lowest) {
                self.lowest_stress = Some((peak, iteration));
            }
        }
        // A run with limits beyond the volume falls back to its last design
        // that met them; a capped minimum-compliance run, projected or not,
        // returns its last design as not converged.
        let falls_back = min_volume || settings.stress.is_some();
        if falls_back && feasible {
            self.best_feasible = Some(Feasible {
                iteration,
                rho: self.rho.clone(),
                displacements: self.displacements.clone(),
            });
        }
        let sharpest = self
            .continuation
            .as_ref()
            .is_none_or(BetaContinuation::at_max);
        let converged = max_change < settings.tolerance && feasible && sharpest;
        let last = converged || iteration >= settings.max_iterations;

        if last && !feasible && falls_back {
            let Some(best) = self.best_feasible.take() else {
                return Err(self.stress_infeasible(iteration));
            };
            let note = if let Some(peak) = max_stress {
                format!(
                    "hit max_iterations on a design above its limits (c={compliance}, \
                     vol={volume:.4}, max stress={peak}); returning the last design that met \
                     them (it {})",
                    best.iteration
                )
            } else {
                // Without a stress limit only the compliance limit can be
                // broken, and `new` requires one for such a run.
                let limit = self.compliance_limit.ok_or_else(|| {
                    topology_error(
                        "internal: an infeasible design without a stress limit, in a run \
                         without a compliance limit",
                    )
                })?;
                format!(
                    "hit max_iterations with c={compliance} above c_allow={limit}; returning \
                     the last design that met the limit (it {})",
                    best.iteration
                )
            };
            self.rho = best.rho;
            self.displacements = best.displacements;
            self.history.truncate(best.iteration);
            self.finished = true;
            self.converged = false;
            return Ok(StepReport {
                entry,
                finished: true,
                converged: false,
                stream: true,
                density_iteration: best.iteration,
                note: Some(note),
            });
        }
        let stream = last || iteration.is_multiple_of(settings.stream_every);
        if last {
            self.finished = true;
            self.converged = converged;
            self.check_load_path();
        } else {
            // Applied by the next step, so `density` stays this step's design
            // for the caller to show alongside this step's metrics.
            self.next_design = Some(next);
            // MMA keeps its asymptotes across a change of β: restarting them
            // lets the first steps at a sharper projection move the design
            // by a whole void-to-solid flip, which broke minimum-volume runs
            // on the MBB beam apart (KOF-249).
            let tolerance = settings.tolerance;
            if let Some(continuation) = &mut self.continuation {
                continuation.advance(max_change, tolerance);
            }
        }
        Ok(StepReport {
            entry,
            finished: last,
            converged: last && converged,
            stream,
            density_iteration: iteration,
            note: None,
        })
    }

    /// No iterate met the stress limit (within the volume budget) by the cap.
    fn stress_infeasible(&self, iterations: usize) -> FemError {
        let min_volume = self.settings.objective == Objective::MinVolume;
        let limit = self.settings.stress.map_or(0.0, |stress| stress.limit);
        let budget = if min_volume {
            ""
        } else {
            " within the volume budget"
        };
        let reached = match self.lowest_stress {
            None => "no design even met the volume budget alongside it".to_owned(),
            Some((peak, at)) => format!(
                "the lowest peak von Mises stress{budget} was {} (iteration {at})",
                rounded(peak)
            ),
        };
        let advice = if min_volume {
            "Raise the limit, or allow more iterations."
        } else {
            "Raise the limit or the volume fraction, or allow more iterations."
        };
        // The limit as the user gave it; only computed stresses are rounded.
        topology_error(format!(
            "The stress limit {limit} was not met in {iterations} iterations: {reached}. {advice}"
        ))
    }
}

/// A stress for a message: three significant digits, without a fraction
/// once it reaches 100 (2037.92 → "2038", 1.23456 → "1.23").
fn rounded(value: f64) -> String {
    let magnitude = value.abs();
    if !(magnitude.is_finite() && magnitude > 0.0) {
        return format!("{value}");
    }
    let digits = 2.0 - magnitude.log10().floor();
    // A whole number of decimals in 0..=15 for any finite non-zero value.
    #[allow(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "clamped to 0..=15 first"
    )]
    let decimals = digits.clamp(0.0, 15.0) as usize;
    format!("{value:.decimals$}")
}
