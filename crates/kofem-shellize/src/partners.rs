// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Distributing-coupling partner search shared by the shell↔solid seam and the
//! tie connections: which solid nodes each reference node ties to.

use crate::coupling_set::{CouplingKind, CouplingSet};
use crate::error::ShellizeError;
use crate::geometry::{cross, dist2, dot, norm, sub, Vec3};
use crate::grid::SpatialGrid;
use kofem_fem::count_as_f64;

/// Distance a coupling reference may reach to find its solid partners. It has
/// to span at least one solid element, otherwise a seam node on a coarse mesh
/// finds fewer than the three partners an RBE3/MPC needs.
#[must_use]
pub fn partner_search_radius(median_edge: f64, floor: f64) -> f64 {
    (2.0 * median_edge).max(floor).max(1e-9)
}

#[derive(Debug, Clone, Copy)]
struct Candidate {
    node: usize,
    distance2: f64,
}

/// Pick at most `budget` candidates, keeping the PATCH WIDE: the nearest first
/// (the MPC tie needs it), then repeatedly the candidate farthest from all
/// chosen so far (farthest-point sampling). The `budget` nearest would shrink
/// the patch with the element size and drive the RBE3 inertia toward its
/// singular limit as the mesh is refined.
fn spread_patch(
    candidates: &[Candidate],
    budget: usize,
    point: &impl Fn(usize) -> Vec3,
) -> Vec<usize> {
    if candidates.len() <= budget {
        return candidates.iter().map(|candidate| candidate.node).collect();
    }
    let Some(nearest) = candidates.iter().copied().reduce(|best, next| {
        if best.distance2 <= next.distance2 {
            best
        } else {
            next
        }
    }) else {
        return Vec::new();
    };
    let mut chosen = vec![nearest.node];
    let rest: Vec<usize> = candidates
        .iter()
        .map(|candidate| candidate.node)
        .filter(|&node| node != nearest.node)
        .collect();
    let mut separation: Vec<f64> = rest
        .iter()
        .map(|&node| dist2(point(node), point(nearest.node)))
        .collect();
    while chosen.len() < budget {
        let mut best: Option<usize> = None;
        for (i, &value) in separation.iter().enumerate() {
            let threshold = best.map_or(-1.0, |index| separation[index]);
            if value > threshold {
                best = Some(i);
            }
        }
        let Some(best) = best else { break };
        let picked = rest[best];
        chosen.push(picked);
        separation[best] = -1.0; // never picked again
        for (i, value) in separation.iter_mut().enumerate() {
            if *value >= 0.0 {
                *value = value.min(dist2(point(rest[i]), point(picked)));
            }
        }
    }
    chosen
}

/// Whether the nodes span a surface: their inertia about their centroid,
/// H = Σ (|dᵢ|² I − dᵢ dᵢᵀ), is not singular, by the test kofem-fem's
/// distributing coupling applies (`invert` in
/// `crates/kofem-fem/src/coupling.rs`): det H > 10⁻¹² (tr H / 3)³. A patch on
/// one line cannot measure the spin about its line, and a reference node off
/// the line would lose a force's moment about it.
fn spans_a_surface(nodes: &[usize], point: &impl Fn(usize) -> Vec3) -> bool {
    if nodes.is_empty() {
        return false;
    }
    let count = count_as_f64(nodes.len());
    let mut centroid = [0.0; 3];
    for &node in nodes {
        for (axis, value) in centroid.iter_mut().enumerate() {
            *value += point(node)[axis] / count;
        }
    }
    let mut inertia = [[0.0; 3]; 3];
    for &node in nodes {
        let offset = sub(point(node), centroid);
        let squared = dot(offset, offset);
        for (row, line) in inertia.iter_mut().enumerate() {
            for (column, value) in line.iter_mut().enumerate() {
                let identity = if row == column { squared } else { 0.0 };
                *value += identity - offset[row] * offset[column];
            }
        }
    }
    let determinant = dot(inertia[0], cross(inertia[1], inertia[2]));
    let trace = inertia[0][0] + inertia[1][1] + inertia[2][2];
    determinant.is_finite() && determinant > 1e-12 * (trace / 3.0).powi(3)
}

/// The chosen patch, made to span a surface where the candidates do: a
/// spread sample can land on one line, so its last node gives way to the
/// candidate farthest off the line through its first node and the node
/// farthest from that. `None` when the candidates lie on one line.
fn surface_patch(
    chosen: Vec<usize>,
    candidates: &[Candidate],
    point: &impl Fn(usize) -> Vec3,
) -> Option<Vec<usize>> {
    if spans_a_surface(&chosen, point) {
        return Some(chosen);
    }
    let first = point(*chosen.first()?);
    let far = chosen
        .iter()
        .map(|&node| point(node))
        .max_by(|lhs, rhs| dist2(*lhs, first).total_cmp(&dist2(*rhs, first)))?;
    let axis = sub(far, first);
    let off_line = |node: usize| norm(cross(sub(point(node), first), axis));
    let widest = candidates
        .iter()
        .map(|candidate| candidate.node)
        .filter(|node| !chosen.contains(node))
        .max_by(|&lhs, &rhs| off_line(lhs).total_cmp(&off_line(rhs)))?;
    let mut patch = chosen;
    let last = patch.len() - 1;
    patch[last] = widest;
    spans_a_surface(&patch, point).then_some(patch)
}

/// Distributing couplings: every reference node with ≥ 3 solid nodes within
/// `radius` that span a surface ties to (at most `max_coupled_nodes` of,
/// chosen for spread and to span a surface) them. The RBE3 expansion is
/// quadratic in the partner count, so the budget keeps a fine mesh from
/// dominating the solve.
///
/// # Errors
/// A radius that is not positive and finite.
pub fn auto_detect_couplings(
    point: &impl Fn(usize) -> Vec3,
    solid_nodes: &[usize],
    references: &[usize],
    radius: f64,
    max_coupled_nodes: usize,
) -> Result<CouplingSet, ShellizeError> {
    let grid = SpatialGrid::new(solid_nodes.iter().copied(), point, radius)?;
    let radius2 = radius * radius;
    let mut coupling = CouplingSet::default();
    for &reference in references {
        let position = point(reference);
        let near: Vec<Candidate> = grid
            .candidates(position, 1, 0)
            .map(|node| Candidate {
                node,
                distance2: dist2(position, point(node)),
            })
            .filter(|candidate| candidate.distance2 <= radius2)
            .collect();
        if near.len() < 3 {
            continue;
        }
        let spread = spread_patch(&near, max_coupled_nodes, point);
        if let Some(partners) = surface_patch(spread, &near, point) {
            coupling.push_unweighted(reference, &partners, CouplingKind::Distributing);
        }
    }
    Ok(coupling)
}
