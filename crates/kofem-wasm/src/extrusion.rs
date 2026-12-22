// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Browser binding for a planar surface extruded to a closed solid
//! (`kofem_fem::planar_extrusion`, KOF-666): a 2D topology design's STL.

use wasm_bindgen::prelude::*;

use crate::to_js;

/// The closed, outward-wound solid the planar triangle soup `positions` (9
/// values per triangle) sweeps between the offsets `from` and `to` along the
/// plane's `normal` (3 values), as a triangle soup.
///
/// # Errors
/// A normal that is not 3 values, or what
/// `kofem_fem::extrude_planar_surface` refuses.
#[wasm_bindgen(js_name = extrudePlanarSurface)]
pub fn extrude_planar_surface(
    positions: &[f64],
    normal: &[f64],
    from: f64,
    to: f64,
) -> Result<Vec<f64>, JsError> {
    let &[along_x, along_y, along_z] = normal else {
        return Err(JsError::new(&format!(
            "planar extrusion: the normal has {} components, not 3",
            normal.len()
        )));
    };
    kofem_fem::extrude_planar_surface(positions, [along_x, along_y, along_z], from, to)
        .map_err(|error| to_js(&error))
}
