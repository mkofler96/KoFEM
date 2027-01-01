// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Browser bindings for the Kirchhoff shell solve (`kofem_fem::shell`).

use kofem_fem::shell::SHELL_NODE_DOFS;
use kofem_fem::{
    assemble_shell_stiffness, nodal_residual, prepare_ic_static, shell_constraints,
    shell_corner_stress_tensors, shell_edge_drilling_moments, shell_rotations, shell_translations,
    shell_von_mises, summarize_reactions, ShellMesh,
};
use wasm_bindgen::prelude::*;

use crate::stiffness::Stiffness;
use crate::{
    flatten_reactions, parse_materials, shell_surface, start_ic_run, to_js, ElasticSolution,
    SolveRun,
};

/// A validated Kirchhoff shell model (OPT drilling membrane + DKT bending facets).
#[wasm_bindgen]
pub struct ShellModel {
    pub(crate) mesh: ShellMesh,
    stiffness: Stiffness,
}

#[wasm_bindgen]
impl ShellModel {
    /// `vertices`: x,y,z per vertex. `triangles`: three vertex indices per
    /// facet. `thicknesses`: one per facet. `material_of_triangle`: index into
    /// `materials`, which holds (E, ν) pairs.
    ///
    /// # Errors
    /// The first malformed array, index, facet, thickness or material.
    #[wasm_bindgen(constructor)]
    pub fn new(
        vertices: &[f64],
        triangles: &[u32],
        thicknesses: &[f64],
        material_of_triangle: &[u32],
        materials: &[f64],
    ) -> Result<ShellModel, JsError> {
        let mesh = ShellMesh::new(
            vertices,
            triangles,
            thicknesses,
            material_of_triangle,
            parse_materials(materials)?,
        )
        .map_err(|error| to_js(&error))?;
        Ok(ShellModel {
            mesh,
            stiffness: Stiffness::new(),
        })
    }

    /// Six DOFs per vertex: u, v, w, θx, θy, θz.
    #[wasm_bindgen(getter, js_name = dofCount)]
    #[must_use]
    pub fn dof_count(&self) -> usize {
        SHELL_NODE_DOFS * self.mesh.vertex_count()
    }

    /// Assemble the global stiffness matrix; returns its non-zero count.
    pub fn assemble(&mut self) -> usize {
        let matrix = assemble_shell_stiffness(&self.mesh);
        let nnz = matrix.nnz();
        self.stiffness.set(matrix);
        nnz
    }

    /// Set up K·u = f with the given DOFs (6·vertex + component, component 0..5
    /// = u, v, w, θx, θy, θz) prescribed, as a run the caller advances in
    /// steps. `forces` holds forces and moments, 6 per vertex. The run stops on
    /// the force residual ‖f − K·u‖/‖f‖ ≤ `relative_tolerance`.
    ///
    /// # Errors
    /// Missing assembly, malformed constraints or forces, a DOF constrained to
    /// two values, a support or load on a vertex no facet uses, or an invalid
    /// tolerance.
    #[wasm_bindgen(js_name = startSolve)]
    pub fn start_solve(
        &self,
        fixed_dofs: &[u32],
        fixed_values: &[f64],
        forces: &[f64],
        relative_tolerance: f64,
    ) -> Result<SolveRun, JsError> {
        let constraints = shell_constraints(&self.mesh, fixed_dofs, fixed_values, forces)
            .map_err(|error| to_js(&error))?;
        let matrix = self.stiffness.lend("startSolve")?;
        let ic = prepare_ic_static(
            matrix,
            forces,
            &constraints,
            self.mesh.unused_vertex_count(),
        );
        start_ic_run(&self.stiffness, ic, SHELL_NODE_DOFS, relative_tolerance)
    }

    /// The reaction of each support for a solution of this model and the
    /// `forces` its solve took (6 per vertex), as
    /// `ElasticModel.supportReactions` returns it.
    ///
    /// # Errors
    /// Missing assembly, or a solution, forces or owners that do not fit.
    #[wasm_bindgen(js_name = supportReactions)]
    pub fn support_reactions(
        &self,
        solution: &ElasticSolution,
        forces: &[f64],
        owners: &[i32],
        supports: usize,
    ) -> Result<Vec<f64>, JsError> {
        let reactions = self.stiffness.with("supportReactions", |stiffness| {
            nodal_residual(stiffness, &solution.full_dofs, forces).map_err(|error| to_js(&error))
        })?;
        summarize_reactions(self.mesh.vertices(), &reactions, forces, owners, supports)
            .map(|summary| flatten_reactions(&summary))
            .map_err(|error| to_js(&error))
    }

    /// Von Mises stress of every facet for a solution (6 DOFs per vertex): the
    /// worse of the two surfaces z = ±t/2.
    ///
    /// # Errors
    /// A solution array that does not fit the mesh.
    #[wasm_bindgen(js_name = vonMises)]
    pub fn von_mises(&self, dofs: &[f64]) -> Result<Vec<f64>, JsError> {
        shell_von_mises(&self.mesh, dofs).map_err(|error| to_js(&error))
    }

    /// The stress tensor of every facet on `surface` ("top", "middle" or
    /// "bottom") at its three corners in node order, six values each: σxx,
    /// σyy, σzz, τxy, τyz, τzx in global axes.
    ///
    /// # Errors
    /// A solution array that does not fit the mesh, or an unknown surface.
    #[wasm_bindgen(js_name = stressTensors)]
    pub fn stress_tensors(&self, dofs: &[f64], surface: &str) -> Result<Vec<f64>, JsError> {
        shell_corner_stress_tensors(&self.mesh, dofs, shell_surface(surface)?)
            .map(|tensors| tensors.into_iter().flatten().collect())
            .map_err(|error| to_js(&error))
    }

    /// The three translations per vertex of a solution (6 DOFs per vertex),
    /// the layout the solid solve returns.
    ///
    /// # Errors
    /// A solution array that does not fit the mesh.
    pub fn translations(&self, dofs: &[f64]) -> Result<Vec<f64>, JsError> {
        shell_translations(&self.mesh, dofs).map_err(|error| to_js(&error))
    }

    /// The three rotations per vertex of a solution (6 DOFs per vertex).
    ///
    /// # Errors
    /// A solution array that does not fit the mesh.
    pub fn rotations(&self, dofs: &[f64]) -> Result<Vec<f64>, JsError> {
        shell_rotations(&self.mesh, dofs).map_err(|error| to_js(&error))
    }
}

/// The drilling moments of uniform line loads on shell edges, 3 per point in
/// global axes, as `kofem_fem::shell_edge_drilling_moments`: `points` x, y, z
/// per point, `triangles` 3 points per facet, `edges` 2 points per loaded
/// edge, `line_loads` the 3 global components of each edge's load per unit
/// length. They go with the end forces q·ℓ/2.
///
/// # Errors
/// Arrays of the wrong length, an index out of range, a non-finite value, a
/// facet of zero area, or an edge no facet holds.
#[wasm_bindgen(js_name = shellEdgeDrillingMoments)]
pub fn shell_edge_drilling_moments_js(
    points: &[f64],
    triangles: &[u32],
    edges: &[u32],
    line_loads: &[f64],
) -> Result<Vec<f64>, JsError> {
    shell_edge_drilling_moments(points, triangles, edges, line_loads).map_err(|error| to_js(&error))
}
