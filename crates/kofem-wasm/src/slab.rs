// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Browser binding of `kofem_fem::slab_area_shares`: the area shares of the
//! part of a triangulated surface between two depths, as a screw's engaged
//! length grips the wall of its hole.

use wasm_bindgen::prelude::*;

use crate::to_js;

/// Each point's share of the area of `triangles` (three point indices each)
/// over `points` (x,y,z each) between `near` and `far` along `axis` from
/// `origin`: one value per point, zero for a point no clipped facet uses
/// (see `kofem_fem::slab_area_shares`).
///
/// # Errors
/// Malformed arrays, an index out of range, an axis without length, depths
/// that do not increase, or a slab that holds no area of the surface.
#[wasm_bindgen(js_name = slabAreaShares)]
pub fn slab_area_shares(
    points: &[f64],
    triangles: &[u32],
    origin: &[f64],
    axis: &[f64],
    near: f64,
    far: f64,
) -> Result<Vec<f64>, JsError> {
    let (Ok(origin), Ok(axis)) = (<[f64; 3]>::try_from(origin), <[f64; 3]>::try_from(axis)) else {
        return Err(JsError::new(&format!(
            "slabAreaShares: origin and axis need 3 values each, got {} and {}",
            origin.len(),
            axis.len()
        )));
    };
    if !points.len().is_multiple_of(3) || !triangles.len().is_multiple_of(3) {
        return Err(JsError::new(&format!(
            "slabAreaShares: {} coordinates and {} triangle indices; expected 3 per point and 3 \
             per triangle",
            points.len(),
            triangles.len()
        )));
    }
    let points = points.as_chunks::<3>().0;
    let shares = kofem_fem::slab_area_shares(
        points,
        triangles.as_chunks::<3>().0,
        origin,
        axis,
        [near, far],
    )
    .map_err(|error| to_js(&error))?;
    let mut out = vec![0.0; points.len()];
    for (point, share) in shares {
        out[point] = share;
    }
    Ok(out)
}
