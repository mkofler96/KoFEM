// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The drilling moments of uniform line loads on shell edges.
//!
//! The OPT membrane ([`crate::shell::membrane`]) bends the normal
//! displacement of each facet edge by its corner rotations, weighted by
//! `α_b`: its force lumping matrix `L` (Felippa, "A study of optimal membrane
//! triangles with drilling freedoms", CMAME 192 (2003) 2125–2168, Fig. 10;
//! open copy at <https://www.scipedia.com/public/Felippa_2003b>) maps a
//! constant stress to corner forces and to corner moments. Split edge by
//! edge, the moment rows give, for a uniform line load `q` on edge i → j (in
//! the facet's corner order, outward in-plane normal `m`, length `ℓ`),
//!
//! ```text
//! M_i = −α_b·ℓ²·(q·m)/12,   M_j = +α_b·ℓ²·(q·m)/12
//! ```
//!
//! about each corner's drilling axis: at corner 1, `y23·(y13 − y21) =
//! y13² − y21²` is the difference of the two edges' terms. The forces are the
//! usual `q·ℓ/2` at each end. Lumped without the moments, a free corner at
//! the end of a loaded edge carries an unbalanced couple, and the corner
//! stresses of its facet show it. A load on an edge several facets share is
//! split equally between them. On a flat sheet both sides bend the edge
//! alike (its order and its outward normal both reverse), so its moments are
//! those of either side.

use std::collections::HashMap;

use crate::error::FemError;
use crate::mesh::{cross, dot, sub};
use crate::shell::membrane::ALPHA_B;
use crate::shell::normals::drilling_axes;

/// The drilling moments of uniform line loads on the edges of a shell
/// sheet, 3 per point in global axes, to be added to the end forces `q·ℓ/2`.
/// `points` holds 3 coordinates per point, `triangles` 3 points per facet,
/// `edges` 2 points per loaded edge and `line_loads` the 3 global components
/// of each edge's load per unit length.
///
/// # Errors
/// [`FemError::ShellEdgeLoad`] for arrays of the wrong length, a point index
/// out of range, a non-finite coordinate or load, a facet of zero area, or
/// an edge that no facet holds.
pub fn shell_edge_drilling_moments(
    points: &[f64],
    triangles: &[u32],
    edges: &[u32],
    line_loads: &[f64],
) -> Result<Vec<f64>, FemError> {
    let refuse = |reason: String| FemError::ShellEdgeLoad { reason };
    let (vertices, rest) = points.as_chunks::<3>();
    let (facets, facet_rest) = triangles.as_chunks::<3>();
    let (pairs, pair_rest) = edges.as_chunks::<2>();
    let (loads, load_rest) = line_loads.as_chunks::<3>();
    if !rest.is_empty() || !facet_rest.is_empty() || !pair_rest.is_empty() {
        return Err(refuse(format!(
            "{} coordinates, {} facet indices and {} edge indices: not 3, 3 and 2 per item",
            points.len(),
            triangles.len(),
            edges.len()
        )));
    }
    if !load_rest.is_empty() || loads.len() != pairs.len() {
        return Err(refuse(format!(
            "{} load components for {} edges: 3 per edge",
            line_loads.len(),
            pairs.len()
        )));
    }
    if let Some(&index) = triangles
        .iter()
        .chain(edges)
        .find(|&&index| index as usize >= vertices.len())
    {
        return Err(refuse(format!(
            "point {index} is not among the {} points",
            vertices.len()
        )));
    }
    if let Some(value) = points
        .iter()
        .chain(line_loads)
        .find(|value| !value.is_finite())
    {
        return Err(refuse(format!("{value} is not a finite number")));
    }
    let normals = facets
        .iter()
        .enumerate()
        .map(|(facet, nodes)| {
            let [first, second, third] = nodes.map(|node| vertices[node as usize]);
            let normal = cross(sub(second, first), sub(third, first));
            let length = dot(normal, normal).sqrt();
            if length > 0.0 {
                Ok(normal.map(|component| component / length))
            } else {
                Err(refuse(format!("facet {facet} has zero area")))
            }
        })
        .collect::<Result<Vec<_>, _>>()?;
    let axes = drilling_axes(vertices, facets);

    let mut holders: HashMap<(u32, u32), Vec<(usize, usize)>> = HashMap::new();
    for (facet, nodes) in facets.iter().enumerate() {
        for corner in 0..3 {
            let (from, to) = (nodes[corner], nodes[(corner + 1) % 3]);
            holders
                .entry((from.min(to), from.max(to)))
                .or_default()
                .push((facet, corner));
        }
    }

    let mut moments = vec![0.0; points.len()];
    for (&[first, second], load) in pairs.iter().zip(loads) {
        let sides = holders
            .get(&(first.min(second), first.max(second)))
            .ok_or_else(|| refuse(format!("no facet holds the edge {first}–{second}")))?;
        let share = 1.0 / crate::count::count_as_f64(sides.len());
        for &(facet, corner) in sides {
            let next = (corner + 1) % 3;
            let (from, to) = (facets[facet][corner], facets[facet][next]);
            let along = sub(vertices[to as usize], vertices[from as usize]);
            let length = dot(along, along).sqrt();
            let outward = cross(along, normals[facet]).map(|component| component / length);
            let moment = share * ALPHA_B * length * length * dot(*load, outward) / 12.0;
            for (node, slot, sign) in [(from, corner, -1.0), (to, next, 1.0)] {
                for (total, axis) in moments[3 * node as usize..3 * node as usize + 3]
                    .iter_mut()
                    .zip(axes[facet][slot])
                {
                    *total += sign * moment * axis;
                }
            }
        }
    }
    Ok(moments)
}
