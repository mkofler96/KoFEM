// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! An element field at the nodes, as the result is plotted (KOF-532,
//! KOF-428): the volume-weighted mean, each element's own values,
//! superconvergent patch recovery, or each kind of element by the one of the
//! two that reads it best ([`NodalAveraging::ByElementType`]). Patch recovery
//! follows Zienkiewicz and Zhu ("The superconvergent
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
//!   unique (Guo and Zhang, Eqs. 3.1–3.2) and holds more than one element:
//!   one element's samples lie on its own field, and a fit to them alone
//!   gives back its corner value. At a node on the group's boundary (a free
//!   surface of the solids, the edge of a sheet) it is the union of the
//!   patches of its interior neighbours (Eq. 3.3). A boundary node on one
//!   element without interior neighbours merges its neighbours' patches,
//!   the patches of the nodes nearest it (Remark 3.4).
//! - Each sample counts with its element's volume, as in the field
//!   statistics (KOF-506): a sliver at a sharp feature does not weigh as much
//!   as the large elements around it.
//! - A node where groups meet (a fold, a shell standing on a solid) weighs
//!   their values by the volume of their elements at the node, and a group
//!   too small for any unique fit gives the volume-weighted mean of its
//!   elements' values at the node. The recovered field names such a node
//!   ([`NodalField::averaged_nodes`], KOF-609), so the plot, its peak and the
//!   report say where the mean stands in for patch recovery.
//! - A node no element uses (a coupling's reference point) has no value:
//!   NaN (KOF-565). NaN rides in the same `f64` array across the WASM
//!   boundary, and it fails every comparison and poisons every sum, so a fold
//!   that does not skip it explicitly gives NaN or an error rather than a
//!   plausible number. A 0 there would read as a stress: it pulled an
//!   all-compressive field's maximum up to 0. Every fold over a recovered
//!   field leaves such a node out ([`crate::weighted_percentiles`],
//!   [`crate::field_peak`], [`crate::report_stats`]).

use std::collections::{BTreeSet, HashMap};

use crate::element::{degree_two_points, gauss_legendre};
use crate::error::FemError;
use crate::field_statistics::{
    check_elements, check_finite, invalid, weighted_elements, ElementMesh,
};
use crate::mesh::{cross, dot, sub};
use crate::plane::element::RULE as TRIANGLE_RULE;
use crate::shell::normals::FEATURE_ANGLE_DEG;

/// A field at the nodes, or at each element's nodes, as patch recovery gave
/// it.
#[derive(Debug, Clone, PartialEq)]
pub struct NodalField {
    pub values: Vec<f64>,
    /// The nodes, ascending, where patch recovery applied to a group of
    /// elements but no patch about the node gave a unique fit, so the
    /// group's volume-weighted mean stands in (KOF-609). A group averaged by
    /// choice ([`NodalAveraging::Mean`], a solid under
    /// [`NodalAveraging::ByElementType`]) or a node the threshold leaves
    /// unaveraged is not listed.
    pub averaged_nodes: Vec<u32>,
}

/// An element field at the nodes. `values` holds one value per element, taken
/// at its centroid, tetrahedra first, then hexahedra, then triangles. A node
/// no element uses is NaN (see the module documentation).
///
/// # Errors
/// [`FemError::StatisticsInput`] for the element checks of
/// [`crate::nodal_percentiles`], a value count that differs from the element
/// count, a non-finite value, or an element without a positive volume.
pub fn nodal_recovery(elements: &ElementMesh<'_>, values: &[f64]) -> Result<NodalField, FemError> {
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
        .map(|(element, &value)| vec![(element.centroid, [value])])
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
) -> Result<NodalField, FemError> {
    let model = Model::new(elements)?;
    let offsets = node_offsets(&model, values)?;
    let samples = corner_samples(&model, &offsets, |at| [values[at]]);
    Ok(model.recover(&samples, |element, k| values[offsets[element] + k]))
}

/// How the plotted field settles the elements' values at the nodes they
/// share.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NodalAveraging {
    /// Every element keeps its own values: the plot is discontinuous.
    None,
    /// The volume-weighted mean of the elements' values at the node.
    Mean,
    /// Superconvergent patch recovery, as [`nodal_recovery_corners`].
    PatchRecovery,
    /// Each group of elements at a node by the method that reads its kind
    /// best: solid elements by the mean, triangles (shell facets, a 2D
    /// model's plane triangles) by patch recovery. A triangle's corner value
    /// on a free edge is an extrapolation of its linear stress that differs
    /// from its neighbours' by the element's own error, and a free edge's
    /// nodes alternate between one or two triangles and three or four, so a
    /// mean there alternates with them; a fit through the triangles' samples
    /// does not. A linear tetrahedron's stress is constant, and a fit through
    /// those constants, extrapolated to a free surface, overshoots a peak
    /// that their mean does not.
    ByElementType,
}

impl NodalAveraging {
    /// Whether a group of elements of `kind` takes patch recovery.
    fn patches(self, kind: Kind) -> bool {
        match self {
            Self::None | Self::Mean => false,
            Self::PatchRecovery => true,
            Self::ByElementType => kind == Kind::Triangle,
        }
    }
}

/// The averaging of [`element_nodal_field`].
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AveragingOptions {
    pub method: NodalAveraging,
    /// A node is averaged only where its elements' values there differ by no
    /// more than this share (0 to 1) of the field's range: of the whole model,
    /// or of the body when averaging stays inside bodies. 1 always averages.
    pub threshold: f64,
    /// Whether elements of different bodies at a node are averaged together.
    pub across_bodies: bool,
}

/// The plotted field at each element's nodes: `values` holds every element's
/// own value at its nodes in its node order, the elements in family order,
/// `bodies` the body of each element. Where averaging applies (see
/// [`AveragingOptions`]), the elements at a node, within one body unless it
/// reaches across, all take the averaged value there; elsewhere each keeps its
/// own, the way an unaveraged or thresholded plot shows a jump.
///
/// # Errors
/// As [`nodal_recovery_corners`], and for a threshold outside 0 to 1 or a
/// body count other than the element count.
pub fn element_nodal_field(
    elements: &ElementMesh<'_>,
    bodies: &[u32],
    values: &[f64],
    options: AveragingOptions,
) -> Result<NodalField, FemError> {
    check_averaging(elements, bodies, options)?;
    let model = Model::with_bodies(elements, (!options.across_bodies).then_some(bodies))?;
    let offsets = node_offsets(&model, values)?;
    if options.method == NodalAveraging::None {
        return Ok(NodalField {
            values: values.to_vec(),
            averaged_nodes: Vec::new(),
        });
    }
    let at = |element: usize, k: usize| values[offsets[element] + k];
    let samples = match options.method {
        NodalAveraging::PatchRecovery | NodalAveraging::ByElementType => {
            corner_samples(&model, &offsets, |at| [values[at]])
        }
        NodalAveraging::None | NodalAveraging::Mean => Vec::new(),
    };
    Ok(settle(
        &model,
        &offsets,
        values,
        options.threshold,
        |node, region, members| match options.method {
            NodalAveraging::Mean => Recovered {
                value: model.group_mean(node, members, &at),
                averaged: false,
            },
            NodalAveraging::PatchRecovery | NodalAveraging::ByElementType => model.recovered(
                node,
                region,
                options.method,
                |group| model.group_mean(node, group, &at),
                |origin, axes, patch| {
                    model
                        .fit(origin, axes, patch, &samples)
                        .map(|[value]| value)
                },
            ),
            NodalAveraging::None => unreachable!("an unaveraged field returned above"),
        },
    ))
}

/// The plotted von Mises stress at each element's nodes, laid out as in
/// [`element_nodal_field`], from `surfaces`: one stress tensor
/// `[σxx, σyy, σzz, τxy, τyz, τzx]` per element node, for a shell's top and
/// bottom surface (a solid's tensors in both), or one array for all. Each
/// element node's own value is the larger von Mises stress of its tensors.
///
/// Unaveraged or averaged by the mean, the plot is [`element_nodal_field`]
/// of those values. Where patch recovery applies, it fits each surface's six
/// components and takes the von Mises stress of the fitted tensor, the larger
/// of the surfaces' (KOF-555): a fit to the von Mises values, a
/// non-negative, non-linear function of the components, undershoots where
/// the stress passes through zero and gives negative stresses. A group
/// averaged by the mean at the same node (a solid in
/// [`NodalAveraging::ByElementType`]) takes the mean of its von Mises values.
/// The threshold compares the elements' own von Mises stresses.
///
/// # Errors
/// As [`element_nodal_field`], for no surface, more than two, or a surface
/// whose tensor count differs from the element node count.
pub fn element_nodal_von_mises(
    elements: &ElementMesh<'_>,
    bodies: &[u32],
    surfaces: &[&[f64]],
    options: AveragingOptions,
) -> Result<NodalField, FemError> {
    if surfaces.is_empty() || surfaces.len() > 2 {
        return Err(invalid(format!(
            "von Mises stress from one or two surfaces' stress tensors, got {}",
            surfaces.len()
        )));
    }
    let per_surface = surfaces
        .iter()
        .map(|tensors| crate::stress::tensor_von_mises(tensors))
        .collect::<Result<Vec<_>, _>>()?;
    let own: Vec<f64> = (0..per_surface[0].len())
        .map(|at| {
            per_surface
                .iter()
                .map(|values| values[at])
                .fold(f64::NEG_INFINITY, f64::max)
        })
        .collect();
    if per_surface.iter().any(|values| values.len() != own.len()) {
        return Err(invalid(
            "the surfaces hold different numbers of stress tensors".to_owned(),
        ));
    }
    if matches!(options.method, NodalAveraging::None | NodalAveraging::Mean) {
        return element_nodal_field(elements, bodies, &own, options);
    }
    check_averaging(elements, bodies, options)?;
    let model = Model::with_bodies(elements, (!options.across_bodies).then_some(bodies))?;
    let offsets = node_offsets(&model, &own).map_err(|_| {
        invalid(format!(
            "{} stress tensors for {} element nodes",
            own.len(),
            model
                .elements
                .iter()
                .map(|element| element.nodes.len())
                .sum::<usize>()
        ))
    })?;
    for tensors in surfaces {
        check_finite("stress tensor", tensors)?;
    }
    let samples: Vec<_> = surfaces
        .iter()
        .map(|tensors| {
            corner_samples(&model, &offsets, |at| {
                std::array::from_fn::<f64, 6, _>(|component| tensors[6 * at + component])
            })
        })
        .collect();
    Ok(settle(
        &model,
        &offsets,
        &own,
        options.threshold,
        |node, region, _| {
            samples
                .iter()
                .zip(&per_surface)
                .map(|(samples, von_mises)| {
                    let at = |element: usize, k: usize| von_mises[offsets[element] + k];
                    model.recovered(
                        node,
                        region,
                        options.method,
                        |group| model.group_mean(node, group, &at),
                        |origin, axes, patch| {
                            model
                                .fit(origin, axes, patch, samples)
                                .and_then(|tensor| crate::stress::tensor_von_mises(&tensor).ok())
                                .map(|values| values[0])
                        },
                    )
                })
                .fold(
                    Recovered {
                        value: f64::NEG_INFINITY,
                        averaged: false,
                    },
                    |worse, surface| Recovered {
                        value: worse.value.max(surface.value),
                        averaged: worse.averaged || surface.averaged,
                    },
                )
        },
    ))
}

/// The checks of the averaging `options` and the `bodies` of
/// [`element_nodal_field`].
fn check_averaging(
    elements: &ElementMesh<'_>,
    bodies: &[u32],
    options: AveragingOptions,
) -> Result<(), FemError> {
    if !(0.0..=1.0).contains(&options.threshold) {
        return Err(invalid(format!(
            "an averaging threshold is a share from 0 to 1, got {}",
            options.threshold
        )));
    }
    if bodies.len() != elements.element_count() {
        return Err(invalid(format!(
            "{} bodies for {} elements",
            bodies.len(),
            elements.element_count()
        )));
    }
    Ok(())
}

/// The field at each element's nodes with each node settled by `value`
/// (the node, its groups of one body, and their elements) wherever the
/// elements' own `values` there differ by no more than `threshold` of the
/// body's range; elsewhere each element keeps its own.
fn settle(
    model: &Model<'_>,
    offsets: &[usize],
    values: &[f64],
    threshold: f64,
    value: impl Fn(u32, &[(Kind, Vec<usize>)], &[usize]) -> Recovered,
) -> NodalField {
    let ranges = body_ranges(model, offsets, values);
    let mut field = values.to_vec();
    let mut averaged_nodes = Vec::new();
    for node in 0..model.at_node.len() {
        let id = node_id(node);
        let mut regions: Vec<Region> = Vec::new();
        for group in model.groups_at(id) {
            let body = model.bodies[group.1[0]];
            match regions.iter_mut().find(|(other, _)| *other == body) {
                Some((_, members)) => members.push(group),
                None => regions.push((body, vec![group])),
            }
        }
        for (body, region) in regions {
            let members: Vec<usize> = region
                .iter()
                .flat_map(|(_, group)| group.iter().copied())
                .collect();
            let own = members
                .iter()
                .map(|&element| values[offsets[element] + model.slot(element, id)]);
            let spread =
                own.clone().fold(f64::NEG_INFINITY, f64::max) - own.fold(f64::INFINITY, f64::min);
            if spread > threshold * ranges[&body] {
                continue;
            }
            let settled = value(id, &region, &members);
            for &element in &members {
                field[offsets[element] + model.slot(element, id)] = settled.value;
            }
            if settled.averaged && averaged_nodes.last() != Some(&id) {
                averaged_nodes.push(id);
            }
        }
    }
    NodalField {
        values: field,
        averaged_nodes,
    }
}

/// A node's value and whether the mean stood in for patch recovery in any of
/// its groups ([`NodalField::averaged_nodes`]).
#[derive(Debug, Clone, Copy)]
struct Recovered {
    value: f64,
    averaged: bool,
}

/// Where each element's node values start in `values`, which must hold one
/// per element node, all finite.
fn node_offsets(model: &Model<'_>, values: &[f64]) -> Result<Vec<usize>, FemError> {
    let mut offsets = Vec::with_capacity(model.elements.len());
    let mut nodes = 0;
    for element in &model.elements {
        offsets.push(nodes);
        nodes += element.nodes.len();
    }
    if values.len() != nodes {
        return Err(invalid(format!(
            "{} values for {nodes} element nodes",
            values.len()
        )));
    }
    check_finite("element node", values)?;
    Ok(offsets)
}

/// The range (max − min) of the element node values of each body.
fn body_ranges(model: &Model<'_>, offsets: &[usize], values: &[f64]) -> HashMap<u32, f64> {
    let mut bounds: HashMap<u32, (f64, f64)> = HashMap::new();
    for (element, (&body, &offset)) in model.bodies.iter().zip(offsets).enumerate() {
        let own = &values[offset..offset + model.elements[element].nodes.len()];
        let entry = bounds
            .entry(body)
            .or_insert((f64::INFINITY, f64::NEG_INFINITY));
        for &value in own {
            entry.0 = entry.0.min(value);
            entry.1 = entry.1.max(value);
        }
    }
    bounds
        .into_iter()
        .map(|(body, (low, high))| (body, high - low))
        .collect()
}

/// Each element's samples for the patch fit, from its node values: a
/// constant field at its centroid, the superconvergent point of a
/// constant-strain element; any other along the field its corner values
/// define, at the points of a rule exact for quadratics over it.
fn corner_samples<const K: usize>(
    model: &Model<'_>,
    offsets: &[usize],
    value: impl Fn(usize) -> [f64; K],
) -> Vec<Vec<([f64; 3], [f64; K])>> {
    model
        .elements
        .iter()
        .zip(offsets)
        .map(|(element, &offset)| {
            let nodes: Vec<[f64; K]> = (0..element.nodes.len())
                .map(|k| value(offset + k))
                .collect();
            if nodes.iter().all(|node| {
                node.iter()
                    .zip(&nodes[0])
                    .all(|(value, first)| value.to_bits() == first.to_bits())
            }) {
                return vec![(element.centroid, nodes[0])];
            }
            Model::rule(element)
                .into_iter()
                .map(|weights| {
                    let corners = weights.len();
                    let at = [0, 1, 2].map(|axis| {
                        (0..corners)
                            .map(|corner| {
                                weights[corner] * model.point(element.nodes[corner])[axis]
                            })
                            .sum()
                    });
                    let sample = std::array::from_fn(|component| {
                        (0..corners)
                            .map(|corner| weights[corner] * nodes[corner][component])
                            .sum()
                    });
                    (at, sample)
                })
                .collect()
        })
        .collect()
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
    /// The body of each element: patches and groups stay inside one. All
    /// alike when averaging reaches across bodies.
    bodies: Vec<u32>,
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
        Self::with_bodies(mesh, None)
    }

    /// The model with `bodies` (one per element, as [`element_nodal_field`]
    /// checks) keeping groups and patches apart; `None` lets them reach
    /// across.
    fn with_bodies(mesh: &'a ElementMesh<'a>, bodies: Option<&[u32]>) -> Result<Self, FemError> {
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
        let bodies = bodies.map_or_else(|| vec![0; elements.len()], <[u32]>::to_vec);
        let mut at_node = vec![Vec::new(); node_count];
        let mut at_edge: HashMap<(u32, u32), Vec<usize>> = HashMap::new();
        // A face one element of a body uses is that body's surface: a face
        // between two bodies is the surface of each.
        let mut faces: HashMap<(u32, Vec<u32>), (usize, Vec<u32>)> = HashMap::new();
        let mut count_face = |body: u32, key: Vec<u32>, on: Vec<u32>| {
            let mut sorted = key;
            sorted.sort_unstable();
            faces.entry((body, sorted)).or_insert((0, on)).0 += 1;
        };
        for (index, element) in elements.iter().enumerate() {
            for &node in element.nodes {
                at_node[node as usize].push(index);
            }
            let nodes = element.nodes;
            let body = bodies[index];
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
                    count_face(body, on.clone(), on);
                }
            } else {
                for (corners, mids) in TET_FACES {
                    let key: Vec<u32> = corners.iter().map(|&k| nodes[k]).collect();
                    let mut on = key.clone();
                    if nodes.len() == 10 {
                        on.extend(mids.iter().map(|&k| nodes[k]));
                    }
                    count_face(body, key, on);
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
            bodies,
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
        let mut bodies: Vec<u32> = self.at_node[node as usize]
            .iter()
            .map(|&element| self.bodies[element])
            .collect();
        bodies.sort_unstable();
        bodies.dedup();
        bodies
            .into_iter()
            .flat_map(|body| self.groups_of_body_at(node, body))
            .collect()
    }

    /// The groups at `node` of the elements of `body`.
    fn groups_of_body_at(&self, node: u32, body: u32) -> Vec<(Kind, Vec<usize>)> {
        let at: Vec<usize> = self.at_node[node as usize]
            .iter()
            .copied()
            .filter(|&element| self.bodies[element] == body)
            .collect();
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
    /// the group itself at an interior node; at a boundary node, the group
    /// joined with the groups of its interior neighbours. A boundary node on
    /// one element without interior neighbours, such as a corner where a hole
    /// meets a symmetry cut, takes its neighbours' patches instead, merging
    /// the patches of the nodes nearest it as Remark 3.4 describes: a fit to
    /// the one element alone would give back its own corner value.
    fn first_patch(&self, node: u32, kind: Kind, group: &[usize]) -> BTreeSet<usize> {
        if !self.on_boundary(node, kind, group) {
            return group.iter().copied().collect();
        }
        let patch = self.boundary_patch(node, kind, group);
        if patch.len() > 1 {
            return patch;
        }
        let mut merged = patch;
        for (neighbour, neighbour_group) in self.neighbour_groups(node, kind, group) {
            merged.extend(self.boundary_patch(neighbour, kind, &neighbour_group));
        }
        merged
    }

    /// A boundary node's patch (Eq. 3.3): its group and the groups of its
    /// interior neighbours.
    fn boundary_patch(&self, node: u32, kind: Kind, group: &[usize]) -> BTreeSet<usize> {
        let mut patch: BTreeSet<usize> = group.iter().copied().collect();
        for (neighbour, neighbour_group) in self.neighbour_groups(node, kind, group) {
            if !self.on_boundary(neighbour, kind, &neighbour_group) {
                patch.extend(neighbour_group);
            }
        }
        patch
    }

    /// The groups of kind `kind` at the other nodes of `group`'s elements
    /// that share an element with `group`, each with its node.
    fn neighbour_groups(&self, node: u32, kind: Kind, group: &[usize]) -> Vec<(u32, Vec<usize>)> {
        let neighbours: BTreeSet<u32> = group
            .iter()
            .flat_map(|&element| self.elements[element].nodes.iter().copied())
            .filter(|&other| other != node)
            .collect();
        neighbours
            .into_iter()
            .flat_map(|neighbour| {
                self.groups_at(neighbour)
                    .into_iter()
                    .filter(|(other_kind, other_group)| {
                        *other_kind == kind
                            && other_group.iter().any(|element| group.contains(element))
                    })
                    .map(move |(_, other_group)| (neighbour, other_group))
            })
            .collect()
    }

    /// The patch grown by one ring: the elements of its kind that share a node
    /// with it, for triangles only those joined to it through smooth edges.
    fn grow(&self, kind: Kind, patch: &BTreeSet<usize>) -> BTreeSet<usize> {
        let body = patch.first().map(|&element| self.bodies[element]);
        let reach: BTreeSet<usize> = patch
            .iter()
            .flat_map(|&element| self.elements[element].nodes.iter().copied())
            .flat_map(|node| self.at_node[node as usize].iter().copied())
            .filter(|&element| {
                self.elements[element].kind == kind && Some(self.bodies[element]) == body
            })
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
    /// and Zhang, Remark 3.1), or all on a line or plane. A patch of one
    /// element gives none either: its samples lie on its own field, which
    /// the fit would give back unchanged, without the elements around it.
    fn fit<const K: usize>(
        &self,
        origin: [f64; 3],
        axes: &[[f64; 3]],
        patch: &BTreeSet<usize>,
        samples: &[Vec<([f64; 3], [f64; K])>],
    ) -> Option<[f64; K]> {
        if patch.len() < 2 {
            return None;
        }
        let terms = axes.len() + 1;
        let points: Vec<(Vec<f64>, [f64; K], f64)> = patch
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
        let mut rhs = [(); K].map(|()| vec![0.0; terms]);
        for (along, value, share) in &points {
            let row: Vec<f64> = std::iter::once(1.0)
                .chain(along.iter().map(|value| value / reach))
                .collect();
            for (term_index, (cells, &term)) in matrix.iter_mut().zip(&row).enumerate() {
                for (component, entries) in rhs.iter_mut().enumerate() {
                    entries[term_index] += share * term * value[component];
                }
                for (cell, &other) in cells.iter_mut().zip(&row) {
                    *cell += share * term * other;
                }
            }
        }
        let mut fitted = [0.0; K];
        for (component, entries) in rhs.iter().enumerate() {
            fitted[component] = solve_spd(&matrix, entries)?[0];
        }
        Some(fitted)
    }

    /// Every node's recovered value, from each element's `samples` (where,
    /// what) and `at(element, k)` its value at its k-th node; NaN at a node no
    /// element uses.
    fn recover(
        &self,
        samples: &[Vec<([f64; 3], [f64; 1])>],
        at: impl Fn(usize, usize) -> f64,
    ) -> NodalField {
        let mut averaged_nodes = Vec::new();
        let values = (0..self.at_node.len())
            .map(|node| {
                if self.at_node[node].is_empty() {
                    return f64::NAN;
                }
                let id = node_id(node);
                let recovered = self.recovered(
                    id,
                    &self.groups_at(id),
                    NodalAveraging::PatchRecovery,
                    |group| self.group_mean(id, group, &at),
                    |origin, axes, patch| {
                        self.fit(origin, axes, patch, samples).map(|[value]| value)
                    },
                );
                if recovered.averaged {
                    averaged_nodes.push(id);
                }
                recovered.value
            })
            .collect();
        NodalField {
            values,
            averaged_nodes,
        }
    }

    /// The value recovered at `node` from `groups`, each group's weighed by
    /// its elements' volume: `fit` over a patch about the node (its origin,
    /// the group's fitting axes, the patch's elements) where `method`
    /// patches the group's kind and some patch gives a unique fit, `mean` of
    /// the group otherwise, flagged as averaged where it stands in for a fit.
    fn recovered(
        &self,
        node: u32,
        groups: &[(Kind, Vec<usize>)],
        method: NodalAveraging,
        mean: impl Fn(&[usize]) -> f64,
        fit: impl Fn([f64; 3], &[[f64; 3]], &BTreeSet<usize>) -> Option<f64>,
    ) -> Recovered {
        let origin = self.point(node);
        let mut sum = 0.0;
        let mut weight = 0.0;
        let mut averaged = false;
        for (kind, group) in groups {
            if !method.patches(*kind) {
                let share = self.volume_of(group);
                sum += share * mean(group);
                weight += share;
                continue;
            }
            let axes = self.axes(*kind, group);
            let mut patch = self.first_patch(node, *kind, group);
            let value = loop {
                if let Some(value) = fit(origin, &axes, &patch) {
                    break value;
                }
                let grown = self.grow(*kind, &patch);
                if grown.len() == patch.len() {
                    averaged = true;
                    break mean(group);
                }
                patch = grown;
            };
            let share = self.volume_of(group);
            sum += share * value;
            weight += share;
        }
        Recovered {
            value: sum / weight,
            averaged,
        }
    }

    fn volume_of(&self, elements: &[usize]) -> f64 {
        elements
            .iter()
            .map(|&element| self.elements[element].volume)
            .sum()
    }

    /// Where `node` sits in `element`'s node list.
    fn slot(&self, element: usize, node: u32) -> usize {
        self.elements[element]
            .nodes
            .iter()
            .position(|&other| other == node)
            .unwrap_or_else(|| unreachable!("element {element} is at node {node}"))
    }

    /// The volume-weighted mean of the group's elements' values at `node`.
    fn group_mean(&self, node: u32, group: &[usize], at: &impl Fn(usize, usize) -> f64) -> f64 {
        let (total, volume) = group.iter().fold((0.0, 0.0), |(total, volume), &element| {
            let k = self.slot(element, node);
            let share = self.elements[element].volume;
            (total + share * at(element, k), volume + share)
        });
        total / volume
    }
}

/// The groups of elements at a node that belong to one body.
type Region = (u32, Vec<(Kind, Vec<usize>)>);

fn node_id(node: usize) -> u32 {
    u32::try_from(node)
        .unwrap_or_else(|_| unreachable!("a node index fits in u32, as the connectivity does"))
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
