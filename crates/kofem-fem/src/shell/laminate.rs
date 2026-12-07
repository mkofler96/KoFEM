// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Shell sections: one isotropic material through the thickness, or a
//! laminate of orthotropic plies (classical lamination theory, KOF-437).
//!
//! A laminate's membrane, coupling and bending stiffnesses are
//! A = Σ Q̄ₖ·(zₖ − zₖ₋₁), B = ½·Σ Q̄ₖ·(zₖ² − zₖ₋₁²) and
//! D = ⅓·Σ Q̄ₖ·(zₖ³ − zₖ₋₁³), so that [N; M] = [[A, B], [B, D]]·[ε⁰; κ] with
//! ε(z) = ε⁰ + z·κ. Ply 1 lies at the bottom, z from −h/2, on the side
//! opposite the facet normal.
//!
//! References: R. M. Jones, *Mechanics of Composite Materials*, 2nd ed.,
//! Taylor & Francis 1999, ch. 2 and 4 (a closed source); the same relations
//! are in the open NASA RP-1351 (M. Nettles, "Basic mechanics of laminated
//! composite plates", 1994, <https://ntrs.nasa.gov/citations/19950009349>,
//! eqs. (18)–(47)) and D. Roylance, "Laminated composite plates", MIT 3.11
//! notes (2000), <https://web.mit.edu/course/3/3.11/www/modules/laminates.pdf>.

use crate::error::{FemError, SectionError};
use crate::material::Isotropic;

pub(crate) type Matrix3 = [[f64; 3]; 3];

/// A laminate's A, B and D, in that order.
type Stiffnesses = [Matrix3; 3];

/// One orthotropic ply material in its own axes: fibre direction 1,
/// transverse direction 2, in-plane only (plane stress, no transverse shear).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Lamina {
    index: usize,
    e1: f64,
    e2: f64,
    nu12: f64,
    g12: f64,
    strengths: Option<Strengths>,
}

/// A ply's in-plane strengths in its material axes, all positive
/// magnitudes: Xt and Xc along the fibre in tension and compression, Yt and
/// Yc across it, and S in in-plane shear.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Strengths {
    xt: f64,
    xc: f64,
    yt: f64,
    yc: f64,
    shear: f64,
}

impl Lamina {
    /// E1, E2, ν12 and G12, validated: the moduli positive and finite, and
    /// ν12² < E1/E2 so that ν12·ν21 < 1 and the compliance is positive
    /// definite. `index` names the lamina in the error.
    ///
    /// # Errors
    /// [`SectionError::LaminaModulus`] naming E1, E2 or G12, or
    /// [`SectionError::LaminaPoisson`].
    pub fn new(index: usize, e1: f64, e2: f64, nu12: f64, g12: f64) -> Result<Self, FemError> {
        for (modulus, value) in [("E1", e1), ("E2", e2), ("G12", g12)] {
            if !(value.is_finite() && value > 0.0) {
                return Err(SectionError::LaminaModulus {
                    lamina: index,
                    modulus,
                    value,
                }
                .into());
            }
        }
        let limit = (e1 / e2).sqrt();
        if !(nu12.is_finite() && nu12.abs() < limit) {
            return Err(SectionError::LaminaPoisson {
                lamina: index,
                value: nu12,
                limit,
            }
            .into());
        }
        Ok(Self {
            index,
            e1,
            e2,
            nu12,
            g12,
            strengths: None,
        })
    }

    /// The lamina with its strengths Xt, Xc, Yt, Yc and S (`shear`).
    ///
    /// # Errors
    /// [`SectionError::LaminaStrength`] naming the lamina and the first
    /// strength that is not positive and finite.
    pub fn with_strengths(
        self,
        xt: f64,
        xc: f64,
        yt: f64,
        yc: f64,
        shear: f64,
    ) -> Result<Self, FemError> {
        for (strength, value) in [("Xt", xt), ("Xc", xc), ("Yt", yt), ("Yc", yc), ("S", shear)] {
            if !(value.is_finite() && value > 0.0) {
                return Err(SectionError::LaminaStrength {
                    lamina: self.index,
                    strength,
                    value,
                }
                .into());
            }
        }
        Ok(Self {
            strengths: Some(Strengths {
                xt,
                xc,
                yt,
                yc,
                shear,
            }),
            ..self
        })
    }

    /// The index given to [`Lamina::new`], which errors name.
    #[must_use]
    pub fn index(&self) -> usize {
        self.index
    }

    #[must_use]
    pub fn strengths(&self) -> Option<&Strengths> {
        self.strengths.as_ref()
    }

    /// The plane-stress reduced stiffness Q in the ply axes (Jones eq. 2.61):
    /// Q11 = E1/(1 − ν12ν21), Q12 = ν12·E2/(1 − ν12ν21),
    /// Q22 = E2/(1 − ν12ν21), Q66 = G12, with ν21 = ν12·E2/E1.
    #[must_use]
    pub fn reduced_stiffness(&self) -> Matrix3 {
        let nu21 = self.nu12 * self.e2 / self.e1;
        let denominator = 1.0 - self.nu12 * nu21;
        let q12 = self.nu12 * self.e2 / denominator;
        [
            [self.e1 / denominator, q12, 0.0],
            [q12, self.e2 / denominator, 0.0],
            [0.0, 0.0, self.g12],
        ]
    }
}

impl Strengths {
    /// The max-stress failure index of the ply stress [σ1, σ2, τ12]: the
    /// largest of σ1/Xt or |σ1|/Xc, σ2/Yt or |σ2|/Yc, and |τ12|/S; failure at
    /// 1 (R. M. Jones, *Mechanics of Composite Materials*, 2nd ed., 1999,
    /// §2.9, a closed source).
    #[must_use]
    pub fn max_stress(&self, [s1, s2, t12]: [f64; 3]) -> f64 {
        let fibre = if s1 >= 0.0 {
            s1 / self.xt
        } else {
            -s1 / self.xc
        };
        let matrix = if s2 >= 0.0 {
            s2 / self.yt
        } else {
            -s2 / self.yc
        };
        fibre.max(matrix).max(t12.abs() / self.shear)
    }

    /// The linear and quadratic parts of the Tsai–Wu polynomial at
    /// [σ1, σ2, τ12], F = Fᵢσᵢ + Fᵢⱼσᵢσⱼ (S. W. Tsai and E. M. Wu, "A general
    /// theory of strength for anisotropic materials", AFML-TR-71-12, 1972,
    /// <https://apps.dtic.mil/sti/pdfs/ADA306350.pdf>; J. Composite Materials
    /// 5, 1971, 58–80), with F1 = 1/Xt − 1/Xc, F2 = 1/Yt − 1/Yc,
    /// F11 = 1/(Xt·Xc), F22 = 1/(Yt·Yc), F66 = 1/S² and the interaction
    /// F12 = −½·√(F11·F22) (the default of S. W. Tsai and H. T. Hahn,
    /// *Introduction to Composite Materials*, 1980, a closed source), which
    /// keeps the quadratic part positive definite: |F12| < √(F11·F22).
    fn tsai_wu_parts(&self, [s1, s2, t12]: [f64; 3]) -> (f64, f64) {
        let f11 = 1.0 / (self.xt * self.xc);
        let f22 = 1.0 / (self.yt * self.yc);
        let f12 = -0.5 * (f11 * f22).sqrt();
        let linear = (1.0 / self.xt - 1.0 / self.xc) * s1 + (1.0 / self.yt - 1.0 / self.yc) * s2;
        let quadratic = f11 * s1 * s1
            + f22 * s2 * s2
            + 2.0 * f12 * s1 * s2
            + t12 * t12 / (self.shear * self.shear);
        (linear, quadratic)
    }

    /// The Tsai–Wu failure index: the polynomial F at [σ1, σ2, τ12] (see
    /// [`Strengths::tsai_wu_parts`]); failure at 1. It is not proportional
    /// to the load, so [`Strengths::tsai_wu_reserve`] gives the margin.
    #[must_use]
    pub fn tsai_wu(&self, stress: [f64; 3]) -> f64 {
        let (linear, quadratic) = self.tsai_wu_parts(stress);
        linear + quadratic
    }

    /// The Tsai–Wu reserve factor R: R·σ lies on the failure surface F = 1,
    /// the positive root of quadratic·R² + linear·R − 1 = 0. Written as
    /// 2/(linear + √(linear² + 4·quadratic)) it has no cancellation, gives
    /// 1/linear when the quadratic part vanishes, and is +∞ for zero stress,
    /// which no load factor brings to failure.
    #[must_use]
    pub fn tsai_wu_reserve(&self, stress: [f64; 3]) -> f64 {
        let (linear, quadratic) = self.tsai_wu_parts(stress);
        2.0 / (linear + (linear * linear + 4.0 * quadratic).sqrt())
    }
}

/// One ply of a laminate: its material, thickness and fibre angle in degrees,
/// measured about the facet normal from the material reference direction,
/// right-handed.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Ply {
    pub lamina: Lamina,
    pub thickness: f64,
    pub angle: f64,
}

/// A stack of plies, the first at the bottom, with its A, B and D matrices
/// in the material axes (x along the reference direction), computed on
/// construction.
#[derive(Debug, Clone, PartialEq)]
pub struct Laminate {
    plies: Vec<Ply>,
    thickness: f64,
    /// Boxed so a [`ShellSection`] stays small whichever it holds.
    stiffness: Box<Stiffnesses>,
    /// The Poisson ratio of A's isotropic part, in (−1, ½).
    poisson: f64,
}

impl Laminate {
    /// `index` names the laminate in the error.
    ///
    /// # Errors
    /// [`SectionError::EmptyLaminate`], [`SectionError::PlyThickness`] or
    /// [`SectionError::PlyAngle`] naming the first bad ply, or
    /// [`SectionError::QuasiIsotropicPoisson`] when the Poisson ratio of A's
    /// isotropic part lies outside (−1, ½), where the shell membrane's
    /// higher-order scale is not defined.
    pub fn new(index: usize, plies: Vec<Ply>) -> Result<Self, FemError> {
        if plies.is_empty() {
            return Err(SectionError::EmptyLaminate { laminate: index }.into());
        }
        for (ply, layer) in plies.iter().enumerate() {
            if !(layer.thickness.is_finite() && layer.thickness > 0.0) {
                return Err(SectionError::PlyThickness {
                    laminate: index,
                    ply,
                    value: layer.thickness,
                }
                .into());
            }
            if !layer.angle.is_finite() {
                return Err(SectionError::PlyAngle {
                    laminate: index,
                    ply,
                    value: layer.angle,
                }
                .into());
            }
        }
        let thickness: f64 = plies.iter().map(|ply| ply.thickness).sum();
        let mut stiffness: Stiffnesses = [[[0.0; 3]; 3]; 3];
        let mut below = -0.5 * thickness;
        for ply in &plies {
            let above = below + ply.thickness;
            let law = rotate(&ply.lamina.reduced_stiffness(), ply.angle.to_radians());
            let weights = [
                above - below,
                0.5 * (above * above - below * below),
                (above.powi(3) - below.powi(3)) / 3.0,
            ];
            for (sum, weight) in stiffness.iter_mut().zip(weights) {
                for (row, entries) in sum.iter_mut().enumerate() {
                    for (col, entry) in entries.iter_mut().enumerate() {
                        *entry += weight * law[row][col];
                    }
                }
            }
            below = above;
        }
        // The OPT membrane's β₀ = (1 − 4ν²)/2 is defined for an isotropic ν
        // in (−1, ½); a laminate's quasi-isotropic part must be such a
        // material, as `Isotropic::new` demands of a homogeneous section.
        let poisson = isotropic_poisson(&stiffness[0]);
        if !(poisson > -1.0 && poisson < 0.5) {
            return Err(SectionError::QuasiIsotropicPoisson {
                laminate: index,
                value: poisson,
            }
            .into());
        }
        Ok(Self {
            plies,
            thickness,
            stiffness: Box::new(stiffness),
            poisson,
        })
    }

    #[must_use]
    pub fn plies(&self) -> &[Ply] {
        &self.plies
    }

    /// The total thickness, the sum of the plies'.
    #[must_use]
    pub fn thickness(&self) -> f64 {
        self.thickness
    }

    /// The extensional stiffness A (force per length) in the material axes.
    #[must_use]
    pub fn extension(&self) -> &Matrix3 {
        &self.stiffness[0]
    }

    /// The extension–bending coupling B (force) in the material axes; zero
    /// for a symmetric stack.
    #[must_use]
    pub fn coupling(&self) -> &Matrix3 {
        &self.stiffness[1]
    }

    /// The bending stiffness D (force × length) in the material axes.
    #[must_use]
    pub fn bending(&self) -> &Matrix3 {
        &self.stiffness[2]
    }
}

/// What a shell facet is made of.
#[derive(Debug, Clone, PartialEq)]
pub enum ShellSection {
    /// One isotropic material through the thickness, as the shell element
    /// has always taken; it needs no material direction.
    Homogeneous { thickness: f64, material: Isotropic },
    /// Orthotropic plies, oriented from a reference direction per facet.
    Laminate(Laminate),
}

impl ShellSection {
    #[must_use]
    pub fn thickness(&self) -> f64 {
        match self {
            Self::Homogeneous { thickness, .. } => *thickness,
            Self::Laminate(laminate) => laminate.thickness(),
        }
    }
}

/// A plane stiffness (engineering shear strain, rows and columns ordered xx,
/// yy, xy) given in axes turned by `angle` (radians, about the normal)
/// against the target axes, expressed in the target axes: Q̄ = T·Q·Tᵀ with T
/// the stress transformation from the turned axes (Jones eqs. 2.80–2.85).
pub(crate) fn rotate(law: &Matrix3, angle: f64) -> Matrix3 {
    let (sin, cos) = angle.sin_cos();
    let stress = [
        [cos * cos, sin * sin, -2.0 * cos * sin],
        [sin * sin, cos * cos, 2.0 * cos * sin],
        [cos * sin, -cos * sin, cos * cos - sin * sin],
    ];
    let half: Matrix3 = std::array::from_fn(|row| {
        std::array::from_fn(|col| (0..3).map(|k| stress[row][k] * law[k][col]).sum())
    });
    std::array::from_fn(|row| {
        std::array::from_fn(|col| (0..3).map(|k| half[row][k] * stress[col][k]).sum())
    })
}

/// A laminate's A, B and D turned into a facet's own frame, with the Poisson
/// ratio the OPT membrane takes for its higher-order scale β₀.
pub(crate) struct FacetLaminate {
    /// A.
    pub extension: Matrix3,
    /// B.
    pub coupling: Matrix3,
    /// D.
    pub bending: Matrix3,
    pub poisson: f64,
}

impl FacetLaminate {
    /// `laminate` with its material x axis at `angle` (radians) from the
    /// facet's e1, right-handed about the facet normal.
    pub(crate) fn new(laminate: &Laminate, angle: f64) -> Self {
        Self {
            extension: rotate(laminate.extension(), angle),
            coupling: rotate(laminate.coupling(), angle),
            bending: rotate(laminate.bending(), angle),
            poisson: laminate.poisson,
        }
    }
}

/// The Poisson ratio of the isotropic part of a plane stiffness: U4/U1 of
/// the Tsai–Pagano invariants (S. W. Tsai and N. J. Pagano, "Invariant
/// properties of composite materials", 1968; NASA RP-1351 eq. (26)),
/// U1 = (3M11 + 3M22 + 2M12 + 4M66)/8 and U4 = (M11 + M22 + 6M12 − 4M66)/8.
/// It is the Poisson ratio of the quasi-isotropic laminate of the same
/// plies, independent of the axes, and exactly ν for an isotropic material,
/// so a single isotropic ply keeps the homogeneous OPT membrane. Felippa
/// (2003) derives β₀ = (1 − 4ν²)/2 for isotropic material only; this is the
/// in-plane isotropic measure that reduces to it.
fn isotropic_poisson(law: &Matrix3) -> f64 {
    let (m11, m22, m12, m66) = (law[0][0], law[1][1], law[0][1], law[2][2]);
    let u1 = (3.0 * m11 + 3.0 * m22 + 2.0 * m12 + 4.0 * m66) / 8.0;
    let u4 = (m11 + m22 + 6.0 * m12 - 4.0 * m66) / 8.0;
    u4 / u1
}
