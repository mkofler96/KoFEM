// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The numbers of the analysis report (KOF-391), read from the fields the app
//! draws: the largest displacement, and the largest and the 99th-percentile
//! von Mises stress. The percentile says how high the stress runs away from
//! the one node a singularity can put the peak on. It is the volume-weighted
//! percentile the Results panel and the safety factor read (KOF-477,
//! KOF-632), from the same functions, so the report cannot state another.

use crate::field_statistics::{element_node_percentiles, nodal_percentiles, nodes_in_use};
use crate::{ElementMesh, FemError, StatisticsMesh};

/// The von Mises stress the plot shows, as the panel's percentiles take it.
#[derive(Debug, Clone, Copy)]
pub enum ReportStress<'a> {
    /// One value per node, averaged at the nodes; NaN at a node no element
    /// uses.
    Nodal(&'a [f64]),
    /// The values at each element's nodes in its node order, the elements
    /// tetrahedra first, then hexahedra, then shell facets, unaveraged or
    /// averaged per body ([`crate::element_node_percentiles`]).
    ElementNodes(&'a [f64]),
}

/// The report's result numbers.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ReportStats {
    /// The largest displacement magnitude |u|.
    pub max_displacement: f64,
    /// The node (index in the field) where it occurs.
    pub max_displacement_node: usize,
    /// The largest von Mises stress.
    pub max_von_mises: f64,
    /// The volume-weighted 99th percentile of the von Mises stress.
    pub p99_von_mises: f64,
}

fn refuse(reason: impl Into<String>) -> FemError {
    FemError::ReportField {
        reason: reason.into(),
    }
}

fn check_finite(values: &[f64], what: &str) -> Result<(), FemError> {
    if values.is_empty() {
        return Err(refuse(format!("the {what} has no values")));
    }
    match values.iter().position(|value| !value.is_finite()) {
        Some(index) => Err(refuse(format!("the {what} is not finite at value {index}"))),
        None => Ok(()),
    }
}

/// The report's numbers from the nodal displacements (x, y, z per node) and
/// the von Mises stress the plot shows, over the model's `elements`. Nodal
/// stress numbers leave out a node no element uses, which may be NaN
/// ([`crate::nodal_recovery`]).
///
/// # Errors
/// [`FemError::StatisticsInput`] for the checks of
/// [`crate::nodal_percentiles`] and [`crate::element_node_percentiles`];
/// [`FemError::ReportField`] for displacements that are not three per node
/// or not finite, a nodal stress that is not one per node, an infinite
/// stress, a NaN stress at a node an element uses, or no stress at all.
pub fn report_stats(
    displacements: &[f64],
    stress: ReportStress<'_>,
    elements: &ElementMesh<'_>,
) -> Result<ReportStats, FemError> {
    let used = nodes_in_use(elements)?;
    check_finite(displacements, "displacement field")?;
    if displacements.len() != 3 * used.len() {
        return Err(refuse(format!(
            "the displacement field has {} values, which is not three per node for {} nodes",
            displacements.len(),
            used.len()
        )));
    }
    let (max_von_mises, p99_von_mises) = match stress {
        ReportStress::Nodal(von_mises) => nodal_stress(von_mises, &used, elements)?,
        ReportStress::ElementNodes(values) => {
            check_finite(values, "von Mises field")?;
            let [p99] = element_node_percentiles(elements, values, &[0.99])?[..] else {
                unreachable!("one quantile asked, one returned")
            };
            (
                values.iter().copied().fold(f64::NEG_INFINITY, f64::max),
                p99,
            )
        }
    };
    let (nodal, _) = displacements.as_chunks::<3>();
    let (max_displacement_node, max_displacement) = nodal
        .iter()
        .map(|[ux, uy, uz]| (ux * ux + uy * uy + uz * uz).sqrt())
        .enumerate()
        .fold((0, f64::NEG_INFINITY), |best, (node, magnitude)| {
            if magnitude > best.1 {
                (node, magnitude)
            } else {
                best
            }
        });
    Ok(ReportStats {
        max_displacement,
        max_displacement_node,
        max_von_mises,
        p99_von_mises,
    })
}

/// The max over the nodes an element uses, and the panel's percentile.
fn nodal_stress(
    von_mises: &[f64],
    used: &[bool],
    elements: &ElementMesh<'_>,
) -> Result<(f64, f64), FemError> {
    if von_mises.len() != used.len() {
        return Err(refuse(format!(
            "the von Mises field has {} values for {} nodes",
            von_mises.len(),
            used.len()
        )));
    }
    if let Some(node) = (0..used.len()).find(|&node| used[node] && von_mises[node].is_nan()) {
        return Err(refuse(format!(
            "the von Mises field has no value at node {node}, which an element uses"
        )));
    }
    let in_use: Vec<f64> = von_mises
        .iter()
        .zip(used)
        .filter(|(_, &used)| used)
        .map(|(&value, _)| value)
        .collect();
    check_finite(&in_use, "von Mises field")?;
    let [p99] = nodal_percentiles(
        &StatisticsMesh {
            points: elements.points,
            values: von_mises,
            tets: elements.tets,
            tet_nodes: elements.tet_nodes,
            hexes: elements.hexes,
            shell_triangles: elements.shell_triangles,
            shell_thicknesses: elements.shell_thicknesses,
        },
        &[0.99],
    )?[..] else {
        unreachable!("one quantile asked, one returned")
    };
    Ok((
        in_use.iter().copied().fold(f64::NEG_INFINITY, f64::max),
        p99,
    ))
}
