// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Material laws for the total-Lagrangian element routine (KOF-503): each
//! maps the Green–Lagrange strain E to the second Piola–Kirchhoff stress S
//! and the material tangent ℂ = ∂S/∂E. The element routine
//! ([`super::TotalLagrangian`]) knows nothing else of the material.
//!
//! Tensors are in Voigt order `[11, 22, 33, 12, 23, 31]`. The stress holds
//! the tensor entries; the tangent's columns act on the engineering strain
//! (γ₁₂ = 2·E₁₂), so `dS = tangent · dE_voigt` with the shears doubled and
//! the entries of the tangent are those of `ℂ_IJKL`.
//!
//! Both laws take the Lamé constants (λ, μ) of the element's E and ν, and
//! both are Hooke's law at small strain.
//!
//! * [`StVenantKirchhoff`]: `S = λ·tr E·I + 2μ·E`, Hooke's law written in E
//!   and S, the [`MaterialLaw::LinearElastic`] law under large deformation
//!   (Bathe, Finite Element Procedures, 2nd ed., 2014, §6.6.1, openly at
//!   <https://web.mit.edu/kjb/www/Books/FEP_2nd_Edition_4th_Printing.pdf>).
//! * [`NeoHookean`]: the compressible Neo-Hookean solid with the strain
//!   energy `ψ = μ/2·(tr C − 3) − μ·ln J + λ/2·(ln J)²`, C = I + 2E, J² =
//!   det C, so `S = μ·(I − C⁻¹) + λ·ln J·C⁻¹` and `ℂ = λ·C⁻¹⊗C⁻¹ + 2(μ −
//!   λ·ln J)·𝕀_C⁻¹` with `𝕀_C⁻¹,IJKL = ½(C⁻¹_IK·C⁻¹_JL + C⁻¹_IL·C⁻¹_JK)` (the
//!   energy of the `FEniCS` hyperelasticity demo,
//!   <https://fenicsproject.org/olddocs/dolfin/latest/python/demos/hyperelasticity/demo_hyperelasticity.py.html>;
//!   S and ℂ follow from it by S = 2∂ψ/∂C, ℂ = 4∂²ψ/∂C², as in Bonet & Wood,
//!   Nonlinear Continuum Mechanics for Finite Element Analysis, 2nd ed.,
//!   §6.4.3, which is not openly available).
//!
//! [`MaterialLaw::LinearElastic`]: crate::material::MaterialLaw::LinearElastic

use crate::material::{Isotropic, MaterialLaw};
use crate::mesh::determinant;

/// A law's answer at one strain.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Response {
    /// S in Voigt order.
    pub stress: [f64; 6],
    /// ℂ as a symmetric 6 × 6 matrix on the engineering strain.
    pub tangent: [[f64; 6]; 6],
}

/// A strain the law does not describe.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum LawRefusal {
    /// The smallest principal stretch is below the least the law takes.
    StretchBelowLimit { stretch: f64 },
}

/// A material law: E → (S, ℂ).
pub trait HyperelasticLaw {
    /// S and ℂ at the Green–Lagrange strain `green` (symmetric), which comes
    /// from a deformation with J > 0.
    ///
    /// # Errors
    /// [`LawRefusal`] where the strain is past what the law describes.
    fn response(&self, green: &[[f64; 3]; 3]) -> Result<Response, LawRefusal>;
}

/// Each element material's law.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Constitutive {
    StVenantKirchhoff(StVenantKirchhoff),
    NeoHookean(NeoHookean),
}

/// The law of `material` with its Lamé constants.
#[must_use]
pub fn law_of(material: &Isotropic) -> Constitutive {
    let (lambda, mu) = material.lame();
    match material.law() {
        MaterialLaw::LinearElastic => {
            Constitutive::StVenantKirchhoff(StVenantKirchhoff { lambda, mu })
        }
        MaterialLaw::NeoHookean => Constitutive::NeoHookean(NeoHookean { lambda, mu }),
    }
}

impl HyperelasticLaw for Constitutive {
    fn response(&self, green: &[[f64; 3]; 3]) -> Result<Response, LawRefusal> {
        match self {
            Self::StVenantKirchhoff(law) => law.response(green),
            Self::NeoHookean(law) => law.response(green),
        }
    }
}

/// The (row, col) of each Voigt entry.
pub const VOIGT_PAIRS: [(usize, usize); 6] = [(0, 0), (1, 1), (2, 2), (0, 1), (1, 2), (2, 0)];

/// The least principal stretch St. Venant–Kirchhoff takes: 1/√3. In
/// uniaxial compression with ν = 0 its force per undeformed area is
/// `P = E·λ·(λ² − 1)/2`, whose magnitude peaks at `dP/dλ = E·(3λ² − 1)/2 =
/// 0`, λ = 1/√3, and falls to zero as λ → 0: past the peak a harder push
/// meets less resistance, which no solid does.
pub const ST_VENANT_KIRCHHOFF_LIMIT_STRETCH: f64 = 0.577_350_269_189_625_8;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct StVenantKirchhoff {
    pub lambda: f64,
    pub mu: f64,
}

impl HyperelasticLaw for StVenantKirchhoff {
    fn response(&self, green: &[[f64; 3]; 3]) -> Result<Response, LawRefusal> {
        // A principal stretch λᵢ has λᵢ² = 1 + 2·eᵢ, eᵢ an eigenvalue of E.
        let stretch = (1.0 + 2.0 * smallest_eigenvalue(green)).max(0.0).sqrt();
        if stretch < ST_VENANT_KIRCHHOFF_LIMIT_STRETCH {
            return Err(LawRefusal::StretchBelowLimit { stretch });
        }
        let trace = green[0][0] + green[1][1] + green[2][2];
        let stress = VOIGT_PAIRS.map(|(row, col)| {
            let spherical = if row == col { self.lambda * trace } else { 0.0 };
            spherical + 2.0 * self.mu * green[row][col]
        });
        let identity = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
        Ok(Response {
            stress,
            tangent: isotropic_tangent(&identity, self.lambda, self.mu),
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct NeoHookean {
    pub lambda: f64,
    pub mu: f64,
}

impl HyperelasticLaw for NeoHookean {
    fn response(&self, green: &[[f64; 3]; 3]) -> Result<Response, LawRefusal> {
        // J² − 1 = det(I + 2E) − 1 from the invariants of 2E, and
        // I − C⁻¹ = 2·C⁻¹·E: forming them from C would cancel all but the
        // strain's leading digits, and a solve under a small load could not
        // resolve its residual below that floor.
        let doubled = green.map(|row| row.map(|entry| 2.0 * entry));
        let first = doubled[0][0] + doubled[1][1] + doubled[2][2];
        let square_trace: f64 = (0..3)
            .flat_map(|row| (0..3).map(move |col| doubled[row][col] * doubled[col][row]))
            .sum();
        let squared_change = first + 0.5 * (first * first - square_trace) + determinant(&doubled);
        let log = 0.5 * squared_change.ln_1p();
        let mut right = doubled;
        for (axis, row) in right.iter_mut().enumerate() {
            row[axis] += 1.0;
        }
        let inverse = symmetric_inverse(&right, 1.0 + squared_change);
        let modified_mu = self.mu - self.lambda * log;
        let stress = VOIGT_PAIRS.map(|(row, col)| {
            // (C⁻¹·E + E·C⁻¹)/2 = C⁻¹·E, which is symmetric since C⁻¹ and E
            // commute; the mean keeps it so in rounding.
            let product: f64 = (0..3)
                .map(|inner| {
                    inverse[row][inner] * green[inner][col]
                        + green[row][inner] * inverse[inner][col]
                })
                .sum();
            self.mu * product + self.lambda * log * inverse[row][col]
        });
        Ok(Response {
            stress,
            tangent: isotropic_tangent(&inverse, self.lambda, modified_mu),
        })
    }
}

/// `λ·A⊗A + μ·(A_IK·A_JL + A_IL·A_JK)` for a symmetric A, in Voigt form:
/// Hooke's tangent for A = I, Neo-Hookean's for A = C⁻¹.
fn isotropic_tangent(tensor: &[[f64; 3]; 3], lambda: f64, mu: f64) -> [[f64; 6]; 6] {
    VOIGT_PAIRS.map(|(first, second)| {
        VOIGT_PAIRS.map(|(third, fourth)| {
            lambda * tensor[first][second] * tensor[third][fourth]
                + mu * (tensor[first][third] * tensor[second][fourth]
                    + tensor[first][fourth] * tensor[second][third])
        })
    })
}

/// The inverse of the symmetric `matrix` of determinant `det`, by cofactors.
fn symmetric_inverse(matrix: &[[f64; 3]; 3], det: f64) -> [[f64; 3]; 3] {
    std::array::from_fn(|row| {
        std::array::from_fn(|col| {
            let (r1, r2) = ((col + 1) % 3, (col + 2) % 3);
            let (c1, c2) = ((row + 1) % 3, (row + 2) % 3);
            (matrix[r1][c1] * matrix[r2][c2] - matrix[r1][c2] * matrix[r2][c1]) / det
        })
    })
}

/// The smallest eigenvalue of a symmetric 3 × 3 matrix, by the
/// trigonometric solution of its characteristic cubic (Smith, "Eigenvalues
/// of a symmetric 3 × 3 matrix", Communications of the ACM 4(4), 1961, 168;
/// as written out at
/// <https://en.wikipedia.org/wiki/Eigenvalue_algorithm#3%C3%973_matrices>).
fn smallest_eigenvalue(matrix: &[[f64; 3]; 3]) -> f64 {
    let off = matrix[0][1].powi(2) + matrix[1][2].powi(2) + matrix[2][0].powi(2);
    let mean = (matrix[0][0] + matrix[1][1] + matrix[2][2]) / 3.0;
    let spread = (0..3)
        .map(|axis| (matrix[axis][axis] - mean).powi(2))
        .sum::<f64>()
        + 2.0 * off;
    let scale = (spread / 6.0).sqrt();
    if scale == 0.0 {
        return mean;
    }
    let mut shifted = *matrix;
    for (axis, row) in shifted.iter_mut().enumerate() {
        row[axis] -= mean;
    }
    let half_det = (determinant(&shifted) / scale.powi(3) / 2.0).clamp(-1.0, 1.0);
    let angle = half_det.acos() / 3.0;
    mean + 2.0 * scale * (angle + 2.0 * std::f64::consts::FRAC_PI_3).cos()
}
