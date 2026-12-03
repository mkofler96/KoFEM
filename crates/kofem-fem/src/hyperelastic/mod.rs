// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Large deformation of solids: the total-Lagrangian element routine, as a
//! [`NonlinearProblem`] for the Newton driver (KOF-503). The kinematics are
//! here; the material enters only through [`law::HyperelasticLaw`], which
//! maps the Green–Lagrange strain to the second Piola–Kirchhoff stress and
//! its tangent, so each element takes its own material's law.
//!
//! Every quantity is measured from the undeformed mesh: at each integration
//! point of an undeformed element, with `G_a = ∇_X N_a` the undeformed
//! shape-function gradients,
//!
//! ```text
//! H = Σ u_a ⊗ G_a,   F = I + H,   E = ½(H + Hᵀ + HᵀH),   (S, ℂ) = law(E)
//! f_a,i   = ∫ F_iI·S_IJ·G_a,J dV
//! K_ab,ik = ∫ ( B_a,Vi·ℂ_VW·B_b,Wk + δ_ik·G_a·S·G_b ) dV
//! ```
//!
//! with `B_a` the 6 × 3 strain-displacement matrix of node a at F — Voigt row
//! IJ of column i is `F_iI·G_a,J` on the diagonal and `F_iI·G_a,J + F_iJ·G_a,I`
//! for a shear — the first term the material stiffness, the second the
//! geometric stiffness (Bathe, Finite Element Procedures, 2nd ed., 2014,
//! §6.3.1 and Table 6.4, openly at
//! <https://web.mit.edu/kjb/www/Books/FEP_2nd_Edition_4th_Printing.pdf>).
//! Each element uses the integration rule of its linear stiffness
//! ([`crate::element`]), so at rest, where both laws are Hooke's, the tangent
//! is that stiffness exactly. The stress reported is the push-forward of S,
//! the Cauchy stress `σ = F·S·Fᵀ/J`.
//!
//! Loads keep their direction and magnitude as the body deforms (dead loads).

pub mod law;

use crate::assembly::{node_neighbours, scatter};
use crate::error::FemError;
use crate::mesh::{determinant, dot, TetMesh};
use crate::nonlinear::NonlinearProblem;
use crate::piece::PiecePoint;
use crate::sparse::CsrMatrix;
use crate::stress::{check_length, corner_count, displacement_gradient, Location};
use law::{
    law_of, Constitutive, HyperelasticLaw, LawRefusal, ST_VENANT_KIRCHHOFF_LIMIT_STRETCH,
    VOIGT_PAIRS,
};

/// The total-Lagrangian solid on a mesh of tetrahedra and hexahedra of either
/// order, each element with its own material and law.
pub struct TotalLagrangian {
    mesh: TetMesh,
    neighbours: Vec<Vec<u32>>,
}

impl TotalLagrangian {
    #[must_use]
    pub fn new(mesh: &TetMesh) -> Self {
        Self {
            neighbours: node_neighbours(mesh),
            mesh: mesh.clone(),
        }
    }
}

impl NonlinearProblem for TotalLagrangian {
    fn tangent_pattern(&self) -> CsrMatrix {
        CsrMatrix::from_node_pattern(&self.neighbours)
    }

    fn tangent_varies(&self) -> bool {
        true
    }

    fn internal_force_and_tangent(
        &mut self,
        displacements: &[f64],
        tangent: &mut CsrMatrix,
    ) -> Result<Vec<f64>, FemError> {
        check_length(&self.mesh, displacements)?;
        let dof_count = self.mesh.dof_count();
        if tangent.rows() != dof_count {
            return Err(FemError::NonlinearInput {
                reason: format!(
                    "the tangent has {} rows, but the mesh {dof_count} DOFs",
                    tangent.rows()
                ),
            });
        }
        let mut force = vec![0.0; dof_count];
        for element in 0..self.mesh.element_count() {
            let law = law_of(self.mesh.material(element));
            for piece in self.mesh.pieces(element) {
                let nodal = piece.local_values(displacements, 3);
                let (mut piece_force, mut piece_tangent) =
                    integrate(&piece.stiffness_points(), &nodal, &law, element)?;
                piece.fold_rows(&mut piece_force, 3);
                piece.fold_matrix(&mut piece_tangent);
                scatter(
                    tangent,
                    &self.neighbours,
                    element,
                    piece.nodes,
                    &piece_tangent,
                    3,
                );
                for (&node, local) in piece.nodes.iter().zip(piece_force.as_chunks::<3>().0) {
                    for axis in 0..3 {
                        force[3 * node as usize + axis] += local[axis];
                    }
                }
            }
        }
        Ok(force)
    }
}

/// One piece's internal force (3 per node) and tangent (row-major over the
/// same DOFs), integrated over `points` — the undeformed shape-function
/// gradients and volume weight of each integration point — from the piece's
/// nodal displacements `nodal` (3 per node).
fn integrate(
    points: &[(PiecePoint, Vec<[f64; 3]>, f64)],
    nodal: &[f64],
    law: &Constitutive,
    element: usize,
) -> Result<(Vec<f64>, Vec<f64>), FemError> {
    let width = nodal.len();
    let mut force = vec![0.0; width];
    let mut tangent = vec![0.0; width * width];
    for (_, reference, weight) in points {
        let mut gradient = [[0.0; 3]; 3];
        for (motion, shape) in nodal.as_chunks::<3>().0.iter().zip(reference) {
            for (row, entries) in gradient.iter_mut().enumerate() {
                for (col, entry) in entries.iter_mut().enumerate() {
                    *entry += motion[row] * shape[col];
                }
            }
        }
        let state = PointState::new(&gradient, law, element)?;
        let strain_matrices: Vec<[[f64; 3]; 6]> = reference
            .iter()
            .map(|shape| state.strain_displacement(*shape))
            .collect();
        let stress = &state.response.stress;
        let material = &state.response.tangent;
        for (node_b, (shape_b, matrix_b)) in reference.iter().zip(&strain_matrices).enumerate() {
            // ℂ·B_b, then B_aᵀ·(ℂ·B_b) for every a.
            let stiffened: [[f64; 3]; 6] = std::array::from_fn(|voigt| {
                std::array::from_fn(|col| {
                    (0..6)
                        .map(|inner| material[voigt][inner] * matrix_b[inner][col])
                        .sum()
                })
            });
            let stressed_b = state.second_piola_times(*shape_b);
            for (node_a, (shape_a, matrix_a)) in reference.iter().zip(&strain_matrices).enumerate()
            {
                let geometric = dot(*shape_a, stressed_b);
                for row in 0..3 {
                    for col in 0..3 {
                        let material_term: f64 = (0..6)
                            .map(|voigt| matrix_a[voigt][row] * stiffened[voigt][col])
                            .sum();
                        let diagonal = if row == col { geometric } else { 0.0 };
                        tangent[width * (3 * node_a + row) + 3 * node_b + col] +=
                            weight * (material_term + diagonal);
                    }
                }
            }
            for axis in 0..3 {
                force[3 * node_b + axis] += weight
                    * (0..6)
                        .map(|voigt| matrix_b[voigt][axis] * stress[voigt])
                        .sum::<f64>();
            }
        }
    }
    Ok((force, tangent))
}

/// The kinematics and the law's answer at one point of one element.
struct PointState {
    deformation: [[f64; 3]; 3],
    jacobian: f64,
    response: law::Response,
}

impl PointState {
    /// The state at displacement gradient `H = ∂u/∂X`. `J − 1` is formed
    /// from the invariants of H (`I₁ + I₂ + I₃`) and E from H, not from
    /// F = I + H: subtracting near-equal quantities would cancel all but the
    /// strain's leading digits, and a solve under a small load could not
    /// resolve its residual below that floor.
    fn new(
        displacement_gradient: &[[f64; 3]; 3],
        law: &Constitutive,
        element: usize,
    ) -> Result<Self, FemError> {
        let gradient = displacement_gradient;
        let trace = gradient[0][0] + gradient[1][1] + gradient[2][2];
        let trace_of_square: f64 = (0..3)
            .flat_map(|row| (0..3).map(move |col| (row, col)))
            .map(|(row, col)| gradient[row][col] * gradient[col][row])
            .sum();
        let jacobian =
            1.0 + trace + 0.5 * (trace * trace - trace_of_square) + determinant(gradient);
        if !(jacobian.is_finite() && jacobian > 0.0) {
            return Err(FemError::InvertedElement { element, jacobian });
        }
        let green: [[f64; 3]; 3] = std::array::from_fn(|row| {
            std::array::from_fn(|col| {
                let product: f64 = (0..3)
                    .map(|inner| gradient[inner][row] * gradient[inner][col])
                    .sum();
                0.5 * (gradient[row][col] + gradient[col][row] + product)
            })
        });
        let response = law.response(&green).map_err(|refusal| match refusal {
            LawRefusal::StretchBelowLimit { stretch } => FemError::StretchBeyondLaw {
                element,
                stretch,
                limit: ST_VENANT_KIRCHHOFF_LIMIT_STRETCH,
            },
        })?;
        let mut deformation = *gradient;
        for (axis, row) in deformation.iter_mut().enumerate() {
            row[axis] += 1.0;
        }
        Ok(Self {
            deformation,
            jacobian,
            response,
        })
    }

    /// `B_a` of the node with undeformed shape-function gradient `shape`:
    /// row IJ, column i holds the change of the Voigt strain `E_IJ` (shears as
    /// γ) per unit motion of the node along i.
    fn strain_displacement(&self, shape: [f64; 3]) -> [[f64; 3]; 6] {
        let deformation = &self.deformation;
        VOIGT_PAIRS.map(|(big_i, big_j)| {
            std::array::from_fn(|axis| {
                if big_i == big_j {
                    deformation[axis][big_i] * shape[big_j]
                } else {
                    deformation[axis][big_i] * shape[big_j]
                        + deformation[axis][big_j] * shape[big_i]
                }
            })
        })
    }

    /// S·G for an undeformed gradient G.
    fn second_piola_times(&self, shape: [f64; 3]) -> [f64; 3] {
        let tensor = self.second_piola();
        std::array::from_fn(|row| (0..3).map(|col| tensor[row][col] * shape[col]).sum())
    }

    fn second_piola(&self) -> [[f64; 3]; 3] {
        let mut tensor = [[0.0; 3]; 3];
        for ((row, col), value) in VOIGT_PAIRS.into_iter().zip(self.response.stress) {
            tensor[row][col] = value;
            tensor[col][row] = value;
        }
        tensor
    }

    /// The Cauchy stress `σ = F·S·Fᵀ/J` as `[σxx, σyy, σzz, τxy, τyz, τzx]`.
    fn cauchy_voigt(&self) -> [f64; 6] {
        let stress = self.second_piola();
        let deformation = &self.deformation;
        let left: [[f64; 3]; 3] = std::array::from_fn(|row| {
            std::array::from_fn(|col| {
                (0..3)
                    .map(|inner| deformation[row][inner] * stress[inner][col])
                    .sum()
            })
        });
        VOIGT_PAIRS.map(|(row, col)| {
            (0..3)
                .map(|inner| left[row][inner] * deformation[col][inner])
                .sum::<f64>()
                / self.jacobian
        })
    }
}

/// The Cauchy stress of `element` at `location`.
fn cauchy_at(
    mesh: &TetMesh,
    element: usize,
    location: Location,
    displacements: &[f64],
) -> Result<[f64; 6], FemError> {
    let gradient = displacement_gradient(mesh, element, location, displacements);
    let law = law_of(mesh.material(element));
    Ok(PointState::new(&gradient, &law, element)?.cauchy_voigt())
}

/// The Cauchy stress of every element (tets first, then hexes) at its
/// centre, in global axes as `[σxx, σyy, σzz, τxy, τyz, τzx]`: the large-
/// deformation counterpart of [`crate::stress_tensors`].
///
/// # Errors
/// [`FemError::DisplacementLength`] when `displacements` is not 3 per node;
/// [`FemError::InvertedElement`] where the displacement turns an element
/// inside out; [`FemError::StretchBeyondLaw`] where it strains an element
/// past what its material law describes.
pub fn cauchy_stress_tensors(
    mesh: &TetMesh,
    displacements: &[f64],
) -> Result<Vec<[f64; 6]>, FemError> {
    check_length(mesh, displacements)?;
    (0..mesh.element_count())
        .map(|element| cauchy_at(mesh, element, Location::Centre, displacements))
        .collect()
}

/// The Cauchy stress of every element at each of its corner vertices, in its
/// node order, laid out as [`crate::corner_stress_tensors`] lays out the
/// linear stress.
///
/// # Errors
/// As [`cauchy_stress_tensors`].
pub fn cauchy_corner_stress_tensors(
    mesh: &TetMesh,
    displacements: &[f64],
) -> Result<Vec<[f64; 6]>, FemError> {
    check_length(mesh, displacements)?;
    let mut tensors = Vec::new();
    for element in 0..mesh.element_count() {
        for corner in 0..corner_count(mesh, element) {
            tensors.push(cauchy_at(
                mesh,
                element,
                Location::Corner(corner),
                displacements,
            )?);
        }
    }
    Ok(tensors)
}

/// Von Mises stress of the Cauchy stress of every element at its centre.
///
/// # Errors
/// As [`cauchy_stress_tensors`].
pub fn cauchy_von_mises(mesh: &TetMesh, displacements: &[f64]) -> Result<Vec<f64>, FemError> {
    Ok(cauchy_stress_tensors(mesh, displacements)?
        .into_iter()
        .map(|[xx, yy, zz, xy, yz, zx]| {
            (0.5 * ((xx - yy).powi(2) + (yy - zz).powi(2) + (zz - xx).powi(2))
                + 3.0 * (xy * xy + yz * yz + zx * zx))
                .sqrt()
        })
        .collect())
}
