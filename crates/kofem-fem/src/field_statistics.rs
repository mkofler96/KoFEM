// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Volume-weighted percentiles of a nodal result field (KOF-477).
//!
//! The peak of a stress field often sits at a singularity — an idealised
//! support, a point load, a re-entrant corner — and grows as the mesh is
//! refined there. A high percentile is what a part is judged on instead. It is
//! taken by volume, not by node count, so the mesh grading that crowds nodes
//! into a notch does not drag the percentile towards the peak: each element's
//! volume is shared equally among its nodes, and the q-percentile is the lowest
//! nodal value with at least the share q of the volume at or below it.
//!
//! The plotted result is a field at each element's nodes, averaged at the
//! nodes with the same element volumes as weights
//! ([`crate::element_nodal_field`], KOF-506, KOF-532, KOF-428), so the plot,
//! its legend and the safety factor read one field.

use crate::error::FemError;
use crate::mesh::{cross, dot, sub};
use crate::patch_recovery::{element_nodal_field, AveragingOptions};

/// The model: node coordinates (x, y, z per node), one field value per node,
/// and the element connectivities by node index.
#[derive(Debug, Clone, Copy)]
pub struct StatisticsMesh<'a> {
    pub points: &'a [f64],
    pub values: &'a [f64],
    /// `tet_nodes` nodes per tetrahedron, the four corners first.
    pub tets: &'a [u32],
    /// 4 for linear, 10 for quadratic tetrahedra; the volume is that of the
    /// straight-sided tetrahedron on the corners.
    pub tet_nodes: usize,
    /// Eight nodes per hexahedron, bottom face then top face.
    pub hexes: &'a [u32],
    /// Three nodes per shell facet.
    pub shell_triangles: &'a [u32],
    /// One wall thickness per shell facet: a facet's volume is its area times
    /// its thickness, so shells and solids of a mixed model weigh alike.
    pub shell_thicknesses: &'a [f64],
}

/// The elements of a model without a field: node coordinates (x, y, z per
/// node) and the element connectivities by node index, as in
/// [`StatisticsMesh`].
#[derive(Debug, Clone, Copy)]
pub struct ElementMesh<'a> {
    pub points: &'a [f64],
    pub tets: &'a [u32],
    pub tet_nodes: usize,
    pub hexes: &'a [u32],
    pub shell_triangles: &'a [u32],
    pub shell_thicknesses: &'a [f64],
}

impl<'a> StatisticsMesh<'a> {
    fn elements(&self) -> ElementMesh<'a> {
        ElementMesh {
            points: self.points,
            tets: self.tets,
            tet_nodes: self.tet_nodes,
            hexes: self.hexes,
            shell_triangles: self.shell_triangles,
            shell_thicknesses: self.shell_thicknesses,
        }
    }
}

impl ElementMesh<'_> {
    pub(crate) fn element_count(&self) -> usize {
        self.tets.len() / self.tet_nodes + self.hexes.len() / 8 + self.shell_triangles.len() / 3
    }

    /// Each element's nodes, its node count and its volume, tetrahedra
    /// first, then hexahedra, then shell facets (area times thickness).
    fn measured(&self) -> impl Iterator<Item = (&[u32], f64, f64)> + '_ {
        let points = self.points;
        let tet_nodes = if self.tet_nodes == 4 { 4.0 } else { 10.0 };
        let tets = self.tets.chunks_exact(self.tet_nodes).map(move |tet| {
            let corners = [0, 1, 2, 3].map(|k| point(points, tet[k]));
            (tet, tet_nodes, tet_volume(corners))
        });
        let hexes = self.hexes.as_chunks::<8>().0.iter().map(move |hex| {
            let volume = HEX_TETS
                .iter()
                .map(|tet| tet_volume(tet.map(|k| point(points, hex[k]))))
                .sum();
            (hex.as_slice(), 8.0, volume)
        });
        let facets = self
            .shell_triangles
            .as_chunks::<3>()
            .0
            .iter()
            .zip(self.shell_thicknesses)
            .map(move |(facet, &thickness)| {
                let corners = [0, 1, 2].map(|k| point(points, facet[k]));
                (facet.as_slice(), 3.0, triangle_area(corners) * thickness)
            });
        tets.chain(hexes).chain(facets)
    }
}

/// A hexahedron (CHEXA corner order) as six tetrahedra about its 0–6 diagonal.
const HEX_TETS: [[usize; 4]; 6] = [
    [0, 1, 2, 6],
    [0, 2, 3, 6],
    [0, 3, 7, 6],
    [0, 7, 4, 6],
    [0, 4, 5, 6],
    [0, 5, 1, 6],
];

/// Summing many small weights does not reproduce their total exactly; a share
/// that ties a quantile exactly must not fall just short of it.
const SHARE_TOLERANCE: f64 = 1e-12;

pub(crate) fn invalid(reason: String) -> FemError {
    FemError::StatisticsInput { reason }
}

fn point(points: &[f64], node: u32) -> [f64; 3] {
    let at = 3 * node as usize;
    [points[at], points[at + 1], points[at + 2]]
}

fn tet_volume(corners: [[f64; 3]; 4]) -> f64 {
    let [origin, first, second, third] = corners;
    dot(
        sub(first, origin),
        cross(sub(second, origin), sub(third, origin)),
    )
    .abs()
        / 6.0
}

fn triangle_area(corners: [[f64; 3]; 3]) -> f64 {
    let [origin, first, second] = corners;
    let normal = cross(sub(first, origin), sub(second, origin));
    dot(normal, normal).sqrt() / 2.0
}

fn check_connectivity(
    what: &str,
    nodes: &[u32],
    per_element: usize,
    node_count: usize,
) -> Result<(), FemError> {
    if !nodes.len().is_multiple_of(per_element) {
        return Err(invalid(format!(
            "{what} array has {} indices, which is not a multiple of {per_element}",
            nodes.len()
        )));
    }
    if let Some(&node) = nodes.iter().find(|&&node| node as usize >= node_count) {
        return Err(invalid(format!(
            "a {what} references node {node}, but the model has {node_count} nodes"
        )));
    }
    Ok(())
}

/// Each node's share of the model's volume: an element's volume is shared
/// equally among its nodes.
fn nodal_volumes(mesh: &ElementMesh<'_>, node_count: usize) -> Vec<f64> {
    let mut weights = vec![0.0; node_count];
    for (nodes, node_count, volume) in mesh.measured() {
        let share = volume / node_count;
        for &node in nodes {
            weights[node as usize] += share;
        }
    }
    weights
}

/// The checks every statistic makes of the elements; the node count.
pub(crate) fn check_elements(elements: &ElementMesh<'_>) -> Result<usize, FemError> {
    if !elements.points.len().is_multiple_of(3) {
        return Err(invalid(format!(
            "{} coordinates, which is not a multiple of 3",
            elements.points.len()
        )));
    }
    if let Some(at) = elements
        .points
        .iter()
        .position(|coordinate| !coordinate.is_finite())
    {
        return Err(invalid(format!(
            "node {} has a non-finite coordinate",
            at / 3
        )));
    }
    let node_count = elements.points.len() / 3;
    if elements.tet_nodes != 4 && elements.tet_nodes != 10 {
        return Err(invalid(format!(
            "a tetrahedron has 4 or 10 nodes, got {}",
            elements.tet_nodes
        )));
    }
    check_connectivity("tetrahedron", elements.tets, elements.tet_nodes, node_count)?;
    check_connectivity("hexahedron", elements.hexes, 8, node_count)?;
    check_connectivity("shell facet", elements.shell_triangles, 3, node_count)?;
    let facets = elements.shell_triangles.len() / 3;
    if elements.shell_thicknesses.len() != facets {
        return Err(invalid(format!(
            "{} shell thicknesses for {facets} shell facets",
            elements.shell_thicknesses.len()
        )));
    }
    if let Some(thickness) = elements
        .shell_thicknesses
        .iter()
        .find(|thickness| thickness.is_nan() || **thickness <= 0.0)
    {
        return Err(invalid(format!(
            "a shell thickness must be positive, got {thickness}"
        )));
    }
    Ok(node_count)
}

/// Whether an element uses each node.
///
/// # Errors
/// The element checks of [`nodal_percentiles`].
pub(crate) fn nodes_in_use(elements: &ElementMesh<'_>) -> Result<Vec<bool>, FemError> {
    let mut used = vec![false; check_elements(elements)?];
    for &node in elements
        .tets
        .iter()
        .chain(elements.hexes)
        .chain(elements.shell_triangles)
    {
        used[node as usize] = true;
    }
    Ok(used)
}

/// The volume-weighted `quantiles` (each in [0, 1]) of the nodal field, in
/// the order asked. Nodes no element uses carry no volume and are left out.
///
/// # Errors
/// [`FemError::StatisticsInput`] for a quantile outside [0, 1], coordinates
/// not in triples or not finite, a value count that differs from the node count, a
/// non-finite value, a connectivity with a ragged length or an unknown node,
/// a tetrahedron size other than 4 or 10, a thickness count that differs from
/// the facet count or a thickness that is not positive, or a model without
/// volume.
pub fn nodal_percentiles(
    mesh: &StatisticsMesh<'_>,
    quantiles: &[f64],
) -> Result<Vec<f64>, FemError> {
    let weights = nodal_volume_shares(&mesh.elements())?;
    weighted_percentiles(mesh.values, &weights, quantiles)
}

/// Each node's share of the model's volume, an element's volume shared
/// equally among its nodes; zero at a node no element uses. With
/// [`weighted_percentiles`] these join the shares of a field sampled
/// elsewhere, such as a beam's display tessellation
/// ([`crate::beam::display_volume_shares`]).
///
/// # Errors
/// [`FemError::StatisticsInput`] for the element checks of
/// [`nodal_percentiles`].
pub fn nodal_volume_shares(elements: &ElementMesh<'_>) -> Result<Vec<f64>, FemError> {
    let node_count = check_elements(elements)?;
    Ok(nodal_volumes(elements, node_count))
}

fn check_quantiles(quantiles: &[f64]) -> Result<(), FemError> {
    match quantiles
        .iter()
        .find(|quantile| !(0.0..=1.0).contains(*quantile))
    {
        Some(quantile) => Err(invalid(format!(
            "a quantile must lie in [0, 1], got {quantile}"
        ))),
        None => Ok(()),
    }
}

/// The `quantiles` (each in [0, 1]) of `values` weighted by `weights` (one
/// per value, each a share of volume), in the order asked: the q-quantile is
/// the lowest value with at least the share q of the total weight at or
/// below it. A value of weight zero is left out and may be NaN
/// ([`crate::nodal_recovery`]).
///
/// # Errors
/// [`FemError::StatisticsInput`] for a quantile outside [0, 1], a weight
/// count that differs from the value count, an infinite value, a NaN of
/// positive weight, a negative or non-finite weight, or no weight at all.
pub fn weighted_percentiles(
    values: &[f64],
    weights: &[f64],
    quantiles: &[f64],
) -> Result<Vec<f64>, FemError> {
    check_quantiles(quantiles)?;
    if values.len() != weights.len() {
        return Err(invalid(format!(
            "{} values for {} nodes",
            values.len(),
            weights.len()
        )));
    }
    if let Some(node) = weights
        .iter()
        .position(|weight| !(weight.is_finite() && *weight >= 0.0))
    {
        return Err(invalid(format!(
            "node {node} has the weight {}, which is not a share of volume",
            weights[node]
        )));
    }
    let without_value = |node: usize| values[node].is_nan() && weights[node] == 0.0;
    if let Some(node) =
        (0..values.len()).find(|&node| !values[node].is_finite() && !without_value(node))
    {
        return Err(invalid(format!(
            "node {node} has the non-finite value {}",
            values[node]
        )));
    }
    let mut order: Vec<usize> = (0..values.len()).filter(|&n| weights[n] > 0.0).collect();
    order.sort_by(|&lhs, &rhs| values[lhs].total_cmp(&values[rhs]));
    let total: f64 = order.iter().map(|&n| weights[n]).sum();
    if total <= 0.0 {
        return Err(invalid("the model has no volume".to_owned()));
    }
    let mut cumulative = Vec::with_capacity(order.len());
    let mut running = 0.0;
    for &n in &order {
        running += weights[n];
        cumulative.push(running);
    }
    Ok(quantiles
        .iter()
        .map(|&quantile| {
            let target = (quantile - SHARE_TOLERANCE) * total;
            let at = cumulative.partition_point(|&share| share < target);
            values[order[at.min(order.len() - 1)]]
        })
        .collect())
}

/// The statistics of one group of elements: the max and the asked percentile
/// of the group's field recovered at its nodes.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct GroupStatistics {
    pub max: f64,
    pub quantile: f64,
}

/// The `quantiles` (each in [0, 1]) of a field given at each element's nodes
/// (`values` in each element's node order, the elements in family order), each
/// element node weighted by its element's volume over its node count: the
/// shares [`nodal_percentiles`] gives a node, split among the elements there,
/// so a field averaged at every node has the percentiles of its nodal values.
///
/// # Errors
/// [`FemError::StatisticsInput`] for the element checks of
/// [`nodal_percentiles`], an element without volume, a value count other
/// than the element node count, or a non-finite value.
pub fn element_node_percentiles(
    elements: &ElementMesh<'_>,
    values: &[f64],
    quantiles: &[f64],
) -> Result<Vec<f64>, FemError> {
    check_elements(elements)?;
    let weights = element_node_weights(&weighted_elements(elements)?);
    if values.len() != weights.len() {
        return Err(invalid(format!(
            "{} values for {} element nodes",
            values.len(),
            weights.len()
        )));
    }
    weighted_percentiles(values, &weights, quantiles)
}

/// Each element node's share of the volume: its element's volume over the
/// element's node count.
fn element_node_weights(weighted: &[(&[u32], f64)]) -> Vec<f64> {
    weighted
        .iter()
        .flat_map(|&(nodes, volume)| {
            let share = volume / crate::count::count_as_f64(nodes.len());
            std::iter::repeat_n(share, nodes.len())
        })
        .collect()
}

/// Per group, the max and the volume-weighted `quantile` (in [0, 1]) of a
/// field given at each element's nodes, recovered as the plot recovers it
/// ([`element_nodal_field`] with `bodies` and `averaging`), each element node
/// weighted as in [`element_node_percentiles`]. `values` holds each element's
/// values at its nodes in its node order, `bodies` and `groups` one body and
/// one group per element, the elements tetrahedra first, then hexahedra, then
/// shell facets; groups are numbered from 0 to `group_count` − 1.
///
/// # Errors
/// [`FemError::StatisticsInput`] for the checks of [`element_nodal_field`] and
/// [`element_node_percentiles`], a group count that differs from the element
/// count, a group outside `group_count`, or a group without elements.
pub fn grouped_element_statistics(
    elements: &ElementMesh<'_>,
    values: &[f64],
    bodies: &[u32],
    averaging: AveragingOptions,
    groups: &[u32],
    group_count: usize,
    quantile: f64,
) -> Result<Vec<GroupStatistics>, FemError> {
    check_elements(elements)?;
    let element_count = elements.element_count();
    if groups.len() != element_count {
        return Err(invalid(format!(
            "{} groups for {element_count} elements",
            groups.len()
        )));
    }
    if let Some(group) = groups.iter().find(|&&group| group as usize >= group_count) {
        return Err(invalid(format!(
            "an element is in group {group}, but there are {group_count} groups"
        )));
    }
    if let Some(group) =
        (0..group_count).find(|&group| !groups.iter().any(|&of| of as usize == group))
    {
        return Err(invalid(format!("group {group} has no elements")));
    }
    let field = element_nodal_field(elements, bodies, values, averaging)?.values;
    grouped_field_statistics(elements, &field, groups, group_count, quantile)
}

/// As [`grouped_element_statistics`], of a `field` already settled at the
/// nodes, as the plot shows it.
pub(crate) fn grouped_field_statistics(
    elements: &ElementMesh<'_>,
    field: &[f64],
    groups: &[u32],
    group_count: usize,
    quantile: f64,
) -> Result<Vec<GroupStatistics>, FemError> {
    let weighted = weighted_elements(elements)?;
    let weights = element_node_weights(&weighted);
    let mut slots: Vec<Vec<usize>> = vec![Vec::new(); group_count];
    let mut slot = 0;
    for (&(nodes, _), &group) in weighted.iter().zip(groups) {
        slots[group as usize].extend(slot..slot + nodes.len());
        slot += nodes.len();
    }
    slots
        .iter()
        .map(|own| {
            let max = own
                .iter()
                .map(|&at| field[at])
                .fold(f64::NEG_INFINITY, f64::max);
            let own_values: Vec<f64> = own.iter().map(|&at| field[at]).collect();
            let own_weights: Vec<f64> = own.iter().map(|&at| weights[at]).collect();
            let [quantile] = weighted_percentiles(&own_values, &own_weights, &[quantile])?[..]
            else {
                unreachable!("one quantile asked, one returned")
            };
            Ok(GroupStatistics { max, quantile })
        })
        .collect()
}

/// The elements' nodes and volumes, in family order, each volume checked:
/// an element without a positive, finite volume has no weight to average
/// its value with, and no other weight stands in for it.
pub(crate) fn weighted_elements<'m>(
    elements: &'m ElementMesh<'_>,
) -> Result<Vec<(&'m [u32], f64)>, FemError> {
    elements
        .measured()
        .enumerate()
        .map(|(element, (nodes, _, volume))| {
            if volume.is_finite() && volume > 0.0 {
                Ok((nodes, volume))
            } else {
                Err(invalid(format!(
                    "element {element} (tetrahedra, then hexahedra, then shell facets) has the volume {volume}, so it has no weight in the average at its nodes"
                )))
            }
        })
        .collect()
}

pub(crate) fn check_finite(what: &str, values: &[f64]) -> Result<(), FemError> {
    match values.iter().position(|value| !value.is_finite()) {
        Some(at) => Err(invalid(format!(
            "{what} {at} has the non-finite value {}",
            values[at]
        ))),
        None => Ok(()),
    }
}
