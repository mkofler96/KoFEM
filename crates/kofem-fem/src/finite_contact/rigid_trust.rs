// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A trust region on the loose bodies' rigid motions alone, for the
//! corrections of [`super::FiniteContact`] (KOF-604).
//!
//! Along a rigid motion its contact holds only weakly (a slide in a
//! shallow groove, a hook turning on its bar), Newton's step moves a loose
//! body by the force out of balance over next to no stiffness, far past
//! where the linearised contact holds. Cutting that step back as a whole
//! cuts back what it gains in every other equation with it: the load then
//! comes into balance by a few per cent an iteration. Holding the body with
//! springs on its DOFs turns the step away from the balance. So only the
//! rigid motion is bounded, and every other equation solved in full:
//!
//! ```text
//! A·δ = Φ − L·R·μ ,   |μ| least such that |c| ≤ Δ ,   c = Rᵀ·δ .
//! ```
//!
//! R are the bodies' rigid motions, orthonormal fields over the free DOFs
//! ([`RigidMotions`]), c the rigid part of the step, |c| its length as a
//! motion ([`RigidMotions::reach`]), and μ a wrench on each body that the
//! step leaves out of balance, condensed as any nodal force is (L). Where
//! Newton's step stays within Δ, μ is zero and δ is that step. Otherwise it
//! is the Levenberg–Marquardt step of the few equations the rigid motions
//! are left with, min |μ|² + λ·|c|² with λ such that |c| meets Δ, which
//! needs no sign of the stiffness along them (the trust region and λ as
//! written out at
//! <https://en.wikipedia.org/wiki/Levenberg%E2%80%93Marquardt_algorithm>).
//!
//! A may be singular to working precision along such a motion, so the step
//! is not taken from solves with A but with B = A + σ·L·R·Rᵀ, A with a
//! spring σ on the rigid motions alone, a term of low rank. With W
//! orthonormal wrenches, P = B⁻¹·L·R·W (one solve a wrench,
//! [`RigidResponse`]), C = Rᵀ·P, δ₀ = B⁻¹·Φ, c₀ = Rᵀ·δ₀,
//!
//! ```text
//! δ = δ₀ − P·y ,   c = c₀ − C·y ,   μ = W·y + σ·c ,
//! ```
//!
//! which leaves a dense problem in y ([`limited`]). σ is to condition the
//! solves: with a wrench along every motion it drops out of the step.
//!
//! Every wrench costs a solve as long as Newton's, so W holds no more than
//! the radius needs. The first is along the rigid motion that the step is
//! to be held back in, which is most of what a soft motion answers with.
//! Newton's step δ, known by then, gives δ₀ = δ − σ·P·Wᵀ·Rᵀ·δ without a
//! solve. Where no y brings the step within Δ, the next wrench is along
//! what is left of c. With all six a body, |μ| is the least there is. With
//! fewer it is the least among the steps they span, close to it where σ is
//! soft against the motions the contact holds: B then answers a wrench with
//! the soft motion, and next to nothing is left out along the held ones.
//!
//! A correction solves again each time a node meets the other surface, for
//! a system that differs in those nodes alone. Where the last such solve
//! was bounded, the next takes σ = |μ|/|c| of that step
//! ([`LimitedStep::spring`]) and δ₀, which leaves μ = σ·c₀, as the step: the
//! Levenberg–Marquardt step with λ carried over. It is one solve, and taken
//! where c₀ meets Δ as closely as a bounded step has to.

use super::{contact_error, inner, small_inverse, FrozenContact};
use crate::constraints::Dirichlet;
use crate::error::FemError;
use crate::gmres::{LinearOperator, Preconditioning};
use crate::loose_body::LooseBody;
use crate::sparse::CsrMatrix;

/// How far past the radius a step's rigid reach may lie and be taken, and
/// how far short of it a bounded one may stop, as fractions of the radius:
/// the radius bounds how far Newton's model is trusted, which is not known
/// to a digit. MINPACK's `lmpar` takes a Levenberg–Marquardt step whose
/// length is within this fraction of the trust radius, |‖p‖ − Δ| ≤ 0.1 Δ
/// (`p1`; <https://www.netlib.org/minpack/lmpar.f>).
const TRUST_SLACK: f64 = 0.1;

/// The factor the multiplier λ of [`limited`] is searched by until two of
/// its values bracket the radius.
const MULTIPLIER_STEP: f64 = 16.0;

/// The loose bodies' rigid motions at an iterate, zero on the supports.
pub(super) struct RigidMotions {
    /// Orthonormal displacement fields, those of one body after the other's.
    fields: Vec<Vec<f64>>,
    /// Each field's body and twist: its velocity, and its angular velocity
    /// times the body's furthest arm ([`LooseBody::orthonormal_motions`]).
    twists: Vec<(usize, [f64; 6])>,
}

impl RigidMotions {
    /// # Errors
    /// As [`LooseBody::orthonormal_motions`].
    pub(super) fn of(
        bodies: &[LooseBody],
        points: &[[f64; 3]],
        supports: &Dirichlet,
    ) -> Result<Self, FemError> {
        let mut motions = Self {
            fields: Vec::new(),
            twists: Vec::new(),
        };
        for (index, body) in bodies.iter().enumerate() {
            for (field, twist) in body.orthonormal_motions(points, supports)? {
                motions.fields.push(field);
                motions.twists.push((index, twist));
            }
        }
        Ok(motions)
    }

    pub(super) fn fields(&self) -> &[Vec<f64>] {
        &self.fields
    }

    /// Rᵀ·x.
    pub(super) fn part_of(&self, values: &[f64]) -> Vec<f64> {
        self.fields
            .iter()
            .map(|field| inner(field, values))
            .collect()
    }

    /// Σⱼ wⱼ·Rⱼ.
    fn combined(&self, weights: &[f64]) -> Vec<f64> {
        combination(&self.fields, weights)
    }

    /// G with |c|² = cᵀ·G·c, the square of [`RigidMotions::reach_of`].
    fn metric(&self) -> Vec<Vec<f64>> {
        self.twists
            .iter()
            .map(|(body, twist)| {
                self.twists
                    .iter()
                    .map(|(other, along)| {
                        if body == other {
                            inner(twist, along)
                        } else {
                            0.0
                        }
                    })
                    .collect()
            })
            .collect()
    }

    /// How far the rigid part `part` of a step moves the bodies: for each,
    /// its centroid's path and its turn times its furthest arm, root sum
    /// square over both and over the bodies.
    fn reach_of(&self, part: &[f64]) -> f64 {
        length(&self.metric(), part)
    }

    /// [`RigidMotions::reach_of`] the rigid part of the step `values`.
    pub(super) fn reach(&self, values: &[f64]) -> f64 {
        self.reach_of(&self.part_of(values))
    }

    /// Whether the step `values` goes as far as `radius` lets it, short of
    /// it by no more than a bounded step may stop.
    pub(super) fn fills(&self, values: &[f64], radius: f64) -> bool {
        self.reach(values) >= (1.0 - TRUST_SLACK) * radius
    }

    /// Whether the step `values` stays within `radius`.
    pub(super) fn within(&self, values: &[f64], radius: f64) -> bool {
        self.reach(values) <= (1.0 + TRUST_SLACK) * radius
    }
}

/// How the system a correction is solved with answers wrenches on its loose
/// bodies, taken with their rigid motions sprung (see the module notes).
pub(super) struct RigidResponse {
    /// σ.
    shift: f64,
    /// L·Rⱼ.
    forces: Vec<Vec<f64>>,
    /// The wrenches solved for, W: orthonormal combinations of the motions.
    wrenches: Vec<Vec<f64>>,
    /// P, one B⁻¹·L·R·wⱼ for each of them.
    moved: Vec<Vec<f64>>,
}

/// What a step is bounded with.
pub(super) enum Bound {
    Step(LimitedStep),
    /// The wrenches so far do not bound it: the next to solve for.
    Wrench(Vec<f64>),
}

/// A step within its radius.
pub(super) struct LimitedStep {
    pub(super) step: Vec<f64>,
    pub(super) reach: f64,
    /// What it leaves out of balance; `None` for Newton's step.
    pub(super) left: Option<LeftForce>,
}

impl LimitedStep {
    /// The spring on the rigid motions that would leave as much force out
    /// of balance over the same rigid step, |R·μ|/|c|; `None` for Newton's
    /// step.
    pub(super) fn spring(&self, motions: &RigidMotions) -> Option<f64> {
        let left = &self.left.as_ref()?.force;
        let part = motions.part_of(&self.step);
        let spring = (inner(left, left) / inner(&part, &part)).sqrt();
        (spring.is_finite() && spring > 0.0).then_some(spring)
    }
}

/// The force a limited step leaves out of balance on the loose bodies.
pub(super) struct LeftForce {
    /// R·μ, by DOF.
    pub(super) force: Vec<f64>,
    /// L·R·μ, its part of the condensed equations Φ.
    pub(super) condensed: Vec<f64>,
}

impl RigidResponse {
    pub(super) fn new(shift: f64, forces: Vec<Vec<f64>>) -> Self {
        Self {
            shift,
            forces,
            wrenches: Vec::new(),
            moved: Vec::new(),
        }
    }

    /// L·R·w, the right-hand side of the solve for the wrench w.
    pub(super) fn force_of(&self, wrench: &[f64]) -> Vec<f64> {
        combination(&self.forces, wrench)
    }

    pub(super) fn record(&mut self, wrench: Vec<f64>, moved: Vec<f64>) {
        self.wrenches.push(wrench);
        self.moved.push(moved);
    }

    /// δ₀ = B⁻¹·Φ from Newton's step δ = A⁻¹·Φ: δ − σ·P·Wᵀ·c, exact
    /// where c = Rᵀ·δ lies in the span of W.
    pub(super) fn sprung_from(&self, motions: &RigidMotions, mut newton: Vec<f64>) -> Vec<f64> {
        let part = motions.part_of(&newton);
        for (wrench, moved) in self.wrenches.iter().zip(&self.moved) {
            let spring = self.shift * inner(wrench, &part);
            for (value, along) in newton.iter_mut().zip(moved) {
                *value -= spring * along;
            }
        }
        newton
    }

    /// B on `matrix` = A and the `motions` R.
    pub(super) fn operator<'a>(
        &'a self,
        matrix: &'a CsrMatrix,
        motions: &'a RigidMotions,
    ) -> ShiftedOperator<'a> {
        ShiftedOperator {
            matrix,
            sprung: Some((self, motions)),
        }
    }

    /// δ₀ = B⁻¹·Φ (`sprung`) as the step: it leaves μ = σ·c₀.
    pub(super) fn sprung_step(&self, motions: &RigidMotions, sprung: Vec<f64>) -> LimitedStep {
        let wrench: Vec<f64> = motions
            .part_of(&sprung)
            .iter()
            .map(|part| self.shift * part)
            .collect();
        LimitedStep {
            reach: motions.reach(&sprung),
            step: sprung,
            left: Some(self.left(motions, &wrench)),
        }
    }

    fn left(&self, motions: &RigidMotions, wrench: &[f64]) -> LeftForce {
        LeftForce {
            force: motions.combined(wrench),
            condensed: combination(&self.forces, wrench),
        }
    }

    /// The step from δ₀ = B⁻¹·Φ (`sprung`) that moves the bodies rigidly by
    /// no more than `radius`, or the next wrench that needs solving for.
    /// With no wrench known, δ₀ itself is the step where it stays within
    /// the radius.
    ///
    /// # Errors
    /// [`FemError::Contact`] where no wrench bounds the step: the motions'
    /// responses are dependent.
    pub(super) fn limit(
        &self,
        motions: &RigidMotions,
        sprung: &[f64],
        radius: f64,
    ) -> Result<Bound, FemError> {
        let compliance: Vec<Vec<f64>> = motions
            .fields
            .iter()
            .map(|field| self.moved.iter().map(|moved| inner(field, moved)).collect())
            .collect();
        let start = motions.part_of(sprung);
        if self.wrenches.is_empty() {
            if motions.within(sprung, radius) {
                return Ok(Bound::Step(self.sprung_step(motions, sprung.to_vec())));
            }
            if let Some(wrench) = next_wrench(&[], &start) {
                return Ok(Bound::Wrench(wrench));
            }
        }
        let limited = limited(
            (&self.wrenches, &compliance, self.shift),
            &motions.metric(),
            &start,
            radius,
        );
        let Limited { multiplier, wrench } = match limited {
            Ok(limited) => limited,
            Err(left) => {
                return next_wrench(&self.wrenches, &left)
                    .map(Bound::Wrench)
                    .ok_or_else(|| {
                        contact_error(String::from(
                            "a correction could not be kept within reach of the contact faces: \
                             no force on the bodies that only contact holds bounds how far it \
                             moves them rigidly",
                        ))
                    });
            }
        };
        let mut step = sprung.to_vec();
        for (value, change) in step.iter_mut().zip(combination(&self.moved, &multiplier)) {
            *value -= change;
        }
        Ok(Bound::Step(LimitedStep {
            reach: motions.reach(&step),
            step,
            left: wrench.map(|wrench| self.left(motions, &wrench)),
        }))
    }
}

/// The unit wrench along `part` less its parts along `wrenches`, which are
/// orthonormal, or where that leaves nothing, along the motion they cover
/// least; `None` once they span every motion.
pub(super) fn next_wrench(wrenches: &[Vec<f64>], part: &[f64]) -> Option<Vec<f64>> {
    let size = part.len();
    if wrenches.len() == size {
        return None;
    }
    let outside = |vector: &[f64]| -> (Vec<f64>, f64) {
        let mut rest = vector.to_vec();
        // Twice, as one pass leaves the rounding of what it takes out.
        for _ in 0..2 {
            for wrench in wrenches {
                let along = inner(wrench, &rest);
                for (value, entry) in rest.iter_mut().zip(wrench) {
                    *value -= along * entry;
                }
            }
        }
        let length = inner(&rest, &rest).sqrt();
        (rest, length)
    };
    let (rest, length) = outside(part);
    let (rest, length) = if length > f64::EPSILON.sqrt() * inner(part, part).sqrt() {
        (rest, length)
    } else {
        (0..size)
            .map(|axis| {
                let unit: Vec<f64> = (0..size)
                    .map(|entry| f64::from(u8::from(entry == axis)))
                    .collect();
                outside(&unit)
            })
            .max_by(|(_, lhs), (_, rhs)| lhs.total_cmp(rhs))?
    };
    Some(rest.iter().map(|value| value / length).collect())
}

/// y of ν = W·y, and μ where it is not zero (see the module notes).
#[derive(Debug)]
struct Limited {
    multiplier: Vec<f64>,
    wrench: Option<Vec<f64>>,
}

/// The y of the module notes for W, C and σ (`wrenches`, `compliance`,
/// `shift`), c₀ (`start`) and Δ (`radius`), lengths measured by `metric`.
///
/// Newton's step is y with μ = 0, known once W spans every motion,
/// (W − σ·C)·y = −σ·c₀, and taken where it stays within the radius.
/// Otherwise y minimises |μ|² + λ·|c|²,
///
/// ```text
/// (MᵀM + λ·CᵀGC)·y = λ·CᵀG·c₀ − σ·Mᵀ·c₀ ,   M = W − σ·C ,
/// ```
///
/// in which |c| falls as λ rises: λ is bracketed by powers of
/// [`MULTIPLIER_STEP`] and bisected, on its logarithm, until |c| lies
/// within [`TRUST_SLACK`] below the radius, or, where |c| is within the
/// radius whatever λ is, taken as it vanishes.
///
/// # Errors
/// The least c found where no λ bounds it.
fn limited(
    (wrenches, compliance, shift): (&[Vec<f64>], &[Vec<f64>], f64),
    metric: &[Vec<f64>],
    start: &[f64],
    radius: f64,
) -> Result<Limited, Vec<f64>> {
    let size = wrenches.len();
    let unsprung = unsprung(wrenches, compliance, shift);
    let part = |multiplier: &[f64]| -> Vec<f64> {
        start
            .iter()
            .zip(product(compliance, multiplier))
            .map(|(from, back)| from - back)
            .collect()
    };
    let sprung_force: Vec<f64> = start.iter().map(|value| shift * value).collect();
    let spanned = size == start.len();
    if let Some(inverse) = spanned.then(|| small_inverse(&unsprung)).flatten() {
        let multiplier: Vec<f64> = product(&inverse, &sprung_force)
            .iter()
            .map(|value| -value)
            .collect();
        if length(metric, &part(&multiplier)) <= (1.0 + TRUST_SLACK) * radius {
            return Ok(Limited {
                multiplier,
                wrench: None,
            });
        }
    }

    let turned = transposed(compliance);
    let weighted = transposed(&product_of(metric, compliance));
    let unsprung_turned = transposed(&unsprung);
    let least_squares = product_of(&unsprung_turned, &unsprung);
    let bound = product_of(&turned, &transposed(&weighted));
    let pull = product(&weighted, start);
    let push = product(&unsprung_turned, &sprung_force);
    let at = |lambda: f64| -> Option<(Vec<f64>, f64)> {
        let system: Vec<Vec<f64>> = (0..size)
            .map(|row| {
                (0..size)
                    .map(|col| least_squares[row][col] + lambda * bound[row][col])
                    .collect()
            })
            .collect();
        let rhs: Vec<f64> = pull
            .iter()
            .zip(&push)
            .map(|(pull, push)| lambda * pull - push)
            .collect();
        let multiplier = product(&small_inverse(&system)?, &rhs);
        let reach = length(metric, &part(&multiplier));
        reach.is_finite().then_some((multiplier, reach))
    };
    // λ weighs a length² against a force²; σ² is the latter per the former.
    let mut lambda = shift * shift;
    let (mut low, mut high) = (0.0, f64::INFINITY);
    let mut within = None;
    let mut nearest: (Vec<f64>, f64) = (start.to_vec(), f64::INFINITY);
    let multiplier = loop {
        if !(lambda > 0.0 && lambda.is_finite()) {
            break within.ok_or(nearest.0)?;
        }
        match at(lambda) {
            Some((multiplier, reach)) if reach <= radius => {
                if reach >= (1.0 - TRUST_SLACK) * radius || high / low <= 1.0 + f64::EPSILON.sqrt()
                {
                    break multiplier;
                }
                high = lambda;
                within = Some(multiplier);
            }
            tried => {
                if let Some((multiplier, reach)) = tried {
                    if reach < nearest.1 {
                        nearest = (part(&multiplier), reach);
                    }
                }
                low = lambda;
            }
        }
        lambda = if low == 0.0 {
            high / MULTIPLIER_STEP
        } else if high.is_infinite() {
            low * MULTIPLIER_STEP
        } else {
            (low * high).sqrt()
        };
    };
    let carried = product(&transposed(wrenches), &multiplier);
    let wrench = carried
        .iter()
        .zip(part(&multiplier))
        .map(|(value, moved)| value + shift * moved)
        .collect();
    Ok(Limited {
        multiplier,
        wrench: Some(wrench),
    })
}

/// M = W − σ·C, W's wrenches the entries of `wrenches`.
fn unsprung(wrenches: &[Vec<f64>], compliance: &[Vec<f64>], shift: f64) -> Vec<Vec<f64>> {
    compliance
        .iter()
        .enumerate()
        .map(|(row, values)| {
            values
                .iter()
                .zip(wrenches)
                .map(|(value, wrench)| wrench[row] - shift * value)
                .collect()
        })
        .collect()
}

/// √(vᵀ·`metric`·v).
fn length(metric: &[Vec<f64>], values: &[f64]) -> f64 {
    inner(values, &product(metric, values)).max(0.0).sqrt()
}

fn product(matrix: &[Vec<f64>], values: &[f64]) -> Vec<f64> {
    matrix.iter().map(|row| inner(row, values)).collect()
}

fn transposed(matrix: &[Vec<f64>]) -> Vec<Vec<f64>> {
    (0..matrix.first().map_or(0, Vec::len))
        .map(|col| matrix.iter().map(|row| row[col]).collect())
        .collect()
}

fn product_of(left: &[Vec<f64>], right: &[Vec<f64>]) -> Vec<Vec<f64>> {
    let columns = transposed(right);
    left.iter().map(|row| product(&columns, row)).collect()
}

/// Σⱼ `weights`ⱼ · `vectors`ⱼ.
fn combination(vectors: &[Vec<f64>], weights: &[f64]) -> Vec<f64> {
    let mut sum = vec![0.0; vectors.first().map_or(0, Vec::len)];
    for (vector, weight) in vectors.iter().zip(weights) {
        for (value, along) in sum.iter_mut().zip(vector) {
            *value += weight * along;
        }
    }
    sum
}

/// The condensed operator A, or B with the loose bodies' rigid motions
/// sprung (see the module notes), shared with the preconditioner's coarse
/// level.
#[derive(Clone, Copy)]
pub(super) struct ShiftedOperator<'a> {
    matrix: &'a CsrMatrix,
    sprung: Option<(&'a RigidResponse, &'a RigidMotions)>,
}

impl<'a> ShiftedOperator<'a> {
    /// A itself.
    pub(super) fn plain(matrix: &'a CsrMatrix) -> Self {
        Self {
            matrix,
            sprung: None,
        }
    }

    fn multiply(&self, input: &[f64], output: &mut [f64]) {
        self.matrix.mul_vec(input, output);
        if let Some((response, motions)) = self.sprung {
            for (field, force) in motions.fields.iter().zip(&response.forces) {
                let spring = response.shift * inner(field, input);
                for (value, along) in output.iter_mut().zip(force) {
                    *value += spring * along;
                }
            }
        }
    }
}

impl LinearOperator for ShiftedOperator<'_> {
    fn rows(&self) -> usize {
        self.matrix.rows()
    }

    fn apply(&mut self, input: &[f64], output: &mut [f64]) {
        self.multiply(input, output);
    }

    /// That of A: the rounding in the low-rank term, one inner product a
    /// motion, is below it wherever σ is below the operator's diagonal, and
    /// a bound too low only lets a solve run on.
    fn rounding_bound(&self, solution: &[f64], rhs: &[f64], output: &mut [f64]) {
        self.matrix.rounding_bound(solution, rhs, output);
    }
}

/// The coarse level of the GMRES preconditioner: the operator on the loose
/// bodies' rigid motions Z (at the deformed positions, zero on the
/// supports), E = Zᵀ A Z, inverted. Empty without loose bodies.
pub(super) struct RigidCoarse {
    inverse: Vec<Vec<f64>>,
}

impl RigidCoarse {
    /// `None` where the operator is singular on the rigid motions.
    pub(super) fn new(motions: &RigidMotions, operator: ShiftedOperator<'_>) -> Option<Self> {
        let applied: Vec<Vec<f64>> = motions
            .fields
            .iter()
            .map(|field| {
                let mut product = vec![0.0; operator.matrix.rows()];
                operator.multiply(field, &mut product);
                product
            })
            .collect();
        let coarse: Vec<Vec<f64>> = motions
            .fields
            .iter()
            .map(|field| {
                applied
                    .iter()
                    .map(|product| inner(field, product))
                    .collect()
            })
            .collect();
        small_inverse(&coarse).map(|inverse| Self { inverse })
    }
}

/// The frozen system with a coarse correction on the loose bodies' rigid
/// motions: z = M⁻¹v + Z E⁻¹ Zᵀ (v − A M⁻¹v), M the frozen system, A the
/// operator — the two-level preconditioner A-DEF2 of Tang, Nabben, Vuik &
/// Erlangga, "Comparison of two-level preconditioners derived from
/// deflation, domain decomposition and multigrid methods", J. Sci. Comput.
/// 39 (2009) 340–370 (author copy at
/// <https://homepage.tudelft.nl/d2b4e/papers/Tan09NVE.pdf>), with A not
/// symmetric and Zᵀ on both sides of E.
///
/// A body the contact holds along only some of its rigid motions has next
/// to no stiffness along the others (the weak springs'), while the
/// operator couples them to the held ones without symmetry, through the
/// pressures and normals the frozen system leaves out. GMRES with M alone
/// must then resolve that coupling against the weak springs, and stalls;
/// the coarse level solves the operator on the rigid motions exactly, after
/// which the residual GMRES sees along them is zero.
pub(super) struct TwoLevel<'a> {
    pub(super) frozen: &'a mut FrozenContact,
    pub(super) coarse: &'a RigidCoarse,
    pub(super) motions: &'a RigidMotions,
    pub(super) operator: ShiftedOperator<'a>,
}

impl Preconditioning for TwoLevel<'_> {
    fn apply(&mut self, input: &[f64], output: &mut [f64]) -> Result<(), FemError> {
        self.frozen.apply(input, output)?;
        if self.motions.fields.is_empty() {
            return Ok(());
        }
        let mut product = vec![0.0; input.len()];
        self.operator.multiply(output, &mut product);
        let rest: Vec<f64> = input
            .iter()
            .zip(&product)
            .map(|(value, applied)| value - applied)
            .collect();
        let projected = self.motions.part_of(&rest);
        for (row, field) in self.coarse.inverse.iter().zip(&self.motions.fields) {
            let coefficient = inner(row, &projected);
            for (value, along) in output.iter_mut().zip(field) {
                *value += coefficient * along;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::super::norm;
    use super::*;

    /// One soft motion k = 1e-6 and one stiff K = 1, unsymmetrically
    /// coupled: B⁻¹ and its parts written out, L = R = I.
    fn response(shift: f64) -> (Vec<Vec<f64>>, Vec<f64>) {
        let operator = [[1e-6 + shift, 0.3], [0.0, 1.0 + shift]];
        let inverse =
            small_inverse(&operator.map(|row| row.to_vec())).expect("regular when sprung");
        let start = product(&inverse, &[1.0, 2.0]);
        (inverse, start)
    }

    fn moved(compliance: &[Vec<f64>], start: &[f64], limited: &Limited) -> Vec<f64> {
        start
            .iter()
            .zip(product(compliance, &limited.multiplier))
            .map(|(from, back)| from - back)
            .collect()
    }

    const PLAIN: [[f64; 2]; 2] = [[1.0, 0.0], [0.0, 1.0]];

    /// [`limited`] with a wrench along each motion.
    fn limited_by_all(compliance: &[Vec<f64>], shift: f64, start: &[f64], radius: f64) -> Limited {
        let plain = PLAIN.map(|row| row.to_vec());
        limited((&plain, compliance, shift), &plain, start, radius).expect("bounded")
    }

    #[test]
    fn newtons_step_is_taken_within_the_radius_whatever_the_spring() {
        for shift in [1e-6, 1e-2, 10.0] {
            let (compliance, start) = response(shift);
            let step = limited_by_all(&compliance, shift, &start, 1e6);
            assert!(step.wrench.is_none());
            let part = moved(&compliance, &start, &step);
            assert!((part[1] - 2.0).abs() < 1e-6, "{part:?}");
            assert!((part[0] / 0.4e6 - 1.0).abs() < 1e-6, "{part:?}");
        }
    }

    #[test]
    fn a_step_past_the_radius_stops_at_it_and_leaves_what_it_does_not_carry() {
        for shift in [1e-6, 1e-2, 10.0] {
            let (compliance, start) = response(shift);
            let step = limited_by_all(&compliance, shift, &start, 5.0);
            let part = moved(&compliance, &start, &step);
            let reach = norm(&part);
            assert!((4.5..=5.0).contains(&reach), "shift {shift}: {reach}");
            // A·c = f − μ.
            let wrench = step.wrench.expect("limited");
            assert!((1e-6 * part[0] + 0.3 * part[1] + wrench[0] - 1.0).abs() < 1e-6);
            assert!((part[1] + wrench[1] - 2.0).abs() < 1e-6);
            // The stiff motion is still carried almost in full.
            assert!((part[1] - 2.0).abs() < 0.3, "shift {shift}: {part:?}");
        }
    }

    /// A motion no wrench moves (its response is zero) cannot be held back,
    /// and the error says that, not that a linear solve failed.
    #[test]
    fn a_step_no_wrench_bounds_is_refused_as_that() {
        let motions = RigidMotions {
            fields: vec![vec![1.0, 0.0]],
            twists: vec![(0, [1.0, 0.0, 0.0, 0.0, 0.0, 0.0])],
        };
        let mut response = RigidResponse::new(0.5, vec![vec![1.0, 0.0]]);
        response.record(vec![1.0], vec![0.0, 0.0]);
        let refused = response.limit(&motions, &[5.0, 0.0], 1.0).err();
        assert!(
            matches!(&refused, Some(FemError::Contact { reason }) if reason.contains("rigid")),
            "{refused:?}"
        );
    }

    #[test]
    fn a_motion_without_stiffness_is_bounded() {
        let shift = 0.5;
        // A = diag(0, 1).
        let compliance = vec![vec![1.0 / shift, 0.0], vec![0.0, 1.0 / (1.0 + shift)]];
        let start = product(&compliance, &[1.0, 1.0]);
        let step = limited_by_all(&compliance, shift, &start, 2.0);
        let part = moved(&compliance, &start, &step);
        assert!(norm(&part) <= 2.0);
        assert!((step.wrench.expect("limited")[0] - 1.0).abs() < 1e-9);
    }

    /// One wrench, along the rigid part of Newton's step, bounds a step that
    /// is long along the soft motion, and leaves little more out of balance
    /// than it has to, the spring soft against the stiff motion.
    #[test]
    fn one_wrench_bounds_a_step_along_the_soft_motion() {
        let metric = PLAIN.map(|row| row.to_vec());
        for shift in [1e-4, 1e-2] {
            let (inverse, start) = response(shift);
            let all = limited_by_all(&inverse, shift, &start, 5.0);
            let wrench = next_wrench(&[], &[0.4e6, 2.0]).expect("the first");
            let moved_by: Vec<Vec<f64>> = product(&inverse, &wrench)
                .iter()
                .map(|value| vec![*value])
                .collect();
            let one = limited((&[wrench], &moved_by, shift), &metric, &start, 5.0)
                .expect("bounded by one wrench");
            assert!(norm(&moved(&moved_by, &start, &one)) <= 5.0);
            let [least, left] = [all, one].map(|step| norm(&step.wrench.expect("limited")));
            assert!(left <= 1.5 * least, "shift {shift}: {left} against {least}");
        }
    }

    /// A wrench the step does not answer to leaves it unbounded; the next
    /// is along what is left, orthogonal to it.
    #[test]
    fn the_next_wrench_is_along_what_the_last_could_not_hold_back() {
        let left = limited(
            (&[vec![0.0, 1.0]], &[vec![0.0], vec![1.0]], 0.5),
            &PLAIN.map(|row| row.to_vec()),
            &[5.0, 1.0],
            1.0,
        )
        .expect_err("not bounded along x");
        assert!((left[0] - 5.0).abs() < 1e-12, "{left:?}");
        let next = next_wrench(&[vec![0.0, 1.0]], &left).expect("one is left");
        assert!((next[0].abs() - 1.0).abs() < 1e-12 && next[1].abs() < 1e-12);
        assert!(next_wrench(&PLAIN.map(|row| row.to_vec()), &left).is_none());
    }

    /// δ₀ = B⁻¹·Φ follows from Newton's step and the one response along it.
    #[test]
    fn newtons_step_gives_the_sprung_one() {
        let shift = 0.5;
        let motions = RigidMotions {
            fields: PLAIN.map(|row| row.to_vec()).to_vec(),
            twists: vec![
                (0, [1.0, 0.0, 0.0, 0.0, 0.0, 0.0]),
                (0, [0.0, 1.0, 0.0, 0.0, 0.0, 0.0]),
            ],
        };
        let (inverse, sprung) = response(shift);
        let (plain, newton) = response(0.0);
        assert_eq!(plain.len(), 2);
        let wrench = next_wrench(&[], &newton).expect("the first");
        let mut known = RigidResponse::new(shift, PLAIN.map(|row| row.to_vec()).to_vec());
        let moved = product(&inverse, &wrench);
        known.record(wrench, moved);
        let found = known.sprung_from(&motions, newton);
        for (found, expected) in found.iter().zip(&sprung) {
            assert!((found - expected).abs() < 1e-8, "{found} for {expected}");
        }
    }
}
