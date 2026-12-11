// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Browser bindings for `kofem-netgen`: meshing a STEP part with netgen-rs
//! behind the dev-only `netgenRs` feature flag (KOF-612). The mesh crosses in
//! the arrays of the engine's `generate_fem_mesh`, so the worker stores it as
//! it stores the engine's.
//!
//! A module of its own, not part of `kofem-wasm`: netgen-rs and its solidcore
//! kernel are about ten times the size of the finite-element code, and only
//! the flag loads them.

use kofem_netgen::{mesh_step, MeshOptions, VolumeMesh};
use wasm_bindgen::prelude::*;

/// The nglib parameters of a mesh (`kofem_netgen::MeshOptions`).
#[wasm_bindgen]
pub struct NetgenRsOptions {
    options: MeshOptions,
}

#[wasm_bindgen]
impl NetgenRsOptions {
    #[wasm_bindgen(constructor)]
    #[must_use]
    pub fn new(
        max_size: f64,
        min_size: f64,
        grading: f64,
        elements_per_edge: f64,
        elements_per_curve: f64,
        optsteps_2d: i32,
        optsteps_3d: i32,
    ) -> NetgenRsOptions {
        Self {
            options: MeshOptions {
                max_size,
                min_size,
                grading,
                elements_per_edge,
                elements_per_curve,
                optsteps_2d,
                optsteps_3d,
            },
        }
    }
}

/// A netgen-rs volume mesh, copied out of WASM memory by its getters.
#[wasm_bindgen]
pub struct NetgenRsMesh {
    mesh: VolumeMesh,
}

#[wasm_bindgen]
impl NetgenRsMesh {
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn vertices(&self) -> Vec<f64> {
        self.mesh.vertices.clone()
    }

    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn tetrahedra(&self) -> Vec<i32> {
        self.mesh.tetrahedra.clone()
    }

    #[wasm_bindgen(getter, js_name = bodyIds)]
    #[must_use]
    pub fn body_ids(&self) -> Vec<i32> {
        self.mesh.body_ids.clone()
    }

    #[wasm_bindgen(getter, js_name = surfaceTriangles)]
    #[must_use]
    pub fn surface_triangles(&self) -> Vec<i32> {
        self.mesh.surface_triangles.clone()
    }

    #[wasm_bindgen(getter, js_name = surfaceFaceIds)]
    #[must_use]
    pub fn surface_face_ids(&self) -> Vec<i32> {
        self.mesh.surface_face_ids.clone()
    }
}

/// Meshes the one solid of the STEP file `step` with netgen-rs, its faces
/// numbered as OCCT numbers them: `occt_faces[k]` is the STEP
/// face entity of OCCT face `k + 1` (the engine's
/// `face_step_entities`), 0 for a face its repair rebuilt.
///
/// # Errors
/// A file that is not text, and every refusal and failure of
/// `kofem_netgen::mesh_step`.
#[wasm_bindgen(js_name = meshStepNetgenRs)]
pub fn mesh_step_netgen_rs(
    step: &[u8],
    occt_faces: &[u32],
    options: &NetgenRsOptions,
) -> Result<NetgenRsMesh, JsError> {
    let text = std::str::from_utf8(step)
        .map_err(|error| JsError::new(&format!("The STEP file is not text: {error}")))?;
    let mesh = mesh_step(text, occt_faces, &options.options)
        .map_err(|error| JsError::new(&error.to_string()))?;
    Ok(NetgenRsMesh { mesh })
}
