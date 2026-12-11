// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Bodies the supports and ties leave free to move rigidly, which only
//! contact may hold: the weak springs that keep their system positive
//! definite, and the checks that refuse one its load drives in a motion
//! nothing holds. Both contact solves use them, small deformation
//! ([`crate::contact`], whose module notes give the method) and large
//! ([`crate::finite_contact`], whose notes give what changes there: the
//! springs' share of the tangent's deficit along rigid motions, and the
//! refusal of a correction that carries a body further than its size).

use std::collections::BTreeSet;

use crate::constraints::Dirichlet;
use crate::contact::UnheldMotion;
use crate::count::{count_as_f64, index_as_u32};
use crate::error::FemError;
use crate::mesh::{cross, TetMesh};
use crate::rigid_body::{
    free_rigid_motions, line_direction, RigidBodyModel, RigidLink, FREE_TOLERANCE,
};
use crate::sparse::CsrMatrix;

/// The spring on each DOF of a loose body, as a fraction of the body's mean
/// tangent diagonal: what a held body's springs carry, their stiffness times
/// a rigid motion of the order of a gap, stays far below any load, and a
/// body nothing holds still moves a finite way.
pub(crate) const STABILISATION: f64 = 1e-9;

/// A loose body whose out-of-balance resultant keeps more than this fraction
/// from one correction to the next, under an unchanged active set, is driven
/// in a motion nothing holds: a held one keeps about the springs' share.
pub(crate) const STALLED: f64 = 0.5;

/// Below this many times the solve's tolerance and the load, or the
/// round-off in a body's internal force, a resultant is round-off and says
/// nothing about a motion.
pub(crate) const RESULTANT_FLOOR: f64 = 10.0;

/// A correction's least-squares rigid motion over a body: the centroid of
/// its nodes, the velocity there and the angular velocity.
struct RigidFit {
    centroid: [f64; 3],
    velocity: [f64; 3],
    spin: [f64; 3],
}

/// A piece of the mesh the supports and ties leave free to move rigidly.
pub(crate) struct LooseBody {
    /// Its nodes, sorted.
    pub(crate) nodes: Vec<usize>,
    center: [f64; 3],
    /// Its bounding box diagonal, which turns a moment into a force.
    size: f64,
    /// The out-of-balance force and moment / size on it at the last settle
    /// since the springs left the balance under the same active set.
    pub(crate) resultant: Option<[f64; 6]>,
    /// The stiffness the condensed operator lacks along the body's free
    /// rigid motions, which its springs add in the operator a correction is
    /// solved with ([`LooseBody::set_deficit`]); zero under small
    /// deformation, where the tangent is positive semi-definite.
    deficit: f64,
    /// What [`LooseBody::damp`] added to the operator since the deficit was
    /// last taken.
    damped: f64,
    /// The stiffness the frozen system lacks along the body's rigid
    /// motions, which its springs add in that system alone
    /// ([`LooseBody::set_deficit`], [`LooseBody::raise`]).
    frozen_deficit: f64,
    /// Spring raised by [`LooseBody::damp`] and not yet added to the
    /// operator of the correction under way.
    damping: f64,
    /// The regularising shift of the correction under way
    /// ([`LooseBody::regularise`]).
    regularisation: f64,
}

impl LooseBody {
    /// The force and the moment about the centre over the size that `forces`
    /// (3 per node) exert on the body.
    pub(crate) fn resultant_of(&self, forces: &[f64], points: &[[f64; 3]]) -> [f64; 6] {
        let mut sum = [0.0; 6];
        for &node in &self.nodes {
            let force = [forces[3 * node], forces[3 * node + 1], forces[3 * node + 2]];
            let arm: [f64; 3] = std::array::from_fn(|axis| points[node][axis] - self.center[axis]);
            let moment = cross(arm, force);
            for axis in 0..3 {
                sum[axis] += force[axis];
                sum[3 + axis] += moment[axis] / self.size;
            }
        }
        sum
    }

    /// The force and moment / size of a unit force along `direction` at
    /// `point`.
    pub(crate) fn wrench(&self, point: [f64; 3], direction: [f64; 3]) -> [f64; 6] {
        let arm: [f64; 3] = std::array::from_fn(|axis| point[axis] - self.center[axis]);
        let moment = cross(arm, direction);
        [
            direction[0],
            direction[1],
            direction[2],
            moment[0] / self.size,
            moment[1] / self.size,
            moment[2] / self.size,
        ]
    }

    /// The motion a resultant nothing reacts drives: along its force, or
    /// about its moment where that is the larger.
    pub(crate) fn motion(unheld: [f64; 6]) -> UnheldMotion {
        let force = [unheld[0], unheld[1], unheld[2]];
        let moment = [unheld[3], unheld[4], unheld[5]];
        if dot(force, force) >= dot(moment, moment) {
            UnheldMotion::Along(line_direction(force))
        } else {
            UnheldMotion::About(line_direction(moment))
        }
    }

    /// The round-off in the body's internal force `tangent · displacements`:
    /// machine precision times Σ |Kᵢⱼ| |uⱼ| over its rows. A body carried
    /// rigidly across a gap has internal forces that cancel to this.
    pub(crate) fn round_off(&self, tangent: &CsrMatrix, displacements: &[f64]) -> f64 {
        let columns = tangent.columns();
        let values = tangent.values();
        let magnitude: f64 = self
            .nodes
            .iter()
            .flat_map(|&node| (0..3).map(move |axis| 3 * node + axis))
            .flat_map(|row| tangent.row_range(row))
            .map(|entry| (values[entry] * displacements[columns[entry] as usize]).abs())
            .sum();
        f64::EPSILON * magnitude
    }

    /// The weak spring on each of the body's DOFs for `tangent`, anchored at
    /// the undeformed state: [`STABILISATION`] of its mean diagonal. Its
    /// force is in the balance until the springs are released; under large
    /// deformation it stays in the one the corrections are solved for,
    /// anchored again as the [`crate::finite_contact`] module notes say.
    pub(crate) fn stabilisation(&self, tangent: &CsrMatrix) -> f64 {
        let diagonal: f64 = self
            .nodes
            .iter()
            .flat_map(|&node| (0..3).map(move |axis| tangent.diagonal(3 * node + axis)))
            .sum();
        STABILISATION * diagonal / count_as_f64(3 * self.nodes.len())
    }

    /// The spring on each of the body's DOFs in the operator a correction is
    /// solved with: the weak spring and the deficit along its free motions.
    /// The deficit is a shift of the operator alone, anchored at each
    /// iterate, so it exerts no force: in the balance it would hold the body
    /// up against its load, and the pressures that held it would raise the
    /// deficit they are measured with.
    pub(crate) fn spring(&self, tangent: &CsrMatrix) -> f64 {
        self.stabilisation(tangent) + self.deficit + self.damped + self.regularisation
    }

    /// Take as the regularising shift of the next correction, on each of
    /// the body's DOFs, what gives its rigid motions the stiffness of its
    /// out-of-balance resultant under `free` at `points` (force, moment /
    /// size) over `length`: a correction moves the body along a motion
    /// that only the springs hold by at most `length` times the share of
    /// that resultant along it.
    ///
    /// That is the regularised Newton method, the operator shifted by a
    /// multiple of the residual's norm, on the rigid motions: while the
    /// rest of the model is out of balance, the force along a motion
    /// nothing holds is a transient the next iterate no longer has, and the
    /// shift keeps the weak springs from turning it into a long step;
    /// as the iterates converge the shift goes with the residual, so the
    /// convergence stays quadratic where the solution is not isolated, the
    /// body free along a motion its load does not drive (D.-H. Li, M.
    /// Fukushima, L. Qi, N. Yamashita, "Regularized Newton methods for
    /// convex minimization problems with singular solutions", Comput.
    /// Optim. Appl. 28 (2004) 131–147, closed; N. Yamashita, M. Fukushima,
    /// "On the rate of convergence of the Levenberg–Marquardt method",
    /// Computing Suppl. 15 (2001) 239–249, closed; the method written out
    /// openly at
    /// <https://en.wikipedia.org/wiki/Levenberg%E2%80%93Marquardt_algorithm>).
    /// The shift is of the operator alone, as the deficit is, so it exerts
    /// no force.
    pub(crate) fn regularise(&mut self, free: &[f64], points: &[[f64; 3]], length: f64) {
        let resultant = norm(&self.resultant_of(free, points));
        self.regularisation = resultant / (length * count_as_f64(self.nodes.len()));
    }

    /// Take as the deficit how far the two systems a correction rests on
    /// fall short of positive along the body's rigid motions at the
    /// deformed `points` (zero on the `supports`):
    ///
    /// * the operator GMRES solves, `condensed` = (without springs, with a
    ///   unit spring on each of the body's DOFs), on the rigid motions the
    ///   closed gap rows leave free;
    /// * the frozen system that preconditions it and checks stability,
    ///   `frozen` = (the tangent without springs, the closed gap rows), each
    ///   row (weighted nodes, normal, stiffness k) adding k·(n · Σ wᵢ uᵢ)²,
    ///   the stiffness its frozen constraint gives a motion that moves the
    ///   gap, on all six.
    ///
    /// Both are affine in the springs. With R the rigid motions, H the
    /// symmetric part of a system on them and S what a unit spring adds, the
    /// deficit is −λ, λ the least eigenvalue of H v = λ S v over the two, or
    /// zero where the body's own spring keeps both positive ([`deficit`]).
    ///
    /// The tangent of a deformed body on a rigid rotation W is W applied to
    /// its internal force (the nodal forces turn with the body), and in the
    /// condensed operator the contact's pressures turn with the surfaces as
    /// well, so while the body is out of balance a motion the contact does
    /// not hold can have negative stiffness. There Newton's step would head
    /// for the balance the motion falls away from, an unstable one; the
    /// deficit shifts the operator until it is positive along the motions
    /// the gaps leave free (Newton's method with a modified Hessian, as
    /// written out at
    /// <https://en.wikipedia.org/wiki/Newton%27s_method_in_optimization>),
    /// and keeps the frozen system positive definite, which its
    /// preconditioner needs. On a motion the gap rows hold, the
    /// operator's symmetric part says nothing about the body's stiffness: the
    /// rows there are constraints, coupled to the free motions without
    /// symmetry. That coupling is what the rigid-motion coarse correction of
    /// the GMRES preconditioner takes ([`crate::finite_contact`]), so the
    /// shift does not have to, and it does not slow the steps along the
    /// motions that are free.
    ///
    /// # Errors
    /// [`FemError::Contact`] where the unit springs give the rigid motions no
    /// stiffness (internal error).
    pub(crate) fn set_deficit(
        &mut self,
        (bare, sprung): (&CsrMatrix, &CsrMatrix),
        (tangent, rows): (&CsrMatrix, &[GapRow]),
        points: &[[f64; 3]],
        supports: &Dirichlet,
    ) -> Result<(), FemError> {
        let count = bare.rows();
        let fields: Vec<Vec<f64>> = (0..6)
            .map(|index| {
                let mut twist = [0.0; 6];
                twist[index] = 1.0;
                self.motion_field(twist, points, supports, count)
            })
            .collect();
        let size = fields.len();
        let operator = restricted(&fields, bare);
        let operator_springs = difference(&restricted(&fields, sprung), &operator);
        let moved = gap_motions(rows, &fields);
        let solid = restricted(&fields, tangent);
        let frozen: Vec<Vec<f64>> = (0..size)
            .map(|row| {
                (0..size)
                    .map(|col| {
                        solid[row][col]
                            + rows
                                .iter()
                                .zip(&moved)
                                .map(|((_, _, stiffness), moved)| {
                                    stiffness * moved[row] * moved[col]
                                })
                                .sum::<f64>()
                    })
                    .collect()
            })
            .collect();
        let mut unit = tangent.clone();
        self.add_springs(&mut unit, 1.0);
        let frozen_springs = difference(&restricted(&fields, &unit), &solid);
        let no_stiffness = || FemError::Contact {
            reason: format!(
                "the springs of the body with node {} give its rigid motions no stiffness \
                 (internal error)",
                self.nodes[0]
            ),
        };
        let stabilisation = self.stabilisation(tangent);
        let operator_least =
            least_ritz_value(&operator, &operator_springs, &moved).ok_or_else(no_stiffness)?;
        let frozen_least =
            least_ritz_value(&frozen, &frozen_springs, &[]).ok_or_else(no_stiffness)?;
        self.deficit = deficit(operator_least, stabilisation);
        self.damped = 0.0;
        self.frozen_deficit = deficit(frozen_least, stabilisation);
        Ok(())
    }

    /// Whether the condensed operator, at the iterate the deficit was last
    /// taken at, falls short of positive along a rigid motion of the body
    /// the gaps leave free: at a balance, one the contact does not hold
    /// against the loads that turn with it, an unstable equilibrium. The
    /// frozen system cannot tell, since it lacks the stiffness the
    /// pressures give such a motion as the surfaces turn under them.
    pub(crate) fn unstable(&self) -> bool {
        self.deficit > 0.0
    }

    /// Double the body's spring in the frozen system once that system has
    /// been found not positive definite, and say whether it did: Cholesky with an added multiple of the identity (Nocedal &
    /// Wright, *Numerical Optimization*, 2nd ed., Algorithm 3.3, closed; the
    /// modified Hessian at
    /// <https://en.wikipedia.org/wiki/Newton%27s_method_in_optimization>).
    /// The deficit [`LooseBody::set_deficit`] takes is a Ritz value on the
    /// rigid motions alone, which lies above the least eigenvalue: where a
    /// rigid motion's stiffness couples to the body's deformation, as the
    /// internal force it turns does, the shifted system can still fall short
    /// along their combination. The frozen system only preconditions the
    /// correction and checks the deformation's stability, so the raise
    /// leaves the correction as it is. `false` once the spring would pass
    /// the body's mean diagonal, where it is as stiff as the elements and
    /// the shortfall is no longer one of the body's rigid motions.
    pub(crate) fn raise(&mut self, tangent: &CsrMatrix) -> bool {
        let spring = self.frozen_spring(tangent);
        if 2.0 * spring * STABILISATION > self.stabilisation(tangent) {
            return false;
        }
        self.frozen_deficit = 2.0 * spring - self.stabilisation(tangent);
        true
    }

    /// The spring on each of the body's DOFs in the frozen system that
    /// preconditions a correction and checks stability: at least the
    /// operator's, and as much as the frozen system lacks.
    pub(crate) fn frozen_spring(&self, tangent: &CsrMatrix) -> f64 {
        self.spring(tangent)
            .max(self.stabilisation(tangent) + self.frozen_deficit)
    }

    /// Raise the body's spring in the operator by `added`, a shift of the
    /// operator alone as the deficit is, to be added to the operator of the
    /// correction under way ([`LooseBody::take_damping`]); `false`, raising
    /// nothing, once the spring would pass the body's mean diagonal, where
    /// it is as stiff as the elements and the motion is theirs to hold.
    pub(crate) fn damp(&mut self, tangent: &CsrMatrix, added: f64) -> bool {
        let spring = self.spring(tangent) + added;
        if spring * STABILISATION > self.stabilisation(tangent) {
            return false;
        }
        self.damped += added;
        self.damping += added;
        true
    }

    /// The spring [`LooseBody::damp`] raised since it was last taken.
    pub(crate) fn take_damping(&mut self) -> f64 {
        std::mem::take(&mut self.damping)
    }

    /// Add `spring` to `matrix`'s diagonal on each of the body's DOFs.
    pub(crate) fn add_springs(&self, matrix: &mut CsrMatrix, spring: f64) {
        for &node in &self.nodes {
            for axis in 0..3 {
                let at = matrix.diagonal_position(3 * node + axis);
                matrix.values_mut()[at] += spring;
            }
        }
    }

    /// The motion that carries the body further than its size, if
    /// `correction` (3 per node) does: the least-squares rigid motion of the
    /// correction over the body's nodes at `points`, as a twist (velocity,
    /// angular velocity × size) when it moves one of them more than the
    /// body's size.
    pub(crate) fn flight(&self, correction: &[f64], points: &[[f64; 3]]) -> Option<UnheldMotion> {
        let fit = self.rigid_fit(correction, points)?;
        (self.reach_of(&fit, points) > self.size).then(|| {
            LooseBody::motion([
                fit.velocity[0],
                fit.velocity[1],
                fit.velocity[2],
                fit.spin[0] * self.size,
                fit.spin[1] * self.size,
                fit.spin[2] * self.size,
            ])
        })
    }

    /// How far the least-squares rigid motion of `correction` (3 per node)
    /// over the body's nodes at `points` moves the furthest of them; zero
    /// where the nodes lie on one line.
    pub(crate) fn rigid_reach(&self, correction: &[f64], points: &[[f64; 3]]) -> f64 {
        self.rigid_fit(correction, points)
            .map_or(0.0, |fit| self.reach_of(&fit, points))
    }

    /// How far the rigid motion `fit` moves the furthest of the body's nodes
    /// at `points`.
    fn reach_of(&self, fit: &RigidFit, points: &[[f64; 3]]) -> f64 {
        self.nodes
            .iter()
            .map(|&node| {
                let arm: [f64; 3] =
                    std::array::from_fn(|axis| points[node][axis] - fit.centroid[axis]);
                let turn = cross(fit.spin, arm);
                let moved: [f64; 3] = std::array::from_fn(|axis| fit.velocity[axis] + turn[axis]);
                dot(moved, moved).sqrt()
            })
            .fold(0.0, f64::max)
    }

    /// The least-squares rigid motion of `correction` (3 per node) over the
    /// body's nodes at `points`; `None` where the nodes lie on one line.
    fn rigid_fit(&self, correction: &[f64], points: &[[f64; 3]]) -> Option<RigidFit> {
        let count = count_as_f64(self.nodes.len());
        let mut centroid = [0.0; 3];
        let mut velocity = [0.0; 3];
        for &node in &self.nodes {
            for axis in 0..3 {
                centroid[axis] += points[node][axis] / count;
                velocity[axis] += correction[3 * node + axis] / count;
            }
        }
        // ω from J·ω = Σ aᵢ × uᵢ, J = Σ (|aᵢ|² I − aᵢ aᵢᵀ), aᵢ about the
        // centroid, where the translation decouples.
        let mut inertia = [[0.0; 3]; 3];
        let mut turning = [0.0; 3];
        for &node in &self.nodes {
            let arm: [f64; 3] = std::array::from_fn(|axis| points[node][axis] - centroid[axis]);
            let moved = [
                correction[3 * node],
                correction[3 * node + 1],
                correction[3 * node + 2],
            ];
            let moment = cross(arm, moved);
            let length = dot(arm, arm);
            for row in 0..3 {
                turning[row] += moment[row];
                for col in 0..3 {
                    let identity = if row == col { length } else { 0.0 };
                    inertia[row][col] += identity - arm[row] * arm[col];
                }
            }
        }
        let spin = solve_symmetric(&inertia, turning)?;
        Some(RigidFit {
            centroid,
            velocity,
            spin,
        })
    }

    /// Add to `moved`, the displacements `step` times `correction` leads to
    /// along the straight line from the nodes at `points`, what turns the
    /// body by the rotation of angle vector φ = `step` · ω itself, ω the
    /// correction's least-squares rotation, rather than along its tangent
    /// ω × a: (R(φ) − I)·a − φ × a for each node at arm a from the
    /// centroid, R(φ) by Rodrigues' formula. The two agree to first order
    /// in φ, so the step is Newton's still, but the straight line stretches
    /// the body by about |φ|²/2, which its stress would then carry into the
    /// next tangent. That is a retraction of the step onto the body's rigid
    /// motions (P.-A. Absil, R. Mahony, R. Sepulchre, *Optimization
    /// Algorithms on Matrix Manifolds*, Princeton University Press 2008,
    /// §4.1). DOFs a support holds are the driver's to place.
    pub(crate) fn turn(
        &self,
        correction: &[f64],
        points: &[[f64; 3]],
        step: f64,
        moved: &mut [f64],
    ) {
        let Some(RigidFit { centroid, spin, .. }) = self.rigid_fit(correction, points) else {
            return;
        };
        let angle_vector = spin.map(|value| step * value);
        let angle = dot(angle_vector, angle_vector).sqrt();
        if angle == 0.0 {
            return;
        }
        // R(φ)·a = a + (sin θ/θ) φ × a + (2 sin²(θ/2)/θ²) φ × (φ × a), with
        // θ = |φ|: written on φ × a, the rounding stays a fraction of the
        // step however small it is.
        let tangential = (angle.sin() - angle) / angle;
        let half_sine = (0.5 * angle).sin();
        let inward = 2.0 * half_sine * half_sine / (angle * angle);
        for &node in &self.nodes {
            let arm: [f64; 3] = std::array::from_fn(|axis| points[node][axis] - centroid[axis]);
            let tangent = cross(angle_vector, arm);
            let inner = cross(angle_vector, tangent);
            for axis in 0..3 {
                moved[3 * node + axis] += tangential * tangent[axis] + inward * inner[axis];
            }
        }
    }

    /// The fields of the body's six rigid motions at `points`, zero on the
    /// `supports`.
    pub(crate) fn rigid_fields(
        &self,
        points: &[[f64; 3]],
        supports: &Dirichlet,
        count: usize,
    ) -> Vec<Vec<f64>> {
        (0..6)
            .map(|index| {
                let mut twist = [0.0; 6];
                twist[index] = 1.0;
                self.motion_field(twist, points, supports, count)
            })
            .collect()
    }

    /// The displacement field (3 per node, `count` in all) of the rigid
    /// motion `twist` (velocity, angular velocity × size) of the body at
    /// `points`, zero on the supported DOFs.
    pub(crate) fn motion_field(
        &self,
        twist: [f64; 6],
        points: &[[f64; 3]],
        supports: &Dirichlet,
        count: usize,
    ) -> Vec<f64> {
        let velocity = [twist[0], twist[1], twist[2]];
        let spin = [twist[3], twist[4], twist[5]].map(|value| value / self.size);
        let mut field = vec![0.0; count];
        for &node in &self.nodes {
            let arm: [f64; 3] = std::array::from_fn(|axis| points[node][axis] - self.center[axis]);
            let turn = cross(spin, arm);
            for axis in 0..3 {
                let dof = 3 * node + axis;
                if supports.value(dof).is_none() {
                    field[dof] = velocity[axis] + turn[axis];
                }
            }
        }
        field
    }
}

/// x with `matrix`·x = `rhs`, `matrix` symmetric, by cofactors; `None`
/// where it is singular to round-off (the body's nodes on one line).
fn solve_symmetric(matrix: &[[f64; 3]; 3], rhs: [f64; 3]) -> Option<[f64; 3]> {
    let cofactor = |row: usize, col: usize| {
        let (r1, r2) = ((row + 1) % 3, (row + 2) % 3);
        let (c1, c2) = ((col + 1) % 3, (col + 2) % 3);
        matrix[r1][c1] * matrix[r2][c2] - matrix[r1][c2] * matrix[r2][c1]
    };
    let determinant: f64 = (0..3).map(|col| matrix[0][col] * cofactor(0, col)).sum();
    let scale: f64 = matrix
        .iter()
        .flatten()
        .map(|value| value.abs())
        .fold(0.0, f64::max);
    if determinant.abs() <= f64::EPSILON * scale.powi(3) {
        return None;
    }
    Some(std::array::from_fn(|row| {
        (0..3).map(|col| cofactor(col, row) * rhs[col]).sum::<f64>() / determinant
    }))
}

/// A closed condition as what holds a loose body: its weighted nodes and
/// its normal.
pub(crate) type HeldCondition = (Vec<(usize, f64)>, [f64; 3]);

/// A closed gap as a loose body's springs see it: its weighted nodes (the
/// slave with weight one, each master with −Mⱼₖ/Dⱼⱼ), its normal, and the
/// stiffness of its frozen constraint.
pub(crate) type GapRow = (Vec<(usize, f64)>, [f64; 3], f64);

/// `matrix` restricted to the span of `fields`: Rᵀ K R, symmetrised.
fn restricted(fields: &[Vec<f64>], matrix: &CsrMatrix) -> Vec<Vec<f64>> {
    let products: Vec<Vec<f64>> = fields
        .iter()
        .map(|field| {
            let mut product = vec![0.0; matrix.rows()];
            matrix.mul_vec(field, &mut product);
            product
        })
        .collect();
    let inner = |lhs: &[f64], rhs: &[f64]| -> f64 {
        lhs.iter().zip(rhs).map(|(left, right)| left * right).sum()
    };
    (0..fields.len())
        .map(|row| {
            (0..fields.len())
                .map(|col| {
                    f64::midpoint(
                        inner(&fields[row], &products[col]),
                        inner(&fields[col], &products[row]),
                    )
                })
                .collect()
        })
        .collect()
}

/// The entrywise difference of two dense matrices of one shape.
fn difference(lhs: &[Vec<f64>], rhs: &[Vec<f64>]) -> Vec<Vec<f64>> {
    lhs.iter()
        .zip(rhs)
        .map(|(left, right)| {
            left.iter()
                .zip(right)
                .map(|(minuend, subtrahend)| minuend - subtrahend)
                .collect()
        })
        .collect()
}

/// Each gap row's motion of its gap under each of `fields`,
/// m = Σ wᵢ n·Rᵢ.
fn gap_motions(rows: &[GapRow], fields: &[Vec<f64>]) -> Vec<Vec<f64>> {
    rows.iter()
        .map(|(nodes, normal, _)| {
            fields
                .iter()
                .map(|field| {
                    nodes
                        .iter()
                        .map(|&(node, weight)| {
                            weight
                                * (0..3)
                                    .map(|axis| normal[axis] * field[3 * node + axis])
                                    .sum::<f64>()
                        })
                        .sum()
                })
                .collect()
        })
        .collect()
}

/// The least λ with K·v = λ·N·v over the motions v that leave every row c
/// of `constraints` unmoved (c·v = 0), `stiffness` K symmetric and `gram` N
/// symmetric positive definite. With N = L Lᵀ and w = Lᵀv, the motions are
/// the null space of the rows L⁻¹c, taken as the eigenvectors of Σ (L⁻¹c)
/// (L⁻¹c)ᵀ whose eigenvalue is at most [`FREE_TOLERANCE`] of the largest,
/// and λ the least eigenvalue of L⁻¹ K L⁻ᵀ on them. Infinite where the
/// constraints leave no motion; `None` without motions, or where N is not
/// positive definite.
fn least_ritz_value(
    stiffness: &[Vec<f64>],
    gram: &[Vec<f64>],
    constraints: &[Vec<f64>],
) -> Option<f64> {
    let size = gram.len();
    if size == 0 {
        return None;
    }
    // Cholesky N = L Lᵀ.
    let mut lower = vec![vec![0.0; size]; size];
    for row in 0..size {
        for col in 0..=row {
            let sum: f64 = (0..col).map(|k| lower[row][k] * lower[col][k]).sum();
            if row == col {
                let pivot = gram[row][row] - sum;
                if pivot.partial_cmp(&0.0) != Some(std::cmp::Ordering::Greater) {
                    return None;
                }
                lower[row][row] = pivot.sqrt();
            } else {
                lower[row][col] = (gram[row][col] - sum) / lower[col][col];
            }
        }
    }
    // L⁻¹·rhs by forward substitution.
    let solve = |rhs: &[f64]| -> Vec<f64> {
        let mut out = vec![0.0; size];
        for row in 0..size {
            let sum: f64 = (0..row).map(|k| lower[row][k] * out[k]).sum();
            out[row] = (rhs[row] - sum) / lower[row][row];
        }
        out
    };
    // C = L⁻¹ K L⁻ᵀ, on the columns and then the rows.
    let half: Vec<Vec<f64>> = stiffness.iter().map(|row| solve(row)).collect();
    let columns: Vec<Vec<f64>> = (0..size)
        .map(|col| solve(&half.iter().map(|row| row[col]).collect::<Vec<f64>>()))
        .collect();
    let reduced = symmetric_of(&columns);
    let free: Vec<Vec<f64>> = if constraints.is_empty() {
        (0..size)
            .map(|index| {
                (0..size)
                    .map(|at| f64::from(u8::from(at == index)))
                    .collect()
            })
            .collect()
    } else {
        let scaled: Vec<Vec<f64>> = constraints.iter().map(|row| solve(row)).collect();
        let moved: Vec<Vec<f64>> = (0..size)
            .map(|row| {
                (0..size)
                    .map(|col| scaled.iter().map(|each| each[row] * each[col]).sum())
                    .collect()
            })
            .collect();
        let (values, vectors) = jacobi_eigen(moved);
        let largest = values.iter().copied().fold(0.0, f64::max);
        values
            .iter()
            .zip(vectors)
            .filter(|(value, _)| **value <= FREE_TOLERANCE * largest)
            .map(|(_, vector)| vector)
            .collect()
    };
    if free.is_empty() {
        return Some(f64::INFINITY);
    }
    let applied: Vec<Vec<f64>> = free
        .iter()
        .map(|vector| {
            (0..size)
                .map(|row| (0..size).map(|col| reduced[row][col] * vector[col]).sum())
                .collect()
        })
        .collect();
    let projected: Vec<Vec<f64>> = free
        .iter()
        .map(|lhs| {
            applied
                .iter()
                .map(|rhs| lhs.iter().zip(rhs).map(|(left, right)| left * right).sum())
                .collect()
        })
        .collect();
    Some(
        jacobi_eigen(symmetric_of(&projected))
            .0
            .into_iter()
            .fold(f64::INFINITY, f64::min),
    )
}

/// The shift that keeps a body's system positive, from the `least`
/// eigenvalue of its bare system per unit spring: none where the body's
/// own `stabilisation` already makes it positive, as in Cholesky with an
/// added multiple of the identity, which adds nothing to a matrix it can
/// factor (Nocedal & Wright, *Numerical Optimization*, 2nd ed.,
/// Algorithm 3.3, closed); otherwise −`least`, which lifts the least
/// eigenvalue back to the stabilisation. A shift where none is needed
/// would stay on at the balance, where it exerts no force but slows each
/// of Newton's steps along the body's free motions.
fn deficit(least: f64, stabilisation: f64) -> f64 {
    if least + stabilisation > 0.0 {
        0.0
    } else {
        -least
    }
}

/// The symmetric part of the square `matrix`.
fn symmetric_of(matrix: &[Vec<f64>]) -> Vec<Vec<f64>> {
    let order = matrix.len();
    (0..order)
        .map(|row| {
            (0..order)
                .map(|col| f64::midpoint(matrix[row][col], matrix[col][row]))
                .collect()
        })
        .collect()
}

/// The eigenvalues of the symmetric `matrix` and their unit eigenvectors, by
/// cyclic Jacobi rotations until the off-diagonal part is round-off (Golub &
/// Van Loan, *Matrix Computations*, 4th ed., §8.5.3, not openly available;
/// the method as written out at
/// <https://en.wikipedia.org/wiki/Jacobi_eigenvalue_algorithm>).
fn jacobi_eigen(mut matrix: Vec<Vec<f64>>) -> (Vec<f64>, Vec<Vec<f64>>) {
    let order = matrix.len();
    let mut vectors: Vec<Vec<f64>> = (0..order)
        .map(|row| {
            (0..order)
                .map(|col| f64::from(u8::from(row == col)))
                .collect()
        })
        .collect();
    let scale: f64 = matrix
        .iter()
        .flatten()
        .map(|value| value * value)
        .sum::<f64>()
        .sqrt();
    loop {
        let off: f64 = (0..order)
            .flat_map(|row| {
                (0..order)
                    .filter(move |&col| col != row)
                    .map(move |col| (row, col))
            })
            .map(|(row, col)| matrix[row][col] * matrix[row][col])
            .sum::<f64>()
            .sqrt();
        if off <= f64::EPSILON * scale {
            break;
        }
        for first in 0..order {
            for second in first + 1..order {
                if matrix[first][second] == 0.0 {
                    continue;
                }
                // The rotation that zeroes the (first, second) entry.
                let theta =
                    (matrix[second][second] - matrix[first][first]) / (2.0 * matrix[first][second]);
                let slope = if theta == 0.0 {
                    1.0
                } else {
                    theta.signum() / (theta.abs() + (theta * theta + 1.0).sqrt())
                };
                let cosine = 1.0 / (slope * slope + 1.0).sqrt();
                let sine = slope * cosine;
                for row in matrix.iter_mut().chain(vectors.iter_mut()) {
                    let (at_first, at_second) = (row[first], row[second]);
                    row[first] = cosine * at_first - sine * at_second;
                    row[second] = sine * at_first + cosine * at_second;
                }
                for col in 0..order {
                    let (at_first, at_second) = (matrix[first][col], matrix[second][col]);
                    matrix[first][col] = cosine * at_first - sine * at_second;
                    matrix[second][col] = sine * at_first + cosine * at_second;
                }
            }
        }
    }
    let values = (0..order).map(|index| matrix[index][index]).collect();
    // The accumulated rotations hold the eigenvectors as columns.
    let columns = (0..order)
        .map(|col| vectors.iter().map(|row| row[col]).collect())
        .collect();
    (values, columns)
}

/// `resultant` less its part in the span of `held`, an orthonormal basis.
pub(crate) fn unheld_part(resultant: [f64; 6], held: &[[f64; 6]]) -> [f64; 6] {
    let mut rest = resultant;
    for basis in held {
        let along: f64 = (0..6).map(|index| rest[index] * basis[index]).sum();
        for index in 0..6 {
            rest[index] -= along * basis[index];
        }
    }
    rest
}

/// The pieces of `mesh` that the supports (`wide_dofs`, 6 per node) and the
/// rigid `links` (the ties) leave free to move rigidly, contact aside.
///
/// # Errors
/// As [`free_rigid_motions`].
pub(crate) fn loose_bodies(
    mesh: &TetMesh,
    links: &[RigidLink],
    wide_dofs: &[u32],
) -> Result<Vec<LooseBody>, FemError> {
    let points = mesh.node_coordinates();
    let positions: Vec<f64> = points.iter().flatten().copied().collect();
    let mut element_offsets = vec![0];
    let mut element_nodes = Vec::new();
    for element in 0..mesh.element_count() {
        element_nodes.extend_from_slice(mesh.element_nodes(element));
        element_offsets.push(index_as_u32(element_nodes.len()));
    }
    // Each element labelled by its index, so a loose piece reports its
    // elements.
    let element_labels: Vec<u32> = (0..mesh.element_count()).map(index_as_u32).collect();
    let motions = free_rigid_motions(&RigidBodyModel {
        positions: &positions,
        element_offsets: &element_offsets,
        element_nodes: &element_nodes,
        element_labels: &element_labels,
        rotational_nodes: &[],
        links,
        contacts: &[],
        fixed_dofs: wide_dofs,
    })?;
    Ok(motions
        .into_iter()
        .map(|motion| {
            let members: BTreeSet<usize> = motion
                .labels
                .iter()
                .flat_map(|&element| mesh.element_nodes(element as usize))
                .map(|&node| node as usize)
                .collect();
            let nodes: Vec<usize> = members.into_iter().collect();
            let mut low = [f64::INFINITY; 3];
            let mut high = [f64::NEG_INFINITY; 3];
            let mut sum = [0.0; 3];
            for &node in &nodes {
                for axis in 0..3 {
                    let value = points[node][axis];
                    low[axis] = low[axis].min(value);
                    high[axis] = high[axis].max(value);
                    sum[axis] += value;
                }
            }
            let count = count_as_f64(nodes.len());
            let extent: [f64; 3] = std::array::from_fn(|axis| high[axis] - low[axis]);
            LooseBody {
                center: sum.map(|value| value / count),
                size: dot(extent, extent).sqrt(),
                nodes,
                resultant: None,
                deficit: 0.0,
                damped: 0.0,
                frozen_deficit: 0.0,
                damping: 0.0,
                regularisation: 0.0,
            }
        })
        .collect())
}

/// The loose `bodies`' spring force at `displacements` (3 per node), zero on
/// the supported DOFs.
pub(crate) fn springs_at(
    bodies: &[LooseBody],
    displacements: &[f64],
    tangent: &CsrMatrix,
    supports: &Dirichlet,
) -> Vec<f64> {
    let mut force = vec![0.0; displacements.len()];
    for body in bodies {
        let spring = body.stabilisation(tangent);
        for &node in &body.nodes {
            for axis in 0..3 {
                let dof = 3 * node + axis;
                if supports.value(dof).is_none() {
                    force[dof] = spring * displacements[dof];
                }
            }
        }
    }
    force
}

/// `tangent` with the loose `bodies`' springs, or `None` without loose
/// bodies.
/// `tangent` with the loose `bodies`' springs of the frozen system
/// ([`LooseBody::frozen_spring`]) where `operator`, the same tangent with
/// their operator springs, has those: the frozen system's stiffness.
pub(crate) fn frozen_stiffness(
    bodies: &[LooseBody],
    tangent: &CsrMatrix,
    operator: &CsrMatrix,
) -> CsrMatrix {
    let mut stiffened = operator.clone();
    for body in bodies {
        body.add_springs(
            &mut stiffened,
            body.frozen_spring(tangent) - body.spring(tangent),
        );
    }
    stiffened
}

pub(crate) fn stabilised(bodies: &[LooseBody], tangent: &CsrMatrix) -> Option<CsrMatrix> {
    if bodies.is_empty() {
        return None;
    }
    let mut stiffened = tangent.clone();
    for body in bodies {
        body.add_springs(&mut stiffened, body.spring(tangent));
    }
    Some(stiffened)
}

/// Refuse a loose body whose out-of-balance resultant under `free`, less
/// what holds the body, kept more than [`STALLED`] of the last one, both
/// measured under one active set with the springs out of the balance (see
/// the [`crate::contact`] module notes). What holds a body is each of the
/// closed `conditions`' pressure along its normal, on the weighted nodes it
/// acts on that belong to the body, and the `supports`. Resultants below
/// `floor`, or below [`RESULTANT_FLOOR`] times the round-off in a body's
/// internal force under `tangent` and `displacements`, are round-off.
///
/// # Errors
/// [`FemError::ContactUnheld`] for the first body refused.
pub(crate) fn check_held(
    bodies: &mut [LooseBody],
    free: &[f64],
    points: &[[f64; 3]],
    (conditions, supports): (&[HeldCondition], &Dirichlet),
    (tangent, displacements): (&CsrMatrix, &[f64]),
    floor: f64,
) -> Result<(), FemError> {
    for body in bodies.iter_mut() {
        let now = unheld_resultant(body, free, points, (conditions, supports));
        let floor = floor.max(RESULTANT_FLOOR * body.round_off(tangent, displacements));
        if let Some(before) = body.resultant.replace(now) {
            if norm(&now) > floor && norm(&now) > STALLED * norm(&before) {
                return Err(FemError::ContactUnheld {
                    node: body.nodes[0],
                    motion: LooseBody::motion(now),
                });
            }
        }
    }
    Ok(())
}

/// The part of `body`'s out-of-balance resultant under `free` at `points`
/// (force, moment / size) that nothing holding it can take: not the
/// `conditions`' pressures along their normals, nor the `supports`'
/// reactions ([`holding`]).
pub(crate) fn unheld_resultant(
    body: &LooseBody,
    free: &[f64],
    points: &[[f64; 3]],
    (conditions, supports): (&[HeldCondition], &Dirichlet),
) -> [f64; 6] {
    let held = holding(body, points, conditions, supports);
    unheld_part(body.resultant_of(free, points), &held)
}

/// The index of the first of `bodies` whose resultant under `residual`
/// lies further from what can hold it than round-off (as in
/// [`check_held`]), with the part that nothing holds ([`beyond_holding`]).
pub(crate) fn first_unheld(
    bodies: &[LooseBody],
    residual: &[f64],
    points: &[[f64; 3]],
    held_by: (&[HeldCondition], &Dirichlet),
    (tangent, displacements): (&CsrMatrix, &[f64]),
    floor: f64,
) -> Option<(usize, [f64; 6])> {
    bodies.iter().enumerate().find_map(|(index, body)| {
        let unheld = beyond_holding(body, residual, points, held_by);
        let floor = floor.max(RESULTANT_FLOOR * body.round_off(tangent, displacements));
        (norm(&unheld) > floor).then_some((index, unheld))
    })
}

/// The part of `body`'s resultant under `residual` at `points` (force,
/// moment / size) that no pressure of the closed `pushes` and no reaction
/// of the `supports` can balance: the residual less the nearest resultant
/// the supports' reactions, of either sign, and the conditions' pressures,
/// none negative, can make. Each push is a condition's force on its nodes
/// per unit pressure, as weights along its normal; the residual is matched
/// by the pressures where they balance it.
///
/// A frictionless contact only pushes, so what holds a body is a cone, not
/// the span of the normals: facets tilted slightly across a direction span
/// it, yet hold a load along it only up to the tilt times the pressures
/// they carry, and a larger one drives the body until something else
/// meets it. The nearest point of the cone is a non-negative least-squares
/// problem, solved by the Lawson–Hanson active-set method ([`nnls`]).
pub(crate) fn beyond_holding(
    body: &LooseBody,
    residual: &[f64],
    points: &[[f64; 3]],
    (pushes, supports): (&[HeldCondition], &Dirichlet),
) -> [f64; 6] {
    let reactions = holding(body, points, &[], supports);
    let resultant = unheld_part(body.resultant_of(residual, points), &reactions);
    let on_body = |node: usize| body.nodes.binary_search(&node).is_ok();
    let columns: Vec<[f64; 6]> = pushes
        .iter()
        .map(|(nodes, normal)| {
            let mut wrench = [0.0; 6];
            for &(node, weight) in nodes {
                if on_body(node) {
                    let unit = body.wrench(points[node], *normal);
                    for index in 0..6 {
                        wrench[index] += weight * unit[index];
                    }
                }
            }
            unheld_part(wrench, &reactions)
        })
        .filter(|wrench| norm(wrench) > 0.0)
        .collect();
    let pressures = nnls(&columns, resultant);
    let mut left = resultant;
    for (column, pressure) in columns.iter().zip(&pressures) {
        for index in 0..6 {
            left[index] -= pressure * column[index];
        }
    }
    left
}

/// The non-negative x nearest to solving Σ xⱼ `columns`ⱼ = `target`, by
/// the Lawson–Hanson active-set method (C. L. Lawson, R. J. Hanson,
/// *Solving Least Squares Problems*, Prentice-Hall 1974, ch. 23, closed;
/// written out openly at
/// <https://en.wikipedia.org/wiki/Non-negative_least_squares>): columns
/// join the passive set by the largest gradient while it is positive, and
/// each inner step solves the unconstrained least squares on the passive
/// set, moving back towards the last feasible x where that solution has a
/// non-positive entry and dropping the entries that reach zero; at most
/// three passes per column, as `SciPy`'s `nnls` allows.
///
/// As in Lawson and Hanson's own transformed system, a gradient is taken
/// between the parts of the column and the target off the passive columns'
/// span. Normals nearly alike make a thin cone: the residual's component
/// across it is far below the rounding of its component along the passive
/// columns, which a gradient cⱼ · r would carry whole. A gradient within
/// the rounding of those parts is zero, and a column in the span of the
/// passive ones waits until the passive set loses a column.
fn nnls(columns: &[[f64; 6]], target: [f64; 6]) -> Vec<f64> {
    let count = columns.len();
    let mut solution = vec![0.0; count];
    if count == 0 || norm(&target) == 0.0 {
        return solution;
    }
    let mut passive: Vec<usize> = Vec::new();
    let mut dependent: Vec<usize> = Vec::new();
    let mut basis: Vec<[f64; 6]> = Vec::new();
    for _ in 0..3 * count {
        let left = off_span(&basis, target);
        let rounding = f64::EPSILON * count_as_f64(6 + basis.len());
        let entering = (0..count)
            .filter(|column| !passive.contains(column) && !dependent.contains(column))
            .map(|column| {
                let across = off_span(&basis, columns[column]);
                let gradient = dot6(&across, &left);
                let bound = rounding
                    * (norm(&columns[column]) * norm(&left) + norm(&across) * norm(&target));
                (column, gradient, bound)
            })
            .filter(|&(_, gradient, bound)| gradient > bound)
            .max_by(|lhs, rhs| lhs.1.total_cmp(&rhs.1));
        let Some((entering, _, _)) = entering else {
            break;
        };
        passive.push(entering);
        loop {
            let Some((span, trial)) = passive_least_squares(columns, &passive, target) else {
                passive.pop();
                dependent.push(entering);
                break;
            };
            if trial.iter().all(|&value| value > 0.0) {
                for (&column, &value) in passive.iter().zip(&trial) {
                    solution[column] = value;
                }
                basis = span;
                break;
            }
            let step = passive
                .iter()
                .zip(&trial)
                .filter(|&(_, &value)| value <= 0.0)
                .map(|(&column, &value)| solution[column] / (solution[column] - value))
                .fold(1.0, f64::min);
            for (&column, &value) in passive.iter().zip(&trial) {
                solution[column] += step * (value - solution[column]);
            }
            passive.retain(|&column| solution[column] > 0.0);
            dependent.clear();
            for (column, value) in solution.iter_mut().enumerate() {
                if !passive.contains(&column) {
                    *value = 0.0;
                }
            }
            if passive.is_empty() {
                basis.clear();
                break;
            }
        }
    }
    solution
}

/// `vector` less its projection on the orthonormal `basis`, by modified
/// Gram–Schmidt.
fn off_span(basis: &[[f64; 6]], vector: [f64; 6]) -> [f64; 6] {
    let mut left = vector;
    for unit in basis {
        let along = dot6(unit, &left);
        for index in 0..6 {
            left[index] -= along * unit[index];
        }
    }
    left
}

/// The orthonormal basis of `columns`[`passive`ᵢ], by modified
/// Gram–Schmidt, and the least-squares solution of Σ xᵢ
/// `columns`[`passive`ᵢ] = `target`, with the target projected off each
/// unit in turn as one more column. Projected on the units at once, the
/// target would carry each unit's round-off times its whole length into
/// the solution; nearly alike columns make that error the size of the
/// pressures (Å. Björck, *Solving linear least squares problems by
/// Gram–Schmidt orthogonalization*, BIT 7 (1967), closed). `None` where a
/// column's part off the
/// earlier ones is within its rounding, so the passive columns are
/// dependent. A coarser test would refuse the nearly alike normals of a
/// thin cone, whose differences are what holds a load across it.
fn passive_least_squares(
    columns: &[[f64; 6]],
    passive: &[usize],
    target: [f64; 6],
) -> Option<(Vec<[f64; 6]>, Vec<f64>)> {
    let size = passive.len();
    let mut basis: Vec<[f64; 6]> = Vec::with_capacity(size);
    let mut upper = vec![vec![0.0; size]; size];
    for (col, &column) in passive.iter().enumerate() {
        let mut vector = columns[column];
        let length = norm(&vector);
        for (row, unit) in basis.iter().enumerate() {
            let along = dot6(unit, &vector);
            upper[row][col] = along;
            for index in 0..6 {
                vector[index] -= along * unit[index];
            }
        }
        let left = norm(&vector);
        if left <= f64::EPSILON * count_as_f64(6 + col) * length {
            return None;
        }
        upper[col][col] = left;
        basis.push(vector.map(|value| value / left));
    }
    let mut rest = target;
    let projected: Vec<f64> = basis
        .iter()
        .map(|unit| {
            let along = dot6(unit, &rest);
            for index in 0..6 {
                rest[index] -= along * unit[index];
            }
            along
        })
        .collect();
    let mut solution = vec![0.0; size];
    for row in (0..size).rev() {
        let known: f64 = (row + 1..size)
            .map(|col| upper[row][col] * solution[col])
            .sum();
        solution[row] = (projected[row] - known) / upper[row][row];
    }
    Some((basis, solution))
}

fn dot6(lhs: &[f64; 6], rhs: &[f64; 6]) -> f64 {
    lhs.iter().zip(rhs).map(|(left, right)| left * right).sum()
}

/// An orthonormal basis of the resultants (force, moment / size) that can
/// act on `body` without moving it: each of `conditions`' pressure along its
/// normal on its weighted nodes on the body, and a support's reaction on
/// each DOF it holds.
fn holding(
    body: &LooseBody,
    points: &[[f64; 3]],
    conditions: &[HeldCondition],
    supports: &Dirichlet,
) -> Vec<[f64; 6]> {
    let on_body = |node: usize| body.nodes.binary_search(&node).is_ok();
    let pressures = conditions.iter().map(|(nodes, normal)| {
        let mut wrench = [0.0; 6];
        for &(node, weight) in nodes {
            if on_body(node) {
                let unit = body.wrench(points[node], *normal);
                for index in 0..6 {
                    wrench[index] += weight * unit[index];
                }
            }
        }
        wrench
    });
    let reactions = body.nodes.iter().flat_map(|&node| {
        (0..3)
            .filter(move |&axis| supports.value(3 * node + axis).is_some())
            .map(move |axis| {
                let mut direction = [0.0; 3];
                direction[axis] = 1.0;
                body.wrench(points[node], direction)
            })
    });
    orthonormal_span(pressures.chain(reactions).collect())
}

/// An orthonormal basis of the span of `wrenches`, by Gram–Schmidt with
/// column pivoting: each step takes the wrench with the largest part left
/// off the basis so far, projected off it twice. A part left within
/// [`FREE_TOLERANCE`] of its wrench is dependent. Taken in the given order,
/// a wrench barely independent of the earlier ones would be normalised from
/// a part mostly round-off, and its direction would carry that round-off
/// into every projection; pivoting keeps each part as large as the span
/// allows, and the second projection restores orthogonality lost to
/// cancellation ("twice is enough": L. Giraud, J. Langou, M. Rozložník,
/// *The loss of orthogonality in the Gram–Schmidt orthogonalization
/// process*, Comput. Math. Appl. 50 (2005); preprint
/// <https://www.cerfacs.fr/algor/reports/2003/TR_PA_03_25.pdf>).
fn orthonormal_span(wrenches: Vec<[f64; 6]>) -> Vec<[f64; 6]> {
    let mut candidates: Vec<([f64; 6], f64)> = wrenches
        .into_iter()
        .map(|wrench| (wrench, norm(&wrench)))
        .filter(|&(_, length)| length > 0.0)
        .collect();
    let mut basis: Vec<[f64; 6]> = Vec::new();
    while basis.len() < 6 {
        let best = candidates
            .iter()
            .enumerate()
            .map(|(index, &(wrench, length))| {
                let rest = unheld_part(unheld_part(wrench, &basis), &basis);
                (index, rest, norm(&rest), length)
            })
            .filter(|&(_, _, left, length)| left > FREE_TOLERANCE * length)
            .max_by(|lhs, rhs| lhs.2.total_cmp(&rhs.2));
        let Some((index, rest, left, _)) = best else {
            break;
        };
        candidates.swap_remove(index);
        basis.push(rest.map(|value| value / left));
    }
    basis
}

fn norm(values: &[f64]) -> f64 {
    values.iter().map(|value| value * value).sum::<f64>().sqrt()
}

fn dot(lhs: [f64; 3], rhs: [f64; 3]) -> f64 {
    lhs[0] * rhs[0] + lhs[1] * rhs[1] + lhs[2] * rhs[2]
}

#[cfg(test)]
mod tests {
    use super::*;

    /// K = diag(−1, 5, 2) with N = I: −1 over all motions; with the first
    /// motion held, the least over the other two, 2; with all three held,
    /// none is left.
    #[test]
    fn the_least_ritz_value_is_taken_over_the_motions_the_constraints_leave_free() {
        let stiffness = vec![
            vec![-1.0, 0.0, 0.0],
            vec![0.0, 5.0, 0.0],
            vec![0.0, 0.0, 2.0],
        ];
        let gram = vec![
            vec![1.0, 0.0, 0.0],
            vec![0.0, 1.0, 0.0],
            vec![0.0, 0.0, 1.0],
        ];
        let all = least_ritz_value(&stiffness, &gram, &[]).expect("positive gram");
        assert!((all + 1.0).abs() < 1e-12, "{all}");
        let held =
            least_ritz_value(&stiffness, &gram, &[vec![3.0, 0.0, 0.0]]).expect("positive gram");
        assert!((held - 2.0).abs() < 1e-12, "{held}");
        let none = least_ritz_value(&stiffness, &gram, &gram).expect("positive gram");
        assert_eq!(none, f64::INFINITY);
    }

    /// The shift is Cholesky's added multiple of the identity: none where
    /// the body's own spring keeps the system positive, however negative
    /// the bare system is, so Newton's step there is exact; where it does
    /// not, as much as lifts the least eigenvalue back to the spring.
    #[test]
    fn the_deficit_shifts_only_a_system_the_spring_leaves_indefinite() {
        assert_eq!(deficit(-0.4, 1.0), 0.0);
        assert_eq!(deficit(0.3, 1.0), 0.0);
        assert_eq!(deficit(-1.0, 1.0), 1.0);
        assert_eq!(deficit(-2.5, 1.0), 2.5);
    }

    /// A gram matrix other than I: K = [[0, 0], [0, 4]], N = diag(1, 4), the
    /// constraint holding the second motion: the free motion (1, 0) has
    /// Ritz value 0 / 1.
    #[test]
    fn the_free_motions_are_found_in_the_metric_of_the_gram_matrix() {
        let stiffness = vec![vec![0.0, 0.0], vec![0.0, 4.0]];
        let gram = vec![vec![1.0, 0.0], vec![0.0, 4.0]];
        let held = least_ritz_value(&stiffness, &gram, &[vec![0.0, 1.0]]).expect("positive gram");
        assert!(held.abs() < 1e-12, "{held}");
    }

    /// Two wrenches 1e-8 apart in angle, then the rest: taken in order, the
    /// second is normalised from a part 1e-8 of it long and its round-off
    /// would tilt the basis; the pivoted basis stays orthonormal to rounding
    /// and spans the given wrenches exactly.
    #[test]
    fn the_basis_of_nearly_alike_wrenches_stays_orthonormal() {
        let tilt = 1e-8;
        let wrenches = vec![
            [0.0, 1.0, 0.0, 0.3, 0.0, 0.7],
            [0.0, 1.0, tilt, 0.3, 0.0, 0.7],
            [1.0, 0.0, 0.0, 0.0, 0.2, -0.4],
            [0.0, 0.0, 0.0, 1.0, 0.0, 0.0],
            [0.0, 0.0, 0.0, 0.0, 1.0, 0.0],
        ];
        let basis = orthonormal_span(wrenches.clone());
        assert_eq!(basis.len(), 5);
        for (row, lhs) in basis.iter().enumerate() {
            for (col, rhs) in basis.iter().enumerate() {
                let expected = if row == col { 1.0 } else { 0.0 };
                assert!((dot6(lhs, rhs) - expected).abs() < 1e-14, "{row} {col}");
            }
        }
        for wrench in &wrenches {
            assert!(norm(&unheld_part(*wrench, &basis)) < 1e-14 * norm(wrench));
        }
        let missing = unheld_part([0.0, 0.0, 0.0, 0.0, 0.0, 1.0], &basis);
        assert!(norm(&missing) > 0.1);
    }

    /// Pushes along z tilted ±1e-11 across y form a thin cone: a target of
    /// pressure 2 with a y part half the widest tilt is inside it, so
    /// nothing is left over, though that y part is far below the rounding
    /// of the z part a plain gradient cⱼ · r would carry.
    #[test]
    fn a_thin_cone_of_pushes_holds_a_target_within_it() {
        let columns = [
            [0.0, -1e-11, 1.0, 0.0, 0.0, 0.0],
            [0.0, 1e-11, 1.0, 0.0, 0.0, 0.0],
        ];
        let target = [0.0, 0.5e-11 * 2.0, 2.0, 0.0, 0.0, 0.0];
        let pressures = nnls(&columns, target);
        let mut left = target;
        for (column, pressure) in columns.iter().zip(&pressures) {
            assert!(*pressure >= 0.0);
            for index in 0..6 {
                left[index] -= pressure * column[index];
            }
        }
        assert!(left[1].abs() < 1e-24, "{left:?}");
        let outside = nnls(&columns, [0.0, 4e-11, 2.0, 0.0, 0.0, 0.0]);
        let lateral = 4e-11 - 1e-11 * (outside[1] - outside[0]);
        assert!((lateral - 2e-11).abs() < 1e-24, "{outside:?}");
    }
}
