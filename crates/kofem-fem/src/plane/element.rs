// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Shape-function gradients and stiffness of the 3- and 6-node triangles,
//! written in area coordinates (L1, L2, L3). The 6-node triangle is
//! isoparametric: its shape functions map its geometry as they interpolate
//! the displacement, so an edge whose midside node lies off its chord (on a
//! curved CAD edge, KOF-635) is the parabola through its three nodes. With
//! ξ = L2, η = L3 and L1 = 1 − ξ − η, the Jacobian J = ∂(x, y)/∂(ξ, η) gives
//! the gradients ∇N = J⁻¹·∂N/∂(ξ, η) and the area element det J dξ dη at
//! each integration point (Zienkiewicz, Taylor & Zhu, The Finite Element
//! Method: Its Basis and Fundamentals, 7th ed., 2013, §6.5, a closed book).
//! On a straight-sided triangle J is constant, ∂Li/∂x = bi/2A and
//! ∂Li/∂y = ci/2A, so the 3-node triangle's strain is constant and the
//! 6-node triangle's is linear; the 3-point rule at area coordinates
//! (2/3, 1/6, 1/6) and its permutations then integrates `BᵀDB` exactly, and
//! on a curved one it is the full integration the element is used with
//! (ibid. §6.8).

use crate::plane::mesh::{PlaneMesh, TRIANGLE_EDGES};

/// Most nodes of one element: the 6-node triangle.
pub const MAX_PLANE_NODES: usize = 6;

/// The 3-point rule exact for quadratics on a triangle: area coordinates
/// and weights (summing to 1, times the area).
pub(crate) const RULE: [([f64; 3], f64); 3] = [
    ([2.0 / 3.0, 1.0 / 6.0, 1.0 / 6.0], 1.0 / 3.0),
    ([1.0 / 6.0, 2.0 / 3.0, 1.0 / 6.0], 1.0 / 3.0),
    ([1.0 / 6.0, 1.0 / 6.0, 2.0 / 3.0], 1.0 / 3.0),
];

/// The area coordinates of the 6-node triangle's nodes: its corners, then
/// the midpoints of edges 0–1, 1–2 and 2–0.
const NODES: [[f64; 3]; 6] = [
    [1.0, 0.0, 0.0],
    [0.0, 1.0, 0.0],
    [0.0, 0.0, 1.0],
    [0.5, 0.5, 0.0],
    [0.0, 0.5, 0.5],
    [0.5, 0.0, 0.5],
];

/// ∂Li/∂(ξ, η) for ξ = L2, η = L3.
const AREA_DERIVATIVES: [[f64; 2]; 3] = [[-1.0, -1.0], [1.0, 0.0], [0.0, 1.0]];

/// The geometry of one triangle: the (u, v) of its 3 or 6 nodes.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Geometry {
    points: [[f64; 2]; MAX_PLANE_NODES],
    count: usize,
}

/// The map at one point of a triangle.
#[derive(Debug, Clone, Copy)]
pub(crate) struct MapAt {
    /// det J: twice the area a straight-sided triangle has, signed by its
    /// winding.
    pub(crate) determinant: f64,
    /// (∂N/∂x, ∂N/∂y) of each of the element's shape functions.
    pub(crate) gradients: [[f64; 2]; MAX_PLANE_NODES],
}

impl Geometry {
    pub(crate) fn of(mesh: &PlaneMesh, triangle: usize) -> Self {
        let nodes = mesh.element_nodes(triangle);
        let coordinates = mesh.node_coordinates();
        let mut points = [[0.0; 2]; MAX_PLANE_NODES];
        for (point, &node) in points.iter_mut().zip(nodes) {
            *point = coordinates[node as usize];
        }
        Self {
            points,
            count: nodes.len(),
        }
    }

    /// The 6-node triangle on `points`: its corners, then the midpoints of
    /// edges 0–1, 1–2 and 2–0.
    pub(crate) fn quadratic(points: [[f64; 2]; MAX_PLANE_NODES]) -> Self {
        Self { points, count: 6 }
    }

    /// ∂N/∂(L1, L2, L3) of each shape function at area coordinates `at`.
    fn area_derivatives(&self, at: [f64; 3]) -> [[f64; 3]; MAX_PLANE_NODES] {
        let mut out = [[0.0; 3]; MAX_PLANE_NODES];
        if self.count == 3 {
            // Ni = Li.
            for (corner, row) in out.iter_mut().take(3).enumerate() {
                row[corner] = 1.0;
            }
            return out;
        }
        for (corner, row) in out.iter_mut().take(3).enumerate() {
            // Ni = Li(2Li − 1).
            row[corner] = 4.0 * at[corner] - 1.0;
        }
        for (edge, [from, to]) in TRIANGLE_EDGES.iter().enumerate() {
            // N = 4·Li·Lj on the edge from corner i to corner j.
            out[3 + edge][*from] = 4.0 * at[*to];
            out[3 + edge][*to] = 4.0 * at[*from];
        }
        out
    }

    /// det J and the shape-function gradients at area coordinates `at`.
    pub(crate) fn at(&self, at: [f64; 3]) -> MapAt {
        let by_area = self.area_derivatives(at);
        let local: [[f64; 2]; MAX_PLANE_NODES] = by_area
            .map(|row| [0, 1].map(|axis| (0..3).map(|k| row[k] * AREA_DERIVATIVES[k][axis]).sum()));
        // J[a][b] = ∂x_b/∂ξ_a.
        let mut jacobian = [[0.0; 2]; 2];
        for (node, point) in self.points.iter().enumerate().take(self.count) {
            for (row, derivative) in jacobian.iter_mut().zip(local[node]) {
                row[0] += derivative * point[0];
                row[1] += derivative * point[1];
            }
        }
        let determinant = jacobian[0][0] * jacobian[1][1] - jacobian[0][1] * jacobian[1][0];
        let mut gradients = [[0.0; 2]; MAX_PLANE_NODES];
        for (gradient, [by_xi, by_eta]) in gradients.iter_mut().zip(local).take(self.count) {
            *gradient = [
                (jacobian[1][1] * by_xi - jacobian[0][1] * by_eta) / determinant,
                (jacobian[0][0] * by_eta - jacobian[1][0] * by_xi) / determinant,
            ];
        }
        MapAt {
            determinant,
            gradients,
        }
    }

    /// The area ∫ dA: the 3-point rule is exact for the 6-node triangle's
    /// quadratic det J.
    pub(crate) fn area(&self) -> f64 {
        RULE.iter()
            .map(|&(at, weight)| weight * self.at(at).determinant)
            .sum::<f64>()
            .abs()
            / 2.0
    }

    /// Whether det J keeps the sign of the corners' winding at the nodes and
    /// at the integration points: a curved edge that bends past the far side
    /// turns part of the element inside out. det J is quadratic, so this is
    /// the check of its values where the element is built and integrated,
    /// not a proof over the whole triangle.
    pub(crate) fn keeps_orientation(&self) -> bool {
        let corners = Self {
            points: self.points,
            count: 3,
        };
        let winding = corners.at(NODES[0]).determinant;
        NODES
            .iter()
            .chain(RULE.iter().map(|(at, _)| at))
            .all(|&at| self.at(at).determinant * winding > 0.0)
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
    let gradients = Geometry::of(mesh, triangle).at(at).gradients;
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
        let MapAt {
            determinant,
            gradients,
        } = geometry.at(at);
        let scale = weight * determinant.abs() / 2.0 * mesh.thickness();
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
