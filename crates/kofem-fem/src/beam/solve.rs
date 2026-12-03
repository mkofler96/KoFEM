// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Assembly and one load case of a beam-only model. It is set up as the
//! pure-shell solve is: the same six DOFs per node, the same load-case check
//! ([`holding_unused_nodes`]) and IC(0)-preconditioned CG, so a model left
//! free to move breaks CG down with the other paths' "not fully constrained"
//! refusal.

use crate::assembly::{neighbours_of, scatter};
use crate::beam::element::{beam_stiffness, BEAM_ELEMENT_DOFS};
use crate::beam::mesh::BeamMesh;
use crate::cg::{solve_pcg_with, CgSettings};
use crate::constraints::{holding_unused_nodes, Dirichlet};
use crate::error::FemError;
use crate::sparse::CsrMatrix;
use crate::static_solve::{prepare_ic_static, IcPreconditioner, PreparedIc};

/// DOFs per beam node: u, v, w, θx, θy, θz.
pub const BEAM_NODE_DOFS: usize = 6;

/// Global stiffness matrix of a beam mesh, 6 DOFs per node (DOF 6·node +
/// component).
#[must_use]
pub fn assemble_beam_stiffness(mesh: &BeamMesh) -> CsrMatrix {
    let elements = mesh.elements();
    let neighbours = neighbours_of(mesh.vertex_count(), elements.len(), |element| {
        &elements[element]
    });
    let mut matrix = CsrMatrix::from_node_blocks(&neighbours, BEAM_NODE_DOFS);
    for (element, nodes) in elements.iter().enumerate() {
        let stiffness = beam_stiffness(
            mesh.ends(element),
            mesh.section_y(element),
            mesh.section(element),
            mesh.material(element),
        );
        let flat: Vec<f64> = stiffness.iter().flatten().copied().collect();
        debug_assert_eq!(flat.len(), BEAM_ELEMENT_DOFS * BEAM_ELEMENT_DOFS);
        scatter(
            &mut matrix,
            &neighbours,
            element,
            nodes,
            &flat,
            BEAM_NODE_DOFS,
        );
    }
    matrix
}

#[derive(Debug, Clone)]
pub struct BeamSolution {
    /// Six values per vertex (u, v, w, θx, θy, θz). Vertices no element uses
    /// are held at zero.
    pub dofs: Vec<f64>,
    pub iterations: usize,
    pub relative_residual: f64,
    pub unused_vertices: usize,
    pub preconditioner: IcPreconditioner,
}

/// The prescribed DOFs of one beam load case, with every unused vertex held
/// at zero. Forces and moments are 6 per vertex.
///
/// # Errors
/// As [`holding_unused_nodes`].
pub fn beam_constraints(
    mesh: &BeamMesh,
    fixed_dofs: &[u32],
    fixed_values: &[f64],
    forces: &[f64],
) -> Result<Dirichlet, FemError> {
    holding_unused_nodes(
        BEAM_NODE_DOFS,
        mesh.used_vertices(),
        fixed_dofs,
        fixed_values,
        forces,
    )
}

/// Check one beam load case and set it up for CG on `stiffness`, which the
/// solve takes: [`beam_constraints`], then [`prepare_ic_static`].
///
/// # Errors
/// As [`beam_constraints`].
pub fn prepare_beam_static(
    mesh: &BeamMesh,
    stiffness: CsrMatrix,
    fixed_dofs: &[u32],
    fixed_values: &[f64],
    forces: &[f64],
) -> Result<PreparedIc, FemError> {
    let constraints = beam_constraints(mesh, fixed_dofs, fixed_values, forces)?;
    Ok(prepare_ic_static(
        stiffness,
        forces,
        &constraints,
        mesh.unused_vertex_count(),
    ))
}

/// Solve K·u = f with the given DOFs (6·vertex + component, component 0..5 =
/// u, v, w, θx, θy, θz) prescribed. `stiffness` is the matrix
/// [`assemble_beam_stiffness`] built for `mesh`; it is left unchanged, at the
/// price of a copy.
///
/// # Errors
/// As [`prepare_beam_static`], plus a CG breakdown (a model free to move) or
/// non-convergence.
pub fn solve_beam_static(
    mesh: &BeamMesh,
    stiffness: &CsrMatrix,
    fixed_dofs: &[u32],
    fixed_values: &[f64],
    forces: &[f64],
    settings: CgSettings,
) -> Result<BeamSolution, FemError> {
    let PreparedIc {
        mut prepared,
        preconditioner,
    } = prepare_beam_static(mesh, stiffness.clone(), fixed_dofs, fixed_values, forces)?;
    let (dofs, outcome) = solve_pcg_with(prepared.system.as_mut(), &prepared.rhs, settings)?;
    Ok(BeamSolution {
        dofs,
        iterations: outcome.iterations,
        relative_residual: outcome.relative_residual,
        unused_vertices: prepared.unused_vertices,
        preconditioner,
    })
}
