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
pub mod load_cases;
pub mod load_path;
pub mod mixed;
pub mod mma;
pub mod optimize;
pub mod plane;
pub mod projection;
pub mod simp;
pub mod stress;

pub use filter::{default_filter_radius, mean_element_size, DensityFilter, Neighbour};
pub use formulation::{Objective, COMPLIANCE_LIMIT_SLACK, STRESS_LIMIT_SLACK, VOLUME_LIMIT_SLACK};
pub use level_set::{
    level_set_density, optimize_level_set, tet_positive_fraction, LevelSetOptimizer,
    LevelSetResult, LevelSetSettings,
};
pub use load_cases::LoadCases;
pub use load_path::{load_path_joined, ElementTopology};
pub use mixed::{MixedSimpModel, MixedSolver};
pub use mma::Mma;
pub use optimize::{
    optimize, DesignModel, HistoryEntry, KeepSolid, SimpOptimizer, SimpResult, SimpSettings,
    StepReport,
};
pub use plane::PlaneSimpModel;
pub use projection::{
    chain_projected_sensitivity, projected_density, BetaContinuation, HeavisideProjection,
    ProjectionSettings,
};
pub use simp::{
    simp_scale, simp_scale_deriv, ComplianceEvaluation, SimpModel, SimpPreconditioner, SimpSolver,
    AMG_REBUILD_EVERY,
};
pub use stress::{Aggregation, StressConstraint, StressEvaluation};

use crate::error::FemError;

/// The elements, in ascending order, with a node `marked` marks. `nodes_of`
/// lists an element's nodes.
///
/// What a run keeps solid ([`KeepSolid`]): the regions where the loads and
/// supports act. Where the bending moment vanishes, at a loaded free end,
/// the strain energy is lowest, so an energy-driven update removes that
/// material first and cuts the load path.
fn elements_touching<Nodes: IntoIterator<Item = usize>>(
    element_count: usize,
    nodes_of: impl Fn(usize) -> Nodes,
    marked: impl Fn(usize) -> bool,
) -> Vec<usize> {
    (0..element_count)
        .filter(|&element| nodes_of(element).into_iter().any(&marked))
        .collect()
}

/// Per node (`dofs_per_node` DOFs, `node_count` nodes): whether an applied
/// load acts there in any load case (a non-zero entry of its `forces` on a
/// DOF `held` leaves free; one on a held DOF goes into the support's
/// reaction), and whether a support holds a DOF there (one `held` marks).
fn loaded_and_held(
    node_count: usize,
    dofs_per_node: usize,
    held: impl Fn(usize) -> bool,
    forces: &[Vec<f64>],
) -> (Vec<bool>, Vec<bool>) {
    let dofs = |node: usize| dofs_per_node * node..dofs_per_node * (node + 1);
    let loaded = (0..node_count)
        .map(|node| {
            dofs(node).any(|dof| {
                !held(dof)
                    && forces
                        .iter()
                        .any(|case| case.get(dof).is_some_and(|&force| force != 0.0))
            })
        })
        .collect();
    let supported = (0..node_count).map(|node| dofs(node).any(&held)).collect();
    (loaded, supported)
}

/// `nodes` as a mask over `node_count` nodes, refusing a node off the mesh.
fn node_mask(node_count: usize, nodes: &[usize]) -> Result<Vec<bool>, FemError> {
    let mut mask = vec![false; node_count];
    for &node in nodes {
        *mask.get_mut(node).ok_or_else(|| {
            topology_error(format!(
                "the elements kept solid are asked for at node {node}, but the mesh has \
                 {node_count} nodes"
            ))
        })? = true;
    }
    Ok(mask)
}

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
