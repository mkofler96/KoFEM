// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Browser bindings for the beam-only solve (`kofem_fem::beam`).

use kofem_fem::beam::{
    assemble_beam_stiffness, beam_constraints, BeamMesh, BeamSection, SecondMoments, BEAM_NODE_DOFS,
};
use kofem_fem::{narrow_to_translations, prepare_ic_static};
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
