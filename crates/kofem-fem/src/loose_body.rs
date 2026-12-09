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
    /// The stiffness the tangent lacks along the body's free rigid motions,
    /// which its springs add ([`LooseBody::set_deficit`]); zero under small
    /// deformation, where the tangent is positive semi-definite.
    deficit: f64,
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

    /// The spring on each of the body's DOFs for `tangent`: [`STABILISATION`]
    /// of its mean diagonal, and the deficit along its free motions.
    pub(crate) fn spring(&self, tangent: &CsrMatrix) -> f64 {
        let diagonal: f64 = self
            .nodes
            .iter()
            .flat_map(|&node| (0..3).map(move |axis| tangent.diagonal(3 * node + axis)))
            .sum();
        STABILISATION * diagonal / count_as_f64(3 * self.nodes.len()) + self.deficit
    }

    /// Take as the deficit how far the large-deformation `tangent`, with
    /// the closed gap `rows`, falls short of positive along the body's rigid
    /// motions at the deformed `points`: −λ, λ the least Rayleigh–Ritz value
    /// on the six rigid motions (zero on the `supports`), or zero where it is
    /// not negative. Each row (weighted nodes, normal, stiffness k) adds
    /// k·(n · Σ wᵢ uᵢ)², the stiffness its frozen constraint gives a motion
    /// that moves the gap.
    ///
    /// The tangent of a deformed body on a rigid rotation W is W applied to
    /// its internal force (the nodal forces turn with the body), so while
    /// the body is out of balance, or held by forces that do not pass
    /// through one point, a rotation the contact does not hold can have
    /// negative stiffness. The weak springs alone would not keep the system
    /// positive definite there, and a correction would turn the body far the
    /// wrong way.
    pub(crate) fn set_deficit(
        &mut self,
        tangent: &CsrMatrix,
        points: &[[f64; 3]],
        (rows, supports): (&[GapRow], &Dirichlet),
    ) {
        let count = tangent.rows();
        let fields: Vec<Vec<f64>> = (0..6)
            .map(|index| {
                let mut twist = [0.0; 6];
                twist[index] = 1.0;
                self.motion_field(twist, points, supports, count)
            })
            .collect();
        let products: Vec<Vec<f64>> = fields
            .iter()
            .map(|field| {
                let mut product = vec![0.0; count];
                tangent.mul_vec(field, &mut product);
                product
            })
            .collect();
        let inner = |lhs: &[f64], rhs: &[f64]| -> f64 {
            self.nodes
                .iter()
                .flat_map(|&node| (0..3).map(move |axis| 3 * node + axis))
                .map(|dof| lhs[dof] * rhs[dof])
                .sum()
        };
        let moved: Vec<Vec<f64>> = rows
            .iter()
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
            .collect();
        let size = fields.len();
        let stiffness: Vec<Vec<f64>> = (0..size)
            .map(|row| {
                (0..size)
                    .map(|col| {
                        let solid = f64::midpoint(
                            inner(&fields[row], &products[col]),
                            inner(&fields[col], &products[row]),
                        );
                        let gaps: f64 = rows
                            .iter()
                            .zip(&moved)
                            .map(|((_, _, stiffness), moved)| stiffness * moved[row] * moved[col])
                            .sum();
                        solid + gaps
                    })
                    .collect()
            })
            .collect();
        let gram: Vec<Vec<f64>> = (0..size)
            .map(|row| {
                (0..size)
                    .map(|col| inner(&fields[row], &fields[col]))
                    .collect()
            })
            .collect();
        self.deficit = least_ritz_value(&stiffness, &gram).map_or(0.0, |least| (-least).max(0.0));
    }

    /// The motion that carries the body further than its size, if
    /// `correction` (3 per node) does: the least-squares rigid motion of the
    /// correction over the body's nodes at `points`, as a twist (velocity,
    /// angular velocity × size) when it moves one of them more than the
    /// body's size.
    pub(crate) fn flight(&self, correction: &[f64], points: &[[f64; 3]]) -> Option<UnheldMotion> {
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
        let reach = self
            .nodes
            .iter()
            .map(|&node| {
                let arm: [f64; 3] = std::array::from_fn(|axis| points[node][axis] - centroid[axis]);
                let turn = cross(spin, arm);
                let moved: [f64; 3] = std::array::from_fn(|axis| velocity[axis] + turn[axis]);
                dot(moved, moved).sqrt()
            })
            .fold(0.0, f64::max);
        (reach > self.size).then(|| {
            LooseBody::motion([
                velocity[0],
                velocity[1],
                velocity[2],
                spin[0] * self.size,
                spin[1] * self.size,
                spin[2] * self.size,
            ])
        })
    }

    /// The displacement field (3 per node, `count` in all) of the rigid
    /// motion `twist` (velocity, angular velocity × size) of the body at
    /// `points`, zero on the supported DOFs.
    fn motion_field(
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

/// The least λ with K·v = λ·N·v, `stiffness` K symmetric and `gram` N
/// symmetric positive definite: the least eigenvalue of L⁻¹ K L⁻ᵀ, N = L Lᵀ.
/// `None` without motions, or where N is not positive definite.
fn least_ritz_value(stiffness: &[Vec<f64>], gram: &[Vec<f64>]) -> Option<f64> {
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
    // C = L⁻¹ K L⁻ᵀ, by forward substitution on the columns and then rows.
    let solve = |rhs: &[f64]| -> Vec<f64> {
        let mut out = vec![0.0; size];
        for row in 0..size {
            let sum: f64 = (0..row).map(|k| lower[row][k] * out[k]).sum();
            out[row] = (rhs[row] - sum) / lower[row][row];
        }
        out
    };
    let half: Vec<Vec<f64>> = stiffness.iter().map(|row| solve(row)).collect();
    let columns: Vec<Vec<f64>> = (0..size)
        .map(|col| solve(&half.iter().map(|row| row[col]).collect::<Vec<f64>>()))
        .collect();
    let reduced: Vec<Vec<f64>> = (0..size)
        .map(|row| {
            (0..size)
                .map(|col| f64::midpoint(columns[row][col], columns[col][row]))
                .collect()
        })
        .collect();
    Some(
        jacobi_eigenvalues(reduced)
            .into_iter()
            .fold(f64::INFINITY, f64::min),
    )
}

/// The eigenvalues of the symmetric `matrix`, by cyclic Jacobi rotations
/// until the off-diagonal part is round-off (Golub & Van Loan, *Matrix
/// Computations*, 4th ed., §8.5.3, not openly available; the method as
/// written out at <https://en.wikipedia.org/wiki/Jacobi_eigenvalue_algorithm>).
fn jacobi_eigenvalues(mut matrix: Vec<Vec<f64>>) -> Vec<f64> {
    let order = matrix.len();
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
                for row in &mut matrix {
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
    (0..order).map(|index| matrix[index][index]).collect()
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
        let spring = body.spring(tangent);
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
pub(crate) fn stabilised(bodies: &[LooseBody], tangent: &CsrMatrix) -> Option<CsrMatrix> {
    if bodies.is_empty() {
        return None;
    }
    let mut stiffened = tangent.clone();
    for body in bodies {
        let spring = body.spring(tangent);
        for &node in &body.nodes {
            for axis in 0..3 {
                let at = stiffened.diagonal_position(3 * node + axis);
                stiffened.values_mut()[at] += spring;
            }
        }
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
        let held = holding(body, points, conditions, supports);
        let now = unheld_part(body.resultant_of(free, points), &held);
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
    let mut basis: Vec<[f64; 6]> = Vec::new();
    for wrench in pressures.chain(reactions) {
        if basis.len() == 6 {
            break;
        }
        let length = norm(&wrench);
        if length == 0.0 {
            continue;
        }
        let rest = unheld_part(wrench, &basis);
        let left = norm(&rest);
        if left > FREE_TOLERANCE * length {
            basis.push(rest.map(|value| value / left));
        }
    }
    basis
}

fn norm(values: &[f64]) -> f64 {
    values.iter().map(|value| value * value).sum::<f64>().sqrt()
}

fn dot(lhs: [f64; 3], rhs: [f64; 3]) -> f64 {
    lhs[0] * rhs[0] + lhs[1] * rhs[1] + lhs[2] * rhs[2]
}
