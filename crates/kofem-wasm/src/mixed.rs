// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Browser bindings for the mixed solid + shell solve
//! (`kofem_fem::prepare_mixed_static`): linear tets and Kirchhoff shell facets
//! over one node pool, joined by couplings — the engine's `solve_coupled`.
//! The same model takes beam elements instead of shell facets
//! (`kofem_fem::prepare_beam_solid_static`), each beam end joined to a solid
//! face by a distributing coupling from its end node.

use kofem_fem::beam::{assemble_beam_stiffness, BeamMesh};
use kofem_fem::shell::SHELL_NODE_DOFS;
use kofem_fem::{
    assemble_shell_stiffness, assemble_stiffness, corner_stress_tensors, prepare_beam_solid_static,
    prepare_mixed_static, shell_corner_stress_tensors, shell_von_mises, summarize_reactions,
    von_mises, AmgSettings, AppliedPreconditioner, BeamPart, CsrMatrix, MixedPreconditioner,
    PcgRun, PreconditionerChoice, PreparedMixed, ShellMesh, ShellPart, StoppingRule, TetMesh,
};
use wasm_bindgen::prelude::*;

use crate::beam::parse_sections;
use crate::stiffness::Loan;
use crate::{
    flatten_reactions, parse_materials, shell_surface, to_js, Couplings, ElasticSolution,
    RunOutput, SolveRun,
};

/// A validated mixed model: linear tets and, when there are any, Kirchhoff
/// shell facets (OPT drilling membrane + DKT bending) or two-node Timoshenko
/// beams over the same vertices.
#[wasm_bindgen]
pub struct MixedModel {
    pub(crate) solid: TetMesh,
    rotating: Rotating,
    solid_stiffness: Option<CsrMatrix>,
    /// The shell or beam stiffness (6 per vertex).
    rotating_stiffness: Option<CsrMatrix>,
}

/// The six-DOF elements beside the tets: none, shell facets or beams — a
/// beam joined to a shell is not modelled.
enum Rotating {
    None,
    Shell(ShellMesh),
    Beam(BeamMesh),
}

impl MixedModel {
    /// The shell facets, if the model has any.
    pub(crate) fn shell(&self) -> Option<&ShellMesh> {
        match &self.rotating {
            Rotating::Shell(mesh) => Some(mesh),
            Rotating::None | Rotating::Beam(_) => None,
        }
    }

    /// Whether the model has beams.
    pub(crate) fn has_beams(&self) -> bool {
        matches!(self.rotating, Rotating::Beam(_))
    }
}

#[wasm_bindgen]
impl MixedModel {
    /// `vertices`: x,y,z per vertex, shared by both domains. `tets`: four
    /// vertex indices per linear tet, `material_of_tet` an index into
    /// `solid_materials` ((E, ν) pairs). `triangles`: three vertex indices
    /// per shell facet (may be empty), with one thickness and one index into
    /// `shell_materials` each.
    ///
    /// # Errors
    /// The first malformed array, index, element, thickness or material.
    #[wasm_bindgen(constructor)]
    #[allow(
        clippy::too_many_arguments,
        reason = "the two domains' arrays, as the engine's solve_coupled takes them"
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
    ) -> Result<MixedModel, JsError> {
        let solid = TetMesh::new(
            vertices,
            tets,
            material_of_tet,
            parse_materials(solid_materials)?,
        )
        .map_err(|error| to_js(&error))?;
        let shell = if triangles.is_empty() {
            if !thicknesses.is_empty() || !material_of_triangle.is_empty() {
                return Err(JsError::new(&format!(
                    "{} thicknesses and {} shell material ids given, but no shell triangles",
                    thicknesses.len(),
                    material_of_triangle.len()
                )));
            }
            Rotating::None
        } else {
            Rotating::Shell(
                ShellMesh::new(
                    vertices,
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
            rotating: shell,
            solid_stiffness: None,
            rotating_stiffness: None,
        })
    }

    /// Add two-node Timoshenko beam elements over the model's vertices, as
    /// `BeamModel` takes them: `elements` two vertex indices each,
    /// `section_y` x,y,z per element (its section's y axis), `sections` seven
    /// values per section (A, Iy, Iz, Iyz, J, shear area along principal axes
    /// 1 and 2), `section_of_element` and `material_of_element` indices into
    /// `sections` and `materials` ((E, ν) pairs). A beam end joins a solid
    /// face through a distributing coupling over the face whose reference
    /// node is the end node. Call before `assemble`.
    ///
    /// # Errors
    /// A model with shell facets (a beam joined to a shell is not modelled),
    /// beams added twice, or the first malformed array, index, element,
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
        match self.rotating {
            Rotating::Shell(_) => {
                return Err(JsError::new(
                    "beams cannot join a model with shell facets: a beam joined to a shell is \
                     not modelled",
                ))
            }
            Rotating::Beam(_) => {
                return Err(JsError::new("the model's beams were added already"));
            }
            Rotating::None => {}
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
        self.rotating = Rotating::Beam(mesh);
        self.solid_stiffness = None;
        self.rotating_stiffness = None;
        Ok(())
    }

    /// Six DOFs per vertex: u, v, w, θx, θy, θz.
    #[wasm_bindgen(getter, js_name = dofCount)]
    #[must_use]
    pub fn dof_count(&self) -> usize {
        SHELL_NODE_DOFS * self.solid.vertex_count()
    }

    #[wasm_bindgen(getter, js_name = vertexCount)]
    #[must_use]
    pub fn vertex_count(&self) -> usize {
        self.solid.vertex_count()
    }

    /// Assemble the solid and the shell or beam stiffness matrices; returns
    /// their total non-zero count.
    pub fn assemble(&mut self) -> usize {
        let solid = assemble_stiffness(&self.solid);
        let rotating = match &self.rotating {
            Rotating::Shell(mesh) => Some(assemble_shell_stiffness(mesh)),
            Rotating::Beam(mesh) => Some(assemble_beam_stiffness(mesh)),
            Rotating::None => None,
        };
        let nnz = solid.nnz() + rotating.as_ref().map_or(0, CsrMatrix::nnz);
        self.solid_stiffness = Some(solid);
        self.rotating_stiffness = rotating;
        nnz
    }

    /// Set up one load case as a run the caller advances in steps. DOFs are
    /// 6·vertex + component; `forces` holds forces and moments, 6 per
    /// vertex. A rotation is fixed, prescribed or loaded on a shell or beam
    /// node or a coupling reference point only. `preconditioner`: `"amg"`
    /// (smoothed-aggregation multigrid), `"incomplete-cholesky"` (IC(0), the
    /// engine's choice, with symmetric Gauss–Seidel if it cannot factor) or
    /// `"gauss-seidel"`. The run stops on ‖f − K·u‖/‖f‖ ≤
    /// `relative_tolerance`; its solution has all six DOFs per vertex.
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
        let solid_stiffness = self
            .solid_stiffness
            .as_ref()
            .ok_or_else(|| JsError::new("assemble() must be called before startSolve()"))?;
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
        let assembled = || {
            self.rotating_stiffness
                .as_ref()
                .ok_or_else(|| JsError::new("assemble() must be called before startSolve()"))
        };
        let prepared = match &self.rotating {
            Rotating::None => prepare_mixed_static(
                &self.solid,
                solid_stiffness,
                None,
                &couplings.couplings,
                fixed_dofs,
                fixed_values,
                forces,
                choice,
            ),
            Rotating::Shell(mesh) => prepare_mixed_static(
                &self.solid,
                solid_stiffness,
                Some(ShellPart {
                    mesh,
                    stiffness: assembled()?,
                }),
                &couplings.couplings,
                fixed_dofs,
                fixed_values,
                forces,
                choice,
            ),
            Rotating::Beam(mesh) => prepare_beam_solid_static(
                &self.solid,
                solid_stiffness,
                BeamPart {
                    mesh,
                    stiffness: assembled()?,
                },
                &couplings.couplings,
                fixed_dofs,
                fixed_values,
                forces,
                choice,
            ),
        };
        let PreparedMixed {
            mut prepared,
            reduction,
            preconditioner: applied,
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
    /// `forces` its solve took (6 per vertex), taken through the solve's
    /// coupling reduction, as `ElasticModel.supportReactions` returns it.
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
        let solid = self
            .solid_stiffness
            .as_ref()
            .ok_or_else(|| JsError::new("assemble() must be called before supportReactions()"))?;
        let reduction = solution.reduction.as_ref().ok_or_else(|| {
            JsError::new("supportReactions() needs the solution of this model's startSolve()")
        })?;
        let reactions = reduction
            .mixed_reactions(
                solid,
                self.rotating_stiffness.as_ref(),
                &solution.full_dofs,
                forces,
            )
            .map_err(|error| to_js(&error))?;
        summarize_reactions(self.solid.vertices(), &reactions, forces, owners, supports)
            .map(|summary| flatten_reactions(&summary))
            .map_err(|error| to_js(&error))
    }

    /// The three translations per vertex of a solution (6 DOFs per vertex).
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

    /// The three rotations per vertex of a solution (6 DOFs per vertex); a
    /// vertex of a solid only carries none in its stiffness, and reads zero.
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
    /// per vertex).
    ///
    /// # Errors
    /// A solution array that does not fit the model.
    #[wasm_bindgen(js_name = vonMisesTets)]
    pub fn von_mises_tets(&self, dofs: &[f64]) -> Result<Vec<f64>, JsError> {
        let translations = self.translations(dofs)?;
        von_mises(&self.solid, &translations).map_err(|error| to_js(&error))
    }

    /// Von Mises stress of every shell facet for a solution (6 DOFs per
    /// vertex): the worse of the two surfaces z = ±t/2. Empty without shell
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
    /// DOFs per vertex), six values each: σxx, σyy, σzz, τxy, τyz, τzx.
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
            "the solution has {} values, but the model has {count} DOFs (6 per vertex)",
            dofs.len()
        )))
    }
}
