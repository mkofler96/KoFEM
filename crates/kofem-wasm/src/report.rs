// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Browser binding for the analysis report's numbers (`kofem_fem::report`).

use wasm_bindgen::prelude::*;

use kofem_fem::ElementMesh;

use crate::to_js;

/// The report's numbers from the nodal displacements (x, y, z per node) and
/// the nodal von Mises stress the app draws, over the model's elements (the
/// mesh arrays of `nodalPercentiles`): `[max |u|, its node index, max von
/// Mises, 99th-percentile von Mises]`. A node no element uses has no stress
/// (NaN) and is left out.
///
/// # Errors
/// The checks of [`kofem_fem::report_stats`].
#[wasm_bindgen(js_name = reportStats)]
#[allow(
    clippy::too_many_arguments,
    reason = "the mesh arrays cross the boundary one by one, as in nodalPercentiles"
)]
pub fn report_stats(
    displacements: &[f64],
    von_mises: &[f64],
    points: &[f64],
    tets: &[u32],
    tet_nodes: u32,
    hexes: &[u32],
    shell_triangles: &[u32],
    shell_thicknesses: &[f64],
) -> Result<Vec<f64>, JsError> {
    let stats = kofem_fem::report_stats(
        displacements,
        von_mises,
        &ElementMesh {
            points,
            tets,
            tet_nodes: tet_nodes as usize,
            hexes,
            shell_triangles,
            shell_thicknesses,
        },
    )
    .map_err(|error| to_js(&error))?;
    #[allow(clippy::cast_precision_loss, reason = "a node index is far below 2^52")]
    let node = stats.max_displacement_node as f64;
    Ok(vec![
        stats.max_displacement,
        node,
        stats.max_von_mises,
        stats.p99_von_mises,
    ])
}
