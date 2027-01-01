// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The Newton driver with load stepping. Increment n of N applies the load
//! factor λ = n/N to the forces and to the prescribed displacements, then
//! iterates u ← u + Δu with tangent · Δu = λ·f − `f_int(u)` until the
//! out-of-balance force is small. The first correction of an increment moves
//! the supported DOFs to their new values; later ones leave them there. The
//! out-of-balance force is measured without the reactions of the supports
//! and of the solver's own constraints ([`TangentSolver::settle`]); an
//! increment has converged only once those constraints are settled too.
//! A solver with constraints a correction can carry the model past has each
//! correction applied in the fraction a backtracking line search on the
//! length of what its solve balances accepts ([`NewtonRun::search_step`]):
//! all of it where the model is near-linear over the step, less where it is
//! not, measured against an average of the lengths since the solver's
//! constraint set last changed, so that one step may raise it while far
//! below where that average started.
//! Any other solver's corrections are applied in full
//! ([`TangentSolver::imbalance`]). Along a motion the out-of-balance force
//! does not change with, which no correction lowers, the solver can ask for
//! that motion instead, taken whole ([`TangentSolver::travel`]).
//!
//! A problem whose tangent varies with the displacement can lose stability
//! ([`NonlinearProblem::tangent_varies`]). Its converged increments are
//! therefore checked: one CG solve with the converged tangent and a load that
//! excites every mode, which breaks down (pᵀKp ≤ 0) exactly when the tangent
//! is not positive definite. That catches the unstable equilibrium a
//! symmetric model reaches without its loads ever exciting the buckling
//! mode, as a perfectly straight column pushed past its Euler load does. A
//! correction solve that breaks down on such a problem is the same
//! instability, met on the way.
//!
//! Like [`crate::PcgRun`], the driver advances in steps: each
//! [`NewtonRun::advance`] spends at most a CG budget and returns after every
//! Newton iteration, so the browser can show progress and cancel.

use super::{NonlinearProblem, TangentSolver};
use crate::constraints::Dirichlet;
use crate::error::FemError;
use crate::mesh::TetMesh;
use crate::sparse::CsrMatrix;
use crate::static_solve::static_constraints;

/// The share of the decrease of |Φ|² its slope at the start predicts that
/// a step must achieve to be accepted ([`NewtonRun::search_step`]): 10⁻⁴,
/// the value Armijo's rule is commonly used with, which asks no more than
/// that |Φ| falls. Newton's full step passes wherever it converges fast,
/// |Φ| then being of the order of |Φ| squared after it.
const SUFFICIENT_DECREASE: f64 = 1e-4;

/// The most second-order corrections tried on one correction
/// ([`NewtonRun::apply_second_order`]): 4, `max_soc` of IPOPT (see
/// [`NewtonRun::start_second_order`]).
const SECOND_ORDER_ROUNDS: u32 = 4;

/// A further second-order correction is tried only where the last one
/// lowered |Φ| to this share of what it was or less: 0.99, IPOPT's
/// `kappa_soc`, there on the constraint violation (see
/// [`NewtonRun::start_second_order`]).
const SECOND_ORDER_DECREASE: f64 = 0.99;

/// The weight η of the earlier merits in the reference a step is measured
/// against ([`Merits`]): 0.85, the value of Zhang and Hager's experiments.
/// η = 0 would be the monotone rule, η = 1 the mean of every merit so far.
const NONMONOTONE_WEIGHT: f64 = 0.85;

/// The merits |Φ|² a correction's steps are measured with: `start`, where
/// it starts, `descent`, what of it the correction's linear equations take
/// out, which sets the slope, and `reference`, what a step must lower
/// enough, the Zhang–Hager average of the merits since the increment
/// started or the solver's set last changed, never below `start` (see
/// [`NewtonRun::search_step`]).
#[derive(Debug, Clone, Copy)]
struct Merits {
    start: f64,
    descent: f64,
    reference: f64,
}

/// The running reference of the nonmonotone line search over one increment,
/// started again where the solver's set changes, since |Φ| is then another
/// function (H. Zhang, W. W. Hager, "A nonmonotone line search technique and its
/// application to unconstrained optimization", SIAM J. Optim. 14 (2004)
/// 1043–1056, author's copy
/// <https://people.clas.ufl.edu/hager/files/nonmonotone.pdf>): C₀ = f₀,
/// Q₀ = 1, then Qₖ = η·Qₖ₋₁ + 1 and Cₖ = (η·Qₖ₋₁·Cₖ₋₁ + fₖ)/Qₖ, fₖ the
/// merit each correction starts from.
#[derive(Debug, Clone, Copy)]
struct Average {
    value: f64,
    weight: f64,
}

#[derive(Debug, Clone, Copy)]
pub struct NewtonSettings {
    /// Load increments; the load factor grows by 1/`increments` per increment.
    pub increments: u32,
    /// Newton iterations allowed per increment.
    pub max_iterations: usize,
    /// An increment has converged when ‖`r_free`‖ ≤ `tolerance` ·
    /// max(‖λ·`f_free`‖, ‖(K·λ·`u_s`)`_free`‖, ‖`f_int`‖), with `r_free` the
    /// out-of-balance force on the free DOFs less the reactions of the
    /// solver's constraints, and K·λ·`u_s` the force the prescribed
    /// displacements exert on the model held everywhere else (K the tangent
    /// at the start of the increment): the load of a case driven by
    /// prescribed displacements, as λ·f is of one driven by forces. It gives
    /// a scale where the internal force has none, as when the prescribed
    /// displacements only move a body rigidly. The force the solver's own
    /// constraints impose (contact pushing an overlap apart,
    /// [`super::Settled::load`]) joins the max, its largest over the
    /// increment. The internal force over all DOFs includes the support
    /// reactions.
    pub tolerance: f64,
}

/// Where a [`NewtonRun`] stands after [`NewtonRun::advance`]. Increments and
/// iterations count from 1.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum NewtonStatus {
    /// The CG budget ran out during the correction solve of this iteration.
    Solving {
        increment: u32,
        iteration: usize,
        /// CG iterations spent on this correction so far.
        cg_iterations: usize,
    },
    /// The CG budget ran out during the stability check of this converged
    /// increment.
    Checking {
        increment: u32,
        /// CG iterations spent on the check so far.
        cg_iterations: usize,
    },
    /// This Newton iteration finished, leaving this out-of-balance force.
    Iterated {
        increment: u32,
        iteration: usize,
        relative_residual: f64,
    },
    /// The increment's `travels`th travel ([`TangentSolver::travel`]) was
    /// taken.
    Travelled {
        increment: u32,
        /// Newton iterations of the increment finished so far.
        iteration: usize,
        travels: usize,
        relative_residual: f64,
    },
    /// Every increment has converged; the solution is final.
    Converged,
}

/// Where a [`NewtonRun`] starts from ([`NewtonRun::start_from`]): the
/// state a previous solve converged to. The load factor then moves the
/// forces and the prescribed displacements from these values to the new
/// ones, as a load path in steps.
#[derive(Debug, Clone, Copy)]
pub struct NewtonOrigin<'a> {
    /// Displacement per DOF at load factor 0.
    pub displacements: &'a [f64],
    /// Force per DOF at load factor 0.
    pub forces: &'a [f64],
}

/// How one load increment converged.
#[derive(Debug, Clone, PartialEq)]
pub struct IncrementReport {
    pub load_factor: f64,
    /// Newton iterations (correction solves) it took.
    pub iterations: usize,
    /// Travels it took ([`TangentSolver::travel`]), besides its iterations.
    pub travels: usize,
    /// Relative residual after each iteration (see
    /// [`NewtonSettings::tolerance`]).
    pub residuals: Vec<f64>,
    /// CG iterations over all its correction solves and its stability check.
    pub cg_iterations: usize,
}

#[derive(Debug, Clone)]
pub struct NewtonSolution {
    /// Displacement per node, x,y,z interleaved, as in
    /// [`crate::StaticSolution`]; unused vertices are held at zero.
    pub displacements: Vec<f64>,
    /// The internal force at the solution, one entry per DOF: its excess
    /// over the loads is the support reactions.
    pub internal_force: Vec<f64>,
    pub increments: Vec<IncrementReport>,
    /// The relative out-of-balance force (see [`NewtonSettings::tolerance`])
    /// the last increment converged at. An increment already in balance
    /// before its first correction has no per-iteration residual, so this is
    /// not always the last entry of [`IncrementReport::residuals`].
    pub relative_residual: f64,
    pub unused_vertices: usize,
}

enum Phase {
    /// The residual and tangent at the current displacement are known.
    Evaluated,
    /// The solver holds the tangent and is solving for a correction.
    Solving {
        cg_iterations: usize,
    },
    /// The solver is solving for a second-order correction of this
    /// iteration's correction ([`NewtonRun::start_second_order`]).
    Correcting {
        cg_iterations: usize,
    },
    /// The solver holds a copy of the converged tangent and checks its
    /// stability.
    Checking {
        cg_iterations: usize,
    },
    Done,
}

/// A correction whose full step the line search rejected, while
/// second-order corrections are tried on it
/// ([`NewtonRun::start_second_order`]).
struct SecondOrder {
    /// The iterate the correction starts from.
    base: Vec<f64>,
    correction: Vec<f64>,
    /// The second-order corrections taken so far.
    steps: Vec<Vec<f64>>,
    /// The correction plus the second-order corrections so far.
    combined: Vec<f64>,
    /// |Φ|² at the correction's full step.
    full: f64,
    /// |Φ|² where the second-order correction being solved was measured.
    last: f64,
    /// Second-order corrections solved so far.
    rounds: u32,
    /// What the correction's steps are measured with.
    merits: Merits,
}

/// A trial point of the line search, measured by its |Φ|², or refused by
/// the material law.
enum Trial {
    Measured(f64),
    Refused(FemError),
}

/// Whether a step `step` along a correction the solver applied `applied`
/// of, which led to |Φ|² `value`, lowered the `merits` enough (Armijo's
/// rule against the nonmonotone reference, [`NewtonRun::search_step`]).
fn sufficient(merits: Merits, (applied, step): (f64, f64), value: f64) -> bool {
    value <= merits.reference - 2.0 * SUFFICIENT_DECREASE * applied * step * merits.descent
}

/// Broyden's step after `steps`, from `solved` = A⁻¹·Φ with the tangent A
/// each was solved with and Φ where they lead: B⁻¹·Φ, B the tangent A
/// corrected by each step s in turn so that it gives what Φ did along s, and
/// changed by nothing across it ("good" Broyden updates). With the steps
/// themselves for the updates, v = A⁻¹·Φ takes v ← v + (sᵢ·v/|sᵢ|²)·sᵢ₊₁
/// for each pair in turn, and the step is v/(1 − α), α = s·v/|s|² on the
/// last one: no solve beyond the one with A (the recursive form of `QNERR`,
/// the code to P. Deuflhard, *Newton Methods for Nonlinear Problems*,
/// Springer 2004, §2.1.4, closed; the code openly at
/// <https://www.zib.de/codelib/NewtonLib/>; the update as written out at
/// <https://en.wikipedia.org/wiki/Broyden%27s_method>).
///
/// Where α is a half or more, each step leaves at least half of what it was
/// to take out, and dividing by 1 − α would stretch `v` to more than twice
/// what the solve gave, on the evidence of one step; `v` is taken as it is.
fn broyden_step(steps: &[Vec<f64>], mut solved: Vec<f64>) -> Vec<f64> {
    let inner = |lhs: &[f64], rhs: &[f64]| -> f64 {
        lhs.iter().zip(rhs).map(|(left, right)| left * right).sum()
    };
    let along = |step: &[f64], values: &[f64]| {
        let square = inner(step, step);
        if square == 0.0 {
            0.0
        } else {
            inner(step, values) / square
        }
    };
    for pair in steps.windows(2) {
        let share = along(&pair[0], &solved);
        for (value, next) in solved.iter_mut().zip(&pair[1]) {
            *value += share * next;
        }
    }
    let share = steps.last().map_or(0.0, |last| along(last, &solved));
    if share < 0.5 {
        for value in &mut solved {
            *value /= 1.0 - share;
        }
    }
    solved
}

/// A Newton solve in progress (see the module documentation).
pub struct NewtonRun<P, S> {
    problem: P,
    solver: S,
    settings: NewtonSettings,
    /// The supports at load factor 1, extended and checked as for the linear
    /// solve.
    supports: Dirichlet,
    /// Whether any support prescribes a non-zero displacement, so that every
    /// increment moves it.
    supports_move: bool,
    forces: Vec<f64>,
    /// The displacements and forces at load factor 0 (zero for a solve
    /// from rest).
    origin: Vec<f64>,
    origin_forces: Vec<f64>,
    displacements: Vec<f64>,
    internal_force: Vec<f64>,
    /// The out-of-balance force less every constraint reaction, at the
    /// current iterate.
    free_residual: Vec<f64>,
    /// |Φ|² at the current iterate, with the set the solver's last settle
    /// left ([`Self::search_step`]); `None` for a solver whose corrections
    /// are taken in full ([`TangentSolver::imbalance`]).
    imbalance: Option<f64>,
    /// The supports' share of `imbalance` ([`Self::supports_imbalance`]).
    supports_share: f64,
    /// The correction second-order corrections are being tried on.
    second_order: Option<SecondOrder>,
    /// The line search's reference over the current increment; `None`
    /// before its first correction and after the solver's set changed.
    average: Option<Average>,
    /// Whether the solver's constraints are unsettled at the current iterate.
    constraints_pending: bool,
    /// ‖(K·λ·`u_s`)`_free`‖ of the current increment (see
    /// [`NewtonSettings::tolerance`]).
    prescribed_load: f64,
    /// The largest force the solver's constraints imposed in the current
    /// increment ([`super::Settled::load`]).
    constraint_load: f64,
    /// Whether the current increment, converged, has passed its stability
    /// check.
    checked: bool,
    /// The last increment whose support values a correction moved the
    /// supports all the way to (zero before any).
    supports_reached: u32,
    /// `None` while the solver holds it.
    tangent: Option<CsrMatrix>,
    increment: u32,
    iteration: usize,
    /// Travels taken in the current increment ([`TangentSolver::travel`]).
    travels: usize,
    relative_residual: f64,
    report: IncrementReport,
    reports: Vec<IncrementReport>,
    phase: Phase,
    unused_vertices: usize,
}

impl<P: NonlinearProblem, S: TangentSolver> NewtonRun<P, S> {
    /// Check the load case as [`crate::prepare_static`] does and evaluate the
    /// problem at zero displacement. `solver` solves every correction.
    ///
    /// # Errors
    /// Invalid settings, the load-case errors of [`crate::prepare_static`], a
    /// tangent whose size does not match `mesh`, or the problem's own error.
    pub fn start(
        problem: P,
        solver: S,
        mesh: &TetMesh,
        fixed_dofs: &[u32],
        fixed_values: &[f64],
        forces: &[f64],
        settings: NewtonSettings,
    ) -> Result<Self, FemError> {
        let rest = vec![0.0; mesh.dof_count()];
        Self::start_from(
            problem,
            solver,
            mesh,
            (fixed_dofs, fixed_values, forces),
            settings,
            NewtonOrigin {
                displacements: &rest,
                forces: &rest,
            },
        )
    }

    /// [`NewtonRun::start`] from `origin` instead of rest: increment n of N
    /// takes the forces and prescribed displacements `load` (the fixed
    /// DOFs, their values and the forces) the fraction n/N of the way from
    /// the origin's, and the iteration starts at the origin's displacements.
    /// `problem` and `solver` are those of the run that reached the origin,
    /// or new ones.
    ///
    /// # Errors
    /// As [`NewtonRun::start`], and an origin whose vectors do not have one
    /// entry per DOF or are not finite.
    pub fn start_from(
        problem: P,
        solver: S,
        mesh: &TetMesh,
        (fixed_dofs, fixed_values, forces): (&[u32], &[f64], &[f64]),
        settings: NewtonSettings,
        origin: NewtonOrigin<'_>,
    ) -> Result<Self, FemError> {
        let dof_count = mesh.dof_count();
        for (vector, what) in [
            (origin.displacements, "origin displacement"),
            (origin.forces, "origin force"),
        ] {
            if vector.len() != dof_count {
                return Err(FemError::NonlinearInput {
                    reason: format!(
                        "the {what}s have {} entries, but the mesh {dof_count} DOFs",
                        vector.len()
                    ),
                });
            }
            if let Some(&value) = vector.iter().find(|value| !value.is_finite()) {
                return Err(FemError::NonFinite { what, value });
            }
        }
        if settings.increments == 0 || settings.max_iterations == 0 {
            return Err(FemError::NonlinearInput {
                reason: String::from(
                    "the increment count and the iteration limit must be positive",
                ),
            });
        }
        if !(settings.tolerance.is_finite() && settings.tolerance > 0.0) {
            return Err(FemError::NonlinearInput {
                reason: format!(
                    "the tolerance must be positive and finite, got {}",
                    settings.tolerance
                ),
            });
        }
        let supports = static_constraints(mesh, fixed_dofs, fixed_values, forces)?;
        let tangent = problem.tangent_pattern();
        if tangent.rows() != dof_count {
            return Err(FemError::NonlinearInput {
                reason: format!(
                    "the tangent has {} rows, but the mesh {dof_count} DOFs",
                    tangent.rows()
                ),
            });
        }
        let supports_move = supports
            .prescribed()
            .any(|(dof, value)| value - origin.displacements[dof] != 0.0);
        let mut run = Self {
            problem,
            solver,
            settings,
            supports,
            supports_move,
            forces: forces.to_vec(),
            origin: origin.displacements.to_vec(),
            origin_forces: origin.forces.to_vec(),
            displacements: origin.displacements.to_vec(),
            internal_force: Vec::new(),
            free_residual: Vec::new(),
            imbalance: None,
            supports_share: 0.0,
            second_order: None,
            average: None,
            constraints_pending: false,
            prescribed_load: 0.0,
            constraint_load: 0.0,
            checked: false,
            supports_reached: 0,
            tangent: Some(tangent),
            increment: 1,
            iteration: 0,
            travels: 0,
            relative_residual: 0.0,
            report: IncrementReport {
                load_factor: 0.0,
                iterations: 0,
                travels: 0,
                residuals: Vec::new(),
                cg_iterations: 0,
            },
            reports: Vec::new(),
            phase: Phase::Evaluated,
            unused_vertices: mesh.unused_vertex_count(),
        };
        run.evaluate()?;
        run.begin_increment()?;
        Ok(run)
    }

    /// Continue the solve, spending at most `cg_budget` CG iterations. Returns
    /// after each Newton iteration, when the budget runs out mid-solve, or
    /// once the last increment has converged.
    ///
    /// # Errors
    /// A zero budget; [`FemError::NewtonNotConverged`] when an increment
    /// reaches its iteration limit; [`FemError::TangentNotPositiveDefinite`]
    /// when a problem whose tangent varies loses stability;
    /// [`FemError::TangentSolve`] when a correction cannot be solved; the
    /// problem's own error.
    pub fn advance(&mut self, cg_budget: usize) -> Result<NewtonStatus, FemError> {
        if cg_budget == 0 {
            return Err(FemError::NonlinearInput {
                reason: String::from("the CG budget must be positive"),
            });
        }
        loop {
            match self.phase {
                Phase::Done => return Ok(NewtonStatus::Converged),
                Phase::Evaluated => {
                    if self.increment_converged() {
                        if self.problem.tangent_varies() && !self.checked {
                            self.start_check()?;
                            continue;
                        }
                        self.reports.push(self.report.clone());
                        if self.increment == self.settings.increments {
                            self.phase = Phase::Done;
                            return Ok(NewtonStatus::Converged);
                        }
                        self.increment += 1;
                        self.begin_increment()?;
                        continue;
                    }
                    if let Some(status) = self.begin_iteration()? {
                        return Ok(status);
                    }
                }
                Phase::Checking { cg_iterations } => {
                    let progress = self
                        .solver
                        .advance(cg_budget)
                        .map_err(|error| self.tangent_failure(error))?;
                    let cg_iterations = cg_iterations + progress.iterations;
                    self.report.cg_iterations += progress.iterations;
                    if !progress.ready {
                        self.phase = Phase::Checking { cg_iterations };
                        return Ok(NewtonStatus::Checking {
                            increment: self.increment,
                            cg_iterations,
                        });
                    }
                    // Only the breakdown it did not meet matters; the copy
                    // of the tangent is spent.
                    self.solver
                        .finish()
                        .map_err(|error| self.tangent_failure(error))?;
                    self.checked = true;
                    self.phase = Phase::Evaluated;
                }
                Phase::Solving { cg_iterations } => {
                    let progress = self
                        .solver
                        .advance(cg_budget)
                        .map_err(|error| self.tangent_failure(error))?;
                    let cg_iterations = cg_iterations + progress.iterations;
                    self.report.cg_iterations += progress.iterations;
                    if !progress.ready {
                        self.phase = Phase::Solving { cg_iterations };
                        return Ok(NewtonStatus::Solving {
                            increment: self.increment,
                            iteration: self.iteration + 1,
                            cg_iterations,
                        });
                    }
                    if self.apply_correction()? {
                        return Ok(self.iterated());
                    }
                }
                Phase::Correcting { cg_iterations } => {
                    let progress = self
                        .solver
                        .advance(cg_budget)
                        .map_err(|error| self.tangent_failure(error))?;
                    let cg_iterations = cg_iterations + progress.iterations;
                    self.report.cg_iterations += progress.iterations;
                    if !progress.ready {
                        self.phase = Phase::Correcting { cg_iterations };
                        return Ok(NewtonStatus::Solving {
                            increment: self.increment,
                            iteration: self.iteration + 1,
                            cg_iterations,
                        });
                    }
                    if self.apply_second_order()? {
                        return Ok(self.iterated());
                    }
                }
            }
        }
    }

    /// The current displacement iterate.
    #[must_use]
    pub fn displacements(&self) -> &[f64] {
        &self.displacements
    }

    /// The tangent solver, with whatever state its constraints are in (a
    /// contact solver's pressures).
    #[must_use]
    pub fn solver(&self) -> &S {
        &self.solver
    }

    /// The converged solution, with the problem and the solver back to
    /// continue along a load path ([`NewtonRun::start_from`]) with the
    /// solver's state, such as a contact's active set.
    ///
    /// # Errors
    /// [`FemError::NewtonUnfinished`] before the last increment has converged.
    pub fn into_parts(self) -> Result<(NewtonSolution, P, S), FemError> {
        if !matches!(self.phase, Phase::Done) {
            return Err(FemError::NewtonUnfinished {
                increment: self.increment,
                iteration: self.iteration,
            });
        }
        Ok((
            NewtonSolution {
                displacements: self.displacements,
                internal_force: self.internal_force,
                relative_residual: self.relative_residual,
                increments: self.reports,
                unused_vertices: self.unused_vertices,
            },
            self.problem,
            self.solver,
        ))
    }

    /// The converged solution.
    ///
    /// # Errors
    /// [`FemError::NewtonUnfinished`] before the last increment has converged.
    pub fn into_solution(self) -> Result<NewtonSolution, FemError> {
        self.into_parts().map(|(solution, _, _)| solution)
    }

    fn load_factor(&self) -> f64 {
        f64::from(self.increment) / f64::from(self.settings.increments)
    }

    /// The increment's value of a prescribed displacement or force whose
    /// final value is `value` and whose value at the origin is `from`.
    fn ramped(&self, from: f64, value: f64) -> f64 {
        from + self.load_factor() * (value - from)
    }

    fn begin_increment(&mut self) -> Result<(), FemError> {
        self.iteration = 0;
        self.travels = 0;
        self.report = IncrementReport {
            load_factor: self.load_factor(),
            iterations: 0,
            travels: 0,
            residuals: Vec::new(),
            cg_iterations: 0,
        };
        self.prescribed_load = self.measure_prescribed_load()?;
        self.constraint_load = 0.0;
        self.checked = false;
        self.average = None;
        self.settle()
    }

    /// ‖(K·λ·`u_s`)`_free`‖ with the current tangent.
    fn measure_prescribed_load(&self) -> Result<f64, FemError> {
        if !self.supports_move {
            return Ok(0.0);
        }
        let tangent = self
            .tangent
            .as_ref()
            .ok_or_else(|| FemError::NonlinearInput {
                reason: String::from("the tangent is held by an unfinished solve"),
            })?;
        let factor = self.load_factor();
        let mut prescribed = vec![0.0; self.displacements.len()];
        for (dof, value) in self.supports.prescribed() {
            prescribed[dof] = factor * (value - self.origin[dof]);
        }
        let mut force = vec![0.0; prescribed.len()];
        tangent.mul_vec(&prescribed, &mut force);
        Ok(force
            .iter()
            .enumerate()
            .filter(|(dof, _)| self.supports.value(*dof).is_none())
            .map(|(_, value)| value * value)
            .sum::<f64>()
            .sqrt())
    }

    /// Converged once the increment's supports are applied, the solver's
    /// constraints are settled and the out-of-balance force is
    /// within tolerance.
    fn increment_converged(&self) -> bool {
        (!self.supports_move || self.supports_reached == self.increment)
            && !self.constraints_pending
            && self.relative_residual <= self.settings.tolerance
    }

    /// Let the solver settle its constraints at the current iterate, and
    /// measure what is left out of balance.
    fn settle(&mut self) -> Result<(), FemError> {
        let residual = self.out_of_balance();
        let tangent = self
            .tangent
            .as_ref()
            .ok_or_else(|| FemError::NonlinearInput {
                reason: String::from("the tangent is held by an unfinished solve"),
            })?;
        let settled = self
            .solver
            .settle(
                &self.displacements,
                residual.clone(),
                tangent,
                &self.supports,
            )
            .map_err(|error| self.tangent_failure(error))?;
        // With the set the settle leaves, which the next correction is
        // solved with.
        self.supports_share = self.supports_imbalance(tangent);
        self.imbalance = self
            .solver
            .imbalance(&self.displacements, &residual, tangent, &self.supports)
            .map_err(|error| self.tangent_failure(error))?
            .map(|imbalance| imbalance + self.supports_share);
        if settled.residual.len() != self.displacements.len() {
            return Err(FemError::DisplacementLength {
                len: settled.residual.len(),
                count: self.displacements.len(),
            });
        }
        self.free_residual = settled.residual;
        self.constraints_pending = settled.pending;
        if settled.changed {
            // The earlier merits measure another set's |Φ|: the reference
            // starts again from the next correction's.
            self.average = None;
        }
        self.constraint_load = self.constraint_load.max(settled.load);
        self.relative_residual = self.measure_residual();
        Ok(())
    }

    /// The increment's forces less `f_int` on the free DOFs, zero on the
    /// supported ones.
    fn out_of_balance(&self) -> Vec<f64> {
        let mut residual: Vec<f64> = self
            .forces
            .iter()
            .zip(&self.origin_forces)
            .zip(&self.internal_force)
            .map(|((&force, &from), internal)| self.ramped(from, force) - internal)
            .collect();
        for (dof, _) in self.supports.prescribed() {
            residual[dof] = 0.0;
        }
        residual
    }

    /// See [`NewtonSettings::tolerance`].
    fn measure_residual(&self) -> f64 {
        let norm = |values: &mut dyn Iterator<Item = f64>| {
            values.map(|value| value * value).sum::<f64>().sqrt()
        };
        let residual = norm(&mut self.free_residual.iter().copied());
        let scale = self.residual_scale();
        if scale == 0.0 {
            // No load, no internal force: the residual is zero as well.
            0.0
        } else {
            residual / scale
        }
    }

    /// What the out-of-balance force is measured against
    /// ([`NewtonSettings::tolerance`]).
    fn residual_scale(&self) -> f64 {
        let norm = |values: &mut dyn Iterator<Item = f64>| {
            values.map(|value| value * value).sum::<f64>().sqrt()
        };
        let free_load = norm(
            &mut self
                .forces
                .iter()
                .zip(&self.origin_forces)
                .enumerate()
                .filter(|(dof, _)| self.supports.value(*dof).is_none())
                .map(|(_, (&force, &from))| self.ramped(from, force)),
        );
        let internal = norm(&mut self.internal_force.iter().copied());
        free_load
            .max(self.prescribed_load)
            .max(self.constraint_load)
            .max(internal)
    }

    /// Takes the solver's travel ([`TangentSolver::travel`]), or starts a
    /// correction; returns the travel's status.
    ///
    /// # Errors
    /// The solver's verdict, or [`FemError::NewtonNotConverged`], once the
    /// increment's iterations are spent.
    fn begin_iteration(&mut self) -> Result<Option<NewtonStatus>, FemError> {
        let floor = self.settings.tolerance * self.residual_scale();
        if let Some(motion) = self
            .solver
            .travel(floor)
            .map_err(|error| self.tangent_failure(error))?
        {
            self.take_travel(&motion)?;
            return Ok(Some(NewtonStatus::Travelled {
                increment: self.increment,
                iteration: self.iteration,
                travels: self.travels,
                relative_residual: self.relative_residual,
            }));
        }
        if self.iteration == self.settings.max_iterations {
            if let Some(reason) = self.solver.unconverged() {
                return Err(reason);
            }
            return Err(FemError::NewtonNotConverged {
                increment: self.increment,
                increments: self.settings.increments,
                iterations: self.iteration,
                relative_residual: self.relative_residual,
                target: self.settings.tolerance,
            });
        }
        self.start_correction()?;
        Ok(None)
    }

    /// Move by the solver's `motion` ([`TangentSolver::travel`]), retracted
    /// as a correction is ([`TangentSolver::retract`]): the supports stay
    /// where they are, and the next correction moves them on.
    fn take_travel(&mut self, motion: &[f64]) -> Result<(), FemError> {
        if motion.len() != self.displacements.len() {
            return Err(FemError::DisplacementLength {
                len: motion.len(),
                count: self.displacements.len(),
            });
        }
        if let Some(moved) = self.solver.retract(&self.displacements, motion, 1.0) {
            self.displacements = moved;
        } else {
            for (value, delta) in self.displacements.iter_mut().zip(motion) {
                *value += delta;
            }
        }
        self.evaluate()?;
        self.travels += 1;
        self.report.travels = self.travels;
        self.settle()?;
        self.phase = Phase::Evaluated;
        Ok(())
    }

    fn start_correction(&mut self) -> Result<(), FemError> {
        let prescribed = self.supports.with_values(|dof, value| {
            self.ramped(self.origin[dof], value) - self.displacements[dof]
        });
        let tangent = self
            .tangent
            .take()
            .ok_or_else(|| FemError::NonlinearInput {
                reason: String::from("the tangent is held by an unfinished solve"),
            })?;
        let residual = self.out_of_balance();
        self.solver
            .start(tangent, residual, &prescribed)
            .map_err(|error| self.tangent_failure(error))?;
        self.phase = Phase::Solving { cg_iterations: 0 };
        Ok(())
    }

    /// Start the stability check of the converged increment: a solve with a
    /// copy of the tangent, the supports held, and a load on every free DOF.
    fn start_check(&mut self) -> Result<(), FemError> {
        let tangent = self
            .tangent
            .as_ref()
            .ok_or_else(|| FemError::NonlinearInput {
                reason: String::from("the tangent is held by an unfinished solve"),
            })?
            .clone();
        let held = self.supports.with_values(|_, _| 0.0);
        self.solver
            .start_check(tangent, probe(self.displacements.len()), &held)
            .map_err(|error| self.tangent_failure(error))?;
        self.phase = Phase::Checking { cg_iterations: 0 };
        Ok(())
    }

    /// Take the finished correction: in full for a solver without a line
    /// search ([`TangentSolver::imbalance`]); else the full step where it
    /// lowers |Φ|² enough, the full step with second-order corrections
    /// ([`Self::start_second_order`]), or the fraction the line search
    /// accepts ([`Self::search_step`]). A correction the solver keeps none
    /// of, where an open node it would carry through the other surface
    /// already touches it, only changes the constraints: the iterate stays,
    /// as a primal active-set method stays on a step of length zero and
    /// adds the constraint that blocks it (J. Nocedal, S. J. Wright,
    /// "Numerical Optimization", 2nd ed., Springer 2006, §16.5, not openly
    /// available; written out openly at
    /// <https://en.wikipedia.org/wiki/Active-set_method>), and the next
    /// correction is solved with the changed set. Such a step has nothing
    /// for the line search to measure but round-off. Returns whether the
    /// iteration is done; not while a second-order correction is being
    /// solved for.
    fn apply_correction(&mut self) -> Result<bool, FemError> {
        let (correction, tangent) = self
            .solver
            .finish()
            .map_err(|error| self.tangent_failure(error))?;
        if correction.len() != self.displacements.len() {
            return Err(FemError::DisplacementLength {
                len: correction.len(),
                count: self.displacements.len(),
            });
        }
        let applied = self.solver.applied_fraction();
        self.tangent = Some(tangent);
        if applied == 0.0 {
            self.finish_iteration(0.0)?;
            return Ok(true);
        }
        let base = self.displacements.clone();
        let Some(settled) = self.imbalance else {
            self.move_along(&base, &correction, (applied, 1.0))?;
            self.finish_iteration(applied)?;
            return Ok(true);
        };
        let start = self
            .solver
            .solved_imbalance()
            .map_or(settled, |solved| solved + self.supports_share);
        let merits = self.merits(start);
        let full = self.trial(&base, &correction, (applied, 1.0))?;
        if let Trial::Measured(value) = full {
            if sufficient(merits, (applied, 1.0), value) {
                self.finish_iteration(applied)?;
                return Ok(true);
            }
            if applied >= 1.0 && self.start_second_order()? {
                self.second_order = Some(SecondOrder {
                    combined: correction.clone(),
                    base,
                    correction,
                    steps: Vec::new(),
                    merits,
                    full: value,
                    last: value,
                    rounds: 0,
                });
                self.phase = Phase::Correcting { cg_iterations: 0 };
                return Ok(false);
            }
        }
        let step = self.search_step(&base, &correction, (applied, merits), full)?;
        self.finish_iteration(applied * step)?;
        Ok(true)
    }

    /// Start solving for a second-order correction at the trial point the
    /// full correction leads to, the system the correction was solved with
    /// held as it was ([`TangentSolver::start_second_order`]); returns
    /// whether the solver started one.
    ///
    /// The correction follows each constraint, a contact gap among them,
    /// only to first order, and the stiff rows that hold them can make
    /// that second-order error outweigh what the full step gains, which the
    /// line search would then cut back where Newton converges: the Maratos
    /// effect. Solving again for the Φ the full step leaves (a simplified
    /// Newton step from the trial point) takes that error out; the sum of
    /// the corrections is measured against the start as the full step was.
    /// That is the second-order correction of IPOPT's filter line search
    /// (A. Wächter, L. T. Biegler, "On the implementation of an
    /// interior-point filter line-search algorithm for large-scale
    /// nonlinear programming", Math. Program. 106 (2006) 25–57, §2.4, whose
    /// open preprint host could not be reached; the open implementation is
    /// `FilterLSAcceptor::TrySecondOrderCorrection` in
    /// <https://github.com/coin-or/Ipopt/blob/stable/3.14/src/Algorithm/IpFilterLSAcceptor.cpp>),
    /// with its defaults [`SECOND_ORDER_ROUNDS`] and
    /// [`SECOND_ORDER_DECREASE`], here on all of Φ. It is tried on a
    /// correction the solver applied in full only: a shortened one stopped
    /// where a node met the other surface, short of what the second-order
    /// error is measured against.
    ///
    /// The system held as it was lacks how the constraints turned along the
    /// correction, so a second-order correction can miss by as much as it
    /// takes out, and the next overshoot by as much again. Each one after
    /// the first is therefore Broyden's, which corrects that system by what
    /// those before it showed of it ([`broyden_step`]); not by the
    /// correction itself, whose equations a solver may have left in part
    /// ([`TangentSolver::unsolved`]).
    fn start_second_order(&mut self) -> Result<bool, FemError> {
        let residual = self.out_of_balance();
        let tangent = self
            .tangent
            .as_ref()
            .ok_or_else(|| FemError::NonlinearInput {
                reason: String::from("the tangent is held by an unfinished solve"),
            })?;
        self.solver
            .start_second_order(&self.displacements, &residual, tangent, &self.supports)
            .map_err(|error| self.tangent_failure(error))
    }

    /// Add the finished second-order correction and measure where the sum
    /// leads: accepted as the full step would have been, or another round
    /// while each lowers |Φ| enough, or else the line search on the
    /// correction itself. Returns whether the iteration is done.
    fn apply_second_order(&mut self) -> Result<bool, FemError> {
        let delta = self
            .solver
            .finish_second_order()
            .map_err(|error| self.tangent_failure(error))?;
        let mut tried = self
            .second_order
            .take()
            .ok_or_else(|| FemError::NonlinearInput {
                reason: String::from("a second-order correction without its correction"),
            })?;
        let Some(delta) = delta else {
            return self.search_after_second_order(&tried);
        };
        if delta.len() != tried.combined.len() {
            return Err(FemError::DisplacementLength {
                len: delta.len(),
                count: tried.combined.len(),
            });
        }
        let step = broyden_step(&tried.steps, delta);
        for (sum, value) in tried.combined.iter_mut().zip(&step) {
            *sum += value;
        }
        tried.steps.push(step);
        if let Trial::Measured(value) = self.trial(&tried.base, &tried.combined, (1.0, 1.0))? {
            if sufficient(tried.merits, (1.0, 1.0), value) {
                self.finish_iteration(1.0)?;
                return Ok(true);
            }
            tried.rounds += 1;
            if tried.rounds < SECOND_ORDER_ROUNDS
                && value.sqrt() <= SECOND_ORDER_DECREASE * tried.last.sqrt()
                && self.start_second_order()?
            {
                tried.last = value;
                self.second_order = Some(tried);
                self.phase = Phase::Correcting { cg_iterations: 0 };
                return Ok(false);
            }
        }
        self.search_after_second_order(&tried)
    }

    /// The line search on the correction a second-order correction set out
    /// from, where that did not lead to an accepted point.
    fn search_after_second_order(&mut self, tried: &SecondOrder) -> Result<bool, FemError> {
        let step = self.search_step(
            &tried.base,
            &tried.correction,
            (1.0, tried.merits),
            Trial::Measured(tried.full),
        )?;
        self.finish_iteration(step)?;
        Ok(true)
    }

    /// End the iteration at the point the last trial left, the correction
    /// applied by `fraction` of the motion it asked of the supports.
    fn finish_iteration(&mut self, fraction: f64) -> Result<(), FemError> {
        if fraction >= 1.0 {
            self.supports_reached = self.increment;
        }
        self.iteration += 1;
        self.solver.accepted(fraction);
        self.settle()?;
        self.report.iterations = self.iteration;
        self.report.residuals.push(self.relative_residual);
        self.phase = Phase::Evaluated;
        Ok(())
    }

    fn iterated(&self) -> NewtonStatus {
        NewtonStatus::Iterated {
            increment: self.increment,
            iteration: self.iteration,
            relative_residual: self.relative_residual,
        }
    }

    /// Move to `base` plus `step` of `correction` ([`Self::move_along`])
    /// and measure |Φ|² there; a point the material law does not describe
    /// is refused.
    fn trial(
        &mut self,
        base: &[f64],
        correction: &[f64],
        (applied, step): (f64, f64),
    ) -> Result<Trial, FemError> {
        match self.move_along(base, correction, (applied, step)) {
            Ok(()) => Ok(Trial::Measured(self.trial_imbalance()?)),
            Err(refusal @ FemError::StretchBeyondLaw { .. }) => Ok(Trial::Refused(refusal)),
            Err(error) => Err(error),
        }
    }

    /// Move to `base` plus `step` times the correction `correction`, and
    /// evaluate the internal force and tangent there.
    ///
    /// The supports move by the fraction of the motion asked of them that
    /// the solver applied, times `step`: all of it lands exactly on the
    /// increment's values, free of the rounding in u + Δu; less — a contact
    /// solve shortens a correction at the first node it would carry through
    /// the other surface, and the line search may cut it back further —
    /// keeps them with the rest of the model, and the next correction moves
    /// them on.
    fn move_along(
        &mut self,
        base: &[f64],
        correction: &[f64],
        (applied, step): (f64, f64),
    ) -> Result<(), FemError> {
        let fraction = applied * step;
        if let Some(moved) = self.solver.retract(base, correction, step) {
            self.displacements = moved;
        } else {
            for ((value, from), delta) in self.displacements.iter_mut().zip(base).zip(correction) {
                *value = from + step * delta;
            }
        }
        let supported: Vec<(usize, f64)> = self
            .supports
            .prescribed()
            .map(|(dof, value)| {
                let target = self.ramped(self.origin[dof], value);
                let moved = if fraction < 1.0 {
                    base[dof] + fraction * (target - base[dof])
                } else {
                    target
                };
                (dof, moved)
            })
            .collect();
        for (dof, moved) in supported {
            self.displacements[dof] = moved;
        }
        self.evaluate()
    }

    /// Take |Φ|² `start` of the next correction into the increment's
    /// running reference ([`Average`]) and return what its steps are
    /// measured with. The reference never asks more than the monotone rule:
    /// each correction's merit is measured under the set it is solved with,
    /// which can put it above the average of the earlier ones.
    fn merits(&mut self, start: f64) -> Merits {
        let average = match self.average {
            None => Average {
                value: start,
                weight: 1.0,
            },
            Some(Average { value, weight }) => {
                let carried = NONMONOTONE_WEIGHT * weight;
                Average {
                    value: (carried * value + start) / (carried + 1.0),
                    weight: carried + 1.0,
                }
            }
        };
        self.average = Some(average);
        Merits {
            start,
            descent: (start - self.solver.unsolved()).max(0.0),
            reference: average.value.max(start),
        }
    }

    /// Apply the fraction of `correction` the line search accepts, the
    /// solver having applied `applied` of its own correction, and return
    /// that fraction, evaluated at the point it leads to. Only for a solver
    /// whose constraints a correction can carry the model past
    /// ([`TangentSolver::imbalance`]).
    ///
    /// The line search measures a point by |Φ|² (the solver's
    /// [`TangentSolver::imbalance`], its constraints held as they were
    /// solved with, and the supports' motion still to make,
    /// [`Self::supports_imbalance`]), `start` where the correction starts,
    /// which the correction lowers at the rate −2·`applied`·D from there, D
    /// = |Φ|² less what the correction leaves of its equations
    /// ([`TangentSolver::unsolved`]): the tangent is −∂Φ/∂u, whether or not
    /// it is symmetric, so the correction descends where an energy may not.
    /// A step α is accepted once
    /// |Φ(α)|² ≤ C − 2·[`SUFFICIENT_DECREASE`]·`applied`·α·D,
    /// Armijo's rule (L. Armijo, "Minimization of functions having Lipschitz
    /// continuous first partial derivatives", Pacific J. Math. 16 (1966) 1–3,
    /// <https://msp.org/pjm/1966/16-1/p01.xhtml>; as written out at
    /// <https://en.wikipedia.org/wiki/Backtracking_line_search>) on ½|Φ|²,
    /// with C the nonmonotone reference of `merits` ([`Merits`], [`Average`])
    /// in place of |Φ(0)|². Newton's full step passes where the model is
    /// near-linear over it, and is cut back where it is not: one that
    /// carries a loose body past where its contact holds it, or closes a gap
    /// only to first order. The mortar integrals are only piecewise smooth:
    /// where a node slides across an edge of the other surface's
    /// segmentation, Φ has a kink, and a step across it can raise |Φ| for
    /// one iteration before the next step, on the far side, removes it.
    /// Measured against |Φ(0)|² alone, such a step would be cut back to the
    /// kink at every iteration, each closer, and never cross; against the
    /// average of the increment's merits it is taken while |Φ| stays far
    /// below where the increment stood.
    ///
    /// The search only cuts back: a correction is Newton's step or one a
    /// contact solve shortened, and neither may be lengthened. The next
    /// trial is the least value of the parabola through |Φ(0)|², its slope
    /// and the last trial, kept within a tenth and a half of that trial; a
    /// half after a trial point the material law does not describe.
    ///
    /// # Errors
    /// [`FemError::LineSearchCollapsed`] where the step shrinks to rounding
    /// without being accepted, or the material law's own refusal where the
    /// last trial was refused; the problem's and the solver's other errors.
    fn search_step(
        &mut self,
        base: &[f64],
        correction: &[f64],
        (applied, merits): (f64, Merits),
        first: Trial,
    ) -> Result<f64, FemError> {
        let start = merits.start;
        let slope = -2.0 * applied * merits.descent;
        let mut step = 1.0_f64;
        let mut trial = first;
        loop {
            if let Trial::Measured(value) = trial {
                if sufficient(merits, (applied, step), value) {
                    return Ok(step);
                }
            }
            if step <= f64::EPSILON {
                return Err(match trial {
                    Trial::Refused(refusal) => refusal,
                    Trial::Measured(_) => FemError::LineSearchCollapsed {
                        increment: self.increment,
                        iteration: self.iteration + 1,
                    },
                });
            }
            step = match trial {
                Trial::Measured(value) => {
                    let curvature = (value - start - slope * step) / (step * step);
                    (-slope / (2.0 * curvature)).clamp(0.1 * step, 0.5 * step)
                }
                Trial::Refused(_) => 0.5 * step,
            };
            trial = self.trial(base, correction, (applied, step))?;
        }
    }

    /// [`TangentSolver::imbalance`] at a trial point of the line search.
    ///
    /// # Errors
    /// [`FemError::NonlinearInput`] where the solver, which measured the
    /// start of the correction, has no measure at the trial point.
    fn trial_imbalance(&self) -> Result<f64, FemError> {
        let tangent = self
            .tangent
            .as_ref()
            .ok_or_else(|| FemError::NonlinearInput {
                reason: String::from("the tangent is held by an unfinished solve"),
            })?;
        Ok(self
            .solver
            .imbalance(
                &self.displacements,
                &self.out_of_balance(),
                tangent,
                &self.supports,
            )
            .map_err(|error| self.tangent_failure(error))?
            .ok_or_else(|| FemError::NonlinearInput {
                reason: String::from(
                    "the solver measured the start of the correction but not its trial point",
                ),
            })?
            + self.supports_imbalance(tangent))
    }

    /// The supports' share of |Φ|²: the motion still asked of each
    /// supported DOF, times its diagonal stiffness in `tangent` to make it a
    /// force. The correction meets it exactly, so it falls with the step
    /// as the rest of Φ does.
    fn supports_imbalance(&self, tangent: &CsrMatrix) -> f64 {
        self.supports
            .prescribed()
            .map(|(dof, value)| {
                let remaining = self.ramped(self.origin[dof], value) - self.displacements[dof];
                (tangent.diagonal(dof).abs() * remaining).powi(2)
            })
            .sum()
    }

    /// The internal force and tangent at the current displacement.
    fn evaluate(&mut self) -> Result<(), FemError> {
        let tangent = self
            .tangent
            .as_mut()
            .ok_or_else(|| FemError::NonlinearInput {
                reason: String::from("the tangent is held by an unfinished solve"),
            })?;
        tangent.values_mut().fill(0.0);
        let force = self
            .problem
            .internal_force_and_tangent(&self.displacements, tangent)?;
        if force.len() != self.displacements.len() {
            return Err(FemError::NonlinearInput {
                reason: format!(
                    "the internal force has {} entries, but the model {} DOFs",
                    force.len(),
                    self.displacements.len()
                ),
            });
        }
        if let Some(&value) = force.iter().find(|value| !value.is_finite()) {
            return Err(FemError::NonFinite {
                what: crate::INTERNAL_FORCE,
                value,
            });
        }
        self.internal_force = force;
        Ok(())
    }

    /// A tangent solve's error as the driver reports it: a tangent that is
    /// not positive definite, on a problem whose tangent varies and away from
    /// the undeformed state (where the tangent is the linear stiffness, and
    /// such a tangent means the model is not held), is the stability limit.
    /// A contact solver's verdict on the model reaches the user as it is.
    fn tangent_failure(&self, error: FemError) -> FemError {
        if matches!(
            error,
            FemError::ContactUnheld { .. }
                | FemError::ContactTravel { .. }
                | FemError::ContactLanding { .. }
                | FemError::ContactPair { .. }
                | FemError::ContactStabilised { .. }
                | FemError::ContactPenetration { .. }
        ) {
            return error;
        }
        let indefinite = matches!(
            error,
            FemError::NotPositiveDefinite { .. } | FemError::CoarseNotPositiveDefinite { .. }
        );
        let deformed = self.displacements.iter().any(|value| *value != 0.0);
        if indefinite && deformed && self.problem.tangent_varies() {
            return FemError::TangentNotPositiveDefinite {
                increment: self.increment,
                increments: self.settings.increments,
                load_factor: self.load_factor(),
            };
        }
        FemError::TangentSolve {
            increment: self.increment,
            iteration: self.iteration + 1,
            reason: error.to_string(),
        }
    }
}

/// The load of the stability check: a deterministic sequence spread over
/// [−1, 1) with no pattern a model's modes could be orthogonal to
/// (`SplitMix64`, Steele, Lea & Flood 2014).
fn probe(count: usize) -> Vec<f64> {
    let mut state: u64 = 0x9E37_79B9_7F4A_7C15;
    (0..count)
        .map(|_| {
            state = state.wrapping_add(0x9E37_79B9_7F4A_7C15);
            let mut mixed = state;
            mixed = (mixed ^ (mixed >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
            mixed = (mixed ^ (mixed >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
            mixed ^= mixed >> 31;
            // The top 52 bits as the mantissa of a number in [1, 2), then
            // mapped onto [−1, 1).
            let unit = f64::from_bits(0x3FF0_0000_0000_0000 | (mixed >> 12));
            2.0 * unit - 3.0
        })
        .collect()
}

/// Run a [`NewtonRun`] to the end in one go.
///
/// # Errors
/// As [`NewtonRun::start`] and [`NewtonRun::advance`].
pub fn solve_newton<P: NonlinearProblem, S: TangentSolver>(
    problem: P,
    solver: S,
    mesh: &TetMesh,
    fixed_dofs: &[u32],
    fixed_values: &[f64],
    forces: &[f64],
    settings: NewtonSettings,
) -> Result<NewtonSolution, FemError> {
    let mut run = NewtonRun::start(
        problem,
        solver,
        mesh,
        fixed_dofs,
        fixed_values,
        forces,
        settings,
    )?;
    while run.advance(usize::MAX)? != NewtonStatus::Converged {}
    run.into_solution()
}

#[cfg(test)]
mod tests {
    use super::broyden_step;

    /// Φ(x) = b − x, each round solved with a tangent that gives back 2.1
    /// times too much along one axis and 0.6 times along the other, as a
    /// tangent held from before a turn does. Taken as they are, the rounds
    /// miss by 1.1 times what they started with along the first axis and
    /// never end; Broyden's steps end on the solution.
    #[test]
    fn broydens_steps_converge_where_the_held_tangent_overshoots() {
        let (target, gain) = ([1.0, -3.0], [2.1, 0.6]);
        let solve = |at: [f64; 2]| -> Vec<f64> {
            (0..2)
                .map(|axis| gain[axis] * (target[axis] - at[axis]))
                .collect()
        };
        let error = |at: [f64; 2]| (at[0] - target[0]).hypot(at[1] - target[1]);
        let mut held = [0.0; 2];
        let mut at = [0.0; 2];
        let mut steps: Vec<Vec<f64>> = Vec::new();
        for _ in 0..5 {
            let plain = solve(held);
            held = [held[0] + plain[0], held[1] + plain[1]];
            let step = broyden_step(&steps, solve(at));
            at = [at[0] + step[0], at[1] + step[1]];
            steps.push(step);
        }
        assert!(error(held) > 1.0, "the plain rounds end at {held:?}");
        assert!(error(at) < 1e-9, "Broyden's end at {at:?}");
    }
}
