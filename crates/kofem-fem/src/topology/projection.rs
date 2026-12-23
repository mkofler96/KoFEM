// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The relaxed Heaviside projection of a density-filtered SIMP design
//! (KOF-249), which pushes the gray band the filter leaves toward void and
//! solid while the filter keeps its length scale.
//!
//! The design variable x is smoothed by the density filter into ρ̃ = H·x/Hs
//! ([`DensityFilter::filter_density`]) and then projected,
//!
//! ```text
//! ρ̄ = [tanh(βη) + tanh(β(ρ̃ − η))] / [tanh(βη) + tanh(β(1 − η))],
//! dρ̄/dρ̃ = β·(1 − tanh²(β(ρ̃ − η))) / [tanh(βη) + tanh(β(1 − η))],
//! ```
//!
//! with threshold η and sharpness β: Wang, Lazarov & Sigmund (2011), "On
//! projection methods, convergence and robust formulations in topology
//! optimization", Struct. Multidisc. Optim. 43:767–784, in the notation of
//! Ferrari & Sigmund (2020), "A new generation 99 line Matlab code for
//! compliance topology optimization and its extension to 3D", Struct.
//! Multidisc. Optim., eqs. (1) and (9),
//! <https://arxiv.org/abs/2005.05436>.
//!
//! A sharp projection from the start can trap the design in a poor local
//! optimum, so β rises in stages ([`BetaContinuation`]). Ferrari & Sigmund
//! raise β by a fixed step every few iterations (their `betaCnt`, section 3);
//! KoFEM doubles it instead, once the design settles at the current β or
//! after a fixed number of iterations, so a run that settles quickly reaches
//! the sharp projection in a few stages.

use crate::error::FemError;

use super::filter::DensityFilter;
use super::topology_error;

/// ρ̃ ↦ ρ̄ at one sharpness β.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct HeavisideProjection {
    threshold: f64,
    beta: f64,
    /// tanh(βη), the numerator's offset.
    offset: f64,
    /// tanh(βη) + tanh(β(1 − η)), which maps [0, 1] onto [0, 1].
    scale: f64,
}

impl HeavisideProjection {
    /// The projection at threshold `threshold` (η) and sharpness `beta` (β).
    ///
    /// # Errors
    /// A threshold outside (0, 1), or a sharpness that is not finite and
    /// positive.
    pub fn new(threshold: f64, beta: f64) -> Result<Self, FemError> {
        if !(threshold > 0.0 && threshold < 1.0) {
            return Err(topology_error(format!(
                "the projection threshold must be in (0, 1), got {threshold}"
            )));
        }
        if !(beta.is_finite() && beta > 0.0) {
            return Err(topology_error(format!(
                "the projection sharpness β must be finite and positive, got {beta}"
            )));
        }
        let offset = (beta * threshold).tanh();
        Ok(Self {
            threshold,
            beta,
            offset,
            scale: offset + (beta * (1.0 - threshold)).tanh(),
        })
    }

    /// The sharpness β.
    #[must_use]
    pub fn beta(&self) -> f64 {
        self.beta
    }

    /// ρ̄(ρ̃).
    #[must_use]
    pub fn project(&self, filtered: f64) -> f64 {
        (self.offset + (self.beta * (filtered - self.threshold)).tanh()) / self.scale
    }

    /// dρ̄/dρ̃ at ρ̃.
    #[must_use]
    pub fn derivative(&self, filtered: f64) -> f64 {
        let slope = (self.beta * (filtered - self.threshold)).tanh();
        self.beta * (1.0 - slope * slope) / self.scale
    }
}

/// The filtered field ρ̃ = H·x/Hs of `design` and its projection ρ̄.
///
/// # Errors
/// `design` does not have one entry per element of the filter.
pub fn projected_density(
    filter: &DensityFilter,
    projection: &HeavisideProjection,
    design: &[f64],
) -> Result<(Vec<f64>, Vec<f64>), FemError> {
    let filtered = filter.filter_density(design)?;
    let projected = filtered
        .iter()
        .map(|&value| projection.project(value))
        .collect();
    Ok((filtered, projected))
}

/// Turn a sensitivity w.r.t. ρ̄ into one w.r.t. the design variable x, in
/// place: ∂f/∂x = Hᵀ/Hs · (dρ̄/dρ̃ ⊙ ∂f/∂ρ̄), at the filtered field `filtered`
/// the design was projected from.
///
/// # Errors
/// `filtered` or `sensitivity` does not have one entry per element.
pub fn chain_projected_sensitivity(
    filter: &DensityFilter,
    projection: &HeavisideProjection,
    filtered: &[f64],
    sensitivity: &mut [f64],
) -> Result<(), FemError> {
    if filtered.len() != sensitivity.len() {
        return Err(topology_error(format!(
            "the projection got {} filtered densities for {} sensitivities",
            filtered.len(),
            sensitivity.len()
        )));
    }
    for (value, &density) in sensitivity.iter_mut().zip(filtered) {
        *value *= projection.derivative(density);
    }
    filter.chain_density_sensitivity(sensitivity)
}

/// The β schedule of a projected run: β starts at `beta_start` and doubles,
/// up to `beta_max`, whenever the design settles at the current β or has
/// spent `stage_iterations` iterations at it.
#[derive(Debug, Clone, PartialEq)]
pub struct BetaContinuation {
    beta: f64,
    beta_max: f64,
    stage_iterations: usize,
    iterations_at_beta: usize,
}

impl BetaContinuation {
    /// # Errors
    /// A start or maximum that is not finite and positive, a maximum below
    /// the start, or stages of no iterations.
    pub fn new(beta_start: f64, beta_max: f64, stage_iterations: usize) -> Result<Self, FemError> {
        let positive = |value: f64| value.is_finite() && value > 0.0;
        if !(positive(beta_start) && positive(beta_max) && beta_max >= beta_start) {
            return Err(topology_error(format!(
                "the projection sharpness must rise from a finite positive start to a finite \
                 maximum, got {beta_start} to {beta_max}"
            )));
        }
        if stage_iterations == 0 {
            return Err(topology_error(
                "each projection sharpness needs at least one iteration",
            ));
        }
        Ok(Self {
            beta: beta_start,
            beta_max,
            stage_iterations,
            iterations_at_beta: 0,
        })
    }

    /// The current β.
    #[must_use]
    pub fn beta(&self) -> f64 {
        self.beta
    }

    /// β has reached its maximum: only now may the run converge.
    #[must_use]
    pub fn at_max(&self) -> bool {
        self.beta >= self.beta_max
    }

    /// Record one iteration at the current β whose step moved the design by
    /// `max_change`. Doubles β (at most to its maximum) once the step is
    /// below `tolerance` or the stage has run its iterations; returns
    /// whether β changed.
    pub fn advance(&mut self, max_change: f64, tolerance: f64) -> bool {
        if self.at_max() {
            return false;
        }
        self.iterations_at_beta += 1;
        if max_change < tolerance || self.iterations_at_beta >= self.stage_iterations {
            self.beta = (2.0 * self.beta).min(self.beta_max);
            self.iterations_at_beta = 0;
            return true;
        }
        false
    }
}

/// The projection of a run: threshold η and the β schedule.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ProjectionSettings {
    /// η, in (0, 1).
    pub threshold: f64,
    /// β of the first iteration.
    pub beta_start: f64,
    /// β at which the run may converge.
    pub beta_max: f64,
    /// Iterations after which β doubles even if the design has not settled.
    pub stage_iterations: usize,
}

impl Default for ProjectionSettings {
    /// η = 0.5 and β from 1 to 32 (KOF-249).
    fn default() -> Self {
        Self {
            threshold: 0.5,
            beta_start: 1.0,
            beta_max: 32.0,
            stage_iterations: 10,
        }
    }
}
