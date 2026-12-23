// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Assembly and one load case of a 2D model.

use std::borrow::Cow;

use crate::cg::{solve_pcg_with, CgSettings};
use crate::count::index_as_u32;
use crate::error::FemError;
use crate::plane::element::{triangle_stiffness, MAX_PLANE_NODES};
use crate::plane::load_case::PlaneLoadCase;
use crate::plane::mesh::PlaneMesh;
use crate::sparse::CsrMatrix;
use crate::static_solve::{prepare_ic_static, IcPreconditioner, PreparedIc};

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
    assemble_plane_elements(mesh, |triangle| {
        (1.0, Cow::Owned(triangle_stiffness(mesh, triangle)))
    })
}

/// Assemble `scale · k` of every triangle, `element` giving both: the
/// stiffness t·∫BᵀDB dA as [`triangle_stiffness`] lays it out, and the
/// factor it enters with (SIMP scales each triangle by its density).
pub(crate) fn assemble_plane_elements<'k>(
    mesh: &PlaneMesh,
    element: impl Fn(usize) -> (f64, Cow<'k, [f64]>),
) -> CsrMatrix {
    let neighbours = plane_node_neighbours(mesh);
    let mut matrix = CsrMatrix::from_node_blocks(&neighbours, PLANE_NODE_DOFS);
    for triangle in 0..mesh.triangle_count() {
        let nodes = mesh.element_nodes(triangle);
        let (scale, stiffness) = element(triangle);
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
                    &stiffness[width * (PLANE_NODE_DOFS * local_a + component_a)..][..width];
                let values = matrix.values_mut();
                for (local_b, offset) in block_offset[..nodes.len()].iter().enumerate() {
                    for component_b in 0..PLANE_NODE_DOFS {
                        values[row_first + offset + component_b] +=
                            scale * element_row[PLANE_NODE_DOFS * local_b + component_b];
                    }
                }
            }
        }
    }
    matrix
}

#[derive(Debug, Clone)]
pub struct PlaneSolution {
    /// ux, uy per node in the plane's frame, vertices first.
    pub displacements: Vec<f64>,
    pub iterations: usize,
    pub relative_residual: f64,
    pub preconditioner: IcPreconditioner,
}

/// Check and solve one load case. `stiffness` is the matrix
/// [`assemble_plane_stiffness`] built for `mesh`; it is left unchanged, at
/// the price of a copy.
///
/// # Errors
/// As [`PlaneLoadCase::apply`], plus a CG breakdown or non-convergence.
pub fn solve_plane_static(
    mesh: &PlaneMesh,
    stiffness: &CsrMatrix,
    case: &PlaneLoadCase,
    settings: CgSettings,
) -> Result<PlaneSolution, FemError> {
    let applied = case.apply(mesh)?;
    let PreparedIc {
        mut prepared,
        preconditioner,
    } = prepare_ic_static(
        stiffness.clone(),
        &applied.forces,
        &applied.constraints,
        mesh.unused_vertex_count(),
    );
    let (displacements, outcome) =
        solve_pcg_with(prepared.system.as_mut(), &prepared.rhs, settings)?;
    Ok(PlaneSolution {
        displacements,
        iterations: outcome.iterations,
        relative_residual: outcome.relative_residual,
        preconditioner,
    })
}
