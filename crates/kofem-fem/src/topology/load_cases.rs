// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The load cases a design has to carry (KOF-685): sets of loads that act
//! one at a time, on the same supports.
//!
//! The stiffness K(ρ) is the same for all of them, so each case k only adds a
//! solve K(ρ)·uₖ = fₖ. Minimum compliance minimizes the weighted mean
//! Σₖ ŵₖ·cₖ(ρ), ŵₖ = wₖ/Σw, whose sensitivity is the same mean of the cases'
//! own self-adjoint ones (the extension to multiple load cases of O. Sigmund,
//! "A 99 line topology optimization code written in Matlab", Struct.
//! Multidisc. Optim. 21, 2001,
//! <https://www.topopt.mek.dtu.dk/apps-and-software>, with weights). A
//! compliance or stress limit is one MMA constraint per case, so it holds in
//! each of them.

use crate::error::FemError;

use super::simp::ComplianceEvaluation;
use super::topology_error;

/// Nodal forces per load case and what each case counts for in a
/// minimum-compliance run. A single force vector converts into one case.
#[derive(Debug, Clone, PartialEq)]
pub struct LoadCases {
    forces: Vec<Vec<f64>>,
    /// Summing to 1.
    weights: Vec<f64>,
}

impl From<Vec<f64>> for LoadCases {
    fn from(forces: Vec<f64>) -> Self {
        Self {
            forces: vec![forces],
            weights: vec![1.0],
        }
    }
}

impl LoadCases {
    /// `cases`: the weight and the nodal forces of each. Only the ratios of
    /// the weights matter.
    ///
    /// # Errors
    /// No case, or a weight that is not finite and positive.
    pub fn new(cases: Vec<(f64, Vec<f64>)>) -> Result<Self, FemError> {
        if cases.is_empty() {
            return Err(topology_error(
                "topology optimization needs at least one load case",
            ));
        }
        for (index, (weight, _)) in cases.iter().enumerate() {
            if !(weight.is_finite() && *weight > 0.0) {
                return Err(topology_error(format!(
                    "the weight of load case {} must be finite and positive, got {weight}",
                    index + 1
                )));
            }
        }
        let total: f64 = cases.iter().map(|(weight, _)| weight).sum();
        let (weights, forces) = cases
            .into_iter()
            .map(|(weight, forces)| (weight / total, forces))
            .unzip();
        Ok(Self { forces, weights })
    }

    /// The nodal forces of each case.
    #[must_use]
    pub fn forces(&self) -> &[Vec<f64>] {
        &self.forces
    }

    /// The weight of each case; they sum to 1.
    #[must_use]
    pub fn weights(&self) -> &[f64] {
        &self.weights
    }

    /// Check that every case has `dof_count` finite forces, each `what`.
    pub(super) fn check_forces(
        &self,
        dof_count: usize,
        what: &'static str,
    ) -> Result<(), FemError> {
        for forces in &self.forces {
            if forces.len() != dof_count {
                return Err(FemError::ForceLength {
                    len: forces.len(),
                    count: dof_count,
                });
            }
            if let Some(&value) = forces.iter().find(|value| !value.is_finite()) {
                return Err(FemError::NonFinite { what, value });
            }
        }
        Ok(())
    }

    /// Drop the forces on held DOFs, which go to the support and not into
    /// the structure, and check that every case still loads it.
    pub(super) fn onto_free_dofs(mut self, held: impl Fn(usize) -> bool) -> Result<Self, FemError> {
        let several = self.forces.len() > 1;
        for (index, forces) in self.forces.iter_mut().enumerate() {
            for (dof, force) in forces.iter_mut().enumerate() {
                if held(dof) {
                    *force = 0.0;
                }
            }
            if forces.iter().all(|&force| force == 0.0) {
                let which = if several {
                    format!(" in load case {}", index + 1)
                } else {
                    String::new()
                };
                return Err(topology_error(format!(
                    "topology optimization needs an applied load{which} — the assembled load \
                     vector is zero, so the compliance objective is trivial"
                )));
            }
        }
        Ok(self)
    }
}

/// The weighted mean compliance over the load cases.
pub(super) fn mean_compliance(weights: &[f64], evaluations: &[ComplianceEvaluation]) -> f64 {
    weights
        .iter()
        .zip(evaluations)
        .map(|(weight, evaluation)| weight * evaluation.compliance)
        .sum()
}

/// The largest compliance over the load cases.
pub(super) fn worst_compliance(evaluations: &[ComplianceEvaluation]) -> f64 {
    evaluations
        .iter()
        .map(|evaluation| evaluation.compliance)
        .fold(f64::NEG_INFINITY, f64::max)
}

/// The weighted mean over the load cases of one field per element.
pub(super) fn mean_field<'data>(
    weights: &[f64],
    fields: impl Iterator<Item = &'data [f64]>,
) -> Vec<f64> {
    let mut mean = Vec::new();
    for (&weight, field) in weights.iter().zip(fields) {
        if mean.is_empty() {
            mean = field.iter().map(|value| weight * value).collect();
        } else {
            for (sum, value) in mean.iter_mut().zip(field) {
                *sum += weight * value;
            }
        }
    }
    mean
}

/// The evaluation of a model with a single load case.
pub(super) fn only_case(
    mut evaluations: Vec<ComplianceEvaluation>,
) -> Result<ComplianceEvaluation, FemError> {
    match (evaluations.pop(), evaluations.is_empty()) {
        (Some(evaluation), true) => Ok(evaluation),
        _ => Err(topology_error(
            "internal: one compliance asked of a model with several load cases",
        )),
    }
}
