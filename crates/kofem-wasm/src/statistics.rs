// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Browser bindings for the statistics of a result field the Results panel
//! lists: the element field averaged to the nodes as it is plotted, the
//! volume-weighted percentiles next to its min and max
//! (`kofem_fem::field_statistics`), where the field peaks, with the idealised
//! supports and loads on that node (`kofem_fem::field_peak`), and the safety
//! factors against yield (`kofem_fem::safety_factor`).

use kofem_fem::{
    AveragingOptions, BoundaryGroup, Condition, CouplingSurface, ElementMesh, NodalAveraging,
    NodalField, PeakInput, PickGeometry, SafetyFactor, SafetyInput, SafetyScope, SafetyStress,
    Selection, StatisticsMesh,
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

/// The safety factors against yield of the von Mises stress at each
/// element's nodes, recovered as the plot recovers it with its averaging
/// (`method`, `threshold`, `across_bodies`, as in [`element_nodal_field`]):
/// from the stress tensors `top` and, for shells, `bottom` (see
/// [`element_nodal_von_mises`]), or from `von_mises` values for a saved result
/// without tensors; exactly one of `top` and `von_mises` is given,
/// against its max and its volume-weighted `quantile`. `element_bodies` gives each element's
/// body as an index into `body_materials`, which holds each body's material
/// id; `yield_materials` and `yield_strengths` list the materials that have a
/// yield strength. The mesh arrays are those of [`nodal_percentiles`].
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
    top: Option<Vec<f64>>,
    bottom: Option<Vec<f64>>,
    von_mises: Option<Vec<f64>>,
    element_bodies: &[u32],
    body_materials: &[u32],
    yield_materials: &[u32],
    yield_strengths: &[f64],
    quantile: f64,
    method: &str,
    threshold: f64,
    across_bodies: bool,
) -> Result<SafetyFactorRows, JsError> {
    if yield_materials.len() != yield_strengths.len() {
        return Err(JsError::new(&format!(
            "safety factor: {} materials for {} yield strengths",
            yield_materials.len(),
            yield_strengths.len()
        )));
    }
    let given_tensors = top.is_some();
    let surfaces: Vec<Vec<f64>> = top.into_iter().chain(bottom).collect();
    let surfaces: Vec<&[f64]> = surfaces.iter().map(Vec::as_slice).collect();
    let values: Vec<f64>;
    let stress = match (given_tensors, von_mises) {
        (true, None) => SafetyStress::Tensors(&surfaces),
        (false, Some(given)) if surfaces.is_empty() => {
            values = given;
            SafetyStress::VonMises(&values)
        }
        _ => {
            return Err(JsError::new(
                "safety factor: give stress tensors or von Mises values, not both or neither",
            ))
        }
    };
    let yields: Vec<(u32, f64)> = yield_materials
        .iter()
        .copied()
        .zip(yield_strengths.iter().copied())
        .collect();
    let rows = kofem_fem::safety_factors(
        &SafetyInput {
            elements: ElementMesh {
                points,
                tets,
                tet_nodes: tet_nodes as usize,
                hexes,
                shell_triangles,
                shell_thicknesses,
            },
            stress,
            element_bodies,
            body_materials,
            yield_strengths: &yields,
            averaging: averaging(method, threshold, across_bodies)?,
        },
        quantile,
    )
    .map_err(|error| to_js(&error))?;
    Ok(SafetyFactorRows { rows })
}

/// The plot's averaging from its `method` name (`"none"`, `"mean"`,
/// `"patch"` or `"element"`), `threshold` and `across_bodies`.
fn averaging(
    method: &str,
    threshold: f64,
    across_bodies: bool,
) -> Result<AveragingOptions, JsError> {
    let method = match method {
        "none" => NodalAveraging::None,
        "mean" => NodalAveraging::Mean,
        "patch" => NodalAveraging::PatchRecovery,
        "element" => NodalAveraging::ByElementType,
        other => {
            return Err(JsError::new(&format!(
                "nodal averaging is \"none\", \"mean\", \"patch\" or \"element\", got \"{other}\""
            )))
        }
    };
    Ok(AveragingOptions {
        method,
        threshold,
        across_bodies,
    })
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

/// The plotted field at each element's nodes, and the nodes where patch
/// recovery could not fit and the mean stands in (`kofem_fem::NodalField`,
/// KOF-609).
#[wasm_bindgen]
pub struct PlottedNodalField {
    field: NodalField,
}

#[wasm_bindgen]
impl PlottedNodalField {
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn values(&self) -> Vec<f64> {
        self.field.values.clone()
    }

    /// The point indices, ascending, as in `kofem_fem::NodalField::averaged_nodes`.
    #[wasm_bindgen(getter, js_name = averagedNodes)]
    #[must_use]
    pub fn averaged_nodes(&self) -> Vec<u32> {
        self.field.averaged_nodes.clone()
    }
}

/// The plotted field at each element's nodes (`kofem_fem::element_nodal_field`,
/// KOF-428). `values` holds each element's own values at its nodes in its node
/// order, the elements in family order (tetrahedra, then hexahedra, then
/// triangles); `bodies` each element's body. `method` is "none" (every element
/// keeps its values), "mean" (the volume-weighted mean), "patch" (patch
/// recovery) or "element" (the mean for solid elements, patch recovery for
/// triangles); a node is averaged where its elements differ by no more than
/// `threshold` (0 to 1) of the field's range, across bodies only when
/// `across_bodies`. The mesh arrays are those of [`nodal_percentiles`].
///
/// # Errors
/// An unknown method, and the checks of [`kofem_fem::element_nodal_field`].
#[wasm_bindgen(js_name = elementNodalField)]
#[expect(
    clippy::too_many_arguments,
    reason = "a flat wasm-bindgen signature: typed arrays in, one call per plotted field"
)]
pub fn element_nodal_field(
    points: &[f64],
    tets: &[u32],
    tet_nodes: u32,
    hexes: &[u32],
    shell_triangles: &[u32],
    shell_thicknesses: &[f64],
    bodies: &[u32],
    values: &[f64],
    method: &str,
    threshold: f64,
    across_bodies: bool,
) -> Result<PlottedNodalField, JsError> {
    kofem_fem::element_nodal_field(
        &ElementMesh {
            points,
            tets,
            tet_nodes: tet_nodes as usize,
            hexes,
            shell_triangles,
            shell_thicknesses,
        },
        bodies,
        values,
        averaging(method, threshold, across_bodies)?,
    )
    .map(|field| PlottedNodalField { field })
    .map_err(|error| to_js(&error))
}

/// The plotted von Mises stress at each element's nodes, laid out as in
/// [`element_nodal_field`], from the stress tensors at the element nodes:
/// `top` and, for a shell model, `bottom` (`[σxx, σyy, σzz, τxy, τyz, τzx]`
/// each). Patch recovery fits the components and takes the von Mises stress
/// of the fitted tensor (KOF-555); the mean and the unaveraged plot average
/// the von Mises values.
///
/// # Errors
/// The checks of [`kofem_fem::element_nodal_von_mises`].
#[wasm_bindgen(js_name = elementNodalVonMises)]
#[expect(
    clippy::too_many_arguments,
    reason = "a flat wasm-bindgen signature: typed arrays in, one call per plotted field"
)]
pub fn element_nodal_von_mises(
    points: &[f64],
    tets: &[u32],
    tet_nodes: u32,
    hexes: &[u32],
    shell_triangles: &[u32],
    shell_thicknesses: &[f64],
    bodies: &[u32],
    top: &[f64],
    bottom_tensors: Option<Vec<f64>>,
    method: &str,
    threshold: f64,
    across_bodies: bool,
) -> Result<PlottedNodalField, JsError> {
    let bottom: Vec<f64>;
    let surfaces: Vec<&[f64]> = match bottom_tensors {
        Some(given) => {
            bottom = given;
            vec![top, &bottom]
        }
        None => vec![top],
    };
    kofem_fem::element_nodal_von_mises(
        &ElementMesh {
            points,
            tets,
            tet_nodes: tet_nodes as usize,
            hexes,
            shell_triangles,
            shell_thicknesses,
        },
        bodies,
        &surfaces,
        averaging(method, threshold, across_bodies)?,
    )
    .map(|field| PlottedNodalField { field })
    .map_err(|error| to_js(&error))
}

/// The volume-weighted `quantiles` (each in [0, 1]) of a field given at each
/// element's nodes, laid out as in [`element_nodal_field`]. The mesh arrays
/// are those of [`nodal_percentiles`].
///
/// # Errors
/// The checks of [`kofem_fem::element_node_percentiles`].
#[wasm_bindgen(js_name = elementNodePercentiles)]
#[expect(
    clippy::too_many_arguments,
    reason = "a flat wasm-bindgen signature: typed arrays in, one call per plotted field"
)]
pub fn element_node_percentiles(
    points: &[f64],
    tets: &[u32],
    tet_nodes: u32,
    hexes: &[u32],
    shell_triangles: &[u32],
    shell_thicknesses: &[f64],
    values: &[f64],
    quantiles: &[f64],
) -> Result<Vec<f64>, JsError> {
    kofem_fem::element_node_percentiles(
        &ElementMesh {
            points,
            tets,
            tet_nodes: tet_nodes as usize,
            hexes,
            shell_triangles,
            shell_thicknesses,
        },
        values,
        quantiles,
    )
    .map_err(|error| to_js(&error))
}

/// The von Mises stress of each tensor, six values each (σxx, σyy, σzz, τxy,
/// τyz, τzx), as `kofem_fem::tensor_von_mises`.
///
/// # Errors
/// An array that is not whole tensors.
#[wasm_bindgen(js_name = tensorVonMises)]
pub fn tensor_von_mises(tensors: &[f64]) -> Result<Vec<f64>, JsError> {
    kofem_fem::tensor_von_mises(tensors).map_err(|error| to_js(&error))
}
