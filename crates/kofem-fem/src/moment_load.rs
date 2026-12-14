// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A moment on faces, as work-equivalent nodal loads (KOF-626).
//!
//! The moment M acts on the selected faces as the linear traction of a rigid
//! rotation about their area centroid c,
//!
//! ```text
//! t(x) = ω × r,  r = x − c,  J·ω = M,  J = ∫ (|r|²·I − r·rᵀ) dS
//! ```
//!
//! J is the faces' polar inertia tensor, so `∫ r × t dS = J·ω = M` and
//! `∫ t dS = ω × ∫ r dS = 0`. On an end face of a beam it is the bending stress
//! σ = M·y / I and the torsion stress τ = T·r / J of the hand calculation.
//! Each node takes `f_a = ∫ N_a·t dS`, integrated over the faces with their own
//! shape functions, so a node gets the share of the traction that the area it
//! carries sees. The integrals are sums over quadrature points, and the
//! centroid, J and the forces use the same points with `x = Σ N_a·x_a`, so
//! the forces sum to M and to zero net force to round-off, whatever the rule.
//!
//! Faces along a straight line (a shell edge) have no lever arm for a twist
//! about the line: J is singular along it. That component goes onto the
//! rotations of the line's nodes, shared by the length each carries
//! (`∫ N_a ds / L`); the rest is a traction as above. A lone node takes the
//! whole moment on its rotations. A solid node has no rotations, so on a
//! solid face only the traction is allowed, which a face with area always is.
//!
//! The eigenvectors of J come from the cyclic Jacobi method (G. H. Golub and
//! C. F. Van Loan, Matrix Computations, 4th ed., § 8.5, 2013; closed). The
//! triangle rule is Dunavant's degree-5 rule ([`crate::mortar`]).

use std::collections::BTreeMap;

use crate::error::FemError;
use crate::mesh::{cross, dot, sub};
use crate::mortar::DUNAVANT_7;

/// A J eigenvalue below this fraction of `∫|r|² dS` counts as zero: the faces
/// lie along that axis. A shell edge's mid-surface nodes stray from the
/// straight line by a few hundredths of a millimetre, and lever arms that
/// small would turn the twist into enormous forces.
const ALONG_AXIS: f64 = 1e-6;

/// One quadrature point of the loaded faces: its weight (the area or length
/// it stands for) and the shape function value of each node there.
#[derive(Debug, Clone)]
pub struct MomentSample {
    pub weight: f64,
    pub shapes: Vec<(u32, f64)>,
}

/// Nodal loads of a moment, sorted by node: forces, and moments on the
/// rotations of nodes on a line along part of the moment.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct MomentDistribution {
    pub forces: Vec<(u32, [f64; 3])>,
    pub moments: Vec<(u32, [f64; 3])>,
}

/// The nodal loads of `moment` (N·mm) over the faces `samples` integrate,
/// with node coordinates from `points`.
///
/// # Errors
/// [`FemError::MomentLoad`] for a non-finite moment, no samples, a node out
/// of range, or faces with no area or length.
pub fn distribute_moment(
    moment: [f64; 3],
    samples: &[MomentSample],
    points: &[[f64; 3]],
) -> Result<MomentDistribution, FemError> {
    if !moment.iter().all(|value| value.is_finite()) {
        return Err(FemError::MomentLoad {
            reason: "a component of the moment is not a finite number",
        });
    }
    if samples
        .iter()
        .flat_map(|sample| &sample.shapes)
        .any(|&(node, _)| node as usize >= points.len())
    {
        return Err(FemError::MomentLoad {
            reason: "a face names a node the mesh does not have",
        });
    }
    let located: Vec<([f64; 3], &MomentSample)> = samples
        .iter()
        .map(|sample| {
            let mut point = [0.0; 3];
            for &(node, shape) in &sample.shapes {
                for (axis, coordinate) in point.iter_mut().enumerate() {
                    *coordinate += shape * points[node as usize][axis];
                }
            }
            (point, sample)
        })
        .collect();
    let measure: f64 = samples.iter().map(|sample| sample.weight).sum();
    if measure.is_nan() || measure <= 0.0 {
        return Err(FemError::MomentLoad {
            reason: "the selected faces have no area or length to spread the moment over",
        });
    }
    let mut centroid = [0.0; 3];
    for (point, sample) in &located {
        for axis in 0..3 {
            centroid[axis] += sample.weight * point[axis] / measure;
        }
    }

    let mut inertia = [[0.0; 3]; 3];
    let mut spread = 0.0;
    for (point, sample) in &located {
        let arm = sub(*point, centroid);
        let squared = dot(arm, arm);
        spread += sample.weight * squared;
        for row in 0..3 {
            for col in 0..3 {
                let identity = if row == col { squared } else { 0.0 };
                inertia[row][col] += sample.weight * (identity - arm[row] * arm[col]);
            }
        }
    }
    if spread.is_nan() || spread <= 0.0 {
        return Err(FemError::MomentLoad {
            reason: "the selected faces' nodes all coincide, so the moment has no lever arm",
        });
    }

    // ω = J⁺·M over the axes with a lever arm; the rest is a twist about a
    // line the faces lie along.
    let (values, vectors) = symmetric_eigen(inertia);
    let mut rate = [0.0; 3];
    let mut twist = [0.0; 3];
    for (value, vector) in values.iter().zip(&vectors) {
        let along = dot(moment, *vector);
        if *value > ALONG_AXIS * spread {
            for axis in 0..3 {
                rate[axis] += along / value * vector[axis];
            }
        } else {
            for axis in 0..3 {
                twist[axis] += along * vector[axis];
            }
        }
    }

    let mut forces: BTreeMap<u32, [f64; 3]> = BTreeMap::new();
    let mut moments: BTreeMap<u32, [f64; 3]> = BTreeMap::new();
    let twisted = twist.iter().any(|&value| value != 0.0);
    for (point, sample) in &located {
        let traction = cross(rate, sub(*point, centroid));
        for &(node, shape) in &sample.shapes {
            let force = forces.entry(node).or_insert([0.0; 3]);
            for axis in 0..3 {
                force[axis] += sample.weight * shape * traction[axis];
            }
            if twisted {
                let share = sample.weight * shape / measure;
                let nodal = moments.entry(node).or_insert([0.0; 3]);
                for axis in 0..3 {
                    nodal[axis] += share * twist[axis];
                }
            }
        }
    }
    Ok(MomentDistribution {
        forces: forces.into_iter().collect(),
        moments: moments.into_iter().collect(),
    })
}

/// The nodal loads of `moment` on faces of linear elements: shell facets
/// (3 nodes), shell edges (2 nodes), or one node alone, which takes the
/// whole moment on its rotations.
///
/// # Errors
/// [`FemError::MomentLoad`] for faces of other sizes, a mix of a lone node
/// and other faces, and whatever [`distribute_moment`] refuses.
pub fn moment_on_linear_faces(
    moment: [f64; 3],
    faces: &[&[u32]],
    points: &[[f64; 3]],
) -> Result<MomentDistribution, FemError> {
    if let [[node]] = faces {
        if *node as usize >= points.len() {
            return Err(FemError::MomentLoad {
                reason: "a face names a node the mesh does not have",
            });
        }
        return Ok(MomentDistribution {
            forces: Vec::new(),
            moments: vec![(*node, moment)],
        });
    }
    let mut samples = Vec::new();
    for face in faces {
        let corners = |nodes: &[u32]| -> Result<Vec<[f64; 3]>, FemError> {
            nodes
                .iter()
                .map(|&node| {
                    points
                        .get(node as usize)
                        .copied()
                        .ok_or(FemError::MomentLoad {
                            reason: "a face names a node the mesh does not have",
                        })
                })
                .collect()
        };
        match face {
            [first, second, third] => {
                let at = corners(&[*first, *second, *third])?;
                let doubled = cross(sub(at[1], at[0]), sub(at[2], at[0]));
                let area = 0.5 * dot(doubled, doubled).sqrt();
                samples.extend(triangle_samples([*first, *second, *third], None, area));
            }
            [first, second] => {
                let at = corners(&[*first, *second])?;
                let edge = sub(at[1], at[0]);
                samples.extend(segment_samples([*first, *second], dot(edge, edge).sqrt()));
            }
            _ => {
                return Err(FemError::MomentLoad {
                    reason: "a moment acts on shell facets (3 nodes), shell edges (2 nodes) \
                             or a single node",
                })
            }
        }
    }
    distribute_moment(moment, &samples, points)
}

/// Dunavant's degree-5 points on a triangle of `area`, with the shape
/// functions of its corners, or (with `edges`, the nodes on edges 0–1, 1–2
/// and 0–2) of its six quadratic nodes.
pub(crate) fn triangle_samples(
    corners: [u32; 3],
    edges: Option<[u32; 3]>,
    area: f64,
) -> Vec<MomentSample> {
    DUNAVANT_7
        .iter()
        .map(|&[first, second, third, weight]| {
            let shapes = match edges {
                None => vec![
                    (corners[0], first),
                    (corners[1], second),
                    (corners[2], third),
                ],
                Some(edges) => vec![
                    (corners[0], first * (2.0 * first - 1.0)),
                    (corners[1], second * (2.0 * second - 1.0)),
                    (corners[2], third * (2.0 * third - 1.0)),
                    (edges[0], 4.0 * first * second),
                    (edges[1], 4.0 * second * third),
                    (edges[2], 4.0 * first * third),
                ],
            };
            MomentSample {
                weight: weight * area,
                shapes,
            }
        })
        .collect()
}

/// The two Gauss–Legendre points of a straight segment of `length`, with the
/// linear shape functions of its ends: exact for the cubic integrands here.
fn segment_samples(ends: [u32; 2], length: f64) -> Vec<MomentSample> {
    let offset = 0.5 / 3.0_f64.sqrt();
    [0.5 - offset, 0.5 + offset]
        .into_iter()
        .map(|along| MomentSample {
            weight: 0.5 * length,
            shapes: vec![(ends[0], 1.0 - along), (ends[1], along)],
        })
        .collect()
}

/// Eigenvalues and unit eigenvectors of a symmetric 3 × 3 matrix, by cyclic
/// Jacobi rotations until the off-diagonal part vanishes to round-off.
fn symmetric_eigen(matrix: [[f64; 3]; 3]) -> ([f64; 3], [[f64; 3]; 3]) {
    let mut reduced = matrix;
    // Columns of `basis` are the eigenvectors.
    let mut basis = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
    let scale: f64 = matrix.iter().flatten().map(|value| value * value).sum();
    for _ in 0..64 {
        let off = 2.0
            * (reduced[0][1] * reduced[0][1]
                + reduced[0][2] * reduced[0][2]
                + reduced[1][2] * reduced[1][2]);
        if off <= f64::EPSILON * f64::EPSILON * scale {
            break;
        }
        for (first, second) in [(0, 1), (0, 2), (1, 2)] {
            let coupling = reduced[first][second];
            if coupling == 0.0 {
                continue;
            }
            let theta = (reduced[second][second] - reduced[first][first]) / (2.0 * coupling);
            let tangent = theta.signum() / (theta.abs() + theta.mul_add(theta, 1.0).sqrt());
            let cosine = 1.0 / tangent.mul_add(tangent, 1.0).sqrt();
            let sine = tangent * cosine;
            let rotate = |row: &mut [f64; 3]| {
                let (along_first, along_second) = (row[first], row[second]);
                row[first] = cosine * along_first - sine * along_second;
                row[second] = sine * along_first + cosine * along_second;
            };
            // A ← Rᵀ·A·R: the columns, then the rows; the basis ← basis·R.
            reduced.iter_mut().for_each(rotate);
            let (first_row, second_row) = (reduced[first], reduced[second]);
            reduced[first] =
                std::array::from_fn(|col| cosine * first_row[col] - sine * second_row[col]);
            reduced[second] =
                std::array::from_fn(|col| sine * first_row[col] + cosine * second_row[col]);
            basis.iter_mut().for_each(rotate);
        }
    }
    let values = [reduced[0][0], reduced[1][1], reduced[2][2]];
    let vectors = [0, 1, 2].map(|col| [basis[0][col], basis[1][col], basis[2][col]]);
    (values, vectors)
}
