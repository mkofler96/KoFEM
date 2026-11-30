// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Patch recovery of a shell field at the nodes (KOF-532): superconvergent
//! patch recovery (Zienkiewicz and Zhu, "The superconvergent patch recovery
//! and a posteriori error estimates", IJNME 33, 1992, not openly available;
//! described openly in Guo and Zhang, "Recovery techniques for finite element
//! methods", 2024, <https://arxiv.org/abs/2412.03787>, Section 1 and
//! Eqs. 3.1–3.3).
//!
//! A facet's stress is most accurate at its centroid; its corner values
//! scatter about it, so a node where few facets meet (on a free edge or a
//! symmetry cut) inherits their scatter in a plain average. Here each shell
//! node takes a linear least-squares fit, a + b·u + c·w in the tangent plane,
//! to the centroid values of a patch of facets around it, evaluated at the
//! node:
//!
//! - The patch is the node's facets, grown ring by ring until the fit is
//!   unique (Guo and Zhang, Eqs. 3.1–3.2).
//! - A node on the edge of its sheet takes the union of the patches of its
//!   interior neighbours (Eq. 3.3).
//! - A patch grows only through edges where the facets form one smooth
//!   surface ([`FEATURE_ANGLE_DEG`], as for the drilling axes), so it never
//!   reaches across a fold; a node on a fold weighs its sheets' values by
//!   their facets' volumes.
//! - A sheet too small for any unique fit keeps the volume-weighted average.
//!
//! Nodes that a solid element uses keep the volume-weighted average of
//! [`nodal_average`].

use std::collections::{BTreeSet, HashMap};

use crate::error::FemError;
use crate::field_statistics::{
    average_to_nodes, check_elements, check_finite, invalid, nodal_average, weighted_elements,
    ElementMesh,
};
use crate::mesh::{cross, dot, sub};
use crate::shell::normals::FEATURE_ANGLE_DEG;

/// How an element field reaches the nodes of the triangles in
/// [`ElementMesh::shell_triangles`]: a shell's facets are recovered, a 2D
/// model's plane triangles averaged. The caller knows which the triangles
/// are; nodes of solid elements are averaged either way.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FacetNodes {
    /// The volume-weighted average of [`nodal_average`].
    Averaged,
    /// Patch recovery, as [`nodal_recovery`].
    Recovered,
}

/// An element field at the nodes: shell nodes by patch recovery, from one
/// value per facet taken at its centroid; nodes of solid elements by the
/// volume-weighted average of [`nodal_average`]. `values` holds one value per
/// element, tetrahedra first, then hexahedra, then shell facets.
///
/// # Errors
/// As [`nodal_average`].
pub fn nodal_recovery(elements: &ElementMesh<'_>, values: &[f64]) -> Result<Vec<f64>, FemError> {
    let averaged = nodal_average(elements, values)?;
    let facet_count = elements.shell_triangles.len() / 3;
    let first_facet = values.len() - facet_count;
    let centroid = &values[first_facet..];
    recover(elements, averaged, centroid, |facet, _| centroid[facet])
}

/// As [`nodal_recovery`], for one value per element node: `values` holds each
/// element's node values in its node order, the elements in family order. A
/// facet's centroid value is the mean of its corners', exact for a field that
/// is linear over the facet, as a shell's stress components are.
///
/// # Errors
/// As [`crate::nodal_average_corners`].
pub fn nodal_recovery_corners(
    elements: &ElementMesh<'_>,
    values: &[f64],
) -> Result<Vec<f64>, FemError> {
    let node_count = check_elements(elements)?;
    let weighted = weighted_elements(elements)?;
    let mut offsets = Vec::with_capacity(weighted.len());
    let mut corners = 0;
    for (nodes, _) in &weighted {
        offsets.push(corners);
        corners += nodes.len();
    }
    if values.len() != corners {
        return Err(invalid(format!(
            "{} values for {corners} element nodes",
            values.len()
        )));
    }
    check_finite("element node", values)?;
    let averaged = average_to_nodes(node_count, &weighted, 0..weighted.len(), |element, k| {
        values[offsets[element] + k]
    })
    .0;
    let facet_count = elements.shell_triangles.len() / 3;
    let first_facet = weighted.len() - facet_count;
    let corner = |facet: usize, k: usize| values[offsets[first_facet + facet] + k];
    let centroid: Vec<f64> = (0..facet_count)
        .map(|facet| (corner(facet, 0) + corner(facet, 1) + corner(facet, 2)) / 3.0)
        .collect();
    recover(elements, averaged, &centroid, corner)
}

/// The shell facets of a mesh: corners, unit normals, centroids, volumes, and
/// which facets meet at each node and along each edge.
struct Facets {
    nodes: Vec<[u32; 3]>,
    normals: Vec<[f64; 3]>,
    centroids: Vec<[f64; 3]>,
    volumes: Vec<f64>,
    at_node: Vec<Vec<usize>>,
    at_edge: HashMap<(u32, u32), Vec<usize>>,
    smooth: f64,
}

fn edge(first: u32, second: u32) -> (u32, u32) {
    (first.min(second), first.max(second))
}

impl Facets {
    fn new(elements: &ElementMesh<'_>, node_count: usize, volumes: Vec<f64>) -> Self {
        let point = |node: u32| {
            let at = 3 * node as usize;
            [
                elements.points[at],
                elements.points[at + 1],
                elements.points[at + 2],
            ]
        };
        let nodes: Vec<[u32; 3]> = elements.shell_triangles.as_chunks::<3>().0.to_vec();
        let mut normals = Vec::with_capacity(nodes.len());
        let mut centroids = Vec::with_capacity(nodes.len());
        let mut at_node = vec![Vec::new(); node_count];
        let mut at_edge: HashMap<(u32, u32), Vec<usize>> = HashMap::new();
        for (facet, corners) in nodes.iter().enumerate() {
            let [first, second, third] = corners.map(point);
            let normal = cross(sub(second, first), sub(third, first));
            let length = dot(normal, normal).sqrt();
            normals.push(normal.map(|component| component / length));
            centroids.push([0, 1, 2].map(|axis| (first[axis] + second[axis] + third[axis]) / 3.0));
            for (k, &node) in corners.iter().enumerate() {
                at_node[node as usize].push(facet);
                at_edge
                    .entry(edge(node, corners[(k + 1) % 3]))
                    .or_default()
                    .push(facet);
            }
        }
        Self {
            nodes,
            normals,
            centroids,
            volumes,
            at_node,
            at_edge,
            smooth: FEATURE_ANGLE_DEG.to_radians().cos(),
        }
    }

    /// Whether two facets form one smooth surface, whatever their winding.
    fn smooth_pair(&self, first: usize, second: usize) -> bool {
        dot(self.normals[first], self.normals[second]).abs() >= self.smooth
    }

    /// The facets joined to `facet` through a shared edge on one smooth
    /// surface.
    fn smooth_neighbours(&self, facet: usize) -> impl Iterator<Item = usize> + '_ {
        let corners = self.nodes[facet];
        (0..3).flat_map(move |k| {
            self.at_edge[&edge(corners[k], corners[(k + 1) % 3])]
                .iter()
                .copied()
                .filter(move |&other| other != facet && self.smooth_pair(facet, other))
        })
    }

    /// The facets at `node`, split into the sheets that meet there: facets
    /// joined through smooth edges at the node.
    fn groups_at(&self, node: u32) -> Vec<Vec<usize>> {
        let facets = &self.at_node[node as usize];
        let mut group_of = vec![usize::MAX; facets.len()];
        let mut groups: Vec<Vec<usize>> = Vec::new();
        for start in 0..facets.len() {
            if group_of[start] != usize::MAX {
                continue;
            }
            group_of[start] = groups.len();
            let mut members = vec![facets[start]];
            let mut next = 0;
            while next < members.len() {
                let facet = members[next];
                next += 1;
                for (slot, &other) in facets.iter().enumerate() {
                    let shares_edge = self.nodes[facet]
                        .iter()
                        .any(|&corner| corner != node && self.nodes[other].contains(&corner));
                    if group_of[slot] == usize::MAX && shares_edge && self.smooth_pair(facet, other)
                    {
                        group_of[slot] = groups.len();
                        members.push(other);
                    }
                }
            }
            groups.push(members);
        }
        groups
    }

    /// Whether `node` lies on the edge of the sheet `group`: an edge at the
    /// node that only one of the group's facets uses.
    fn on_edge(&self, node: u32, group: &[usize]) -> bool {
        let mut uses: HashMap<u32, usize> = HashMap::new();
        for &facet in group {
            for &corner in &self.nodes[facet] {
                if corner != node {
                    *uses.entry(corner).or_default() += 1;
                }
            }
        }
        uses.values().any(|&count| count == 1)
    }

    /// The node's first patch in the sheet `group` (Guo and Zhang, Eqs. 3.1
    /// and 3.3): the group itself at an interior node; at a node on the
    /// sheet's edge, the groups of its interior neighbours that share a
    /// facet with it.
    fn first_patch(&self, node: u32, group: &[usize]) -> BTreeSet<usize> {
        let mut patch: BTreeSet<usize> = group.iter().copied().collect();
        if !self.on_edge(node, group) {
            return patch;
        }
        let neighbours: BTreeSet<u32> = group
            .iter()
            .flat_map(|&facet| self.nodes[facet])
            .filter(|&other| other != node)
            .collect();
        for neighbour in neighbours {
            for other_group in self.groups_at(neighbour) {
                if other_group.iter().any(|facet| group.contains(facet))
                    && !self.on_edge(neighbour, &other_group)
                {
                    patch.extend(other_group);
                }
            }
        }
        patch
    }

    /// The patch grown by one ring within its sheet: the facets that share a
    /// node with it and join it through smooth edges.
    fn grow(&self, patch: &BTreeSet<usize>) -> BTreeSet<usize> {
        let reach: BTreeSet<usize> = patch
            .iter()
            .flat_map(|&facet| self.nodes[facet])
            .flat_map(|node| self.at_node[node as usize].iter().copied())
            .collect();
        let mut grown = patch.clone();
        let mut frontier: Vec<usize> = patch.iter().copied().collect();
        while let Some(facet) = frontier.pop() {
            for other in self.smooth_neighbours(facet) {
                if reach.contains(&other) && grown.insert(other) {
                    frontier.push(other);
                }
            }
        }
        grown
    }

    /// The linear fit a + b·u + c·w to the centroid values of `patch`, in
    /// the tangent plane of the sheet `group` at `origin`, evaluated there;
    /// `None` when the centroids do not determine a unique fit: fewer
    /// centroids than terms (Guo and Zhang, Remark 3.1), or all on a line.
    fn fit(
        &self,
        origin: [f64; 3],
        group: &[usize],
        patch: &BTreeSet<usize>,
        centroid: &[f64],
    ) -> Option<f64> {
        if patch.len() < FIT_TERMS {
            return None;
        }
        let lead = self.normals[group[0]];
        let mut normal = [0.0; 3];
        for &facet in group {
            let sign = dot(self.normals[facet], lead).signum();
            for (total, component) in normal.iter_mut().zip(self.normals[facet]) {
                *total += sign * self.volumes[facet] * component;
            }
        }
        let mut helper = [0.0; 3];
        let least = [1, 2].into_iter().fold(0, |best, axis| {
            if normal[axis].abs() < normal[best].abs() {
                axis
            } else {
                best
            }
        });
        helper[least] = 1.0;
        let first = unit(cross(normal, helper));
        let second = unit(cross(normal, first));
        let offsets: Vec<(f64, f64, f64)> = patch
            .iter()
            .map(|&facet| {
                let offset = sub(self.centroids[facet], origin);
                (dot(offset, first), dot(offset, second), centroid[facet])
            })
            .collect();
        let reach = offsets
            .iter()
            .map(|&(along, across, _)| along.hypot(across))
            .fold(0.0, f64::max);
        if reach <= 0.0 {
            return None;
        }
        // Coordinates over the patch's reach keep the normal equations well
        // conditioned at any mesh size.
        let mut matrix = [[0.0; 3]; 3];
        let mut rhs = [0.0; 3];
        for &(along, across, value) in &offsets {
            let terms = [1.0, along / reach, across / reach];
            for ((row, entry), &term) in matrix.iter_mut().zip(&mut rhs).zip(&terms) {
                *entry += term * value;
                for (cell, &other) in row.iter_mut().zip(&terms) {
                    *cell += term * other;
                }
            }
        }
        solve_spd(&matrix, rhs).map(|[constant, _, _]| constant)
    }
}

/// The terms of the linear fit: a constant and the two tangent coordinates.
const FIT_TERMS: usize = 3;

fn unit(vector: [f64; 3]) -> [f64; 3] {
    let length = dot(vector, vector).sqrt();
    vector.map(|component| component / length)
}

/// Solve the symmetric positive definite `matrix · solution = rhs` by
/// Cholesky; `None` when the matrix is singular to rounding.
fn solve_spd(matrix: &[[f64; 3]; 3], rhs: [f64; 3]) -> Option<[f64; 3]> {
    // A pivot within the rounding of an order-3 factorisation of the trace:
    // the samples do not determine every term.
    let floor = 3.0 * f64::EPSILON * (matrix[0][0] + matrix[1][1] + matrix[2][2]);
    let mut lower = [[0.0; 3]; 3];
    for column in 0..3 {
        let done: f64 = lower[column][..column]
            .iter()
            .map(|value| value * value)
            .sum();
        let pivot = matrix[column][column] - done;
        if pivot.is_nan() || pivot <= floor {
            return None;
        }
        let root = pivot.sqrt();
        lower[column][column] = root;
        let pivot_row = lower[column];
        for (target, source) in lower.iter_mut().zip(matrix).skip(column + 1) {
            let partial: f64 = target[..column]
                .iter()
                .zip(&pivot_row[..column])
                .map(|(left, right)| left * right)
                .sum();
            target[column] = (source[column] - partial) / root;
        }
    }
    let mut solution = [0.0; 3];
    for (row, values) in lower.iter().enumerate() {
        let partial: f64 = values[..row]
            .iter()
            .zip(&solution[..row])
            .map(|(left, right)| left * right)
            .sum();
        solution[row] = (rhs[row] - partial) / values[row];
    }
    for row in (0..3).rev() {
        let partial: f64 = (row + 1..3)
            .map(|later| lower[later][row] * solution[later])
            .sum();
        solution[row] = (solution[row] - partial) / lower[row][row];
    }
    Some(solution)
}

/// Replace the average at every node that only shell facets use by its patch
/// recovery. `centroid` holds each facet's centroid value, `corner(facet,
/// k)` its value at its k-th corner for a sheet too small to fit.
fn recover(
    elements: &ElementMesh<'_>,
    mut averaged: Vec<f64>,
    centroid: &[f64],
    corner: impl Fn(usize, usize) -> f64,
) -> Result<Vec<f64>, FemError> {
    let facet_count = elements.shell_triangles.len() / 3;
    if facet_count == 0 {
        return Ok(averaged);
    }
    let node_count = averaged.len();
    let weighted = weighted_elements(elements)?;
    let first_facet = weighted.len() - facet_count;
    let mut solid_node = vec![false; node_count];
    for (nodes, _) in &weighted[..first_facet] {
        for &node in *nodes {
            solid_node[node as usize] = true;
        }
    }
    let volumes = weighted[first_facet..]
        .iter()
        .map(|&(_, volume)| volume)
        .collect();
    let facets = Facets::new(elements, node_count, volumes);
    for node in 0..node_count {
        if solid_node[node] || facets.at_node[node].is_empty() {
            continue;
        }
        let id =
            u32::try_from(node).map_err(|_| invalid(format!("node {node} is out of range")))?;
        let origin = [0, 1, 2].map(|axis| elements.points[3 * node + axis]);
        let mut sum = 0.0;
        let mut weight = 0.0;
        for group in facets.groups_at(id) {
            let mut patch = facets.first_patch(id, &group);
            let value = loop {
                if let Some(value) = facets.fit(origin, &group, &patch, centroid) {
                    break value;
                }
                let grown = facets.grow(&patch);
                if grown.len() == patch.len() {
                    // Too few facets for a unique fit: the group's average.
                    let (total, volume) =
                        group.iter().fold((0.0, 0.0), |(total, volume), &facet| {
                            let k = facets.nodes[facet]
                                .iter()
                                .position(|&other| other == id)
                                .unwrap_or_else(|| unreachable!("facet {facet} is at node {node}"));
                            let share = facets.volumes[facet];
                            (total + share * corner(facet, k), volume + share)
                        });
                    break total / volume;
                }
                patch = grown;
            };
            let share: f64 = group.iter().map(|&facet| facets.volumes[facet]).sum();
            sum += share * value;
            weight += share;
        }
        averaged[node] = sum / weight;
    }
    Ok(averaged)
}
