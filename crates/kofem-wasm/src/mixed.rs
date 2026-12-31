// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Browser bindings for the mixed solid + shell solve
//! (`kofem_fem::prepare_mixed_static`): linear or quadratic tets and Kirchhoff
//! shell facets over one node pool, joined by couplings. The same model takes
//! beam elements beside or instead of shell facets (`kofem_fem::MixedParts`),
//! each beam end joined to a solid face or to shell facets by a distributing
//! coupling from its end node.

use kofem_fem::beam::{assemble_beam_stiffness, BeamMesh};
use kofem_fem::shell::SHELL_NODE_DOFS;
use kofem_fem::{
    assemble_shell_stiffness, assemble_stiffness, corner_stress_tensors, fold_onto_vertices,
    load_on_held_nodes, mixed_residual, prepare_mixed_static, shell_corner_stress_tensors,
    shell_von_mises, summarize_solid_reactions, von_mises, with_outward_normals, AmgSettings,
    AppliedPreconditioner, BeamPart, BoundaryFaces, CsrMatrix, ElementOrder, MixedParts,
    MixedPreconditioner, PcgRun, PreconditionerChoice, PreparedMixed, ShellMesh, ShellPart,
    StoppingRule, TetMesh,
};
use wasm_bindgen::prelude::*;

use crate::beam::parse_sections;
use crate::stiffness::Loan;
use crate::{
    add_surface_load, flatten_reactions, parse_materials, shell_surface, to_js, Couplings,
    ElasticSolution, RunOutput, SolveRun, SurfaceLoadInput,
};

/// A validated mixed model: linear or quadratic tets and, when there are
/// any, Kirchhoff shell facets (OPT drilling membrane + DKT bending) and
/// two-node Timoshenko beams over the same nodes. A beam joins a shell
/// through a coupling, never at a shared node.
#[wasm_bindgen]
pub struct MixedModel {
    pub(crate) solid: TetMesh,
    shell: Option<ShellMesh>,
    beam: Option<BeamMesh>,
    solid_stiffness: Option<CsrMatrix>,
    /// The shell and the beam stiffness (6 per node), once assembled.
    shell_stiffness: Option<CsrMatrix>,
    beam_stiffness: Option<CsrMatrix>,
    /// The solid's boundary faces, found on the first surface load.
    boundary: Option<BoundaryFaces>,
}

impl MixedModel {
    /// The shell facets, if the model has any.
    pub(crate) fn shell(&self) -> Option<&ShellMesh> {
        self.shell.as_ref()
    }

    /// Whether the model has beams.
    pub(crate) fn has_beams(&self) -> bool {
        self.beam.is_some()
    }

    fn assembled(&self) -> Result<&CsrMatrix, JsError> {
        self.solid_stiffness
            .as_ref()
            .ok_or_else(|| JsError::new("assemble() must be called first"))
    }
}

/// The element order a caller names: 1 linear, 2 quadratic.
pub(crate) fn element_order(order: u8) -> Result<ElementOrder, JsError> {
    match order {
        1 => Ok(ElementOrder::Linear),
        2 => Ok(ElementOrder::Quadratic),
        other => Err(JsError::new(&format!(
            "element order {other}: expected 1 (linear) or 2 (quadratic)"
        ))),
    }
}

#[wasm_bindgen]
impl MixedModel {
    /// `vertices`: x,y,z per vertex, shared by both domains. `tets`: four
    /// vertex indices per tet, `material_of_tet` an index into
    /// `solid_materials` ((E, ν) pairs), `element_order` 1 (linear) or 2
    /// (quadratic: one node per tet edge added after the vertices, see
    /// `nodeCount`). `triangles`: three vertex indices per shell facet (may
    /// be empty), with one thickness and one index into `shell_materials`
    /// each.
    ///
    /// # Errors
    /// The first malformed array, index, element, thickness, material or
    /// order.
    #[wasm_bindgen(constructor)]
    #[allow(
        clippy::too_many_arguments,
        reason = "one argument per array of the two domains in the wire contract"
    )]
    pub fn new(
        vertices: &[f64],
        tets: &[u32],
        material_of_tet: &[u32],
        solid_materials: &[f64],
        triangles: &[u32],
        thicknesses: &[f64],
        material_of_triangle: &[u32],
        shell_materials: &[f64],
        element_order_code: u8,
    ) -> Result<MixedModel, JsError> {
        let order = element_order(element_order_code)?;
        let solid = TetMesh::new(
            vertices,
            tets,
            material_of_tet,
            parse_materials(solid_materials)?,
        )
        .and_then(|mesh| mesh.with_order(order))
        .map_err(|error| to_js(&error))?;
        let shell = if triangles.is_empty() {
            if !thicknesses.is_empty() || !material_of_triangle.is_empty() {
                return Err(JsError::new(&format!(
                    "{} thicknesses and {} shell material ids given, but no shell triangles",
                    thicknesses.len(),
                    material_of_triangle.len()
                )));
            }
            None
        } else {
            // Over the solid mesh's nodes: on a quadratic mesh its edge
            // nodes follow the vertices, and no facet uses them.
            let nodes = solid.node_coordinates().as_flattened().to_vec();
            Some(
                ShellMesh::new(
                    &nodes,
                    triangles,
                    thicknesses,
                    material_of_triangle,
                    parse_materials(shell_materials)?,
                )
                .map_err(|error| to_js(&error))?,
            )
        };
        Ok(MixedModel {
            solid,
            shell,
            beam: None,
            solid_stiffness: None,
            boundary: None,
            shell_stiffness: None,
            beam_stiffness: None,
        })
    }

    /// Add two-node Timoshenko beam elements over the model's vertices, as
    /// `BeamModel` takes them: `elements` two vertex indices each,
    /// `section_y` x,y,z per element (its section's y axis), `sections` seven
    /// values per section (A, Iy, Iz, Iyz, J, shear area along principal axes
    /// 1 and 2), `section_of_element` and `material_of_element` indices into
    /// `sections` and `materials` ((E, ν) pairs). A beam end joins a solid
    /// face through a distributing coupling over the face whose reference
    /// node is the end node; one joins shell facets the same way, over the
    /// facets' nodes. Call before `assemble`.
    ///
    /// # Errors
    /// Beams added twice, or the first malformed array, index, element,
    /// section or material.
    #[wasm_bindgen(js_name = addBeams)]
    pub fn add_beams(
        &mut self,
        elements: &[u32],
        section_y: &[f64],
        sections: &[f64],
        section_of_element: &[u32],
        material_of_element: &[u32],
        materials: &[f64],
    ) -> Result<(), JsError> {
        if self.beam.is_some() {
            return Err(JsError::new("the model's beams were added already"));
        }
        let vertices = self.solid.node_coordinates().as_flattened().to_vec();
        let mesh = BeamMesh::new(
            &vertices,
            elements,
            section_y,
            section_of_element,
            parse_sections(sections)?,
            material_of_element,
            parse_materials(materials)?,
        )
        .map_err(|error| to_js(&error))?;
        self.beam = Some(mesh);
        self.solid_stiffness = None;
        self.shell_stiffness = None;
        self.beam_stiffness = None;
        Ok(())
    }

    /// Six DOFs per node: u, v, w, θx, θy, θz.
    #[wasm_bindgen(getter, js_name = dofCount)]
    #[must_use]
    pub fn dof_count(&self) -> usize {
        SHELL_NODE_DOFS * self.solid.node_count()
    }

    #[wasm_bindgen(getter, js_name = vertexCount)]
    #[must_use]
    pub fn vertex_count(&self) -> usize {
        self.solid.vertex_count()
    }

    /// The nodes: the vertices, then on a quadratic mesh one per tet edge.
    #[wasm_bindgen(getter, js_name = nodeCount)]
    #[must_use]
    pub fn node_count(&self) -> usize {
        self.solid.node_count()
    }

    /// The two end vertices of each edge node, flat: edge k is node
    /// `vertexCount + k`. Empty on a linear mesh.
    #[wasm_bindgen(js_name = edgeEnds)]
    #[must_use]
    pub fn edge_ends(&self) -> Vec<u32> {
        self.solid.edges().as_flattened().to_vec()
    }

    /// x,y,z of every node, vertices first.
    #[wasm_bindgen(js_name = nodeCoordinates)]
    #[must_use]
    pub fn node_coordinates(&self) -> Vec<f64> {
        self.solid.node_coordinates().as_flattened().to_vec()
    }

    /// Add the work-equivalent nodal forces of one surface load on the
    /// solid's boundary to `forces` (6 per node: the load's three
    /// components on every node of the faces, edge nodes of a quadratic
    /// mesh included), as `ElasticModel.addSurfaceLoad` integrates it.
    /// `triangles` holds the loaded tet faces as vertex triples; a mixed
    /// model has no hexahedra. `kind` and `values` as there.
    ///
    /// # Errors
    /// A `forces` array that does not fit, a malformed face list or value
    /// array, an unknown kind, a face off the solid's boundary or a force
    /// spread over zero area.
    #[wasm_bindgen(js_name = addSurfaceLoad)]
    pub fn add_surface_load(
        &mut self,
        forces: &mut [f64],
        load: usize,
        triangles: &[u32],
        kind: &str,
        values: &[f64],
    ) -> Result<(), JsError> {
        if forces.len() != self.dof_count() {
            return Err(JsError::new(&format!(
                "surface load {load}: {} forces for {} DOFs (6 per node)",
                forces.len(),
                self.dof_count()
            )));
        }
        let mut translations = vec![0.0; 3 * self.solid.node_count()];
        add_surface_load(
            &self.solid,
            &mut self.boundary,
            &mut translations,
            SurfaceLoadInput {
                load,
                triangles,
                quadrilaterals: &[],
                kind,
                values,
            },
        )?;
        for (node, force) in translations.as_chunks::<3>().0.iter().enumerate() {
            for (axis, value) in force.iter().enumerate() {
                forces[SHELL_NODE_DOFS * node + axis] += value;
            }
        }
        Ok(())
    }

    /// Assemble the solid, shell and beam stiffness matrices; returns their
    /// total non-zero count.
    pub fn assemble(&mut self) -> usize {
        let solid = assemble_stiffness(&self.solid);
        let shell = self.shell.as_ref().map(assemble_shell_stiffness);
        let beam = self.beam.as_ref().map(assemble_beam_stiffness);
        let nnz = solid.nnz()
            + shell.as_ref().map_or(0, CsrMatrix::nnz)
            + beam.as_ref().map_or(0, CsrMatrix::nnz);
        self.solid_stiffness = Some(solid);
        self.shell_stiffness = shell;
        self.beam_stiffness = beam;
        nnz
    }

    /// Set up one load case as a run the caller advances in steps. DOFs are
    /// 6·node + component; `forces` holds forces and moments, 6 per
    /// node. A rotation is fixed, prescribed or loaded on a shell or beam
    /// node or a coupling reference point only. `preconditioner`: `"amg"`
    /// (smoothed-aggregation multigrid), `"incomplete-cholesky"` (IC(0), with
    /// symmetric Gauss–Seidel if it cannot factor) or `"gauss-seidel"`. The run stops on ‖f − K·u‖/‖f‖ ≤
    /// `relative_tolerance`; its solution has all six DOFs per node.
    ///
    /// # Errors
    /// Missing assembly, an unknown preconditioner, malformed couplings,
    /// constraints or forces, a condition the couplings make impossible, or a
    /// multigrid setup that finds the model under-constrained.
    #[wasm_bindgen(js_name = startSolve)]
    pub fn start_solve(
        &self,
        couplings: &Couplings,
        fixed_dofs: &[u32],
        fixed_values: &[f64],
        forces: &[f64],
        relative_tolerance: f64,
        preconditioner: &str,
    ) -> Result<SolveRun, JsError> {
        let solid_stiffness = self.assembled()?;
        let choice = match preconditioner {
            "amg" => MixedPreconditioner::Choice(PreconditionerChoice::SmoothedAggregation(
                AmgSettings::default(),
            )),
            "gauss-seidel" => {
                MixedPreconditioner::Choice(PreconditionerChoice::SymmetricGaussSeidel)
            }
            "incomplete-cholesky" => MixedPreconditioner::IncompleteCholesky,
            other => {
                return Err(JsError::new(&format!(
                    "unknown preconditioner \"{other}\"; expected \"amg\", \
                     \"incomplete-cholesky\" or \"gauss-seidel\""
                )))
            }
        };
        let shell = match (&self.shell, &self.shell_stiffness) {
            (Some(mesh), Some(stiffness)) => Some(ShellPart { mesh, stiffness }),
            (None, _) => None,
            (Some(_), None) => return Err(JsError::new("assemble() must be called first")),
        };
        let beam = match (&self.beam, &self.beam_stiffness) {
            (Some(mesh), Some(stiffness)) => Some(BeamPart { mesh, stiffness }),
            (None, _) => None,
            (Some(_), None) => return Err(JsError::new("assemble() must be called first")),
        };
        let prepared = prepare_mixed_static(
            &self.solid,
            solid_stiffness,
            MixedParts { shell, beam },
            &couplings.couplings,
            fixed_dofs,
            fixed_values,
            forces,
            choice,
        );
        let PreparedMixed {
            mut prepared,
            reduction,
            preconditioner: applied,
            ..
        } = prepared.map_err(|error| to_js(&error))?;
        let run = PcgRun::start(
            prepared.system.as_mut(),
            &prepared.rhs,
            relative_tolerance,
            StoppingRule::ResidualNorm,
        )
        .map_err(|error| to_js(&error))?;
        let preconditioner = match applied {
            AppliedPreconditioner::SymmetricGaussSeidel => "symmetric Gauss–Seidel".to_owned(),
            AppliedPreconditioner::SmoothedAggregation => "smoothed-aggregation AMG".to_owned(),
            AppliedPreconditioner::IncompleteCholesky { shift: 0.0 } => {
                "incomplete Cholesky IC(0)".to_owned()
            }
            AppliedPreconditioner::IncompleteCholesky { shift } => {
                format!("incomplete Cholesky IC(0), diagonal shift {shift}")
            }
            AppliedPreconditioner::GaussSeidelAfterIncompleteCholesky => {
                "symmetric Gauss–Seidel (IC(0) factorisation broke down)".to_owned()
            }
        };
        Ok(SolveRun {
            prepared: Loan::owned(prepared),
            run,
            preconditioner,
            reduction: Some(reduction),
            output: RunOutput::AllDofs,
            tie_report: None,
        })
    }

    /// The reaction of each support for a solution of this model and the
    /// `forces` its solve took (6 per node), taken through the solve's
    /// coupling reduction, as `ElasticModel.supportReactions` returns it:
    /// `owners` six per vertex, a quadratic mesh's edge nodes folded onto the
    /// vertices.
    ///
    /// # Errors
    /// Missing assembly, a solution that is not this model's, or forces or
    /// owners that do not fit.
    #[wasm_bindgen(js_name = supportReactions)]
    pub fn support_reactions(
        &self,
        solution: &ElasticSolution,
        forces: &[f64],
        owners: &[i32],
        supports: usize,
    ) -> Result<Vec<f64>, JsError> {
        let solid = self.assembled()?;
        let reduction = solution.reduction.as_ref().ok_or_else(|| {
            JsError::new("supportReactions() needs the solution of this model's startSolve()")
        })?;
        let reactions = reduction
            .mixed_reactions(
                solid,
                &[self.shell_stiffness.as_ref(), self.beam_stiffness.as_ref()]
                    .into_iter()
                    .flatten()
                    .collect::<Vec<_>>(),
                &solution.full_dofs,
                forces,
            )
            .map_err(|error| to_js(&error))?;
        // A quadratic mesh's edge nodes fold onto the vertices, as in
        // ElasticModel.supportReactions; a linear mesh's come back unchanged.
        let folded = fold_onto_vertices(&self.solid, &reactions).map_err(|error| to_js(&error))?;
        let loads = fold_onto_vertices(&self.solid, forces).map_err(|error| to_js(&error))?;
        let mut summary = summarize_solid_reactions(&self.solid, &folded, &loads, owners, supports)
            .map_err(|error| to_js(&error))?;
        // Counted before folding: a free edge node's load is not on a support
        // because one of its ends is.
        summary.applied_on_supports =
            load_on_held_nodes(&self.solid, forces, owners).map_err(|error| to_js(&error))?;
        // A reaction is drawn on the outer side of the solids' surface; a
        // shell's vertices have none.
        Ok(flatten_reactions(&with_outward_normals(
            summary,
            &self.solid,
        )))
    }

    /// The residual K·u − f of a solution of this model before the coupling
    /// reduction, for the `forces` its solve took (6 per node), folded onto
    /// the vertices as `supportReactions` folds a quadratic mesh's edge
    /// nodes: 6 per vertex. At a coupling's nodes it is the force the
    /// coupling exerts there, which the reactions carry elsewhere.
    ///
    /// # Errors
    /// Missing assembly, or forces that do not fit.
    #[wasm_bindgen(js_name = nodalResiduals)]
    pub fn nodal_residuals(
        &self,
        solution: &ElasticSolution,
        forces: &[f64],
    ) -> Result<Vec<f64>, JsError> {
        let solid = self.assembled()?;
        let residual = mixed_residual(
            solid,
            &[self.shell_stiffness.as_ref(), self.beam_stiffness.as_ref()]
                .into_iter()
                .flatten()
                .collect::<Vec<_>>(),
            &solution.full_dofs,
            forces,
        )
        .map_err(|error| to_js(&error))?;
        fold_onto_vertices(&self.solid, &residual).map_err(|error| to_js(&error))
    }

    /// The three translations per node of a solution (6 DOFs per node).
    ///
    /// # Errors
    /// A solution array that does not fit the model.
    pub fn translations(&self, dofs: &[f64]) -> Result<Vec<f64>, JsError> {
        self.check_dofs(dofs)?;
        Ok(dofs
            .as_chunks::<SHELL_NODE_DOFS>()
            .0
            .iter()
            .flat_map(|node| [node[0], node[1], node[2]])
            .collect())
    }

    /// The three rotations per node of a solution (6 DOFs per node); a node
    /// of the solid alone has no rotational stiffness and reads zero.
    ///
    /// # Errors
    /// A solution array that does not fit the model.
    pub fn rotations(&self, dofs: &[f64]) -> Result<Vec<f64>, JsError> {
        self.check_dofs(dofs)?;
        Ok(dofs
            .as_chunks::<SHELL_NODE_DOFS>()
            .0
            .iter()
            .flat_map(|node| [node[3], node[4], node[5]])
            .collect())
    }

    /// Von Mises stress of every tet, at its centre, for a solution (6 DOFs
    /// per node).
    ///
    /// # Errors
    /// A solution array that does not fit the model.
    #[wasm_bindgen(js_name = vonMisesTets)]
    pub fn von_mises_tets(&self, dofs: &[f64]) -> Result<Vec<f64>, JsError> {
        let translations = self.translations(dofs)?;
        von_mises(&self.solid, &translations).map_err(|error| to_js(&error))
    }

    /// Von Mises stress of every shell facet for a solution (6 DOFs per
    /// node): the worse of the two surfaces z = ±t/2. Empty without shell
    /// facets.
    ///
    /// # Errors
    /// A solution array that does not fit the model.
    #[wasm_bindgen(js_name = vonMisesTris)]
    pub fn von_mises_tris(&self, dofs: &[f64]) -> Result<Vec<f64>, JsError> {
        self.check_dofs(dofs)?;
        match self.shell() {
            None => Ok(Vec::new()),
            Some(mesh) => shell_von_mises(mesh, dofs).map_err(|error| to_js(&error)),
        }
    }

    /// The stress tensor of every tet at its four corners for a solution (6
    /// DOFs per node), six values each: σxx, σyy, σzz, τxy, τyz, τzx.
    ///
    /// # Errors
    /// A solution array that does not fit the model.
    #[wasm_bindgen(js_name = stressTensorsTets)]
    pub fn stress_tensors_tets(&self, dofs: &[f64]) -> Result<Vec<f64>, JsError> {
        let translations = self.translations(dofs)?;
        corner_stress_tensors(&self.solid, &translations)
            .map(|tensors| tensors.into_iter().flatten().collect())
            .map_err(|error| to_js(&error))
    }

    /// The stress tensor of every shell facet on `surface` ("top", "middle"
    /// or "bottom") at its three corners, six values each. Empty without
    /// shell facets.
    ///
    /// # Errors
    /// A solution array that does not fit the model, or an unknown surface.
    #[wasm_bindgen(js_name = stressTensorsTris)]
    pub fn stress_tensors_tris(&self, dofs: &[f64], surface: &str) -> Result<Vec<f64>, JsError> {
        self.check_dofs(dofs)?;
        let surface = shell_surface(surface)?;
        match self.shell() {
            None => Ok(Vec::new()),
            Some(mesh) => shell_corner_stress_tensors(mesh, dofs, surface)
                .map(|tensors| tensors.into_iter().flatten().collect())
                .map_err(|error| to_js(&error)),
        }
    }

    fn check_dofs(&self, dofs: &[f64]) -> Result<(), JsError> {
        let count = self.dof_count();
        if dofs.len() == count {
            return Ok(());
        }
        Err(JsError::new(&format!(
            "the solution has {} values, but the model has {count} DOFs (6 per node)",
            dofs.len()
        )))
    }
}
