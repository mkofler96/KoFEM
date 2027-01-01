// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Browser bindings for the beam-only solve (`kofem_fem::beam`).

use kofem_fem::beam::{
    assemble_beam_stiffness, beam_constraints, BeamMesh, BeamSection, JointFace, SecondMoments,
    BEAM_NODE_DOFS,
};
use kofem_fem::{
    index_as_u32, narrow_to_translations, prepare_ic_static, CgSettings, StoppingRule,
};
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
        start_ic_run(&self.stiffness, ic, BEAM_NODE_DOFS, relative_tolerance)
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
    let name = "beamAxisPoints";
    let points = kofem_fem::beam::beam_axis_points(
        xyz(start, name, "start")?,
        xyz(end, name, "end")?,
        max_size,
    )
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

/// `values` as one point x,y,z, for the error of `function`'s argument `name`.
fn xyz(values: &[f64], function: &str, name: &str) -> Result<[f64; 3], JsError> {
    values.try_into().map_err(|_| {
        JsError::new(&format!(
            "{function}: {name} has {} values, expected x,y,z",
            values.len()
        ))
    })
}

/// Where `point` lies on the axis from `start` to `end` (x,y,z each): its
/// distance along the axis from `start` in mm, or undefined when it does not
/// lie on the axis strictly between the ends within `tolerance` of the
/// axis's length (`kofem_fem::beam::axis_station`).
///
/// # Errors
/// Malformed points or an axis of no length.
#[wasm_bindgen(js_name = beamAxisStation)]
pub fn beam_axis_station(
    start: &[f64],
    end: &[f64],
    point: &[f64],
    tolerance: f64,
) -> Result<Option<f64>, JsError> {
    let name = "beamAxisStation";
    kofem_fem::beam::axis_station(
        xyz(start, name, "start")?,
        xyz(end, name, "end")?,
        xyz(point, name, "point")?,
        tolerance,
    )
    .map_err(|error| to_js(&error))
}

/// The point of the axis from `start` to `end` nearest `point`, x,y,z, or
/// undefined when its foot lies outside the ends or farther than `reach` mm
/// (`kofem_fem::beam::nearest_axis_point`).
///
/// # Errors
/// Malformed points or an axis of no length.
#[wasm_bindgen(js_name = beamNearestAxisPoint)]
pub fn beam_nearest_axis_point(
    start: &[f64],
    end: &[f64],
    point: &[f64],
    reach: f64,
    tolerance: f64,
) -> Result<Option<Vec<f64>>, JsError> {
    let name = "beamNearestAxisPoint";
    let foot = kofem_fem::beam::nearest_axis_point(
        xyz(start, name, "start")?,
        xyz(end, name, "end")?,
        xyz(point, name, "point")?,
        reach,
        tolerance,
    )
    .map_err(|error| to_js(&error))?;
    Ok(foot.map(Vec::from))
}

/// How a beam changes to pass through a reference point
/// (`kofem_fem::beam::thread_axis_node`). Nodes are numbered as the call gave
/// them, then the reference point, then `newNodes` in order.
#[wasm_bindgen]
pub struct BeamThread {
    removed_nodes: Vec<u32>,
    removed_elements: Vec<u32>,
    new_nodes: Vec<f64>,
    new_elements: Vec<u32>,
}

#[wasm_bindgen]
impl BeamThread {
    /// The beam's nodes no element uses any more.
    #[wasm_bindgen(getter, js_name = removedNodes)]
    #[must_use]
    pub fn removed_nodes(&self) -> Vec<u32> {
        self.removed_nodes.clone()
    }

    /// The beam's elements replaced, by index.
    #[wasm_bindgen(getter, js_name = removedElements)]
    #[must_use]
    pub fn removed_elements(&self) -> Vec<u32> {
        self.removed_elements.clone()
    }

    /// x,y,z per added node, from the beam's start to its end.
    #[wasm_bindgen(getter, js_name = newNodes)]
    #[must_use]
    pub fn new_nodes(&self) -> Vec<f64> {
        self.new_nodes.clone()
    }

    /// Two node indices per new element, from the beam's start to its end.
    #[wasm_bindgen(getter, js_name = newElements)]
    #[must_use]
    pub fn new_elements(&self) -> Vec<u32> {
        self.new_elements.clone()
    }
}

/// Split a beam to pass through `point` on its axis: `nodes` x,y,z per node,
/// `elements` two node indices per element, `pinned` the nodes that stay
/// besides the beam's ends (`kofem_fem::beam::thread_axis_node`).
///
/// # Errors
/// Malformed arrays, elements that are not one open chain, a point off the
/// axis between the ends, or a point at a node that stays.
#[wasm_bindgen(js_name = threadBeamNode)]
pub fn thread_beam_node(
    nodes: &[f64],
    elements: &[u32],
    point: &[f64],
    pinned: &[u32],
    tolerance: f64,
) -> Result<BeamThread, JsError> {
    let name = "threadBeamNode";
    let (positions, rest) = nodes.as_chunks::<3>();
    if !rest.is_empty() {
        return Err(JsError::new(&format!(
            "{name}: nodes has {} values, not x,y,z per node",
            nodes.len()
        )));
    }
    let (pairs, rest) = elements.as_chunks::<2>();
    if !rest.is_empty() {
        return Err(JsError::new(&format!(
            "{name}: elements has {} values, not two per element",
            elements.len()
        )));
    }
    let index = |value: &u32| -> Result<usize, JsError> {
        usize::try_from(*value)
            .map_err(|_| JsError::new(&format!("{name}: node index {value} does not fit")))
    };
    let pairs = pairs
        .iter()
        .map(|[from, to]| Ok([index(from)?, index(to)?]))
        .collect::<Result<Vec<_>, JsError>>()?;
    let pinned = pinned.iter().map(index).collect::<Result<Vec<_>, _>>()?;
    let threaded = kofem_fem::beam::thread_axis_node(
        positions,
        &pairs,
        xyz(point, name, "point")?,
        &pinned,
        tolerance,
    )
    .map_err(|error| to_js(&error))?;
    let indices = |values: &[usize]| values.iter().copied().map(index_as_u32).collect();
    Ok(BeamThread {
        removed_nodes: indices(&threaded.removed_nodes),
        removed_elements: indices(&threaded.removed_elements),
        new_nodes: threaded.new_nodes.into_iter().flatten().collect(),
        new_elements: threaded
            .new_elements
            .into_iter()
            .flatten()
            .map(index_as_u32)
            .collect(),
    })
}

/// How thick the plate is that a beam ends on, or undefined where it ends on
/// none (`kofem_fem::beam::plate_behind_joint`). `points`: x,y,z each.
/// `tets`: four point indices per solid element. `face`: three per triangle
/// of the solid's face at the joint. `inward`: the beam's axis, into the
/// solid. `fixed_dofs`: the supports, 3·point + axis.
///
/// # Errors
/// A malformed array, or what `plate_behind_joint` refuses.
#[wasm_bindgen(js_name = plateBehindBeam)]
pub fn plate_behind_beam(
    points: &[f64],
    tets: &[u32],
    face: &[u32],
    inward: &[f64],
    section_size: f64,
    fixed_dofs: &[u32],
) -> Result<Option<f64>, JsError> {
    let ((points, []), (tets, []), (face, []), Ok(inward)) = (
        points.as_chunks::<3>(),
        tets.as_chunks::<4>(),
        face.as_chunks::<3>(),
        <[f64; 3]>::try_from(inward),
    ) else {
        return Err(JsError::new(&format!(
            "plateBehindBeam: {} coordinates, {} tetrahedron, {} triangle and {} direction \
             values; expected 3 per point, 4 per tetrahedron, 3 per triangle and 3",
            points.len(),
            tets.len(),
            face.len(),
            inward.len()
        )));
    };
    kofem_fem::beam::plate_behind_joint(
        points,
        tets,
        JointFace {
            triangles: face,
            inward,
            section_size,
        },
        fixed_dofs,
    )
    .map_err(|error| to_js(&error))
}
