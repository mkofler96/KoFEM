// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Browser bindings for the beam-only solve (`kofem_fem::beam`).

use kofem_fem::beam::{
    assemble_beam_stiffness, beam_constraints, BeamMesh, BeamSection, SecondMoments, BEAM_NODE_DOFS,
};
use kofem_fem::{narrow_to_translations, prepare_ic_static, CgSettings, StoppingRule};
use wasm_bindgen::prelude::*;

use crate::stiffness::Stiffness;
use crate::{parse_materials, start_ic_run, to_js, SolveRun};

/// Values per section in the `sections` array.
const SECTION_STRIDE: usize = 7;

/// A validated beam-only model of two-node Timoshenko elements.
#[wasm_bindgen]
pub struct BeamModel {
    mesh: BeamMesh,
    stiffness: Stiffness,
}

#[wasm_bindgen]
impl BeamModel {
    /// `vertices`: x,y,z per vertex. `elements`: two vertex indices per
    /// element. `section_y`: x,y,z per element, the direction of its
    /// section's y axis. `sections`: seven values per section, A, Iy, Iz,
    /// Iyz, J and the shear areas along principal axes 1 and 2.
    /// `section_of_element` and `material_of_element` index `sections` and
    /// `materials`, which holds (E, ν) pairs.
    ///
    /// # Errors
    /// The first malformed array, index, element, section or material.
    #[wasm_bindgen(constructor)]
    pub fn new(
        vertices: &[f64],
        elements: &[u32],
        section_y: &[f64],
        sections: &[f64],
        section_of_element: &[u32],
        material_of_element: &[u32],
        materials: &[f64],
    ) -> Result<BeamModel, JsError> {
        let mesh = BeamMesh::new(
            vertices,
            elements,
            section_y,
            section_of_element,
            parse_sections(sections)?,
            material_of_element,
            parse_materials(materials)?,
        )
        .map_err(|error| to_js(&error))?;
        Ok(BeamModel {
            mesh,
            stiffness: Stiffness::new(),
        })
    }

    /// Six DOFs per vertex: u, v, w, θx, θy, θz.
    #[wasm_bindgen(getter, js_name = dofCount)]
    #[must_use]
    pub fn dof_count(&self) -> usize {
        BEAM_NODE_DOFS * self.mesh.vertex_count()
    }

    /// Assemble the global stiffness matrix; returns its non-zero count.
    pub fn assemble(&mut self) -> usize {
        let matrix = assemble_beam_stiffness(&self.mesh);
        let nnz = matrix.nnz();
        self.stiffness.set(matrix);
        nnz
    }

    /// Set up K·u = f with the given DOFs (6·vertex + component) prescribed,
    /// as a run the caller advances in steps, as `ShellModel.startSolve`
    /// does. `forces` holds forces and moments, 6 per vertex.
    ///
    /// # Errors
    /// Missing assembly, malformed constraints or forces, a DOF constrained
    /// to two values, a support or load on a vertex no element uses, or an
    /// invalid tolerance.
    #[wasm_bindgen(js_name = startSolve)]
    pub fn start_solve(
        &self,
        fixed_dofs: &[u32],
        fixed_values: &[f64],
        forces: &[f64],
        relative_tolerance: f64,
    ) -> Result<SolveRun, JsError> {
        let constraints = beam_constraints(&self.mesh, fixed_dofs, fixed_values, forces)
            .map_err(|error| to_js(&error))?;
        let matrix = self.stiffness.lend("startSolve")?;
        let ic = prepare_ic_static(
            matrix,
            forces,
            &constraints,
            self.mesh.unused_vertex_count(),
        );
        start_ic_run(&self.stiffness, ic, relative_tolerance)
    }

    /// The three translations per vertex of a solution (6 DOFs per vertex),
    /// the layout the solid solve returns.
    ///
    /// # Errors
    /// A solution array that does not fit the mesh.
    pub fn translations(&self, dofs: &[f64]) -> Result<Vec<f64>, JsError> {
        narrow_to_translations(self.mesh.vertex_count(), dofs).map_err(|error| to_js(&error))
    }
}

pub(crate) fn parse_sections(sections: &[f64]) -> Result<Vec<BeamSection>, JsError> {
    if !sections.len().is_multiple_of(SECTION_STRIDE) {
        return Err(JsError::new(&format!(
            "sections has {} values; expected {SECTION_STRIDE} per section (A, Iy, Iz, Iyz, J, \
             shear area along axis 1, along axis 2)",
            sections.len()
        )));
    }
    sections
        .as_chunks::<SECTION_STRIDE>()
        .0
        .iter()
        .enumerate()
        .map(|(index, &[area, iy, iz, iyz, torsion, along_1, along_2])| {
            BeamSection::new(
                index,
                area,
                SecondMoments { iy, iz, iyz },
                torsion,
                Some([along_1, along_2]),
            )
            .map_err(|error| to_js(&error))
        })
        .collect()
}

/// The ends of the beams made of `elements` (two vertex indices each) over
/// `vertices` (x,y,z each): four values per end, the vertex and the unit
/// direction out of the beam along its axis, in vertex order.
///
/// # Errors
/// Malformed arrays, an index out of range or an element of no length.
#[wasm_bindgen(js_name = beamEnds)]
pub fn beam_ends(vertices: &[f64], elements: &[u32]) -> Result<Vec<f64>, JsError> {
    if !vertices.len().is_multiple_of(3) || !elements.len().is_multiple_of(2) {
        return Err(JsError::new(&format!(
            "beamEnds: {} coordinates and {} element indices; expected 3 per vertex and 2 per \
             element",
            vertices.len(),
            elements.len()
        )));
    }
    let ends = kofem_fem::beam::beam_ends(vertices.as_chunks::<3>().0, elements.as_chunks::<2>().0)
        .map_err(|error| to_js(&error))?;
    #[allow(
        clippy::cast_precision_loss,
        reason = "a vertex index fits a JS number, the type the caller reads it as"
    )]
    Ok(ends
        .iter()
        .flat_map(|end| {
            let [along_x, along_y, along_z] = end.outward;
            [end.vertex as f64, along_x, along_y, along_z]
        })
        .collect())
}

/// Conjugate-gradient settings of the section's warping and shear-function
/// solves: a section mesh has a few thousand nodes at most, so a tight
/// tolerance costs little.
const SECTION_SETTINGS: CgSettings = CgSettings {
    relative_tolerance: 1e-12,
    max_iterations: 100_000,
    stopping: StoppingRule::ResidualNorm,
};

/// Values per section returned by [`beam_face_section`].
const FACE_SECTION_STRIDE: usize = 13;

/// The section of a beam along the unit `axis` from the triangle mesh of its
/// CAD end face (`vertices` x,y,z each, `triangles` three vertex indices
/// each), for Poisson's ratio `poisson` (KOF-552): thirteen values, the
/// seven a section takes in `MixedModel.addBeams` (A, Iy, Iz, Iyz, J and the
/// shear areas along principal axes 1 and 2), then the section's y axis and
/// its centroid, x,y,z each.
///
/// # Errors
/// As `kofem_fem::beam::beam_face_section`.
#[wasm_bindgen(js_name = beamFaceSection)]
pub fn beam_face_section(
    vertices: &[f64],
    triangles: &[u32],
    axis: &[f64],
    poisson: f64,
) -> Result<Vec<f64>, JsError> {
    let axis: [f64; 3] = axis.try_into().map_err(|_| {
        JsError::new(&format!(
            "beamFaceSection: the axis has {} values, expected x,y,z",
            axis.len()
        ))
    })?;
    let face =
        kofem_fem::beam::beam_face_section(vertices, triangles, axis, poisson, SECTION_SETTINGS)
            .map_err(|error| to_js(&error))?;
    let properties = face.properties();
    let moments = properties.second_moments;
    let mut out = Vec::with_capacity(FACE_SECTION_STRIDE);
    out.extend([
        properties.area,
        moments.iy,
        moments.iz,
        moments.iyz,
        properties.torsion_constant,
        properties.shear_areas.along_1,
        properties.shear_areas.along_2,
    ]);
    out.extend(face.section_y());
    out.extend(face.centroid());
    Ok(out)
}

/// The nodes of a beam axis from `start` to `end` (x,y,z each), split into
/// the fewest equal elements no longer than `max_size` mm, ends included:
/// x,y,z per node.
///
/// # Errors
/// Malformed points, an axis of no length or a size that is not positive.
#[wasm_bindgen(js_name = beamAxisPoints)]
pub fn beam_axis_points(start: &[f64], end: &[f64], max_size: f64) -> Result<Vec<f64>, JsError> {
    let point = |values: &[f64], name: &str| -> Result<[f64; 3], JsError> {
        values.try_into().map_err(|_| {
            JsError::new(&format!(
                "beamAxisPoints: {name} has {} values, expected x,y,z",
                values.len()
            ))
        })
    };
    let points =
        kofem_fem::beam::beam_axis_points(point(start, "start")?, point(end, "end")?, max_size)
            .map_err(|error| to_js(&error))?;
    Ok(points.into_iter().flatten().collect())
}

/// A beam region drawn as its own shape (KOF-552): its section swept along
/// the axis and closed by the end faces.
#[wasm_bindgen]
pub struct BeamShape {
    positions: Vec<f64>,
    triangles: Vec<u32>,
    displacements: Vec<f64>,
    stress: Vec<f64>,
}

#[wasm_bindgen]
impl BeamShape {
    /// x,y,z per vertex, undeformed.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn positions(&self) -> Vec<f64> {
        self.positions.clone()
    }

    /// Three vertex indices per triangle, wound outward.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn triangles(&self) -> Vec<u32> {
        self.triangles.clone()
    }

    /// The displacement, x,y,z per vertex.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn displacements(&self) -> Vec<f64> {
        self.displacements.clone()
    }

    /// The stress tensor per vertex: σxx, σyy, σzz, τxy, τyz, τzx.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn stress(&self) -> Vec<f64> {
        self.stress.clone()
    }
}

/// The drawn shape of one beam region and what each vertex shows.
/// `axis_points`: its axis nodes in order, x,y,z each; `dofs`: six per axis
/// node; the section mesh as `beamFaceSection` takes it.
///
/// # Errors
/// As `kofem_fem::beam::beam_shape`.
#[wasm_bindgen(js_name = beamShape)]
pub fn beam_shape(
    axis_points: &[f64],
    section_vertices: &[f64],
    section_triangles: &[u32],
    young: f64,
    poisson: f64,
    dofs: &[f64],
) -> Result<BeamShape, JsError> {
    let shape = kofem_fem::beam::beam_shape(
        &kofem_fem::beam::SolvedBeam {
            axis_points,
            section_vertices,
            section_triangles,
            young,
            poisson,
            dofs,
        },
        SECTION_SETTINGS,
    )
    .map_err(|error| to_js(&error))?;
    Ok(BeamShape {
        displacements: shape
            .points
            .iter()
            .flat_map(|point| point.displacement)
            .collect(),
        stress: shape.points.iter().flat_map(|point| point.stress).collect(),
        positions: shape.positions,
        triangles: shape.triangles,
    })
}

/// The section-force diagram of one beam region (KOF-552).
#[wasm_bindgen]
pub struct BeamForceDiagram {
    stations: Vec<f64>,
    forces: Vec<f64>,
    axes: Vec<f64>,
}

#[wasm_bindgen]
impl BeamForceDiagram {
    /// Each axis node's distance from the first, along the axis.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn stations(&self) -> Vec<f64> {
        self.stations.clone()
    }

    /// Twelve values per element: N, Vy, Vz, T, My, Mz at its start, then
    /// at its end, on the face whose outward normal is the axis.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn forces(&self) -> Vec<f64> {
        self.forces.clone()
    }

    /// The beam axis x and the section's y and z in model axes, x,y,z each.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn axes(&self) -> Vec<f64> {
        self.axes.clone()
    }
}

/// N, Vy, Vz, T, My and Mz along one beam region, its inputs as
/// `beamShape` takes them.
///
/// # Errors
/// As `kofem_fem::beam::beam_force_diagram`.
#[wasm_bindgen(js_name = beamForceDiagram)]
pub fn beam_force_diagram(
    axis_points: &[f64],
    section_vertices: &[f64],
    section_triangles: &[u32],
    young: f64,
    poisson: f64,
    dofs: &[f64],
) -> Result<BeamForceDiagram, JsError> {
    let diagram = kofem_fem::beam::beam_force_diagram(
        &kofem_fem::beam::SolvedBeam {
            axis_points,
            section_vertices,
            section_triangles,
            young,
            poisson,
            dofs,
        },
        SECTION_SETTINGS,
    )
    .map_err(|error| to_js(&error))?;
    Ok(BeamForceDiagram {
        forces: diagram
            .forces
            .iter()
            .flat_map(|ends| {
                ends.iter().flat_map(|end| {
                    [
                        end.axial,
                        end.shear_y,
                        end.shear_z,
                        end.torque,
                        end.moment_y,
                        end.moment_z,
                    ]
                })
            })
            .collect(),
        stations: diagram.stations,
        axes: diagram.axes.as_flattened().to_vec(),
    })
}
