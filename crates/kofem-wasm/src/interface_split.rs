// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Browser binding for giving each body of a conforming mesh its own nodes
//! wherever no bonded face joins it to another: on removed interfaces
//! (KOF-541) and where bodies touch only along an edge or at a point
//! (KOF-623); `kofem_fem::interface_split`.

use wasm_bindgen::prelude::*;

/// A mesh with each body on its own nodes wherever no bonded face joins it.
#[wasm_bindgen]
pub struct MeshInterfaceSplit {
    split: kofem_fem::InterfaceSplit,
}

#[wasm_bindgen]
impl MeshInterfaceSplit {
    /// The node each new node copies: new node `nodeCount + k` copies
    /// `copiedFrom[k]`.
    #[wasm_bindgen(getter, js_name = copiedFrom)]
    #[must_use]
    pub fn copied_from(&self) -> Vec<u32> {
        self.split.copied_from.clone()
    }

    /// Four node indices per tetrahedron, on its own side's nodes.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn tets(&self) -> Vec<u32> {
        self.split.tets.clone()
    }

    /// Three node indices per surface triangle, a removed face's once per side.
    #[wasm_bindgen(getter, js_name = surfaceTriangles)]
    #[must_use]
    pub fn surface_triangles(&self) -> Vec<u32> {
        self.split.surface_triangles.clone()
    }

    /// The CAD face of each surface triangle.
    #[wasm_bindgen(getter, js_name = surfaceFaces)]
    #[must_use]
    pub fn surface_faces(&self) -> Vec<u32> {
        self.split.surface_faces.clone()
    }
}

/// Give each body its own nodes on the interfaces between the body pairs
/// `removed_pairs` (two body ids each) on their CAD faces `removed_faces`,
/// and where bodies touch only along an edge or at a point: see
/// `kofem_fem::split_interfaces`.
///
/// # Errors
/// A request that does not describe this mesh.
#[wasm_bindgen(js_name = splitInterfaces)]
pub fn split_interfaces(
    node_count: usize,
    tets: &[u32],
    tet_bodies: &[u32],
    surface_triangles: &[u32],
    surface_faces: &[u32],
    removed_pairs: &[u32],
    removed_faces: &[u32],
) -> Result<MeshInterfaceSplit, JsError> {
    kofem_fem::split_interfaces(
        node_count,
        tets,
        tet_bodies,
        surface_triangles,
        surface_faces,
        removed_pairs,
        removed_faces,
    )
    .map(|split| MeshInterfaceSplit { split })
    .map_err(|error| JsError::new(&error.to_string()))
}

/// The bodies whose tetrahedra own each surface triangle, two per triangle,
/// 0 where fewer own it: see `kofem_fem::surface_owners`.
///
/// # Errors
/// Arrays that are not whole elements or do not match.
#[wasm_bindgen(js_name = surfaceOwners)]
pub fn surface_owners(
    node_count: usize,
    tets: &[u32],
    tet_bodies: &[u32],
    surface_triangles: &[u32],
) -> Result<Vec<u32>, JsError> {
    kofem_fem::surface_owners(node_count, tets, tet_bodies, surface_triangles)
        .map_err(|error| JsError::new(&error.to_string()))
}
