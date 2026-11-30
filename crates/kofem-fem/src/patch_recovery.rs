// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! An element field at the nodes, as the result is plotted (KOF-532):
//! superconvergent patch recovery (Zienkiewicz and Zhu, "The superconvergent
//! patch recovery and a posteriori error estimates", IJNME 33, 1992, not
//! openly available; described openly in Guo and Zhang, "Recovery techniques
//! for finite element methods", 2024, <https://arxiv.org/abs/2412.03787>,
//! Section 1 and Eqs. 3.1–3.3).
//!
//! An element's stress is most accurate inside it; its values at the corners
//! scatter about that, so a node where few elements meet (on a free edge, a
//! symmetry cut, a surface) inherits their scatter in a plain average. Each
//! element gives one sample, its value at its centroid, and each node takes a
//! linear least-squares fit to the samples of a patch of elements around it,
//! evaluated at the node:
//!
//! - The elements at a node form groups: the solid elements, fitted in x, y
//!   and z, and each smooth sheet of triangles (shell facets or a 2D model's
//!   plane triangles), fitted in its tangent plane. A sheet ends at a fold
//!   ([`FEATURE_ANGLE_DEG`], as for the shell drilling axes), so a fit never
//!   reaches across one.
//! - A group's patch is its elements, grown ring by ring until the fit is
//!   unique (Guo and Zhang, Eqs. 3.1–3.2). At a node on the group's boundary
//!   (a free surface of the solids, the edge of a sheet) it is the union of
//!   the patches of its interior neighbours (Eq. 3.3).
//! - Each sample counts with its element's volume, as in the field
//!   statistics (KOF-506): a sliver at a sharp feature does not weigh as much
//!   as the large elements around it.
//! - A node where groups meet (a fold, a shell standing on a solid) weighs
//!   their values by the volume of their elements at the node, and a group
//!   too small for any unique fit gives the volume-weighted mean of its
//!   elements' values at the node.

use std::collections::{BTreeSet, HashMap};

use crate::error::FemError;
use crate::field_statistics::{
    check_elements, check_finite, invalid, weighted_elements, ElementMesh,
};
use crate::mesh::{cross, dot, sub};
use crate::shell::normals::FEATURE_ANGLE_DEG;

/// An element field at the nodes. `values` holds one value per element, taken
/// at its centroid, tetrahedra first, then hexahedra, then triangles. A node
/// no element uses is 0: no surface draws it.
///
/// # Errors
/// [`FemError::StatisticsInput`] for the element checks of
/// [`crate::nodal_percentiles`], a value count that differs from the element
/// count, a non-finite value, or an element without a positive volume.
pub fn nodal_recovery(elements: &ElementMesh<'_>, values: &[f64]) -> Result<Vec<f64>, FemError> {
    let model = Model::new(elements)?;
    if values.len() != model.elements.len() {
        return Err(invalid(format!(
            "{} values for {} elements",
            values.len(),
            model.elements.len()
        )));
    }
    check_finite("element", values)?;
    Ok(model.recover(values, |element, _| values[element]))
}

/// As [`nodal_recovery`], for one value per element node: `values` holds each
/// element's node values in its node order, the elements in family order. An
/// element's sample is the mean of its node values, its centroid value for a
/// field that is linear over a triangle or tetrahedron (and trilinear over a
/// parallelepiped).
///
/// # Errors
/// As [`nodal_recovery`], with a value count that differs from the sum of the
/// elements' node counts.
pub fn nodal_recovery_corners(
    elements: &ElementMesh<'_>,
    values: &[f64],
) -> Result<Vec<f64>, FemError> {
    let model = Model::new(elements)?;
    let mut offsets = Vec::with_capacity(model.elements.len());
    let mut corners = 0;
    for element in &model.elements {
        offsets.push(corners);
        corners += element.nodes.len();
    }
    if values.len() != corners {
        return Err(invalid(format!(
            "{} values for {corners} element nodes",
            values.len()
        )));
    }
    check_finite("element node", values)?;
    let samples: Vec<f64> = model
        .elements
        .iter()
        .zip(&offsets)
        .map(|(element, &offset)| {
            let nodes = &values[offset..offset + element.nodes.len()];
            nodes.iter().sum::<f64>() / crate::count::count_as_f64(nodes.len())
        })
        .collect();
    Ok(model.recover(&samples, |element, k| values[offsets[element] + k]))
}

/// Solid elements or triangles: the two kinds of group at a node.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    Solid,
    Triangle,
}

/// One element: its nodes (all of them, mid-side nodes included), its kind,
/// centroid, volume and, for a triangle, its unit normal.
struct Element<'a> {
    nodes: &'a [u32],
    kind: Kind,
    centroid: [f64; 3],
    volume: f64,
    normal: [f64; 3],
}

/// The corners of a tetrahedron's faces, and the mid-side nodes of a 10-node
/// one on each face (its nodes 4..9 lie on the edges 01, 12, 20, 03, 13, 23).
const TET_FACES: [([usize; 3], [usize; 3]); 4] = [
    ([0, 1, 2], [4, 5, 6]),
    ([0, 1, 3], [4, 8, 7]),
    ([1, 2, 3], [5, 9, 8]),
    ([0, 2, 3], [6, 9, 7]),
];

/// The corners of a hexahedron's faces (CHEXA: bottom 0–3, top 4–7).
const HEX_FACES: [[usize; 4]; 6] = [
    [0, 1, 2, 3],
    [4, 5, 6, 7],
    [0, 1, 5, 4],
    [1, 2, 6, 5],
    [2, 3, 7, 6],
    [3, 0, 4, 7],
];

/// The model's elements, which elements meet at each node and along each
/// triangle edge, and which nodes lie on a free surface of the solids.
struct Model<'a> {
    elements: Vec<Element<'a>>,
    at_node: Vec<Vec<usize>>,
    at_edge: HashMap<(u32, u32), Vec<usize>>,
    solid_surface: Vec<bool>,
    points: &'a [f64],
    smooth: f64,
}

fn edge(first: u32, second: u32) -> (u32, u32) {
    (first.min(second), first.max(second))
}

fn unit(vector: [f64; 3]) -> [f64; 3] {
    let length = dot(vector, vector).sqrt();
    vector.map(|component| component / length)
}

fn mean(corners: &[[f64; 3]]) -> [f64; 3] {
    let count = crate::count::count_as_f64(corners.len());
    [0, 1, 2].map(|axis| corners.iter().map(|corner| corner[axis]).sum::<f64>() / count)
}

impl<'a> Model<'a> {
    fn new(mesh: &'a ElementMesh<'a>) -> Result<Self, FemError> {
        let node_count = check_elements(mesh)?;
        let point = |node: u32| {
            let at = 3 * node as usize;
            [mesh.points[at], mesh.points[at + 1], mesh.points[at + 2]]
        };
        let tet_count = mesh.tets.len() / mesh.tet_nodes;
        let solid_count = tet_count + mesh.hexes.len() / 8;
        let mut elements: Vec<Element<'a>> = Vec::new();
        for (index, (nodes, volume)) in weighted_elements(mesh)?.into_iter().enumerate() {
            let (kind, vertices) = if index < tet_count {
                (Kind::Solid, 4)
            } else if index < solid_count {
                (Kind::Solid, 8)
            } else {
                (Kind::Triangle, 3)
            };
            let corners: Vec<[f64; 3]> =
                nodes[..vertices].iter().map(|&node| point(node)).collect();
            let normal = if kind == Kind::Triangle {
                unit(cross(
                    sub(corners[1], corners[0]),
                    sub(corners[2], corners[0]),
                ))
            } else {
                [0.0; 3]
            };
            elements.push(Element {
                nodes,
                kind,
                centroid: mean(&corners),
                volume,
                normal,
            });
        }
        let mut at_node = vec![Vec::new(); node_count];
        let mut at_edge: HashMap<(u32, u32), Vec<usize>> = HashMap::new();
        let mut faces: HashMap<Vec<u32>, (usize, Vec<u32>)> = HashMap::new();
        let mut count_face = |key: Vec<u32>, on: Vec<u32>| {
            let mut sorted = key;
            sorted.sort_unstable();
            faces.entry(sorted).or_insert((0, on)).0 += 1;
        };
        for (index, element) in elements.iter().enumerate() {
            for &node in element.nodes {
                at_node[node as usize].push(index);
            }
            let nodes = element.nodes;
            if index >= solid_count {
                for k in 0..3 {
                    at_edge
                        .entry(edge(nodes[k], nodes[(k + 1) % 3]))
                        .or_default()
                        .push(index);
                }
            } else if index >= tet_count {
                for face in HEX_FACES {
                    let on: Vec<u32> = face.iter().map(|&k| nodes[k]).collect();
                    count_face(on.clone(), on);
                }
            } else {
                for (corners, mids) in TET_FACES {
                    let key: Vec<u32> = corners.iter().map(|&k| nodes[k]).collect();
                    let mut on = key.clone();
                    if nodes.len() == 10 {
                        on.extend(mids.iter().map(|&k| nodes[k]));
                    }
                    count_face(key, on);
                }
            }
        }
        let mut solid_surface = vec![false; node_count];
        for (uses, on) in faces.values() {
            if *uses == 1 {
                for &node in on {
                    solid_surface[node as usize] = true;
                }
            }
        }
        Ok(Self {
            elements,
            at_node,
            at_edge,
            solid_surface,
            points: mesh.points,
            smooth: FEATURE_ANGLE_DEG.to_radians().cos(),
        })
    }

    fn point(&self, node: u32) -> [f64; 3] {
        let at = 3 * node as usize;
        [self.points[at], self.points[at + 1], self.points[at + 2]]
    }

    /// Whether two triangles form one smooth surface, whatever their winding.
    fn smooth_pair(&self, first: usize, second: usize) -> bool {
        dot(self.elements[first].normal, self.elements[second].normal).abs() >= self.smooth
    }

    /// The triangles joined to `triangle` through a shared edge on one smooth
    /// surface.
    fn smooth_neighbours(&self, triangle: usize) -> impl Iterator<Item = usize> + '_ {
        let corners = self.elements[triangle].nodes;
        (0..3).flat_map(move |k| {
            self.at_edge[&edge(corners[k], corners[(k + 1) % 3])]
                .iter()
                .copied()
                .filter(move |&other| other != triangle && self.smooth_pair(triangle, other))
        })
    }

    /// The elements at `node`, split into groups: the solid elements, and
    /// each sheet of triangles joined through smooth edges at the node.
    fn groups_at(&self, node: u32) -> Vec<(Kind, Vec<usize>)> {
        let at = &self.at_node[node as usize];
        let mut groups: Vec<(Kind, Vec<usize>)> = Vec::new();
        let solids: Vec<usize> = at
            .iter()
            .copied()
            .filter(|&element| self.elements[element].kind == Kind::Solid)
            .collect();
        if !solids.is_empty() {
            groups.push((Kind::Solid, solids));
        }
        let triangles: Vec<usize> = at
            .iter()
            .copied()
            .filter(|&element| self.elements[element].kind == Kind::Triangle)
            .collect();
        let mut placed = vec![false; triangles.len()];
        for start in 0..triangles.len() {
            if placed[start] {
                continue;
            }
            placed[start] = true;
            let mut members = vec![triangles[start]];
            let mut next = 0;
            while next < members.len() {
                let triangle = members[next];
                next += 1;
                for (slot, &other) in triangles.iter().enumerate() {
                    let shares_edge = self.elements[triangle].nodes.iter().any(|&corner| {
                        corner != node && self.elements[other].nodes.contains(&corner)
                    });
                    if !placed[slot] && shares_edge && self.smooth_pair(triangle, other) {
                        placed[slot] = true;
                        members.push(other);
                    }
                }
            }
            groups.push((Kind::Triangle, members));
        }
        groups
    }

    /// Whether `node` lies on the boundary of its group: on a free surface of
    /// the solids, or on an edge of the sheet that one of its triangles alone
    /// uses.
    fn on_boundary(&self, node: u32, kind: Kind, group: &[usize]) -> bool {
        match kind {
            Kind::Solid => self.solid_surface[node as usize],
            Kind::Triangle => {
                let mut uses: HashMap<u32, usize> = HashMap::new();
                for &triangle in group {
                    for &corner in self.elements[triangle].nodes {
                        if corner != node {
                            *uses.entry(corner).or_default() += 1;
                        }
                    }
                }
                uses.values().any(|&count| count == 1)
            }
        }
    }

    /// The node's first patch in `group` (Guo and Zhang, Eqs. 3.1 and 3.3):
    /// the group itself at an interior node; at a boundary node, the groups
    /// of the same kind of its interior neighbours that share an element
    /// with it.
    fn first_patch(&self, node: u32, kind: Kind, group: &[usize]) -> BTreeSet<usize> {
        let mut patch: BTreeSet<usize> = group.iter().copied().collect();
        if !self.on_boundary(node, kind, group) {
            return patch;
        }
        let neighbours: BTreeSet<u32> = group
            .iter()
            .flat_map(|&element| self.elements[element].nodes.iter().copied())
            .filter(|&other| other != node)
            .collect();
        for neighbour in neighbours {
            for (other_kind, other_group) in self.groups_at(neighbour) {
                if other_kind == kind
                    && other_group.iter().any(|element| group.contains(element))
                    && !self.on_boundary(neighbour, kind, &other_group)
                {
                    patch.extend(other_group);
                }
            }
        }
        patch
    }

    /// The patch grown by one ring: the elements of its kind that share a node
    /// with it, for triangles only those joined to it through smooth edges.
    fn grow(&self, kind: Kind, patch: &BTreeSet<usize>) -> BTreeSet<usize> {
        let reach: BTreeSet<usize> = patch
            .iter()
            .flat_map(|&element| self.elements[element].nodes.iter().copied())
            .flat_map(|node| self.at_node[node as usize].iter().copied())
            .filter(|&element| self.elements[element].kind == kind)
            .collect();
        match kind {
            Kind::Solid => reach,
            Kind::Triangle => {
                let mut grown = patch.clone();
                let mut frontier: Vec<usize> = patch.iter().copied().collect();
                while let Some(triangle) = frontier.pop() {
                    for other in self.smooth_neighbours(triangle) {
                        if reach.contains(&other) && grown.insert(other) {
                            frontier.push(other);
                        }
                    }
                }
                grown
            }
        }
    }

    /// The axes the fit's linear terms run along: x, y, z for solids; for a
    /// sheet, two tangent axes of its volume-weighted mean normal at the node.
    fn axes(&self, kind: Kind, group: &[usize]) -> Vec<[f64; 3]> {
        match kind {
            Kind::Solid => vec![[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
            Kind::Triangle => {
                let lead = self.elements[group[0]].normal;
                let mut normal = [0.0; 3];
                for &triangle in group {
                    let element = &self.elements[triangle];
                    let sign = dot(element.normal, lead).signum();
                    for (total, component) in normal.iter_mut().zip(element.normal) {
                        *total += sign * element.volume * component;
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
                vec![first, unit(cross(normal, first))]
            }
        }
    }

    /// The volume-weighted linear least-squares fit to the samples of
    /// `patch`, along `axes` from `origin`, evaluated there; `None` when the
    /// samples do not determine a unique fit: fewer samples than terms (Guo
    /// and Zhang, Remark 3.1), or all on a line or plane.
    fn fit(
        &self,
        origin: [f64; 3],
        axes: &[[f64; 3]],
        patch: &BTreeSet<usize>,
        samples: &[f64],
    ) -> Option<f64> {
        let terms = axes.len() + 1;
        if patch.len() < terms {
            return None;
        }
        let offsets: Vec<Vec<f64>> = patch
            .iter()
            .map(|&element| {
                let offset = sub(self.elements[element].centroid, origin);
                axes.iter().map(|axis| dot(offset, *axis)).collect()
            })
            .collect();
        let reach = offsets
            .iter()
            .map(|offset| offset.iter().map(|value| value * value).sum::<f64>().sqrt())
            .fold(0.0, f64::max);
        if reach <= 0.0 {
            return None;
        }
        // Coordinates over the patch's reach keep the normal equations well
        // conditioned at any mesh size.
        let mut matrix = vec![vec![0.0; terms]; terms];
        let mut rhs = vec![0.0; terms];
        for (&element, offset) in patch.iter().zip(&offsets) {
            let weight = self.elements[element].volume;
            let row: Vec<f64> = std::iter::once(1.0)
                .chain(offset.iter().map(|value| value / reach))
                .collect();
            for ((cells, entry), &term) in matrix.iter_mut().zip(&mut rhs).zip(&row) {
                *entry += weight * term * samples[element];
                for (cell, &other) in cells.iter_mut().zip(&row) {
                    *cell += weight * term * other;
                }
            }
        }
        solve_spd(&matrix, &rhs).map(|solution| solution[0])
    }

    /// Every node's recovered value, from each element's `samples` value at
    /// its centroid and `at(element, k)` its value at its k-th node.
    fn recover(&self, samples: &[f64], at: impl Fn(usize, usize) -> f64) -> Vec<f64> {
        (0..self.at_node.len())
            .map(|node| {
                if self.at_node[node].is_empty() {
                    return 0.0;
                }
                let id = u32::try_from(node).unwrap_or_else(|_| {
                    unreachable!("a node index fits in u32, as the connectivity does")
                });
                let origin = self.point(id);
                let mut sum = 0.0;
                let mut weight = 0.0;
                for (kind, group) in self.groups_at(id) {
                    let axes = self.axes(kind, &group);
                    let mut patch = self.first_patch(id, kind, &group);
                    let value = loop {
                        if let Some(value) = self.fit(origin, &axes, &patch, samples) {
                            break value;
                        }
                        let grown = self.grow(kind, &patch);
                        if grown.len() == patch.len() {
                            break self.group_mean(id, &group, &at);
                        }
                        patch = grown;
                    };
                    let share: f64 = group
                        .iter()
                        .map(|&element| self.elements[element].volume)
                        .sum();
                    sum += share * value;
                    weight += share;
                }
                sum / weight
            })
            .collect()
    }

    /// The volume-weighted mean of the group's elements' values at `node`.
    fn group_mean(&self, node: u32, group: &[usize], at: &impl Fn(usize, usize) -> f64) -> f64 {
        let (total, volume) = group.iter().fold((0.0, 0.0), |(total, volume), &element| {
            let k = self.elements[element]
                .nodes
                .iter()
                .position(|&other| other == node)
                .unwrap_or_else(|| unreachable!("element {element} is at node {node}"));
            let share = self.elements[element].volume;
            (total + share * at(element, k), volume + share)
        });
        total / volume
    }
}

/// Solve the symmetric positive definite `matrix · solution = rhs` by
/// Cholesky; `None` when the matrix is singular to rounding.
fn solve_spd(matrix: &[Vec<f64>], rhs: &[f64]) -> Option<Vec<f64>> {
    let size = rhs.len();
    // A pivot within the rounding of an order-`size` factorisation of the
    // trace: the samples do not determine every term.
    let trace: f64 = (0..size).map(|row| matrix[row][row]).sum();
    let floor = crate::count::count_as_f64(size) * f64::EPSILON * trace;
    let mut lower = vec![vec![0.0; size]; size];
    for column in 0..size {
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
        let pivot_row = lower[column].clone();
        for (target, source) in lower.iter_mut().zip(matrix).skip(column + 1) {
            let partial: f64 = target[..column]
                .iter()
                .zip(&pivot_row[..column])
                .map(|(left, right)| left * right)
                .sum();
            target[column] = (source[column] - partial) / root;
        }
    }
    let mut solution = vec![0.0; size];
    for (row, values) in lower.iter().enumerate() {
        let partial: f64 = values[..row]
            .iter()
            .zip(&solution[..row])
            .map(|(left, right)| left * right)
            .sum();
        solution[row] = (rhs[row] - partial) / values[row];
    }
    for row in (0..size).rev() {
        let partial: f64 = (row + 1..size)
            .map(|later| lower[later][row] * solution[later])
            .sum();
        solution[row] = (solution[row] - partial) / lower[row][row];
    }
    Some(solution)
}
