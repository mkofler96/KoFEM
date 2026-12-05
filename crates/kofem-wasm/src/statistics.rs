// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Browser bindings for the statistics of a result field the Results panel
//! lists: the element field averaged to the nodes as it is plotted, the
//! volume-weighted percentiles next to its min and max
//! (`kofem_fem::field_statistics`), where the field peaks, with the idealised
//! supports and loads on that node (`kofem_fem::field_peak`), and the safety
//! factors against yield (`kofem_fem::safety_factor`).

use kofem_fem::{
    BoundaryGroup, Condition, CouplingSurface, ElementMesh, PeakInput, PickGeometry, SafetyFactor,
    SafetyInput, SafetyScope, SafetyStress, Selection, StatisticsMesh,
};
use wasm_bindgen::prelude::*;

use crate::to_js;

/// The volume-weighted `quantiles` (each in [0, 1]) of `values`, one per node.
/// `tets` holds `tet_nodes` (4 or 10) nodes per tetrahedron, `hexes` eight per
/// hexahedron, `shell_triangles` three per facet with one thickness each in
/// `shell_thicknesses`.
///
/// # Errors
/// The checks of [`kofem_fem::nodal_percentiles`].
#[wasm_bindgen(js_name = nodalPercentiles)]
#[expect(
    clippy::too_many_arguments,
    reason = "a flat wasm-bindgen signature: typed arrays in, one call per plotted field"
)]
pub fn nodal_percentiles(
    points: &[f64],
    values: &[f64],
    tets: &[u32],
    tet_nodes: u32,
    hexes: &[u32],
    shell_triangles: &[u32],
    shell_thicknesses: &[f64],
    quantiles: &[f64],
) -> Result<Vec<f64>, JsError> {
    kofem_fem::nodal_percentiles(
        &StatisticsMesh {
            points,
            values,
            tets,
            tet_nodes: tet_nodes as usize,
            hexes,
            shell_triangles,
            shell_thicknesses,
        },
        quantiles,
    )
    .map_err(|error| to_js(&error))
}

/// The safety factors of a result (`kofem_fem::safety_factor`), one row per
/// factor: over the whole model, or per body.
#[wasm_bindgen]
pub struct SafetyFactorRows {
    rows: Vec<SafetyFactor>,
}

#[wasm_bindgen]
impl SafetyFactorRows {
    /// Whether the one row is over the whole model, of one material.
    #[wasm_bindgen(getter, js_name = wholeModel)]
    #[must_use]
    pub fn whole_model(&self) -> bool {
        matches!(
            self.rows[..],
            [SafetyFactor {
                scope: SafetyScope::Model,
                ..
            }]
        )
    }

    /// Each row's body index; empty for a whole-model row.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn bodies(&self) -> Vec<u32> {
        self.rows
            .iter()
            .filter_map(|row| match row.scope {
                SafetyScope::Model => None,
                SafetyScope::Body(body) => u32::try_from(body).ok(),
            })
            .collect()
    }

    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn materials(&self) -> Vec<u32> {
        self.rows.iter().map(|row| row.material).collect()
    }

    #[wasm_bindgen(getter, js_name = yieldStrengths)]
    #[must_use]
    pub fn yield_strengths(&self) -> Vec<f64> {
        self.rows.iter().map(|row| row.yield_strength).collect()
    }

    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn max(&self) -> Vec<f64> {
        self.rows.iter().map(|row| row.max).collect()
    }

    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn quantile(&self) -> Vec<f64> {
        self.rows.iter().map(|row| row.quantile).collect()
    }

    #[wasm_bindgen(getter, js_name = maxFactors)]
    #[must_use]
    pub fn max_factors(&self) -> Vec<f64> {
        self.rows.iter().map(|row| row.max_factor).collect()
    }

    #[wasm_bindgen(getter, js_name = quantileFactors)]
    #[must_use]
    pub fn quantile_factors(&self) -> Vec<f64> {
        self.rows.iter().map(|row| row.quantile_factor).collect()
    }
}

/// The safety factors against yield of a von Mises field, one value per
/// element (tetrahedra, then hexahedra, then shell facets): a result saved
/// before it carried stress tensors (KOF-447). A result with tensors takes
/// [`safety_factors_from_stress`]. Against its max and its volume-weighted
/// `quantile`; `element_bodies` gives each element's body as an index into
/// `body_materials`, which holds each body's material id; `yield_materials`
/// and `yield_strengths` list the materials that have a yield strength. The
/// mesh arrays are those of [`nodal_percentiles`].
///
/// # Errors
/// Yield lists of different lengths, and the checks of
/// [`kofem_fem::safety_factors`].
#[wasm_bindgen(js_name = safetyFactors)]
#[expect(
    clippy::too_many_arguments,
    reason = "a flat wasm-bindgen signature: typed arrays in, one call per result"
)]
pub fn safety_factors(
    points: &[f64],
    tets: &[u32],
    tet_nodes: u32,
    hexes: &[u32],
    shell_triangles: &[u32],
    shell_thicknesses: &[f64],
    von_mises: &[f64],
    element_bodies: &[u32],
    body_materials: &[u32],
    yield_materials: &[u32],
    yield_strengths: &[f64],
    quantile: f64,
) -> Result<SafetyFactorRows, JsError> {
    safety_rows(
        ElementMesh {
            points,
            tets,
            tet_nodes: tet_nodes as usize,
            hexes,
            shell_triangles,
            shell_thicknesses,
        },
        SafetyStress::ElementVonMises(von_mises),
        element_bodies,
        body_materials,
        (yield_materials, yield_strengths),
        quantile,
    )
}

/// As [`safety_factors`], from the result's stress tensors, its von Mises
/// stress recovered as it is plotted ([`nodal_von_mises`]): `tensors` holds
/// `surfaces` surfaces' corner tensors one after another.
///
/// # Errors
/// A tensor count that does not split into `surfaces` surfaces, and the
/// checks of [`safety_factors`].
#[wasm_bindgen(js_name = safetyFactorsFromStress)]
#[expect(
    clippy::too_many_arguments,
    reason = "a flat wasm-bindgen signature: typed arrays in, one call per result"
)]
pub fn safety_factors_from_stress(
    points: &[f64],
    tets: &[u32],
    tet_nodes: u32,
    hexes: &[u32],
    shell_triangles: &[u32],
    shell_thicknesses: &[f64],
    tensors: &[f64],
    surfaces: u32,
    element_bodies: &[u32],
    body_materials: &[u32],
    yield_materials: &[u32],
    yield_strengths: &[f64],
    quantile: f64,
) -> Result<SafetyFactorRows, JsError> {
    let surfaces = split_surfaces(tensors, surfaces)?;
    safety_rows(
        ElementMesh {
            points,
            tets,
            tet_nodes: tet_nodes as usize,
            hexes,
            shell_triangles,
            shell_thicknesses,
        },
        SafetyStress::Tensors(&surfaces),
        element_bodies,
        body_materials,
        (yield_materials, yield_strengths),
        quantile,
    )
}

fn safety_rows(
    elements: ElementMesh<'_>,
    stress: SafetyStress<'_>,
    element_bodies: &[u32],
    body_materials: &[u32],
    (yield_materials, yield_strengths): (&[u32], &[f64]),
    quantile: f64,
) -> Result<SafetyFactorRows, JsError> {
    if yield_materials.len() != yield_strengths.len() {
        return Err(JsError::new(&format!(
            "safety factor: {} materials for {} yield strengths",
            yield_materials.len(),
            yield_strengths.len()
        )));
    }
    let yields: Vec<(u32, f64)> = yield_materials
        .iter()
        .copied()
        .zip(yield_strengths.iter().copied())
        .collect();
    let rows = kofem_fem::safety_factors(
        &SafetyInput {
            elements,
            stress,
            element_bodies,
            body_materials,
            yield_strengths: &yields,
        },
        quantile,
    )
    .map_err(|error| to_js(&error))?;
    Ok(SafetyFactorRows { rows })
}

/// `tensors` as `surfaces` equal runs, one per surface.
fn split_surfaces(tensors: &[f64], surfaces: u32) -> Result<Vec<&[f64]>, JsError> {
    let surfaces = surfaces as usize;
    if surfaces == 0 || !tensors.len().is_multiple_of(surfaces) {
        return Err(JsError::new(&format!(
            "{} stress values do not split into {surfaces} surfaces",
            tensors.len()
        )));
    }
    Ok(tensors.chunks_exact(tensors.len() / surfaces).collect())
}

/// The support, load and coupling groups for `fieldPeak`, added one group at
/// a time: `support` or `load` opens a group, and each `select` adds a pick to
/// the group opened last.
#[wasm_bindgen]
#[derive(Default)]
pub struct PeakConditions {
    groups: Vec<BoundaryGroup>,
    couplings: Vec<CouplingSurface>,
}

#[wasm_bindgen]
impl PeakConditions {
    #[wasm_bindgen(constructor)]
    #[must_use]
    pub fn new() -> PeakConditions {
        PeakConditions::default()
    }

    /// Open a support group that holds `dofs` (0–2 translations, 3–5
    /// rotations).
    pub fn support(&mut self, dofs: &[u32]) {
        self.groups.push(BoundaryGroup {
            condition: Condition::Support {
                dofs: dofs.to_vec(),
            },
            selections: Vec::new(),
        });
    }

    /// Open a load group.
    pub fn load(&mut self) {
        self.groups.push(BoundaryGroup {
            condition: Condition::Load,
            selections: Vec::new(),
        });
    }

    /// Add a pick of the node indices `nodes` to the group opened last.
    /// `geometry` is "face", "edge" or "point", or undefined for a pick saved
    /// before its kind was recorded.
    ///
    /// # Errors
    /// No group opened yet, or an unknown `geometry`.
    pub fn select(&mut self, geometry: Option<String>, nodes: &[u32]) -> Result<(), JsError> {
        let geometry = match geometry {
            None => PickGeometry::Unrecorded,
            Some(kind) => pick_geometry(&kind)?,
        };
        let group = self
            .groups
            .last_mut()
            .ok_or_else(|| JsError::new("a pick needs a support or load group to belong to"))?;
        group.selections.push(Selection {
            geometry,
            nodes: nodes.to_vec(),
        });
        Ok(())
    }

    /// Add the coupling of the reference point `reference` to the surface
    /// nodes `nodes`.
    pub fn coupling(&mut self, reference: u32, nodes: &[u32]) {
        self.couplings.push(CouplingSurface {
            reference,
            nodes: nodes.to_vec(),
        });
    }
}

fn pick_geometry(kind: &str) -> Result<PickGeometry, JsError> {
    match kind {
        "face" => Ok(PickGeometry::Face),
        "edge" => Ok(PickGeometry::Edge),
        "point" => Ok(PickGeometry::Point),
        other => Err(JsError::new(&format!(
            "a pick is a face, an edge or a point, got \"{other}\""
        ))),
    }
}

/// Where a nodal field peaks (from `fieldPeak`).
#[wasm_bindgen]
pub struct FieldPeak {
    peak: kofem_fem::FieldPeak,
}

#[wasm_bindgen]
impl FieldPeak {
    /// The node's index in the field; the first such node on a tie.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn node(&self) -> usize {
        self.peak.node
    }

    /// The node's coordinates, x, y, z.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn at(&self) -> Vec<f64> {
        self.peak.at.to_vec()
    }

    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn value(&self) -> f64 {
        self.peak.value
    }

    /// The idealised groups that hold the node, by the order they were
    /// added, ascending.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn idealised(&self) -> Vec<usize> {
        self.peak.idealised.clone()
    }
}

/// Where `values` (one per node at `points`, x, y, z each) is largest, and
/// which of the idealised groups in `conditions` hold that node or a node it
/// shares an element with. `shell_triangles` holds three node indices per
/// shell facet; `element_nodes` every element's node indices, element `e`
/// from `element_offsets[e]` to `element_offsets[e + 1]`.
///
/// # Errors
/// The checks of [`kofem_fem::field_peak`].
#[wasm_bindgen(js_name = fieldPeak)]
pub fn field_peak(
    points: &[f64],
    values: &[f64],
    shell_triangles: &[u32],
    element_nodes: &[u32],
    element_offsets: &[u32],
    conditions: &PeakConditions,
) -> Result<FieldPeak, JsError> {
    kofem_fem::field_peak(&PeakInput {
        points,
        values,
        shell_triangles,
        element_nodes,
        element_offsets,
        groups: &conditions.groups,
        couplings: &conditions.couplings,
    })
    .map(|peak| FieldPeak { peak })
    .map_err(|error| to_js(&error))
}

/// An element field recovered at the nodes, as the result is plotted: one
/// value per element (tetrahedra, then hexahedra, then triangles), taken at
/// its centroid. The mesh arrays are those of [`nodal_percentiles`].
///
/// # Errors
/// The checks of [`kofem_fem::nodal_recovery`].
#[wasm_bindgen(js_name = nodalRecovery)]
pub fn nodal_recovery(
    points: &[f64],
    tets: &[u32],
    tet_nodes: u32,
    hexes: &[u32],
    shell_triangles: &[u32],
    shell_thicknesses: &[f64],
    values: &[f64],
) -> Result<Vec<f64>, JsError> {
    kofem_fem::nodal_recovery(
        &ElementMesh {
            points,
            tets,
            tet_nodes: tet_nodes as usize,
            hexes,
            shell_triangles,
            shell_thicknesses,
        },
        values,
    )
    .map_err(|error| to_js(&error))
}

/// As [`nodal_recovery`], for one value per element node: each element's node
/// values in its node order, the elements in family order.
///
/// # Errors
/// The checks of [`kofem_fem::nodal_recovery_corners`].
#[wasm_bindgen(js_name = nodalRecoveryCorners)]
pub fn nodal_recovery_corners(
    points: &[f64],
    tets: &[u32],
    tet_nodes: u32,
    hexes: &[u32],
    shell_triangles: &[u32],
    shell_thicknesses: &[f64],
    values: &[f64],
) -> Result<Vec<f64>, JsError> {
    kofem_fem::nodal_recovery_corners(
        &ElementMesh {
            points,
            tets,
            tet_nodes: tet_nodes as usize,
            hexes,
            shell_triangles,
            shell_thicknesses,
        },
        values,
    )
    .map_err(|error| to_js(&error))
}

/// The von Mises stress at the nodes, as it is plotted: the stress tensors
/// recovered at the nodes and the von Mises stress taken of them, on a model
/// with shells the worse of its surfaces. `tensors` holds `surfaces`
/// surfaces' corner tensors one after another, six values per element node
/// in the order of [`nodal_recovery_corners`]. The mesh arrays are those of
/// [`nodal_percentiles`].
///
/// # Errors
/// A tensor count that does not split into `surfaces` surfaces, and the
/// checks of [`kofem_fem::nodal_von_mises`].
#[wasm_bindgen(js_name = nodalVonMises)]
#[expect(
    clippy::too_many_arguments,
    reason = "a flat wasm-bindgen signature: typed arrays in, one call per plotted field"
)]
pub fn nodal_von_mises(
    points: &[f64],
    tets: &[u32],
    tet_nodes: u32,
    hexes: &[u32],
    shell_triangles: &[u32],
    shell_thicknesses: &[f64],
    tensors: &[f64],
    surfaces: u32,
) -> Result<Vec<f64>, JsError> {
    kofem_fem::nodal_von_mises(
        &ElementMesh {
            points,
            tets,
            tet_nodes: tet_nodes as usize,
            hexes,
            shell_triangles,
            shell_thicknesses,
        },
        &split_surfaces(tensors, surfaces)?,
    )
    .map_err(|error| to_js(&error))
}
