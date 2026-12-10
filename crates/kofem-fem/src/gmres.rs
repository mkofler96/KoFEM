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
//! M⁻¹·(V·y) would not be Z·y where M⁻¹ amplifies rounding, as the coarse
//! level of large-deformation contact does along a rigid motion only weak
//! springs hold, and each restart would lose what its cycle gained. It is
//! the flexible variant of the method, which tolerates a preconditioner
//! that is not the same linear map at every application.
//!
//! The run also stops, converged, once the true residual is rounding noise:
//! every component |rᵢ| within γᵢ·(|b| + |A|·|x|)ᵢ, the bound on the
//! rounding error of forming bᵢ − (A·x)ᵢ in floating point, γᵢ = nᵢu/(1 −
//! nᵢu) with nᵢ the row's entries plus one and u the unit round-off. Then x
//! solves A·x = b exactly for coefficients and loads perturbed by no more
//! than that relative to their size, the componentwise backward error of
//! Oettli and Prager, and further iterations would chase noise. It matters
//! where the tolerance is out of reach: a body held only by weak springs
//! moves far, and the rounding error of A·x grows with the motion.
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
//! (stopping on the componentwise backward error, after W. Oettli and
//! W. Prager, Numer. Math. 6 (1964) 405–409); openly at
//! <https://www.netlib.org/templates/templates.pdf>. N. J. Higham, *Accuracy
//! and Stability of Numerical Algorithms*, 2nd ed., SIAM 2002, §3.1 (the
//! bound γₙ on an inner product's rounding error; not openly available).

use crate::count::count_as_f64;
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
    /// The caller's limit on the total iterations; [`GmresRun::advance`]
    /// itself stops only where its caller says.
    pub max_iterations: usize,
}

/// Where a [`GmresRun`] stands after [`GmresRun::advance`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GmresStatus {
    /// The tolerance is met; the solution is final.
    Converged,
    /// The requested iterations ran without meeting the tolerance.
    Running,
}

/// The Arnoldi cycle in progress.
#[derive(Debug, Clone)]
struct Cycle {
    /// Orthonormal basis vectors v₁ … vⱼ₊₁.
    basis: Vec<Vec<f64>>,
    /// zᵢ = M⁻¹·vᵢ for each step taken, as the Arnoldi steps used them.
    preconditioned: Vec<Vec<f64>>,
    /// Columns of the Hessenberg matrix, each already rotated to upper
    /// triangular form: column j has j + 1 entries.
    columns: Vec<Vec<f64>>,
    /// The Givens rotations (cos, sin) applied so far.
    rotations: Vec<(f64, f64)>,
    /// β·e₁ with every rotation applied; |g[j]| is the residual norm after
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
    converged: bool,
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
            converged: rhs_norm == 0.0,
        };
        if run.converged {
            run.relative_residual = 0.0;
        } else {
            run.cycle = Cycle::from_residual(rhs.to_vec(), rhs_norm, settings.restart);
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
    /// space; the preconditioner's own error.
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
        while !self.converged && self.iterations < until {
            let step = self.cycle.columns.len();
            preconditioner.apply(&self.cycle.basis[step], &mut direction)?;
            operator.apply(&direction, &mut product);
            self.cycle.preconditioned.push(direction.clone());
            let estimate = self.cycle.extend(&mut product);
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
        Ok(if self.converged {
            GmresStatus::Converged
        } else {
            GmresStatus::Running
        })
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
        let noise = residual
            .iter()
            .zip(&bound)
            .all(|(value, bound)| value.abs() <= *bound);
        if self.relative_residual <= self.settings.relative_tolerance || noise {
            self.converged = true;
            self.cycle = Cycle::empty();
        } else {
            self.cycle = Cycle::from_residual(residual, residual_norm, self.settings.restart);
        }
        Ok(())
    }

    #[must_use]
    pub fn iterations(&self) -> usize {
        self.iterations
    }

    #[must_use]
    pub fn is_converged(&self) -> bool {
        self.converged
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

    /// The solution once converged, with the iterations it took.
    ///
    /// # Errors
    /// [`FemError::GmresNotConverged`] when the tolerance has not been met.
    pub fn into_solution(self) -> Result<(Vec<f64>, usize), FemError> {
        if !self.converged {
            return Err(FemError::GmresNotConverged {
                iterations: self.iterations,
                relative_residual: self.relative_residual,
                target: self.settings.relative_tolerance,
            });
        }
        Ok((self.solution, self.iterations))
    }
}

impl Cycle {
    fn empty() -> Self {
        Self {
            basis: Vec::new(),
            preconditioned: Vec::new(),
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
            columns: Vec::with_capacity(restart),
            rotations: Vec::with_capacity(restart),
            rotated_rhs: vec![residual_norm],
            exhausted: false,
        }
    }

    /// One Arnoldi step with A·M⁻¹·vⱼ = `product` (spent): orthogonalise it,
    /// rotate the new Hessenberg column, and return the residual norm of
    /// the best iterate in the extended basis.
    fn extend(&mut self, product: &mut [f64]) -> f64 {
        let mut column: Vec<f64> = Vec::with_capacity(self.basis.len() + 1);
        for vector in &self.basis {
            let projection = dot(product, vector);
            for (value, basis_value) in product.iter_mut().zip(vector) {
                *value -= projection * basis_value;
            }
            column.push(projection);
        }
        let length = norm(product);
        column.push(length);
        for (index, &(cosine, sine)) in self.rotations.iter().enumerate() {
            let (upper, lower) = (column[index], column[index + 1]);
            column[index] = cosine * upper + sine * lower;
            column[index + 1] = -sine * upper + cosine * lower;
        }
        let step = self.columns.len();
        let (diagonal, below) = (column[step], column[step + 1]);
        let hypotenuse = diagonal.hypot(below);
        let (cosine, sine) = if hypotenuse == 0.0 {
            (1.0, 0.0)
        } else {
            (diagonal / hypotenuse, below / hypotenuse)
        };
        column[step] = hypotenuse;
        column.truncate(step + 1);
        self.rotations.push((cosine, sine));
        let carried = self.rotated_rhs[step];
        self.rotated_rhs[step] = cosine * carried;
        self.rotated_rhs.push(-sine * carried);
        self.columns.push(column);
        if length == 0.0 {
            self.exhausted = true;
        } else {
            let next: Vec<f64> = product.iter().map(|value| value / length).collect();
            self.basis.push(next);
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
}

fn dot(lhs: &[f64], rhs: &[f64]) -> f64 {
    lhs.iter().zip(rhs).map(|(left, right)| left * right).sum()
}

fn norm(values: &[f64]) -> f64 {
    dot(values, values).sqrt()
}
