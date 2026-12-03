// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The numbers of the analysis report (KOF-391), read from the nodal fields
//! the app draws: the largest displacement, and the largest and the
//! 99th-percentile von Mises stress. The percentile says how high the stress
//! runs away from the one node a singularity can put the peak on.

use crate::field_statistics::nodes_in_use;
use crate::{ElementMesh, FemError};

/// The report's result numbers.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ReportStats {
    /// The largest displacement magnitude |u|.
    pub max_displacement: f64,
    /// The node (index in the field) where it occurs.
    pub max_displacement_node: usize,
    /// The largest von Mises stress.
    pub max_von_mises: f64,
    /// The 99th percentile of the von Mises stress over the nodes.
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

/// The `percent`-th percentile (0–100) of `values`, interpolated linearly
/// between the order statistics: rank `percent / 100 · (n − 1)` from the
/// smallest.
///
/// # Errors
/// [`FemError::ReportField`] for no values, a value that is not finite, or
/// `percent` outside 0–100.
pub fn percentile(values: &[f64], percent: f64) -> Result<f64, FemError> {
    if values.is_empty() {
        return Err(refuse("the field has no values"));
    }
    check_finite(values, "field")?;
    if !(0.0..=100.0).contains(&percent) {
        return Err(refuse(format!("percentile {percent} lies outside 0–100")));
    }
    let mut sorted = values.to_vec();
    sorted.sort_by(f64::total_cmp);
    #[allow(
        clippy::cast_precision_loss,
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "a node count is far below 2^52, and the floor of a rank in 0..n−1 is a valid index"
    )]
    {
        let rank = percent / 100.0 * (sorted.len() - 1) as f64;
        let below = rank.floor() as usize;
        let above = (below + 1).min(sorted.len() - 1);
        let fraction = rank - below as f64;
        Ok(sorted[below] + fraction * (sorted[above] - sorted[below]))
    }
}

/// The report's numbers from the nodal displacements (x, y, z per node) and
/// the nodal von Mises stress, over the model's `elements`. A node no element
/// uses has no recovered stress (NaN, [`crate::nodal_recovery`]): the stress
/// numbers leave it out. A node an element uses must have one.
///
/// # Errors
/// [`FemError::StatisticsInput`] for the element checks of
/// [`crate::nodal_percentiles`]; [`FemError::ReportField`] for a field that is
/// not one stress and three displacements per node, a displacement that is
/// not finite, an infinite stress, a NaN stress at a node an element uses, or
/// no node with a stress.
pub fn report_stats(
    displacements: &[f64],
    von_mises: &[f64],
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
    let von_mises: Vec<f64> = von_mises
        .iter()
        .zip(&used)
        .filter(|(_, &used)| used)
        .map(|(&value, _)| value)
        .collect();
    check_finite(&von_mises, "von Mises field")?;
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
    let max_von_mises = von_mises.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    Ok(ReportStats {
        max_displacement,
        max_displacement_node,
        max_von_mises,
        p99_von_mises: percentile(&von_mises, 99.0)?,
    })
}
