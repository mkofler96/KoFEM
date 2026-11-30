// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Shape-function gradients and stiffness of the straight-sided triangles,
//! written in area coordinates (L1, L2, L3). On a straight-sided triangle
//! ∂Li/∂x = bi/2A and ∂Li/∂y = ci/2A are constant, so the 3-node triangle's
//! strain is constant and the 6-node triangle's is linear; the 3-point rule
//! at area coordinates (2/3, 1/6, 1/6) and its permutations integrates `BᵀDB`
//! of the 6-node triangle exactly.

use crate::plane::mesh::PlaneMesh;

/// Most nodes of one element: the 6-node triangle.
pub const MAX_PLANE_NODES: usize = 6;

/// The 3-point rule exact for quadratics on a triangle: area coordinates
/// and weights (summing to 1, times the area).
pub(crate) const RULE: [([f64; 3], f64); 3] = [
    ([2.0 / 3.0, 1.0 / 6.0, 1.0 / 6.0], 1.0 / 3.0),
    ([1.0 / 6.0, 2.0 / 3.0, 1.0 / 6.0], 1.0 / 3.0),
    ([1.0 / 6.0, 1.0 / 6.0, 2.0 / 3.0], 1.0 / 3.0),
];

/// The geometry of one straight-sided triangle: its area and the constant
/// gradients of its area coordinates.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Geometry {
    pub(crate) area: f64,
    /// (∂Li/∂x, ∂Li/∂y) for i = 1..3.
    pub(crate) gradients: [[f64; 2]; 3],
}

impl Geometry {
    pub(crate) fn of(mesh: &PlaneMesh, triangle: usize) -> Self {
        let nodes = mesh.element_nodes(triangle);
        let points = mesh.node_coordinates();
        let [first, second, third] = [0, 1, 2].map(|corner| points[nodes[corner] as usize]);
        let signed = (second[0] - first[0]) * (third[1] - first[1])
            - (third[0] - first[0]) * (second[1] - first[1]);
        let corners = [first, second, third];
        // bi = y_j − y_k, ci = x_k − x_j over the cyclic (i, j, k); dividing
        // by the signed doubled area makes them right for either winding.
        let gradients = [0, 1, 2].map(|i| {
            let (next, last) = (corners[(i + 1) % 3], corners[(i + 2) % 3]);
            [(next[1] - last[1]) / signed, (last[0] - next[0]) / signed]
        });
        Self {
            area: signed.abs() / 2.0,
            gradients,
        }
    }

    /// (∂N/∂x, ∂N/∂y) of each of the element's `count` (3 or 6) shape
    /// functions at area coordinates `at`.
    pub(crate) fn shape_gradients(
        &self,
        count: usize,
        at: [f64; 3],
    ) -> [[f64; 2]; MAX_PLANE_NODES] {
        let grad = &self.gradients;
        let mut out = [[0.0; 2]; MAX_PLANE_NODES];
        if count == 3 {
            out[..3].copy_from_slice(grad);
            return out;
        }
        for axis in 0..2 {
            for corner in 0..3 {
                // Ni = Li(2Li − 1).
                out[corner][axis] = (4.0 * at[corner] - 1.0) * grad[corner][axis];
            }
            for (edge, [from, to]) in crate::plane::mesh::TRIANGLE_EDGES.iter().enumerate() {
                // N = 4·Li·Lj on the edge from corner i to corner j.
                out[3 + edge][axis] =
                    4.0 * (at[*from] * grad[*to][axis] + at[*to] * grad[*from][axis]);
            }
        }
        out
    }
}

/// The in-plane strain (εxx, εyy, γxy) of `triangle` at area coordinates
/// `at`, from two displacements per node.
pub(crate) fn strain_at(
    mesh: &PlaneMesh,
    triangle: usize,
    at: [f64; 3],
    displacements: &[f64],
) -> [f64; 3] {
    let nodes = mesh.element_nodes(triangle);
    let gradients = Geometry::of(mesh, triangle).shape_gradients(nodes.len(), at);
    let mut strain = [0.0; 3];
    for (local, &node) in nodes.iter().enumerate() {
        let [dx, dy] = gradients[local];
        let (ux, uy) = (
            displacements[2 * node as usize],
            displacements[2 * node as usize + 1],
        );
        strain[0] += dx * ux;
        strain[1] += dy * uy;
        strain[2] += dy * ux + dx * uy;
    }
    strain
}

/// The element stiffness t·∫BᵀDB dA of `triangle`, row-major over its
/// nodes' (ux, uy).
pub(crate) fn triangle_stiffness(mesh: &PlaneMesh, triangle: usize) -> Vec<f64> {
    let count = mesh.element_nodes(triangle).len();
    let width = 2 * count;
    let geometry = Geometry::of(mesh, triangle);
    let elasticity = mesh.material(triangle).d_matrix(mesh.idealisation());
    let rule: &[([f64; 3], f64)] = if count == 3 {
        // Constant strain: one point at the centre is exact.
        &[([1.0 / 3.0; 3], 1.0)]
    } else {
        &RULE
    };
    let mut stiffness = vec![0.0; width * width];
    for &(at, weight) in rule {
        let gradients = geometry.shape_gradients(count, at);
        let scale = weight * geometry.area * mesh.thickness();
        // B columns: node a's ux → (dx, 0, dy), uy → (0, dy, dx).
        let column = |dof: usize| -> [f64; 3] {
            let [dx, dy] = gradients[dof / 2];
            if dof.is_multiple_of(2) {
                [dx, 0.0, dy]
            } else {
                [0.0, dy, dx]
            }
        };
        for row in 0..width {
            let b_row = column(row);
            let db: [f64; 3] = [0, 1, 2].map(|i| (0..3).map(|j| elasticity[i][j] * b_row[j]).sum());
            for col in row..width {
                let b_col = column(col);
                let value = scale * (0..3).map(|i| db[i] * b_col[i]).sum::<f64>();
                stiffness[row * width + col] += value;
                if col != row {
                    stiffness[col * width + row] += value;
                }
            }
        }
    }
    stiffness
}
