// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Browser binding for the element count the Mesh panel shows before meshing
//! (`kofem_fem::mesh_estimate`, KOF-618).

use kofem_fem::mesh_estimate::{
    estimate_elements, BodyMeshing, BodySize, MeshingParameters, Tessellation,
};
use wasm_bindgen::prelude::*;

use crate::to_js;

/// How a body is meshed, as `meshings` encodes it.
const VOLUME: u8 = 0;
const SECTION: u8 = 1;

/// About how many elements a mesh of the listed bodies has. The tessellation
/// is `points` (x, y, z each), `triangles` (three point indices each) and the
/// body and CAD face of each triangle (`triangle_faces` empty when it has no
/// face ids). Body `bodies[i]` is meshed at `sizes[i]`, as a volume
/// (`meshings[i]` 0) or a 2D section (1) on the basis face `basis_faces[i]`,
/// 0 for a cut plane (CAD face ids start at 1). Face `face_ids[j]` has the
/// size `face_sizes[j]`. `min_size`, `grading`, `elements_per_edge` and
/// `elements_per_curve` are the Netgen parameters the mesh is made with;
/// a face whose own triangles exceed `count_up_to` is counted by its area.
///
/// # Errors
/// Arrays of different lengths, a meshing other than 0 or 1, a basis face on
/// a volume body, or the checks of [`kofem_fem::mesh_estimate::estimate_elements`].
#[wasm_bindgen(js_name = estimateMeshElements)]
#[expect(
    clippy::too_many_arguments,
    reason = "a flat wasm-bindgen signature: typed arrays in, one call per estimate"
)]
pub fn estimate_mesh_elements(
    points: &[f64],
    triangles: &[u32],
    triangle_bodies: &[u32],
    triangle_faces: &[u32],
    bodies: &[u32],
    sizes: &[f64],
    meshings: &[u8],
    basis_faces: &[u32],
    face_ids: &[u32],
    face_sizes: &[f64],
    min_size: f64,
    grading: f64,
    elements_per_edge: f64,
    elements_per_curve: f64,
    count_up_to: f64,
) -> Result<f64, JsError> {
    let refuse = |reason: String| Err(JsError::new(&format!("mesh estimate: {reason}")));
    if sizes.len() != bodies.len()
        || meshings.len() != bodies.len()
        || basis_faces.len() != bodies.len()
    {
        return refuse(format!(
            "{} bodies but {} sizes, {} meshings and {} basis faces",
            bodies.len(),
            sizes.len(),
            meshings.len(),
            basis_faces.len()
        ));
    }
    if face_ids.len() != face_sizes.len() {
        return refuse(format!(
            "{} face ids but {} face sizes",
            face_ids.len(),
            face_sizes.len()
        ));
    }
    let mut listed = Vec::with_capacity(bodies.len());
    for (i, &body) in bodies.iter().enumerate() {
        let meshing = match (meshings[i], basis_faces[i]) {
            (VOLUME, 0) => BodyMeshing::Volume,
            (SECTION, 0) => BodyMeshing::Section { basis_face: None },
            (SECTION, face) => BodyMeshing::Section {
                basis_face: Some(face),
            },
            (VOLUME, face) => {
                return refuse(format!(
                    "body {body} is meshed as a volume but has the basis face {face}"
                ))
            }
            (other, _) => return refuse(format!("body {body} has the meshing {other}")),
        };
        listed.push(BodySize {
            body,
            size: sizes[i],
            meshing,
        });
    }
    let faces: Vec<(u32, f64)> = face_ids
        .iter()
        .copied()
        .zip(face_sizes.iter().copied())
        .collect();
    let tessellation = Tessellation {
        points,
        triangles,
        bodies: triangle_bodies,
        faces: triangle_faces,
    };
    let parameters = MeshingParameters {
        min_size,
        grading,
        elements_per_edge,
        elements_per_curve,
        count_up_to,
    };
    estimate_elements(&tessellation, &listed, &faces, &parameters).map_err(|error| to_js(&error))
}
