// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Assembly and one load case of a 2D model.

use crate::amg::{Preconditioner, SymmetricGaussSeidel};
use crate::cg::{solve_pcg_with, CgSettings};
use crate::constraints::{eliminate_dirichlet, Dirichlet};
use crate::count::index_as_u32;
use crate::error::FemError;
use crate::incomplete_cholesky::IncompleteCholesky;
use crate::plane::element::{triangle_stiffness, MAX_PLANE_NODES};
use crate::plane::load_case::{AppliedCase, PlaneLoadCase};
use crate::plane::mesh::PlaneMesh;
use crate::sparse::CsrMatrix;
use crate::static_solve::PreparedStatic;

/// DOFs per node: ux, uy.
pub const PLANE_NODE_DOFS: usize = 2;

/// Sorted neighbour list of every node (itself included): the nodes it
/// shares a triangle with. A vertex no triangle uses lists only itself, so
/// its rows keep a (zero) diagonal block for the solve to hold it.
fn plane_node_neighbours(mesh: &PlaneMesh) -> Vec<Vec<u32>> {
    let mut neighbours: Vec<Vec<u32>> = vec![Vec::new(); mesh.node_count()];
    for triangle in 0..mesh.triangle_count() {
        let nodes = mesh.element_nodes(triangle);
        for &node in nodes {
            neighbours[node as usize].extend_from_slice(nodes);
        }
    }
    for (node, list) in neighbours.iter_mut().enumerate() {
        if list.is_empty() {
            list.push(index_as_u32(node));
        }
        list.sort_unstable();
        list.dedup();
    }
    neighbours
}

/// Global stiffness matrix of a 2D model, two DOFs per node (DOF 2·node +
/// component).
#[must_use]
pub fn assemble_plane_stiffness(mesh: &PlaneMesh) -> CsrMatrix {
    let neighbours = plane_node_neighbours(mesh);
    let mut matrix = CsrMatrix::from_node_blocks(&neighbours, PLANE_NODE_DOFS);
    for triangle in 0..mesh.triangle_count() {
        let nodes = mesh.element_nodes(triangle);
        let element = triangle_stiffness(mesh, triangle);
        let width = PLANE_NODE_DOFS * nodes.len();
        let mut block_offset = [0usize; MAX_PLANE_NODES];
        for (local_a, &node_a) in nodes.iter().enumerate() {
            let list = &neighbours[node_a as usize];
            // Column offset of block (a, b) within each of a's rows: rows
            // list the neighbours in order, two columns each.
            for (local_b, &node_b) in nodes.iter().enumerate() {
                let position = list.binary_search(&node_b).unwrap_or_else(|_| {
                    unreachable!("nodes of triangle {triangle} are neighbours")
                });
                block_offset[local_b] = PLANE_NODE_DOFS * position;
            }
            for component_a in 0..PLANE_NODE_DOFS {
                let row = PLANE_NODE_DOFS * node_a as usize + component_a;
                let row_first = matrix.row_range(row).start;
                let element_row =
                    &element[width * (PLANE_NODE_DOFS * local_a + component_a)..][..width];
                let values = matrix.values_mut();
                for (local_b, offset) in block_offset[..nodes.len()].iter().enumerate() {
                    for component_b in 0..PLANE_NODE_DOFS {
                        values[row_first + offset + component_b] +=
                            element_row[PLANE_NODE_DOFS * local_b + component_b];
                    }
                }
            }
        }
    }
    matrix
}

/// The preconditioner a 2D solve ended up with.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum PlanePreconditioner {
    /// IC(0) of K + shift·diag(K).
    IncompleteCholesky { shift: f64 },
    /// Every IC(0) shift broke down; one symmetric Gauss–Seidel sweep instead.
    SymmetricGaussSeidel,
}

/// A 2D load case ready for CG, and the preconditioner it uses.
pub struct PreparedPlane {
    pub prepared: PreparedStatic,
    pub preconditioner: PlanePreconditioner,
}

#[derive(Debug, Clone)]
pub struct PlaneSolution {
    /// ux, uy per node in the plane's frame, vertices first.
    pub displacements: Vec<f64>,
    pub iterations: usize,
    pub relative_residual: f64,
    pub preconditioner: PlanePreconditioner,
}

/// Set up one load case for CG on `stiffness`, the matrix
/// [`assemble_plane_stiffness`] built for `mesh`, which the solve takes, as
/// [`crate::prepare_static`] does. Vertices no triangle uses are held at
/// zero. The preconditioner is IC(0), falling back to symmetric Gauss–Seidel
/// when no diagonal shift lets it factor.
///
/// # Errors
/// [`FemError::ForceLength`] when `case` does not fit `mesh`, or the
/// errors of [`Dirichlet::new`].
pub fn prepare_plane_static(
    mesh: &PlaneMesh,
    stiffness: CsrMatrix,
    case: &AppliedCase,
) -> Result<PreparedPlane, FemError> {
    let dof_count = PLANE_NODE_DOFS * mesh.node_count();
    if case.forces.len() != dof_count || stiffness.rows() != dof_count {
        return Err(FemError::ForceLength {
            len: case.forces.len(),
            count: dof_count,
        });
    }
    let mut dofs = case.fixed_dofs.clone();
    let mut values = case.fixed_values.clone();
    for vertex in (0..mesh.vertex_count()).filter(|&vertex| !mesh.is_used(vertex)) {
        for component in 0..PLANE_NODE_DOFS {
            dofs.push(index_as_u32(PLANE_NODE_DOFS * vertex + component));
            values.push(0.0);
        }
    }
    let constraints = Dirichlet::new(dof_count, &dofs, &values)?;
    let mut matrix = stiffness;
    let mut rhs = case.forces.clone();
    let eliminated = eliminate_dirichlet(&mut matrix, &mut rhs, &constraints);
    let (system, preconditioner): (Box<dyn Preconditioner>, PlanePreconditioner) =
        match IncompleteCholesky::new(matrix) {
            Ok(factored) => {
                let shift = factored.shift();
                (
                    Box::new(factored),
                    PlanePreconditioner::IncompleteCholesky { shift },
                )
            }
            Err(matrix) => (
                Box::new(SymmetricGaussSeidel::new(matrix)),
                PlanePreconditioner::SymmetricGaussSeidel,
            ),
        };
    Ok(PreparedPlane {
        prepared: PreparedStatic {
            system,
            rhs,
            levels: Vec::new(),
            unused_vertices: mesh.unused_vertex_count(),
            eliminated: Some(eliminated),
        },
        preconditioner,
    })
}

/// Check and solve one load case. `stiffness` is the matrix
/// [`assemble_plane_stiffness`] built for `mesh`; it is left unchanged, at
/// the price of a copy.
///
/// # Errors
/// As [`PlaneLoadCase::apply`] and [`prepare_plane_static`], plus a CG
/// breakdown or non-convergence.
pub fn solve_plane_static(
    mesh: &PlaneMesh,
    stiffness: &CsrMatrix,
    case: &PlaneLoadCase,
    settings: CgSettings,
) -> Result<PlaneSolution, FemError> {
    let applied = case.apply(mesh)?;
    let PreparedPlane {
        mut prepared,
        preconditioner,
    } = prepare_plane_static(mesh, stiffness.clone(), &applied)?;
    let (displacements, outcome) =
        solve_pcg_with(prepared.system.as_mut(), &prepared.rhs, settings)?;
    Ok(PlaneSolution {
        displacements,
        iterations: outcome.iterations,
        relative_residual: outcome.relative_residual,
        preconditioner,
    })
}
