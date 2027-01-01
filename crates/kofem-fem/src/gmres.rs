// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Restarted GMRES with right preconditioning, for the non-symmetric tangent
//! of finite-deformation contact ([`crate::finite_contact`]).
//!
//! GMRES(m) builds an orthonormal Krylov basis v₁ … vₘ of A·M⁻¹ (Arnoldi,
//! modified Gram–Schmidt), keeps the Hessenberg matrix upper triangular with
//! Givens rotations, and so knows the residual norm of the best iterate in
//! the basis at every step. With the preconditioner on the right, that norm
//! is the true residual ‖b − A·x‖ of the unpreconditioned system, so the
//! tolerance means the same whatever M is. After m steps the iterate
//! x ← x + Z·y is formed from zⱼ = M⁻¹·vⱼ as the Arnoldi steps took them, its
//! residual taken anew and the basis restarted from it. Storing the zⱼ
//! doubles the memory to 2m + 1 vectors, but keeps A·Z = V·H, which the
//! residual norm rests on, exact for the computed zⱼ: one more application
//! M⁻¹·(V·y) would not be Z·y where M⁻¹ amplifies rounding, as an
//! ill-conditioned preconditioner does, and each restart would lose what its
//! cycle gained. It is the flexible variant of the method, which tolerates
//! a preconditioner that is not the same linear map at every application.
//!
//! A restart discards the subspace a cycle built, and with it what the
//! cycle learnt about the eigenvalues of A·M⁻¹ nearest zero. A restart
//! too short to resolve them gains little on their components, cycle after
//! cycle, and can stall altogether. With deflated restarting, GMRES-DR(m,
//! k), each cycle after a full one starts from approximate eigenvectors of
//! the k eigenvalues nearest zero, with their images under A, and the
//! residual; the Arnoldi steps then extend that block to m vectors. The
//! approximate eigenvectors are harmonic Ritz vectors V·g, g solving
//! H̄ᵀ·H̄·g = θ·Hₘᵀ·g with Hₘ the square top of H̄. They are taken here as
//! the eigenvectors of (H̄ᵀ·H̄)⁻¹·Hₘᵀ for its largest eigenvalues 1/θ,
//! which stays defined where Hₘ is singular, as it is where GMRES stalls
//! outright ([`crate::dense_eigen`]). Any real orthonormal basis P of the
//! invariant subspace they span has H̄·P in the span of the columns of P,
//! padded with a zero row, and of the least-squares residual. So
//! A·(Z·P) = [V·P, v]·H̄ₖ exactly, with v the part of the residual outside
//! V·P and H̄ₖ a full (k + 1) × k block, the next cycle's first k columns.
//! The residual the next cycle starts from is the true one, b − A·x,
//! expressed in [V·P, v], so that no drift between it and the cycle's
//! estimate accumulates across restarts. Z·P is carried along, which keeps
//! the method flexible.
//!
//! The run also stops once the true residual is rounding noise, no larger
//! in norm than the bounds γᵢ·(|b| + |A|·|x|)ᵢ on the rounding error of
//! forming each bᵢ − (A·x)ᵢ in floating point, γᵢ = nᵢu/(1 − nᵢu) with nᵢ
//! the row's entries plus one and u the unit round-off: further iterations
//! would chase noise. The test is on the norm, not on every component:
//! GMRES is backward stable in norm, so the iterate it settles on can leave
//! a few components of r above their own bound while the residual as a
//! whole is far below the bound's norm. Where |A|·|x| is far above |b|, that
//! floor lies above the tolerance, which no iteration can then meet. The run
//! reports the stop as [`GmresStatus::AtRoundingFloor`], with the residual
//! it reached, not as convergence; whether that solution serves is the
//! caller's decision.
//!
//! No cycle can end with a larger residual than it starts with, and the
//! first starts with ‖b‖, so a true residual above ‖b‖ is rounding: the
//! operator is so near singular that the least-squares iterate has grown
//! until the rounding in A·x outweighs b. Each restart would amplify it
//! again. The run ends there, the operator reported as singular
//! ([`FemError::GmresSingular`]); K. Hayami, M. Sugihara, "GMRES on singular
//! systems revisited", preprint (2020), <https://arxiv.org/abs/2009.00371>,
//! treats when GMRES breaks down on a singular system.
//!
//! Like [`crate::PcgRun`], a [`GmresRun`] advances in steps the caller
//! drives; the operator and preconditioner are passed to every call, so the
//! caller owns them.
//!
//! References: Y. Saad, *Iterative Methods for Sparse Linear Systems*, 2nd
//! ed., SIAM 2003, Algorithm 6.11 (GMRES with Givens rotations, §6.5.3) and
//! Algorithm 9.5 (right-preconditioned GMRES, §9.3.2) and Algorithm 9.6
//! (flexible GMRES, §9.4.1); openly at
//! <https://www-users.cse.umn.edu/~saad/IterMethBook_2ndEd.pdf>. R. Barrett
//! et al., *Templates for the Solution of Linear Systems*, SIAM 1994, §4.2
//! (stopping on the backward error, normwise after J. L. Rigal and
//! J. Gaches, J. ACM 14 (1967) 543–548, componentwise after W. Oettli and
//! W. Prager, Numer. Math. 6 (1964) 405–409); openly at
//! <https://www.netlib.org/templates/templates.pdf>. N. J. Higham, *Accuracy
//! and Stability of Numerical Algorithms*, 2nd ed., SIAM 2002, §3.1 (the
//! bound γₙ on an inner product's rounding error; not openly available).
//! R. B. Morgan, W. Wilcox, "Deflated iterative methods for linear
//! equations with multiple right-hand sides", preprint (2004),
//! <https://arxiv.org/abs/math-ph/0405053>, §2 (GMRES-DR's subspace, the
//! harmonic Ritz vectors it carries and their compact form A·Vₖ =
//! Vₖ₊₁·H̄ₖ); D. Darnell, R. B. Morgan, W. Wilcox, "Deflated GMRES for
//! systems with multiple shifts and multiple right-hand sides", preprint
//! (2007), <https://arxiv.org/abs/0707.0502>, §2.2 (the full leading block
//! of H̄); H.-X. Zhong, X.-M. Gu, "A flexible and adaptive Simpler GMRES
//! with deflated restarting for shifted linear systems", preprint (2018),
//! <https://arxiv.org/abs/1707.05588>, §2.2 (deflated restarting with a
//! flexible preconditioner, the carried vectors combined with their
//! preconditioned images). Morgan's original paper on GMRES-DR (SIAM J.
//! Sci. Comput. 24 (2002) 20–37) and the flexible variant of Giraud,
//! Gratton, Pinel and Vasseur (SIAM J. Sci. Comput. 32 (2010) 1858–1878)
//! have no openly accessible copy that could be reached; the eigenproblem
//! for 1/θ and the restart from the true residual are derived here.
//! D. Bielich, J. Langou, S. Thomas, K. Świrydowicz, I. Yamazaki, E. G.
//! Boman, "Low-synch Gram–Schmidt with delayed reorthogonalization for
//! Krylov solvers", preprint (2021), <https://arxiv.org/abs/2104.01253>, §1
//! (the loss of orthogonality of one Gram–Schmidt pass, "twice is enough",
//! and the normwise backward stability of GMRES after Paige, Rozložník and
//! Strakoš).

use crate::count::count_as_f64;
use crate::dense_eigen::{dominant_subspace, Square};
use crate::error::FemError;
use crate::sparse::CsrMatrix;

/// A square linear map y = A·x.
pub trait LinearOperator {
    /// The length of x and y.
    fn rows(&self) -> usize;
    fn apply(&mut self, input: &[f64], output: &mut [f64]);
    /// The bound on the rounding error of each component of b − A·x formed
    /// in floating point, x = `solution` and b = `rhs` (see the module
    /// notes).
    fn rounding_bound(&self, solution: &[f64], rhs: &[f64], output: &mut [f64]);
}

impl LinearOperator for CsrMatrix {
    fn rows(&self) -> usize {
        CsrMatrix::rows(self)
    }

    fn apply(&mut self, input: &[f64], output: &mut [f64]) {
        self.mul_vec(input, output);
    }

    fn rounding_bound(&self, solution: &[f64], rhs: &[f64], output: &mut [f64]) {
        let round_off = f64::EPSILON / 2.0;
        for (row, bound) in output.iter_mut().enumerate() {
            let range = self.row_range(row);
            let terms = count_as_f64(range.len() + 1);
            let magnitude: f64 = range
                .map(|at| (self.values()[at] * solution[self.columns()[at] as usize]).abs())
                .sum();
            let gamma = terms * round_off / (1.0 - terms * round_off);
            *bound = gamma * (rhs[row].abs() + magnitude);
        }
    }
}

/// A right preconditioner: z = M⁻¹·v, M approximating the operator.
pub trait Preconditioning {
    /// # Errors
    /// Whatever keeps the preconditioner from applying.
    fn apply(&mut self, input: &[f64], output: &mut [f64]) -> Result<(), FemError>;
}

/// No preconditioning: M = I.
pub struct Identity;

impl Preconditioning for Identity {
    fn apply(&mut self, input: &[f64], output: &mut [f64]) -> Result<(), FemError> {
        output.copy_from_slice(input);
        Ok(())
    }
}

#[derive(Debug, Clone, Copy)]
pub struct GmresSettings {
    /// Stop when ‖b − A·x‖ / ‖b‖ falls to this.
    pub relative_tolerance: f64,
    /// Krylov vectors per cycle, m in GMRES(m).
    pub restart: usize,
    /// Approximate eigenvectors carried across a restart, k in
    /// GMRES-DR(m, k): those of the k eigenvalues nearest zero, which a
    /// short restart cannot resolve (see the module notes). 0 restarts
    /// from the residual alone.
    pub deflation: usize,
    /// The caller's limit on the total iterations; [`GmresRun::advance`]
    /// itself stops only where its caller says.
    pub max_iterations: usize,
}

/// Where a [`GmresRun`] stands after [`GmresRun::advance`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GmresStatus {
    /// The tolerance is met; the solution is final.
    Converged,
    /// The tolerance is not met, but the true residual is within the
    /// rounding error of forming it (see the module notes): no iteration
    /// can reduce it further, and the solution is final.
    AtRoundingFloor,
    /// The requested iterations ran without meeting the tolerance.
    Running,
}

/// How a finished [`GmresRun`] ended.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct GmresOutcome {
    pub iterations: usize,
    /// ‖b − A·x‖ / ‖b‖ of the solution.
    pub relative_residual: f64,
    /// The run stopped at the rounding floor ([`GmresStatus::AtRoundingFloor`])
    /// with `relative_residual` above the tolerance.
    pub at_rounding_floor: bool,
}

/// The Arnoldi cycle in progress.
#[derive(Debug, Clone)]
struct Cycle {
    /// Orthonormal basis vectors v₁ … vⱼ₊₁.
    basis: Vec<Vec<f64>>,
    /// zᵢ = M⁻¹·vᵢ for each step taken, as the Arnoldi steps used them.
    preconditioned: Vec<Vec<f64>>,
    /// Columns of H̄ with A·Z = V·H̄ as they were formed: column j has the
    /// entries of rows 0 to j + 1, or of every row of a deflated start.
    hessenberg: Vec<Vec<f64>>,
    /// c = Vᵀ·r₀, the cycle's residual in its basis.
    rhs: Vec<f64>,
    /// Columns of H̄, each already rotated to upper triangular form: column
    /// j has j + 1 entries.
    columns: Vec<Vec<f64>>,
    /// The Givens rotations (row i, cos, sin) on rows i and i + 1 applied
    /// so far, in order.
    rotations: Vec<(usize, f64, f64)>,
    /// c with every rotation applied; |g[j]| is the residual norm after
    /// j steps.
    rotated_rhs: Vec<f64>,
    /// An exact solution lies in the basis (the Arnoldi vector vanished).
    exhausted: bool,
}

/// A GMRES solve in progress, from x = 0 (see the module notes).
#[derive(Debug, Clone)]
pub struct GmresRun {
    solution: Vec<f64>,
    rhs_norm: f64,
    settings: GmresSettings,
    iterations: usize,
    cycle: Cycle,
    /// The residual norm the run last knew, relative to ‖b‖.
    relative_residual: f64,
    /// `None` while running.
    finished: Option<GmresStatus>,
}

impl GmresRun {
    /// Set up the iteration for A·x = b, A = `operator`.
    ///
    /// # Errors
    /// [`FemError::InvalidSettings`] for a zero restart length or a tolerance
    /// that is not positive and finite; [`FemError::ForceLength`] for a
    /// right-hand side whose length is not the operator's.
    pub fn start(
        operator: &dyn LinearOperator,
        rhs: &[f64],
        settings: GmresSettings,
    ) -> Result<Self, FemError> {
        if settings.restart == 0 {
            return Err(FemError::InvalidSettings {
                reason: "the restart length must be positive",
            });
        }
        if settings.deflation >= settings.restart {
            return Err(FemError::InvalidSettings {
                reason: "the approximate eigenvectors carried across a restart must be fewer \
                         than the restart length",
            });
        }
        if !(settings.relative_tolerance.is_finite() && settings.relative_tolerance > 0.0) {
            return Err(FemError::InvalidSettings {
                reason: "the tolerance must be positive and finite",
            });
        }
        if rhs.len() != operator.rows() {
            return Err(FemError::ForceLength {
                len: rhs.len(),
                count: operator.rows(),
            });
        }
        let rhs_norm = norm(rhs);
        if !rhs_norm.is_finite() {
            return Err(FemError::NonFinite {
                what: "GMRES right-hand side",
                value: rhs_norm,
            });
        }
        let mut run = Self {
            solution: vec![0.0; rhs.len()],
            rhs_norm,
            settings,
            iterations: 0,
            cycle: Cycle::empty(),
            relative_residual: 1.0,
            // No load: the solution is exactly zero.
            finished: (rhs_norm == 0.0).then_some(GmresStatus::Converged),
        };
        if run.finished.is_some() {
            run.relative_residual = 0.0;
        } else {
            run.cycle = Cycle::from_residual(rhs.to_vec(), rhs_norm, settings.restart);
        }
        Ok(run)
    }

    /// Start solving `operator`·x = `rhs` from the iterate `guess`, or from
    /// zero where that leaves the smaller residual. The residual is still
    /// measured against `rhs`, so the tolerance means what it does in
    /// [`GmresRun::start`].
    ///
    /// # Errors
    /// As [`GmresRun::start`], and [`FemError::ForceLength`] when `guess`
    /// does not match the operator.
    pub fn start_from(
        operator: &mut dyn LinearOperator,
        rhs: &[f64],
        guess: Vec<f64>,
        settings: GmresSettings,
    ) -> Result<Self, FemError> {
        let mut run = Self::start(operator, rhs, settings)?;
        if guess.len() != rhs.len() {
            return Err(FemError::ForceLength {
                len: guess.len(),
                count: rhs.len(),
            });
        }
        if run.finished.is_some() {
            return Ok(run);
        }
        let mut product = vec![0.0; rhs.len()];
        operator.apply(&guess, &mut product);
        let residual: Vec<f64> = rhs
            .iter()
            .zip(&product)
            .map(|(load, value)| load - value)
            .collect();
        let residual_norm = norm(&residual);
        let relative = residual_norm / run.rhs_norm;
        // NaN, from a guess that overflows, is no smaller either.
        if relative < 1.0 {
            run.solution = guess;
            run.relative_residual = relative;
            if relative <= settings.relative_tolerance {
                run.finished = Some(GmresStatus::Converged);
            } else {
                run.cycle = Cycle::from_residual(residual, residual_norm, settings.restart);
            }
        }
        Ok(run)
    }

    /// Iterate until converged or `until` iterations have run in total, with
    /// right preconditioner M⁻¹ = `preconditioner`. `rhs` is the right-hand
    /// side the run started with.
    ///
    /// # Errors
    /// [`FemError::NonFinite`] when the iteration produces a non-finite
    /// value; [`FemError::ForceLength`] for vectors of the wrong length;
    /// [`FemError::GmresSingular`] for an operator singular on the Krylov
    /// space, exactly or to working precision (see the module notes); the
    /// preconditioner's own error.
    pub fn advance(
        &mut self,
        operator: &mut dyn LinearOperator,
        preconditioner: &mut dyn Preconditioning,
        rhs: &[f64],
        until: usize,
    ) -> Result<GmresStatus, FemError> {
        let size = self.solution.len();
        if rhs.len() != size {
            return Err(FemError::ForceLength {
                len: rhs.len(),
                count: size,
            });
        }
        let tolerance = self.settings.relative_tolerance;
        let mut direction = vec![0.0; size];
        let mut product = vec![0.0; size];
        while self.finished.is_none() && self.iterations < until {
            let step = self.cycle.columns.len();
            preconditioner.apply(&self.cycle.basis[step], &mut direction)?;
            operator.apply(&direction, &mut product);
            self.cycle.preconditioned.push(direction.clone());
            // A basis carried across restarts must stay orthonormal (see the
            // module notes).
            let passes = if self.settings.deflation > 0 { 2 } else { 1 };
            let estimate = self.cycle.extend(&mut product, passes);
            self.iterations += 1;
            self.relative_residual = estimate / self.rhs_norm;
            if !self.relative_residual.is_finite() {
                return Err(FemError::NonFinite {
                    what: "GMRES residual",
                    value: self.relative_residual,
                });
            }
            let cycle_done = self.cycle.exhausted
                || self.relative_residual <= tolerance
                || self.cycle.columns.len() == self.settings.restart;
            if cycle_done {
                self.close_cycle(operator, rhs)?;
            }
        }
        Ok(self.finished.unwrap_or(GmresStatus::Running))
    }

    /// Form the cycle's iterate, take its true residual, and either stop or
    /// restart from it.
    fn close_cycle(
        &mut self,
        operator: &mut dyn LinearOperator,
        rhs: &[f64],
    ) -> Result<(), FemError> {
        let size = self.solution.len();
        let correction = self.cycle.combination()?;
        // Each Arnoldi step's residual was finite, so what the operator gave
        // was: only a vanishing pivot makes the iterate overflow.
        if correction.iter().any(|value| !value.is_finite()) {
            return Err(FemError::GmresSingular {
                iterations: self.iterations,
            });
        }
        for (value, delta) in self.solution.iter_mut().zip(&correction) {
            *value += delta;
        }
        let mut product = vec![0.0; size];
        operator.apply(&self.solution, &mut product);
        let residual: Vec<f64> = rhs
            .iter()
            .zip(&product)
            .map(|(load, value)| load - value)
            .collect();
        let residual_norm = norm(&residual);
        self.relative_residual = residual_norm / self.rhs_norm;
        if !self.relative_residual.is_finite() {
            return Err(FemError::NonFinite {
                what: "GMRES residual",
                value: self.relative_residual,
            });
        }
        let mut bound = vec![0.0; size];
        operator.rounding_bound(&self.solution, rhs, &mut bound);
        let finished = if self.relative_residual <= self.settings.relative_tolerance {
            Some(GmresStatus::Converged)
        } else if self.relative_residual > 1.0 {
            return Err(FemError::GmresSingular {
                iterations: self.iterations,
            });
        } else if residual_norm <= norm(&bound) {
            Some(GmresStatus::AtRoundingFloor)
        } else {
            None
        };
        if finished.is_some() {
            self.finished = finished;
            self.cycle = Cycle::empty();
            return Ok(());
        }
        let full = self.cycle.columns.len() == self.settings.restart && !self.cycle.exhausted;
        let deflated = if self.settings.deflation > 0 && full {
            self.cycle.deflated(&residual, self.settings.deflation)?
        } else {
            None
        };
        self.cycle = match deflated {
            Some(cycle) => cycle,
            None => Cycle::from_residual(residual, residual_norm, self.settings.restart),
        };
        Ok(())
    }

    #[must_use]
    pub fn iterations(&self) -> usize {
        self.iterations
    }

    #[must_use]
    pub fn is_converged(&self) -> bool {
        self.finished == Some(GmresStatus::Converged)
    }

    /// ‖b − A·x‖ / ‖b‖ of the best iterate so far: exact at a restart, the
    /// Givens estimate inside a cycle.
    #[must_use]
    pub fn relative_residual(&self) -> f64 {
        self.relative_residual
    }

    #[must_use]
    pub fn tolerance(&self) -> f64 {
        self.settings.relative_tolerance
    }

    /// The solution once finished, with how the run ended: converged, or at
    /// the rounding floor short of the tolerance.
    ///
    /// # Errors
    /// [`FemError::GmresNotConverged`] while the run has neither met the
    /// tolerance nor reached the rounding floor.
    pub fn into_solution(self) -> Result<(Vec<f64>, GmresOutcome), FemError> {
        let Some(status) = self.finished else {
            return Err(FemError::GmresNotConverged {
                iterations: self.iterations,
                relative_residual: self.relative_residual,
                target: self.settings.relative_tolerance,
            });
        };
        Ok((
            self.solution,
            GmresOutcome {
                iterations: self.iterations,
                relative_residual: self.relative_residual,
                at_rounding_floor: status == GmresStatus::AtRoundingFloor,
            },
        ))
    }
}

impl Cycle {
    fn empty() -> Self {
        Self {
            basis: Vec::new(),
            preconditioned: Vec::new(),
            hessenberg: Vec::new(),
            rhs: Vec::new(),
            columns: Vec::new(),
            rotations: Vec::new(),
            rotated_rhs: Vec::new(),
            exhausted: false,
        }
    }

    fn from_residual(mut residual: Vec<f64>, residual_norm: f64, restart: usize) -> Self {
        for value in &mut residual {
            *value /= residual_norm;
        }
        let mut basis = Vec::with_capacity(restart + 1);
        basis.push(residual);
        Self {
            basis,
            preconditioned: Vec::with_capacity(restart),
            hessenberg: Vec::with_capacity(restart),
            rhs: vec![residual_norm],
            columns: Vec::with_capacity(restart),
            rotations: Vec::with_capacity(restart),
            rotated_rhs: vec![residual_norm],
            exhausted: false,
        }
    }

    /// One Arnoldi step with A·M⁻¹·vⱼ = `product` (spent): orthogonalise it
    /// in `passes` passes of modified Gram–Schmidt,
    /// rotate the new Hessenberg column, and return the residual norm of
    /// the best iterate in the extended basis.
    fn extend(&mut self, product: &mut [f64], passes: usize) -> f64 {
        let mut column: Vec<f64> = vec![0.0; self.basis.len()];
        for _ in 0..passes {
            for (entry, vector) in column.iter_mut().zip(&self.basis) {
                let projection = dot(product, vector);
                for (value, basis_value) in product.iter_mut().zip(vector) {
                    *value -= projection * basis_value;
                }
                *entry += projection;
            }
        }
        let length = norm(product);
        column.push(length);
        self.hessenberg.push(column.clone());
        for &(row, cosine, sine) in &self.rotations {
            rotate(&mut column, row, cosine, sine);
        }
        let step = self.columns.len();
        let (cosine, sine) = rotation_zeroing(column[step], column[step + 1]);
        rotate(&mut column, step, cosine, sine);
        column.truncate(step + 1);
        self.rotations.push((step, cosine, sine));
        self.rotated_rhs.resize(step + 2, 0.0);
        rotate(&mut self.rotated_rhs, step, cosine, sine);
        self.columns.push(column);
        if length == 0.0 {
            self.exhausted = true;
        } else {
            let next: Vec<f64> = product.iter().map(|value| value / length).collect();
            self.basis.push(next);
            self.rhs.push(0.0);
        }
        self.rotated_rhs[step + 1].abs()
    }

    /// Z·y with y solving the rotated (upper triangular) least-squares
    /// system.
    fn combination(&self) -> Result<Vec<f64>, FemError> {
        let steps = self.columns.len();
        let mut coefficients = vec![0.0; steps];
        for row in (0..steps).rev() {
            let mut value = self.rotated_rhs[row];
            for column in row + 1..steps {
                value -= self.columns[column][row] * coefficients[column];
            }
            let diagonal = self.columns[row][row];
            if diagonal == 0.0 {
                // Only an exactly singular operator gets here: the Krylov
                // space has no direction that reduces the residual.
                return Err(FemError::GmresSingular { iterations: steps });
            }
            coefficients[row] = value / diagonal;
        }
        let size = self.basis[0].len();
        let mut combined = vec![0.0; size];
        for (vector, coefficient) in self.preconditioned.iter().zip(&coefficients) {
            for (value, basis_value) in combined.iter_mut().zip(vector) {
                *value += coefficient * basis_value;
            }
        }
        Ok(combined)
    }

    /// The next cycle of GMRES-DR: started from the approximate eigenvectors
    /// of the `count` eigenvalues of A·M⁻¹ nearest zero and the true
    /// `residual` of this full cycle's iterate (see the module notes).
    /// `None` where no eigenvector can be carried, or the residual lies in
    /// their span: then the cycle restarts from the residual alone.
    fn deflated(&self, residual: &[f64], count: usize) -> Result<Option<Self>, FemError> {
        let steps = self.columns.len();
        let entry =
            |row: usize, column: usize| self.hessenberg[column].get(row).copied().unwrap_or(0.0);
        let directions = dominant_subspace(&self.harmonic_matrix()?, count)?;
        if directions.is_empty() {
            return Ok(None);
        }
        let kept = directions.len();
        // W = H̄·P, so that A·(Z·P) = V·W.
        let images: Vec<Vec<f64>> = directions
            .iter()
            .map(|direction| {
                (0..=steps)
                    .map(|row| {
                        (0..steps)
                            .map(|column| entry(row, column) * direction[column])
                            .sum()
                    })
                    .collect()
            })
            .collect();
        let combine = |vectors: &[Vec<f64>], weights: &[f64]| {
            let mut combined = vec![0.0; vectors[0].len()];
            for (vector, weight) in vectors.iter().zip(weights) {
                for (value, component) in combined.iter_mut().zip(vector) {
                    *value += weight * component;
                }
            }
            combined
        };
        let mut basis: Vec<Vec<f64>> = directions
            .iter()
            .map(|direction| combine(&self.basis[..steps], direction))
            .collect();
        let preconditioned: Vec<Vec<f64>> = directions
            .iter()
            .map(|direction| combine(&self.preconditioned, direction))
            .collect();
        let mut remainder = residual.to_vec();
        let mut rhs = vec![0.0; kept];
        for _ in 0..2 {
            for (coefficient, vector) in rhs.iter_mut().zip(&basis) {
                let projection = dot(&remainder, vector);
                *coefficient += projection;
                for (value, component) in remainder.iter_mut().zip(vector) {
                    *value -= projection * component;
                }
            }
        }
        let length = norm(&remainder);
        if length == 0.0 {
            return Ok(None);
        }
        for value in &mut remainder {
            *value /= length;
        }
        rhs.push(length);
        let overlaps: Vec<f64> = self
            .basis
            .iter()
            .map(|vector| dot(&remainder, vector))
            .collect();
        let hessenberg: Vec<Vec<f64>> = images
            .iter()
            .map(|image| {
                let mut column: Vec<f64> = directions
                    .iter()
                    .map(|direction| dot(&direction[..], &image[..steps]))
                    .collect();
                column.push(dot(&overlaps, image));
                column
            })
            .collect();
        basis.push(remainder);
        Ok(Some(Self::from_block(
            basis,
            preconditioned,
            hessenberg,
            rhs,
            steps,
        )))
    }

    /// (H̄ᵀ·H̄)⁻¹·Hₘᵀ = R⁻¹·R⁻ᵀ·Hₘᵀ, H̄ = Q·R the rotated columns: its
    /// eigenvalues are 1/θ for the harmonic Ritz values θ.
    fn harmonic_matrix(&self) -> Result<Square, FemError> {
        let steps = self.columns.len();
        let mut entries = vec![0.0; steps * steps];
        for column in 0..steps {
            // Row `column` of Hₘ, column `column` of Hₘᵀ.
            let mut values: Vec<f64> = (0..steps)
                .map(|row| self.hessenberg[row].get(column).copied().unwrap_or(0.0))
                .collect();
            for row in 0..steps {
                let mut value = values[row];
                for earlier in 0..row {
                    value -= self.columns[row][earlier] * values[earlier];
                }
                values[row] = value / self.columns[row][row];
            }
            for row in (0..steps).rev() {
                let mut value = values[row];
                for later in row + 1..steps {
                    value -= self.columns[later][row] * values[later];
                }
                values[row] = value / self.columns[row][row];
            }
            for (row, value) in values.into_iter().enumerate() {
                entries[row * steps + column] = value;
            }
        }
        Square::from_row_major(steps, entries)
    }

    /// A cycle started from a block A·Zₖ = Vₖ₊₁·H̄ₖ with a full H̄ₖ, its
    /// residual Vₖ₊₁·c: H̄ₖ rotated to upper triangular form column by
    /// column, each from the bottom up.
    fn from_block(
        basis: Vec<Vec<f64>>,
        preconditioned: Vec<Vec<f64>>,
        hessenberg: Vec<Vec<f64>>,
        rhs: Vec<f64>,
        restart: usize,
    ) -> Self {
        let kept = preconditioned.len();
        let mut rotations = Vec::with_capacity(restart + kept * kept);
        let mut rotated_rhs = rhs.clone();
        let mut columns = Vec::with_capacity(restart);
        for (index, raw) in hessenberg.iter().enumerate() {
            let mut column = raw.clone();
            for &(row, cosine, sine) in &rotations {
                rotate(&mut column, row, cosine, sine);
            }
            for row in (index..kept).rev() {
                let (cosine, sine) = rotation_zeroing(column[row], column[row + 1]);
                rotate(&mut column, row, cosine, sine);
                rotate(&mut rotated_rhs, row, cosine, sine);
                rotations.push((row, cosine, sine));
            }
            column.truncate(index + 1);
            columns.push(column);
        }
        Self {
            basis,
            preconditioned,
            hessenberg,
            rhs,
            columns,
            rotations,
            rotated_rhs,
            exhausted: false,
        }
    }
}

/// The Givens rotation (cos, sin) that zeroes `below` against `diagonal`.
fn rotation_zeroing(diagonal: f64, below: f64) -> (f64, f64) {
    let hypotenuse = diagonal.hypot(below);
    if hypotenuse == 0.0 {
        (1.0, 0.0)
    } else {
        (diagonal / hypotenuse, below / hypotenuse)
    }
}

/// Rotate entries `row` and `row` + 1 of `values` by (cos, sin).
fn rotate(values: &mut [f64], row: usize, cosine: f64, sine: f64) {
    let (upper, lower) = (values[row], values[row + 1]);
    values[row] = cosine * upper + sine * lower;
    values[row + 1] = -sine * upper + cosine * lower;
}

fn dot(lhs: &[f64], rhs: &[f64]) -> f64 {
    lhs.iter().zip(rhs).map(|(left, right)| left * right).sum()
}

fn norm(values: &[f64]) -> f64 {
    dot(values, values).sqrt()
}
