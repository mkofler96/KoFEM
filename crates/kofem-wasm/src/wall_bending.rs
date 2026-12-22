// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Browser binding for how much too stiff a solved wall of linear
//! tetrahedra is (`kofem_fem::wall_bending`, KOF-665).

use kofem_fem::{FemError, TetMaterial, WallFaces};
use wasm_bindgen::prelude::*;

use crate::to_js;

/// What a solved wall holds and lacks; see `kofem_fem::WallBending`.
#[wasm_bindgen]
pub struct WallBendingEstimate {
    estimate: kofem_fem::WallBending,
}

#[wasm_bindgen]
impl WallBendingEstimate {
    /// Linear elements across the wall.
    #[wasm_bindgen(getter, js_name = elementsThrough)]
    #[must_use]
    pub fn elements_through(&self) -> f64 {
        self.estimate.elements_through
    }

    /// The wall's bending energy in the solve.
    #[wasm_bindgen(getter, js_name = bendingEnergy)]
    #[must_use]
    pub fn bending_energy(&self) -> f64 {
        self.estimate.bending_energy
    }

    /// The bending energy the converged solve would hold beyond it.
    #[wasm_bindgen(getter, js_name = missingEnergy)]
    #[must_use]
    pub fn missing_energy(&self) -> f64 {
        self.estimate.missing_energy
    }
}

fn wall_input(reason: String) -> JsError {
    to_js(&FemError::WallBendingInput { reason })
}

fn points_of(flat: &[f64]) -> Result<Vec<[f64; 3]>, JsError> {
    if !flat.len().is_multiple_of(3) {
        return Err(wall_input(format!(
            "{} point coordinates are not three per point",
            flat.len()
        )));
    }
    Ok(flat.as_chunks::<3>().0.to_vec())
}

fn triangles_of(flat: &[u32]) -> Result<Vec<[u32; 3]>, JsError> {
    if !flat.len().is_multiple_of(3) {
        return Err(wall_input(format!(
            "{} triangle corners are not three per triangle",
            flat.len()
        )));
    }
    Ok(flat.as_chunks::<3>().0.to_vec())
}

/// The bending a solved wall holds and lacks. `points` and `displacements`
/// are three per vertex; `face` and `partner` the corner indices of the
/// triangles of the wall's two faces; `thickness` in mm.
///
/// # Errors
/// Arrays that are not three per item, or the checks of
/// [`kofem_fem::wall_bending`].
#[wasm_bindgen(js_name = wallBending)]
pub fn wall_bending(
    points: &[f64],
    displacements: &[f64],
    face: &[u32],
    partner: &[u32],
    thickness: f64,
    young: f64,
    poisson: f64,
) -> Result<WallBendingEstimate, JsError> {
    let vertices = points_of(points)?;
    let face = triangles_of(face)?;
    let partner = triangles_of(partner)?;
    let estimate = kofem_fem::wall_bending(
        &vertices,
        displacements,
        &WallFaces {
            face: &face,
            partner: &partner,
            thickness,
            young,
            poisson,
        },
    )
    .map_err(|error| to_js(&error))?;
    Ok(WallBendingEstimate { estimate })
}

/// The strain energy of a displacement field over linear tetrahedra (four
/// corner indices each), with Young's modulus, Poisson's ratio and the free
/// thermal strain α·ΔT at the centre per tetrahedron.
///
/// # Errors
/// Arrays that do not match, or the checks of
/// [`kofem_fem::solid_strain_energy`].
#[wasm_bindgen(js_name = solidStrainEnergy)]
pub fn solid_strain_energy(
    points: &[f64],
    displacements: &[f64],
    tets: &[u32],
    young: &[f64],
    poisson: &[f64],
    thermal_strain: &[f64],
) -> Result<f64, JsError> {
    let vertices = points_of(points)?;
    if !tets.len().is_multiple_of(4) {
        return Err(wall_input(format!(
            "{} tetrahedron corners are not four per tetrahedron",
            tets.len()
        )));
    }
    let tets = tets.as_chunks::<4>().0.to_vec();
    if young.len() != poisson.len() || young.len() != thermal_strain.len() {
        return Err(wall_input(format!(
            "{} Young's moduli, {} Poisson's ratios and {} thermal strains",
            young.len(),
            poisson.len(),
            thermal_strain.len()
        )));
    }
    let materials: Vec<TetMaterial> = young
        .iter()
        .zip(poisson)
        .zip(thermal_strain)
        .map(|((&young, &poisson), &thermal_strain)| TetMaterial {
            young,
            poisson,
            thermal_strain,
        })
        .collect();
    kofem_fem::solid_strain_energy(&vertices, displacements, &tets, &materials)
        .map_err(|error| to_js(&error))
}
