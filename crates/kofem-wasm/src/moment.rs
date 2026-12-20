// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

use std::collections::BTreeMap;

use kofem_fem::moment_load::moment_on_linear_faces;
use wasm_bindgen::prelude::*;

use crate::to_js;

/// Entries per loaded node in [`moment_on_faces_js`]'s result.
const STRIDE: usize = 7;

/// The nodal loads of a moment on faces of linear elements, as
/// `kofem_fem::moment_load::moment_on_linear_faces`: `points` x, y, z per
/// point, `face_sizes` the node count of each face (3 a shell facet or a
/// solid's triangle, 2 a shell edge, 1 a lone node), `face_nodes` their
/// points in turn, `moment` the 3 global components (N·mm). Returns 7 values
/// per loaded point, sorted by point: its index, the force, then the moment
/// on its rotations (nonzero only for a twist about a line the faces lie
/// along, or on a lone node).
///
/// # Errors
/// Arrays that do not fit together, a point out of range, a non-finite
/// moment, or faces with no area or length.
#[wasm_bindgen(js_name = momentOnFaces)]
pub fn moment_on_faces_js(
    points: &[f64],
    face_sizes: &[u32],
    face_nodes: &[u32],
    moment: &[f64],
) -> Result<Vec<f64>, JsError> {
    let moment = <[f64; 3]>::try_from(moment).map_err(|_| {
        JsError::new(&format!(
            "moment on faces: expected 3 moment components, got {}",
            moment.len()
        ))
    })?;
    let (points, rest) = points.as_chunks::<3>();
    if !rest.is_empty() {
        return Err(JsError::new(&format!(
            "moment on faces: {} point coordinates are not x, y, z triples",
            points.len() * 3 + rest.len()
        )));
    }
    let total: usize = face_sizes.iter().map(|&size| size as usize).sum();
    if total != face_nodes.len() {
        return Err(JsError::new(&format!(
            "moment on faces: the face sizes add up to {total} nodes, but {} are given",
            face_nodes.len()
        )));
    }
    let mut faces = Vec::with_capacity(face_sizes.len());
    let mut start = 0;
    for &size in face_sizes {
        let end = start + size as usize;
        faces.push(&face_nodes[start..end]);
        start = end;
    }
    let loads = moment_on_linear_faces(moment, &faces, points).map_err(|error| to_js(&error))?;
    let mut by_node: BTreeMap<u32, [f64; 6]> = BTreeMap::new();
    for (node, force) in loads.forces {
        by_node.entry(node).or_insert([0.0; 6])[..3].copy_from_slice(&force);
    }
    for (node, nodal) in loads.moments {
        by_node.entry(node).or_insert([0.0; 6])[3..].copy_from_slice(&nodal);
    }
    let mut flat = Vec::with_capacity(STRIDE * by_node.len());
    for (node, values) in by_node {
        flat.push(f64::from(node));
        flat.extend(values);
    }
    Ok(flat)
}
