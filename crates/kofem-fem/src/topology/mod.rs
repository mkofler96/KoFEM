// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Density-based topology optimization (SIMP, ADR-0002) on solid meshes of
//! linear tetrahedra and hexahedra, on shell and coupled shell/solid models
//! ([`mixed`]) and on 2D plane stress and plane strain models ([`plane`]): the penalized solve and its sensitivities ([`simp`]), the
//! mesh-independence filter ([`filter`]), the MMA optimizer ([`mma`]), the
//! `min_compliance` / `min_volume` formulations ([`formulation`]), the
//! maximum-stress constraint ([`stress`]) and the loop that drives them
//! ([`optimize`]); and the reaction–diffusion level-set method on solid meshes
//! ([`level_set`]). The stored reference designs
//! (`web/tests/fixtures/engine-solves`) check the designs they give.

pub mod filter;
pub mod formulation;
pub mod level_set;
pub mod mixed;
pub mod mma;
pub mod optimize;
pub mod plane;
pub mod simp;
pub mod stress;

pub use filter::{default_filter_radius, mean_element_size, DensityFilter, Neighbour};
pub use formulation::{Objective, COMPLIANCE_LIMIT_SLACK, STRESS_LIMIT_SLACK, VOLUME_LIMIT_SLACK};
pub use level_set::{
    level_set_density, optimize_level_set, tet_positive_fraction, LevelSetOptimizer,
    LevelSetResult, LevelSetSettings,
};
pub use mixed::{MixedSimpModel, MixedSolver};
pub use mma::Mma;
pub use optimize::{
    optimize, DesignModel, HistoryEntry, SimpOptimizer, SimpResult, SimpSettings, StepReport,
};
pub use plane::PlaneSimpModel;
pub use simp::{
    simp_scale, simp_scale_deriv, ComplianceEvaluation, SimpModel, SimpPreconditioner, SimpSolver,
    AMG_REBUILD_EVERY,
};
pub use stress::{Aggregation, StressConstraint, StressEvaluation};

use crate::error::FemError;

fn topology_error(reason: impl Into<String>) -> FemError {
    FemError::TopologyInput {
        reason: reason.into(),
    }
}

/// Refuses a sensitivity array with a value that is not finite: a design
/// update from it would move the design by a plausible but meaningless step,
/// or by NaN that no convergence test then catches.
/// `entry` names what one value belongs to: a design variable, an element.
fn check_sensitivity(
    iteration: usize,
    what: &str,
    entry: &str,
    values: &[f64],
) -> Result<(), FemError> {
    match values.iter().position(|value| !value.is_finite()) {
        None => Ok(()),
        Some(index) => Err(topology_error(format!(
            "iteration {iteration}: the {what} of {entry} {index} is {}, not a finite number",
            values[index]
        ))),
    }
}
