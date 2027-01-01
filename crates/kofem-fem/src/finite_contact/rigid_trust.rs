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
//! spring σ on the rigid motions alone, a term of low rank. With
//! P = B⁻¹·L·R (one solve a motion, [`RigidResponse`]), C = Rᵀ·P,
//! δ₀ = B⁻¹·Φ, c₀ = Rᵀ·δ₀ and ν = μ − σ·c,
//!
//! ```text
//! δ = δ₀ − P·ν ,   c = c₀ − C·ν ,   μ = (I − σ·C)·ν + σ·c₀ ,
//! ```
//!
//! whatever σ is: it conditions the solves and drops out of the step. What
//! is left is a dense problem in ν, six unknowns a body ([`limited`]).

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
    fn part_of(&self, values: &[f64]) -> Vec<f64> {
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

    /// Whether the step `values` stays within `radius`.
    pub(super) fn within(&self, values: &[f64], radius: f64) -> bool {
        self.reach(values) <= (1.0 + TRUST_SLACK) * radius
    }
}

/// How the system a correction is solved with answers a wrench on its loose
/// bodies, taken with their rigid motions sprung (see the module notes).
pub(super) struct RigidResponse {
    /// σ.
    shift: f64,
    /// L·Rⱼ.
    forces: Vec<Vec<f64>>,
    /// P, one B⁻¹·L·Rⱼ for each solve done.
    moved: Vec<Vec<f64>>,
}

/// A step within its radius.
pub(super) struct LimitedStep {
    pub(super) step: Vec<f64>,
    pub(super) reach: f64,
    /// What it leaves out of balance; `None` for Newton's step.
    pub(super) left: Option<LeftForce>,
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
            moved: Vec::new(),
        }
    }

    /// The right-hand side of the next solve with B, `None` once every
    /// motion's response is known.
    pub(super) fn next_force(&self) -> Option<&[f64]> {
        self.forces.get(self.moved.len()).map(Vec::as_slice)
    }

    pub(super) fn record(&mut self, moved: Vec<f64>) {
        self.moved.push(moved);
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

    /// The step from δ₀ = B⁻¹·Φ (`sprung`) that moves the bodies rigidly by
    /// no more than `radius`.
    ///
    /// # Errors
    /// [`FemError::Contact`] where no wrench bounds the step: the motions'
    /// responses are dependent.
    pub(super) fn limit(
        &self,
        motions: &RigidMotions,
        mut sprung: Vec<f64>,
        radius: f64,
    ) -> Result<LimitedStep, FemError> {
        let compliance: Vec<Vec<f64>> = motions
            .fields
            .iter()
            .map(|field| self.moved.iter().map(|moved| inner(field, moved)).collect())
            .collect();
        let start = motions.part_of(&sprung);
        let metric = motions.metric();
        let Limited { multiplier, wrench } =
            limited((&compliance, self.shift), &metric, &start, radius).ok_or_else(|| {
                contact_error(String::from(
                    "a correction could not be kept within reach of the contact faces: no \
                         force on the bodies that only contact holds bounds how far it moves \
                         them rigidly",
                ))
            })?;
        for (value, change) in sprung.iter_mut().zip(combination(&self.moved, &multiplier)) {
            *value -= change;
        }
        Ok(LimitedStep {
            reach: motions.reach(&sprung),
            step: sprung,
            left: wrench.map(|wrench| LeftForce {
                force: motions.combined(&wrench),
                condensed: combination(&self.forces, &wrench),
            }),
        })
    }
}

/// ν, and μ where it is not zero (see the module notes).
struct Limited {
    multiplier: Vec<f64>,
    wrench: Option<Vec<f64>>,
}

/// The ν of the module notes for C and σ (`compliance`, `shift`), c₀
/// (`start`) and Δ (`radius`), lengths measured by `metric`.
///
/// Newton's step is ν with μ = 0, (I − σ·C)·ν = −σ·c₀, taken where it
/// stays within the radius. Otherwise ν minimises |μ|² + λ·|c|²,
///
/// ```text
/// (MᵀM + λ·CᵀGC)·ν = λ·CᵀG·c₀ − σ·Mᵀ·c₀ ,   M = I − σ·C ,
/// ```
///
/// in which |c| falls as λ rises: λ is bracketed by powers of
/// [`MULTIPLIER_STEP`] and bisected, on its logarithm, until |c| lies
/// within [`TRUST_SLACK`] below the radius. `None` where no λ bounds |c|.
fn limited(
    (compliance, shift): (&[Vec<f64>], f64),
    metric: &[Vec<f64>],
    start: &[f64],
    radius: f64,
) -> Option<Limited> {
    let size = start.len();
    let unsprung: Vec<Vec<f64>> = compliance
        .iter()
        .enumerate()
        .map(|(row, values)| {
            values
                .iter()
                .enumerate()
                .map(|(col, value)| f64::from(u8::from(row == col)) - shift * value)
                .collect()
        })
        .collect();
    let part = |multiplier: &[f64]| -> Vec<f64> {
        start
            .iter()
            .zip(product(compliance, multiplier))
            .map(|(from, back)| from - back)
            .collect()
    };
    let sprung_force: Vec<f64> = start.iter().map(|value| shift * value).collect();
    if let Some(inverse) = small_inverse(&unsprung) {
        let multiplier: Vec<f64> = product(&inverse, &sprung_force)
            .iter()
            .map(|value| -value)
            .collect();
        if length(metric, &part(&multiplier)) <= (1.0 + TRUST_SLACK) * radius {
            return Some(Limited {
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
    let multiplier = loop {
        if !(lambda > 0.0 && lambda.is_finite()) {
            return None;
        }
        match at(lambda) {
            Some((multiplier, reach)) if reach <= radius => {
                if reach >= (1.0 - TRUST_SLACK) * radius || high / low <= 1.0 + f64::EPSILON.sqrt()
                {
                    break multiplier;
                }
                high = lambda;
            }
            _ => low = lambda,
        }
        lambda = if low == 0.0 {
            high / MULTIPLIER_STEP
        } else if high.is_infinite() {
            low * MULTIPLIER_STEP
        } else {
            (low * high).sqrt()
        };
    };
    let wrench = multiplier
        .iter()
        .zip(part(&multiplier))
        .map(|(value, moved)| value + shift * moved)
        .collect();
    Some(Limited {
        multiplier,
        wrench: Some(wrench),
    })
}

/// √(vᵀ·`metric`·v).
fn length(metric: &[Vec<f64>], values: &[f64]) -> f64 {
    inner(values, &product(metric, values)).max(0.0).sqrt()
}

fn product(matrix: &[Vec<f64>], values: &[f64]) -> Vec<f64> {
    matrix.iter().map(|row| inner(row, values)).collect()
}

fn transposed(matrix: &[Vec<f64>]) -> Vec<Vec<f64>> {
    (0..matrix.len())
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

    #[test]
    fn newtons_step_is_taken_within_the_radius_whatever_the_spring() {
        let metric = PLAIN.map(|row| row.to_vec());
        for shift in [1e-6, 1e-2, 10.0] {
            let (compliance, start) = response(shift);
            let step = limited((&compliance, shift), &metric, &start, 1e6).expect("bounded");
            assert!(step.wrench.is_none());
            let part = moved(&compliance, &start, &step);
            assert!((part[1] - 2.0).abs() < 1e-6, "{part:?}");
            assert!((part[0] / 0.4e6 - 1.0).abs() < 1e-6, "{part:?}");
        }
    }

    #[test]
    fn a_step_past_the_radius_stops_at_it_and_leaves_what_it_does_not_carry() {
        let metric = PLAIN.map(|row| row.to_vec());
        for shift in [1e-6, 1e-2, 10.0] {
            let (compliance, start) = response(shift);
            let step = limited((&compliance, shift), &metric, &start, 5.0).expect("bounded");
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
        response.record(vec![0.0, 0.0]);
        let refused = response.limit(&motions, vec![5.0, 0.0], 1.0).err();
        assert!(
            matches!(&refused, Some(FemError::Contact { reason }) if reason.contains("rigid")),
            "{refused:?}"
        );
    }

    #[test]
    fn a_motion_without_stiffness_is_bounded() {
        let metric = PLAIN.map(|row| row.to_vec());
        let shift = 0.5;
        // A = diag(0, 1).
        let compliance = vec![vec![1.0 / shift, 0.0], vec![0.0, 1.0 / (1.0 + shift)]];
        let start = product(&compliance, &[1.0, 1.0]);
        let step = limited((&compliance, shift), &metric, &start, 2.0).expect("bounded");
        let part = moved(&compliance, &start, &step);
        assert!(norm(&part) <= 2.0);
        assert!((step.wrench.expect("limited")[0] - 1.0).abs() < 1e-9);
    }
}
