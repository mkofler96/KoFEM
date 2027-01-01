// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The linear solve of each Newton correction, behind one seam: the driver
//! hands over the tangent, the out-of-balance force and the correction the
//! supports prescribe, steps the solve in iteration budgets, and takes back
//! the full-length correction. How the constraints enter the system
//! (elimination here, a reduction with offsets for contact) and which Krylov
//! method solves it are the solver's business. So are the reactions of the
//! constraints beyond the supports — contact pressures, tie forces — which
//! [`TangentSolver::settle`] takes out of the out-of-balance force before the
//! driver measures it, and the set of those constraints (contact's active
//! set), which may change from one iterate to the next.

use crate::amg::Preconditioner;
use crate::cg::{CgSettings, PcgRun, PcgStatus};
use crate::constraints::{apply_dirichlet, Dirichlet};
use crate::error::FemError;
use crate::mesh::TetMesh;
use crate::sparse::CsrMatrix;
use crate::static_solve::{precondition, PreconditionerChoice};

/// What one [`TangentSolver::advance`] did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SolveProgress {
    /// Iterations run in this call; at most the budget.
    pub iterations: usize,
    /// Whether the correction is solved, for [`TangentSolver::finish`].
    pub ready: bool,
}

/// What [`TangentSolver::settle`] found at an iterate.
#[derive(Debug, Clone, PartialEq)]
pub struct Settled {
    /// The out-of-balance force less the reactions of the solver's own
    /// constraints, one entry per DOF: what vanishes at equilibrium.
    pub residual: Vec<f64>,
    /// Whether the solver's constraints are not settled at this iterate:
    /// their set changed (a contact node opened or closed), or the iterate
    /// does not satisfy them yet (an overlap still to push apart). It is then
    /// no solution, whatever its residual.
    pub pending: bool,
    /// Whether the set of the solver's constraints changed at this settle,
    /// so that the measure of the corrections before
    /// ([`TangentSolver::imbalance`]) was of another function.
    pub changed: bool,
    /// The force the solver's constraints impose at this iterate: the
    /// tangent times the displacement they still prescribe (contact closing
    /// a gap or pushing an overlap apart), on the free DOFs. A scale for the
    /// residual where loads and supports give none, as the prescribed
    /// displacements' force is.
    pub load: f64,
}

/// One linear solve per Newton correction: tangent · Δu = residual, with Δu
/// prescribed at the supported DOFs.
pub trait TangentSolver {
    /// Bring the solver's own constraints to the iterate `displacements`,
    /// with out-of-balance force `residual` (zero at the `supports`, the
    /// supports at load factor 1): take their reactions out of the residual
    /// and update their set, saying whether they are settled. The driver calls it after every evaluation, and
    /// before each [`TangentSolver::start`], which solves with the set it
    /// leaves.
    ///
    /// # Errors
    /// Constraints that do not fit the model or its supports.
    fn settle(
        &mut self,
        displacements: &[f64],
        residual: Vec<f64>,
        tangent: &CsrMatrix,
        supports: &Dirichlet,
    ) -> Result<Settled, FemError>;

    /// |Φ|², Φ what the correction's linear solve drives to zero, at the
    /// iterate `displacements` with out-of-balance force `residual` (zero at
    /// the `supports`) and tangent `tangent`, the constraints' set held as
    /// the last [`TangentSolver::settle`] left it: the out-of-balance force
    /// less the reactions of the solver's constraints, and their violation
    /// on the rows that hold them. The tangent solved with is −∂Φ/∂u, so a
    /// correction lowers |Φ|² at the rate −2|Φ|² from where it starts: the
    /// driver's line search measures its trial points with it.
    ///
    /// `None` where the solver has no constraints a correction can carry
    /// the model past, so that its corrections are Newton's steps on a
    /// smooth system, which the driver takes in full. A monotone measure
    /// would cut back steps that converge: under a large rotation a full
    /// step stretches what it turns, and |Φ|² rises by orders of magnitude
    /// before the next steps take the stretch out; the load increments
    /// are what keep those steps within reach of the solution.
    ///
    /// # Errors
    /// Constraints that cannot be evaluated at the iterate.
    fn imbalance(
        &self,
        displacements: &[f64],
        residual: &[f64],
        tangent: &CsrMatrix,
        supports: &Dirichlet,
    ) -> Result<Option<f64>, FemError>;

    /// Set up the solve. `residual` has one entry per DOF; its entries at the
    /// prescribed DOFs carry no meaning.
    ///
    /// # Errors
    /// Invalid settings, or a preconditioner setup that fails on `tangent`.
    fn start(
        &mut self,
        tangent: CsrMatrix,
        residual: Vec<f64>,
        prescribed: &Dirichlet,
    ) -> Result<(), FemError>;

    /// |Φ|² where the correction [`TangentSolver::finish`] returned starts,
    /// measured as [`TangentSolver::imbalance`] measures it but with the
    /// set the correction ended with, where its solve changed the set the
    /// settle left: a contact solve closes on the way the nodes its step
    /// would carry through the other surface. `None` where it kept the set.
    fn solved_imbalance(&self) -> Option<f64> {
        None
    }

    /// Φ · (Φ − A·δ), what the correction δ [`TangentSolver::finish`]
    /// returned leaves of the equations it was solved for, A·δ = Φ, on Φ
    /// where it starts: |Φ|² falls along δ at the rate −2·Φ·(A·δ), which is
    /// −2·(|Φ|² − this). Zero, the default, where the equations are solved
    /// in full; a contact solve that bounds how far a correction moves a
    /// body leaves some of the force on that body out of balance.
    fn unsolved(&self) -> f64 {
        0.0
    }

    /// The driver has applied `fraction` of the last correction, one for
    /// all of it: what the line search found of how far the solver's linear
    /// model holds. Called before the settle at the point it led to.
    fn accepted(&mut self, _fraction: f64) {}

    /// Start the solve of a second-order correction
    /// ([`super::NewtonRun`]'s line search) at the iterate `displacements`
    /// the last correction leads to in full, with out-of-balance force
    /// `residual` (zero at the `supports`, all of whose motion is made) and
    /// tangent `tangent` there: the system that correction was solved with,
    /// held as it was, solved again for Φ at the iterate, measured as
    /// [`TangentSolver::imbalance`] measures it. [`TangentSolver::advance`]
    /// runs it and [`TangentSolver::finish_second_order`] returns it.
    /// Returns whether it started: a solver that keeps no such system
    /// starts none, and the driver cuts the correction back instead.
    ///
    /// # Errors
    /// Constraints that cannot be evaluated at the iterate.
    fn start_second_order(
        &mut self,
        _displacements: &[f64],
        _residual: &[f64],
        _tangent: &CsrMatrix,
        _supports: &Dirichlet,
    ) -> Result<bool, FemError> {
        Ok(false)
    }

    /// The second-order correction the started solve found, one entry per
    /// DOF; `None` where the solver declines it as a step not worth
    /// measuring, and the line search takes over.
    ///
    /// # Errors
    /// No second-order solve started, or the started one not yet
    /// converged.
    fn finish_second_order(&mut self) -> Result<Option<Vec<f64>>, FemError> {
        Err(FemError::NonlinearInput {
            reason: String::from("no second-order correction has been started"),
        })
    }

    /// The displacements `step` times `correction` from `base` leads to,
    /// where the solver moves part of the model along a curve rather than a
    /// straight line; `None` where it moves all of it along the line
    /// (base + step · correction).
    fn retract(&self, _base: &[f64], _correction: &[f64], _step: f64) -> Option<Vec<f64>> {
        None
    }

    /// Set up the stability check of a converged increment: a solve with
    /// `tangent` and the load `probe` that breaks down
    /// ([`FemError::NotPositiveDefinite`]) when the tangent, held by the
    /// supports and the solver's own constraints, is not positive definite.
    /// By default the correction solve itself, which a CG solve makes such a
    /// check; a solver whose correction solve cannot break down (GMRES)
    /// checks with a solve that can.
    ///
    /// # Errors
    /// As [`TangentSolver::start`].
    fn start_check(
        &mut self,
        tangent: CsrMatrix,
        probe: Vec<f64>,
        held: &Dirichlet,
    ) -> Result<(), FemError> {
        self.start(tangent, probe, held)
    }

    /// Run at most `budget` more iterations of the started solve.
    ///
    /// # Errors
    /// A breakdown, or the solve's own iteration limit reached unconverged.
    fn advance(&mut self, budget: usize) -> Result<SolveProgress, FemError>;

    /// The correction, one entry per DOF, and the tangent's storage back for
    /// the next iteration (its values are spent).
    ///
    /// # Errors
    /// No solve started, or the started one not yet converged.
    fn finish(&mut self) -> Result<(Vec<f64>, CsrMatrix), FemError>;

    /// Why an increment the driver gave up on has not converged, where the
    /// solver can tell from the iterate it last settled at; `None` by
    /// default, where the driver reports the iterations it spent.
    fn unconverged(&self) -> Option<FemError> {
        None
    }

    /// A motion the driver is to take from the settled iterate in place of
    /// the next correction, whole and without a line search: one along
    /// which the out-of-balance force does not change, so that no
    /// correction lowers it, such as a body carried across a gap to what
    /// will hold it. Only where what drives it is more than `floor`, the
    /// out-of-balance force the driver takes as converged. `None`, the
    /// default, for none.
    ///
    /// A travel is not a Newton iteration and spends none of an increment's
    /// ([`super::NewtonSettings::max_iterations`]), so the solver bounds
    /// them: each must bring something more to bear, and a solver refuses
    /// a run of travels longer than what it has to bring.
    ///
    /// # Errors
    /// The solver's refusal of a travel past its bound.
    fn travel(&mut self, floor: f64) -> Result<Option<Vec<f64>>, FemError> {
        let _ = floor;
        Ok(None)
    }

    /// The fraction of the solved correction the last [`TangentSolver::finish`]
    /// returned: below one where the solver shortened it, as a contact solve
    /// does at the first node it would carry through the other surface. The
    /// supports move by that fraction of the motion asked of them, with the
    /// rest of the model; one that applies every correction in full keeps
    /// this one.
    fn applied_fraction(&self) -> f64 {
        1.0
    }
}

/// The solid solve's linear method: symmetric Dirichlet elimination, then CG
/// with Gauss–Seidel or multigrid, as [`crate::prepare_static`] does.
pub struct DirichletCg {
    node_coordinates: Vec<[f64; 3]>,
    cg: CgSettings,
    preconditioner: PreconditionerChoice,
    active: Option<ActiveSolve>,
}

struct ActiveSolve {
    system: Box<dyn Preconditioner>,
    run: PcgRun,
}

impl DirichletCg {
    /// Solves on `mesh`'s DOFs; multigrid aggregates by its nodes. Each
    /// correction stops at `cg.relative_tolerance` and fails after
    /// `cg.max_iterations`.
    #[must_use]
    pub fn new(mesh: &TetMesh, cg: CgSettings, preconditioner: PreconditionerChoice) -> Self {
        Self {
            node_coordinates: mesh.node_coordinates().to_vec(),
            cg,
            preconditioner,
            active: None,
        }
    }

    fn active(&mut self) -> Result<&mut ActiveSolve, FemError> {
        self.active
            .as_mut()
            .ok_or_else(|| FemError::NonlinearInput {
                reason: String::from("no tangent solve has been started"),
            })
    }
}

impl TangentSolver for DirichletCg {
    /// The supports are its only constraints, and the driver already leaves
    /// their reactions out.
    fn settle(
        &mut self,
        _displacements: &[f64],
        residual: Vec<f64>,
        _tangent: &CsrMatrix,
        _supports: &Dirichlet,
    ) -> Result<Settled, FemError> {
        Ok(Settled {
            residual,
            pending: false,
            changed: false,
            load: 0.0,
        })
    }

    /// Its only constraints are the supports, which the driver moves to
    /// their values exactly.
    fn imbalance(
        &self,
        _displacements: &[f64],
        _residual: &[f64],
        _tangent: &CsrMatrix,
        _supports: &Dirichlet,
    ) -> Result<Option<f64>, FemError> {
        Ok(None)
    }

    fn start(
        &mut self,
        tangent: CsrMatrix,
        residual: Vec<f64>,
        prescribed: &Dirichlet,
    ) -> Result<(), FemError> {
        if self.cg.max_iterations == 0 {
            return Err(FemError::InvalidSettings {
                reason: "the iteration budget must be positive",
            });
        }
        let mut matrix = tangent;
        let mut rhs = residual;
        apply_dirichlet(&mut matrix, &mut rhs, prescribed);
        let (mut system, _levels) = precondition(
            &self.node_coordinates,
            matrix,
            prescribed,
            self.preconditioner,
        )?;
        let run = PcgRun::start(
            system.as_mut(),
            &rhs,
            self.cg.relative_tolerance,
            self.cg.stopping,
        )?;
        self.active = Some(ActiveSolve { system, run });
        Ok(())
    }

    fn advance(&mut self, budget: usize) -> Result<SolveProgress, FemError> {
        let limit = self.cg.max_iterations;
        let solve = self.active()?;
        let before = solve.run.iterations();
        let until = before.saturating_add(budget).min(limit);
        let ready = solve.run.advance(solve.system.as_mut(), until)? == PcgStatus::Converged;
        let iterations = solve.run.iterations() - before;
        if !ready && solve.run.iterations() >= limit {
            return Err(FemError::NotConverged {
                iterations: solve.run.iterations(),
                relative_residual: solve.run.relative_residual(),
                target: solve.run.tolerance(),
            });
        }
        Ok(SolveProgress { iterations, ready })
    }

    fn finish(&mut self) -> Result<(Vec<f64>, CsrMatrix), FemError> {
        let ActiveSolve { system, run } =
            self.active.take().ok_or_else(|| FemError::NonlinearInput {
                reason: String::from("no tangent solve has been started"),
            })?;
        let (correction, _outcome) = run.into_solution()?;
        Ok((correction, system.into_matrix()))
    }
}
