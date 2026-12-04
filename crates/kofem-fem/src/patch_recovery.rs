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
//! element gives samples where its stress is accurate, and each node takes a
//! least-squares fit to the samples of a patch of elements around it,
//! evaluated at the node:
//!
//! - An element with a constant field (a linear tetrahedron, a field given
//!   once per element) is sampled at its centroid, its superconvergent
//!   point. An element whose values vary is sampled along the field its
//!   corner values define, at the points of a rule exact for quadratics over
//!   it: the 4-point rule of the quadratic tetrahedron ([`degree_two_points`]),
//!   the 3-point rule of the triangle ([`TRIANGLE_RULE`]), 2 × 2 × 2 Gauss
//!   points ([`gauss_legendre`]) over a hexahedron. A quadratic
//!   tetrahedron's linear stress so enters with its variation, under a
//!   linear fit: a higher-order fit, extrapolated to a surface node, is not
//!   stable (Guo and Zhang, Remark 4.12, on patch recovery for quadratic
//!   elements).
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

use crate::element::{degree_two_points, gauss_legendre};
use crate::error::FemError;
use crate::field_statistics::{
    check_elements, check_finite, invalid, weighted_elements, ElementMesh,
};
use crate::mesh::{cross, dot, sub};
use crate::plane::element::RULE as TRIANGLE_RULE;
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
    let samples = model
        .elements
        .iter()
        .zip(values)
        .map(|(element, &value)| vec![(element.centroid, value)])
        .collect::<Vec<_>>();
    Ok(model.recover(&samples, |element, _| values[element]))
}

/// As [`nodal_recovery`], for one value per element node: `values` holds each
/// element's node values in its node order, the elements in family order. A
/// element whose node values are all equal carries a constant field, sampled
/// at its centroid; any other is sampled along the field its corner values
/// define (linear over a triangle or tetrahedron, trilinear over a
/// hexahedron) at the points of a rule exact for quadratics over it.
///
/// # Errors
/// As [`nodal_recovery`], with a value count that differs from the sum of the
/// elements' node counts.
pub fn nodal_recovery_corners(
    elements: &ElementMesh<'_>,
    values: &[f64],
) -> Result<Vec<f64>, FemError> {
    let model = Model::new(elements)?;
    let offsets = model.corner_offsets();
    let corners = model.corner_count();
    if values.len() != corners {
        return Err(invalid(format!(
            "{} values for {corners} element nodes",
            values.len()
        )));
    }
    check_finite("element node", values)?;
    Ok(model.recover_corners(&offsets, values))
}

/// The von Mises stress at the nodes, as the result is plotted: each
/// element's stress tensor at its centroid, the mean of its vertex tensors,
/// fitted component by component as [`nodal_recovery`] fits one value per
/// element, and the von Mises stress taken of the recovered tensor. Von Mises
/// is a non-negative, non-linear function of the components, so a fit to its
/// own values undershoots where the stress passes through zero and returns
/// stresses no state has; the components are what patch recovery fits
/// (Zienkiewicz and Zhu, 1992, as in the module notes). The centroid is
/// where an element's stress is most accurate: a linear shell triangle's
/// corner stresses are extrapolated and scatter about it.
///
/// `surfaces` holds one or more sets of corner tensors, six values each
/// (σxx, σyy, σzz, τxy, τyz, τzx) per element node, in the order of
/// [`nodal_recovery_corners`]: a model with shells passes its top and bottom
/// surfaces, and a node takes the worse of them, as a facet's own von Mises
/// stress does.
///
/// # Errors
/// As [`nodal_recovery_corners`], with no surface, or a surface whose tensor
/// count differs from the elements' node count.
pub fn nodal_von_mises(
    elements: &ElementMesh<'_>,
    surfaces: &[&[f64]],
) -> Result<Vec<f64>, FemError> {
    if surfaces.is_empty() {
        return Err(invalid("no surface of stress tensors given".to_string()));
    }
    let model = Model::new(elements)?;
    let offsets = model.corner_offsets();
    let corners = model.corner_count();
    let mut worst = vec![0.0_f64; model.at_node.len()];
    for tensors in surfaces {
        if tensors.len() != 6 * corners {
            return Err(invalid(format!(
                "{} values of stress tensors for {corners} element nodes, six each",
                tensors.len()
            )));
        }
        check_finite("stress tensor", tensors)?;
        let recovered: Vec<Vec<f64>> = (0..6)
            .map(|index| {
                let samples: Vec<Vec<([f64; 3], f64)>> = model
                    .elements
                    .iter()
                    .zip(&offsets)
                    .map(|(element, &offset)| {
                        // The vertices, as the centroid is taken: a
                        // quadratic tetrahedron's first four nodes.
                        let vertices = if element.nodes.len() == 10 {
                            4
                        } else {
                            element.nodes.len()
                        };
                        let mean = (offset..offset + vertices)
                            .map(|corner| tensors[6 * corner + index])
                            .sum::<f64>()
                            / crate::count::count_as_f64(vertices);
                        vec![(element.centroid, mean)]
                    })
                    .collect();
                model.recover(&samples, |element, _| samples[element][0].1)
            })
            .collect();
        for (node, worst) in worst.iter_mut().enumerate() {
            let tensor: [f64; 6] = std::array::from_fn(|index| recovered[index][node]);
            *worst = worst.max(von_mises(tensor));
        }
    }
    Ok(worst)
}

/// The von Mises stress of `[σxx, σyy, σzz, τxy, τyz, τzx]`.
fn von_mises([xx, yy, zz, xy, yz, zx]: [f64; 6]) -> f64 {
    (0.5 * ((xx - yy).powi(2) + (yy - zz).powi(2) + (zz - xx).powi(2))
        + 3.0 * (xy * xy + yz * yz + zx * zx))
        .sqrt()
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

    /// The weights of an element's corners at each point of its rule.
    fn rule(element: &Element<'_>) -> Vec<Vec<f64>> {
        match (element.kind, element.nodes.len()) {
            (Kind::Triangle, _) => TRIANGLE_RULE
                .iter()
                .map(|(weights, _)| weights.to_vec())
                .collect(),
            (Kind::Solid, 8) => {
                let line = gauss_legendre(2);
                let mut points = Vec::with_capacity(8);
                for &(zeta, _) in &line {
                    for &(eta, _) in &line {
                        for &(xi, _) in &line {
                            // CHEXA corners: bottom 0–3, top 4–7, each
                            // counter-clockwise from the origin corner.
                            let along = [
                                (1.0 - xi, 1.0 - eta),
                                (xi, 1.0 - eta),
                                (xi, eta),
                                (1.0 - xi, eta),
                            ];
                            points.push(
                                [1.0 - zeta, zeta]
                                    .iter()
                                    .flat_map(|&level| along.map(|(one, two)| one * two * level))
                                    .collect(),
                            );
                        }
                    }
                }
                points
            }
            (Kind::Solid, _) => degree_two_points()
                .iter()
                .map(|weights| weights.to_vec())
                .collect(),
        }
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
        samples: &[Vec<([f64; 3], f64)>],
    ) -> Option<f64> {
        let terms = axes.len() + 1;
        let points: Vec<(Vec<f64>, f64, f64)> = patch
            .iter()
            .flat_map(|&element| {
                let share = self.elements[element].volume
                    / crate::count::count_as_f64(samples[element].len());
                samples[element].iter().map(move |&(at, value)| {
                    let offset = sub(at, origin);
                    let along: Vec<f64> = axes.iter().map(|axis| dot(offset, *axis)).collect();
                    (along, value, share)
                })
            })
            .collect();
        if points.len() < terms {
            return None;
        }
        let reach = points
            .iter()
            .map(|(along, _, _)| along.iter().map(|value| value * value).sum::<f64>().sqrt())
            .fold(0.0, f64::max);
        if reach <= 0.0 {
            return None;
        }
        // Coordinates over the patch's reach keep the normal equations well
        // conditioned at any mesh size.
        let mut matrix = vec![vec![0.0; terms]; terms];
        let mut rhs = vec![0.0; terms];
        for (along, value, share) in &points {
            let row: Vec<f64> = std::iter::once(1.0)
                .chain(along.iter().map(|value| value / reach))
                .collect();
            for ((cells, entry), &term) in matrix.iter_mut().zip(&mut rhs).zip(&row) {
                *entry += share * term * value;
                for (cell, &other) in cells.iter_mut().zip(&row) {
                    *cell += share * term * other;
                }
            }
        }
        solve_spd(&matrix, &rhs).map(|solution| solution[0])
    }

    /// Every node's recovered value, from each element's `samples` (where,
    /// what) and `at(element, k)` its value at its k-th node.
    /// Where each element's node values start in a list of them, the
    /// elements in family order.
    fn corner_offsets(&self) -> Vec<usize> {
        let mut offsets = Vec::with_capacity(self.elements.len());
        let mut corners = 0;
        for element in &self.elements {
            offsets.push(corners);
            corners += element.nodes.len();
        }
        offsets
    }

    fn corner_count(&self) -> usize {
        self.elements
            .iter()
            .map(|element| element.nodes.len())
            .sum()
    }

    /// One value per element node at the nodes: a constant element sampled
    /// at its centroid, any other along its corner field at the points of a
    /// rule exact for quadratics over it.
    fn recover_corners(&self, offsets: &[usize], values: &[f64]) -> Vec<f64> {
        let samples: Vec<Vec<([f64; 3], f64)>> = self
            .elements
            .iter()
            .zip(offsets)
            .map(|(element, &offset)| {
                let nodes = &values[offset..offset + element.nodes.len()];
                // A constant field is most accurate as itself at the centroid,
                // the superconvergent point of a constant-strain element.
                if nodes
                    .iter()
                    .all(|&value| value.to_bits() == nodes[0].to_bits())
                {
                    return vec![(element.centroid, nodes[0])];
                }
                Self::rule(element)
                    .into_iter()
                    .map(|weights| {
                        let corners = weights.len();
                        let at = [0, 1, 2].map(|axis| {
                            (0..corners)
                                .map(|corner| {
                                    weights[corner] * self.point(element.nodes[corner])[axis]
                                })
                                .sum()
                        });
                        let value = (0..corners)
                            .map(|corner| weights[corner] * nodes[corner])
                            .sum();
                        (at, value)
                    })
                    .collect()
            })
            .collect();
        self.recover(&samples, |element, k| values[offsets[element] + k])
    }

    fn recover(
        &self,
        samples: &[Vec<([f64; 3], f64)>],
        at: impl Fn(usize, usize) -> f64,
    ) -> Vec<f64> {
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
