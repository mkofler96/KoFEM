// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! One load case on an assembled shell stiffness matrix.

use crate::cg::{solve_pcg_with, CgSettings};
use crate::constraints::{holding_unused_nodes, Dirichlet};
use crate::error::FemError;
use crate::reactions::narrow_to_translations;
use crate::shell::assembly::SHELL_NODE_DOFS;
use crate::shell::mesh::ShellMesh;
use crate::sparse::CsrMatrix;
use crate::static_solve::{prepare_ic_static, IcPreconditioner, PreparedIc};

#[derive(Debug, Clone)]
pub struct ShellSolution {
    /// Six values per vertex (u, v, w, θx, θy, θz). Vertices no facet uses
    /// are held at zero.
    pub dofs: Vec<f64>,
    pub iterations: usize,
    pub relative_residual: f64,
    pub unused_vertices: usize,
    pub preconditioner: IcPreconditioner,
}

/// Solve K·u = f with the given DOFs (6·vertex + component, component 0..5 =
/// u, v, w, θx, θy, θz) prescribed. `stiffness` is the matrix
/// `assemble_shell_stiffness` built for `mesh`; it is left unchanged, at the
/// price of a copy. To solve without one, hand the matrix to
/// [`prepare_shell_static`].
///
/// # Errors
/// As [`prepare_shell_static`], plus a CG breakdown or non-convergence.
pub fn solve_shell_static(
    mesh: &ShellMesh,
    stiffness: &CsrMatrix,
    fixed_dofs: &[u32],
    fixed_values: &[f64],
    forces: &[f64],
    settings: CgSettings,
) -> Result<ShellSolution, FemError> {
    let PreparedIc {
        mut prepared,
        preconditioner,
    } = prepare_shell_static(mesh, stiffness.clone(), fixed_dofs, fixed_values, forces)?;
    let (dofs, outcome) = solve_pcg_with(prepared.system.as_mut(), &prepared.rhs, settings)?;
    Ok(ShellSolution {
        dofs,
        iterations: outcome.iterations,
        relative_residual: outcome.relative_residual,
        unused_vertices: prepared.unused_vertices,
        preconditioner,
    })
}

/// Check one shell load case and set it up for CG on `stiffness`, which the
/// solve takes, as [`crate::prepare_static`] does: [`shell_constraints`],
/// then [`prepare_ic_static`]. To keep the matrix when the check fails, call
/// the two in turn.
///
/// # Errors
/// As [`shell_constraints`].
pub fn prepare_shell_static(
    mesh: &ShellMesh,
    stiffness: CsrMatrix,
    fixed_dofs: &[u32],
    fixed_values: &[f64],
    forces: &[f64],
) -> Result<PreparedIc, FemError> {
    let constraints = shell_constraints(mesh, fixed_dofs, fixed_values, forces)?;
    Ok(prepare_ic_static(
        stiffness,
        forces,
        &constraints,
        mesh.unused_vertex_count(),
    ))
}

/// The prescribed DOFs of one shell load case, with every unused vertex
/// held at zero. Forces and moments are 6 per vertex.
///
/// # Errors
/// Malformed forces or constraints, a DOF constrained to two values, or a
/// support or load on a vertex no facet uses (it has no stiffness: a load
/// there would vanish).
pub fn shell_constraints(
    mesh: &ShellMesh,
    fixed_dofs: &[u32],
    fixed_values: &[f64],
    forces: &[f64],
) -> Result<Dirichlet, FemError> {
    holding_unused_nodes(
        SHELL_NODE_DOFS,
        mesh.used_vertices(),
        fixed_dofs,
        fixed_values,
        forces,
    )
}

/// The three translations of every vertex from a shell solution (six DOFs per
/// vertex), the layout the solid solve returns.
///
/// # Errors
/// [`FemError::DisplacementLength`] when `dofs` is not 6 per vertex.
pub fn shell_translations(mesh: &ShellMesh, dofs: &[f64]) -> Result<Vec<f64>, FemError> {
    narrow_to_translations(mesh.vertex_count(), dofs)
}

/// The three rotations (θx, θy, θz) of every vertex from a shell solution
/// (six DOFs per vertex).
///
/// # Errors
/// [`FemError::DisplacementLength`] when `dofs` is not 6 per vertex.
pub fn shell_rotations(mesh: &ShellMesh, dofs: &[f64]) -> Result<Vec<f64>, FemError> {
    let count = SHELL_NODE_DOFS * mesh.vertex_count();
    if dofs.len() != count {
        return Err(FemError::DisplacementLength {
            len: dofs.len(),
            count,
        });
    }
    Ok(dofs
        .as_chunks::<SHELL_NODE_DOFS>()
        .0
        .iter()
        .flat_map(|node| [node[3], node[4], node[5]])
        .collect())
}
