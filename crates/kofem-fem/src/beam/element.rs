// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The two-node 3D Timoshenko beam: axial stretch, Saint-Venant torsion and,
//! in each principal plane of the section, bending with shear deformation.
//!
//! Each bending plane uses the stiffness of the Timoshenko plane beam with
//! interdependent interpolation (the cubic deflection and the quadratic
//! rotation are tied by the shear parameter Φ = 12 EI/(G·`A_s`·L²)), from
//! C. A. Felippa, *Introduction to Finite Element Methods*, ch. 13 "Advanced
//! One-Dimensional Elements", University of Colorado,
//! <https://www.colorado.edu/engineering/CAS/courses.d/IFEM.d/>. The
//! interpolation solves the homogeneous Timoshenko equations exactly, so the
//! element is exact for a prismatic beam loaded at its nodes and cannot
//! lock in shear as the beam grows slender; with Φ = 0 it is the
//! Bernoulli–Euler (Hermite) beam.
//!
//! The local axes are the beam axis x (end 0 to end 1) and the section's
//! principal axes 1 and 2 ([`crate::beam::PrincipalAxes`]); the section's
//! y axis is given per element as a direction in the model, and z = x × y.
//! The shear centre is taken at the centroid, so a section whose shear
//! centre lies elsewhere does not twist under a shear force through the
//! centroid, and warping is free (Saint-Venant torsion only).

use crate::beam::cross_section::{
    principal_axes, CrossSectionProperties, PrincipalAxes, SecondMoments,
};
use crate::error::FemError;
use crate::material::Isotropic;
use crate::mesh::{cross, dot, sub};

/// Stiffness data of a beam section, validated on construction.
#[derive(Debug, Clone, PartialEq)]
pub struct BeamSection {
    area: f64,
    second_moments: SecondMoments,
    principal: PrincipalAxes,
    torsion_constant: f64,
    shear_areas: Option<[f64; 2]>,
}

impl BeamSection {
    /// A section from its area, its second moments about the centroid in
    /// its own (y, z), its torsion constant J and, for shear deformation,
    /// its shear areas `A_s` = κ·A for a shear force along principal axis 1
    /// and along axis 2. Without shear areas the section is rigid in shear
    /// and the element is a Bernoulli–Euler beam. `index` names the section
    /// in the error.
    ///
    /// # Errors
    /// [`FemError::Beam`] when a value is not finite and positive, or the
    /// second moments are not positive definite (Iy·Iz ≤ Iyz²).
    pub fn new(
        index: usize,
        area: f64,
        second_moments: SecondMoments,
        torsion_constant: f64,
        shear_areas: Option<[f64; 2]>,
    ) -> Result<Self, FemError> {
        let positive = |what: &str, value: f64| {
            if value.is_finite() && value > 0.0 {
                Ok(())
            } else {
                Err(FemError::Beam {
                    reason: format!("section {index}: {what} must be positive, got {value}"),
                })
            }
        };
        positive("the area", area)?;
        positive("Iy", second_moments.iy)?;
        positive("Iz", second_moments.iz)?;
        positive("the torsion constant", torsion_constant)?;
        if let Some([along_1, along_2]) = shear_areas {
            positive("the shear area along axis 1", along_1)?;
            positive("the shear area along axis 2", along_2)?;
        }
        let SecondMoments { iy, iz, iyz } = second_moments;
        if !iyz.is_finite() || iy * iz <= iyz * iyz {
            return Err(FemError::Beam {
                reason: format!(
                    "section {index}: the second moments Iy = {iy}, Iz = {iz}, Iyz = {iyz} \
                     must satisfy Iy·Iz > Iyz²"
                ),
            });
        }
        Ok(Self {
            area,
            second_moments,
            principal: principal_axes(second_moments),
            torsion_constant,
            shear_areas,
        })
    }

    /// The section [`crate::beam::cross_section_properties`] computed, with
    /// shear deformation from its principal shear areas.
    ///
    /// # Errors
    /// As [`BeamSection::new`].
    pub fn from_properties(
        index: usize,
        properties: &CrossSectionProperties,
    ) -> Result<Self, FemError> {
        Self::new(
            index,
            properties.area,
            properties.second_moments,
            properties.torsion_constant,
            Some([
                properties.shear_areas.along_1,
                properties.shear_areas.along_2,
            ]),
        )
    }

    #[must_use]
    pub fn area(&self) -> f64 {
        self.area
    }

    #[must_use]
    pub fn second_moments(&self) -> SecondMoments {
        self.second_moments
    }

    #[must_use]
    pub fn principal(&self) -> PrincipalAxes {
        self.principal
    }

    #[must_use]
    pub fn torsion_constant(&self) -> f64 {
        self.torsion_constant
    }

    /// Shear areas along principal axes 1 and 2; none for a section rigid
    /// in shear.
    #[must_use]
    pub fn shear_areas(&self) -> Option<[f64; 2]> {
        self.shear_areas
    }
}

/// DOFs of one element: six per node, u, v, w, θx, θy, θz.
pub const BEAM_ELEMENT_DOFS: usize = 12;

pub(crate) fn beam_error(reason: String) -> FemError {
    FemError::Beam { reason }
}

/// Whether the element `name` has length and its section's y `direction`
/// leaves its axis by a relative margin, so the section's orientation does
/// not hang on rounding.
///
/// # Errors
/// [`FemError::Beam`] for an element of zero length or a `direction` along
/// its axis.
pub(crate) fn check_axis(
    name: &str,
    ends: [[f64; 3]; 2],
    direction: [f64; 3],
) -> Result<(), FemError> {
    if let Some(&value) = ends
        .iter()
        .flatten()
        .chain(&direction)
        .find(|value| !value.is_finite())
    {
        return Err(FemError::NonFinite {
            what: "a beam end coordinate or section direction",
            value,
        });
    }
    let span = length(ends);
    if span <= 0.0 {
        return Err(beam_error(format!("{name} has zero length")));
    }
    let across = cross(sub(ends[1], ends[0]), direction);
    if dot(across, across).sqrt() <= 1e-6 * span * dot(direction, direction).sqrt() {
        return Err(beam_error(format!(
            "{name}: the section's y direction {direction:?} lies along the beam axis, so it \
             does not orient the section"
        )));
    }
    Ok(())
}

/// The element's axes as rows: the beam axis x and the principal axes 1 and
/// 2 of its section, in model coordinates.
///
/// # Errors
/// As [`check_axis`]: an element of zero length or a `section_y` along its
/// axis.
pub fn beam_axes(
    ends: [[f64; 3]; 2],
    section_y: [f64; 3],
    principal: PrincipalAxes,
) -> Result<[[f64; 3]; 3], FemError> {
    check_axis("the beam element", ends, section_y)?;
    Ok(checked_axes(ends, section_y, principal))
}

/// The element's beam axis x and its section's y and z axes as rows, in
/// model coordinates, for an element [`check_axis`] has passed: y is
/// `section_y` without its part along x, and z = x × y.
pub(crate) fn section_frame(ends: [[f64; 3]; 2], section_y: [f64; 3]) -> [[f64; 3]; 3] {
    let axis = normalized(sub(ends[1], ends[0]));
    let along_y = normalized(sub(section_y, scaled(axis, dot(section_y, axis))));
    [axis, along_y, cross(axis, along_y)]
}

/// [`beam_axes`] of an element [`check_axis`] has passed: its
/// [`section_frame`] turned about x by the principal angle.
fn checked_axes(
    ends: [[f64; 3]; 2],
    section_y: [f64; 3],
    principal: PrincipalAxes,
) -> [[f64; 3]; 3] {
    let [axis, along_y, along_z] = section_frame(ends, section_y);
    let (sin, cos) = principal.angle.sin_cos();
    let first: [f64; 3] = std::array::from_fn(|index| cos * along_y[index] + sin * along_z[index]);
    let second = cross(axis, first);
    [axis, first, second]
}

/// The 12 × 12 stiffness matrix of a beam element in model coordinates, DOF
/// order u, v, w, θx, θy, θz of end 0, then of end 1.
///
/// # Errors
/// As [`beam_axes`].
pub fn beam_stiffness(
    ends: [[f64; 3]; 2],
    section_y: [f64; 3],
    section: &BeamSection,
    material: &Isotropic,
) -> Result<[[f64; BEAM_ELEMENT_DOFS]; BEAM_ELEMENT_DOFS], FemError> {
    check_axis("the beam element", ends, section_y)?;
    Ok(checked_stiffness(ends, section_y, section, material))
}

/// [`beam_stiffness`] of an element [`check_axis`] has passed, as every
/// element of a [`crate::beam::BeamMesh`] has.
pub(crate) fn checked_stiffness(
    ends: [[f64; 3]; 2],
    section_y: [f64; 3],
    section: &BeamSection,
    material: &Isotropic,
) -> [[f64; BEAM_ELEMENT_DOFS]; BEAM_ELEMENT_DOFS] {
    let axes = checked_axes(ends, section_y, section.principal);
    let local = local_stiffness(length(ends), section, material);
    // K = Tᵀ·k·T with T = diag(R, R, R, R), R the axes as rows: every 3 × 3
    // block is Rᵀ·k_block·R.
    let mut global = [[0.0; BEAM_ELEMENT_DOFS]; BEAM_ELEMENT_DOFS];
    for block_row in 0..4 {
        for block_column in 0..4 {
            for row in 0..3 {
                for column in 0..3 {
                    let mut sum = 0.0;
                    for (local_a, axis_a) in axes.iter().enumerate() {
                        for (local_b, axis_b) in axes.iter().enumerate() {
                            sum += axis_a[row]
                                * local[3 * block_row + local_a][3 * block_column + local_b]
                                * axis_b[column];
                        }
                    }
                    global[3 * block_row + row][3 * block_column + column] = sum;
                }
            }
        }
    }
    global
}

/// The stiffness in the element's axes, DOF order per end: u along x, v
/// along axis 1, w along axis 2, θx, θ1, θ2.
fn local_stiffness(
    length: f64,
    section: &BeamSection,
    material: &Isotropic,
) -> [[f64; BEAM_ELEMENT_DOFS]; BEAM_ELEMENT_DOFS] {
    let young = material.young();
    let (_, shear_modulus) = material.lame();
    let mut stiffness = [[0.0; BEAM_ELEMENT_DOFS]; BEAM_ELEMENT_DOFS];
    let mut add_pair = |first: usize, value: f64| {
        let second = first + 6;
        stiffness[first][first] += value;
        stiffness[second][second] += value;
        stiffness[first][second] -= value;
        stiffness[second][first] -= value;
    };
    add_pair(0, young * section.area / length);
    add_pair(3, shear_modulus * section.torsion_constant / length);

    // Deflection along axis 1 bends about axis 2 (I2) and turns the axis by
    // θ2 = +dv/dx; deflection along axis 2 bends about axis 1 (I1) with
    // θ1 = −dw/dx.
    let shear = |slot: usize| {
        section
            .shear_areas
            .map_or(0.0, |areas| 1.0 / (shear_modulus * areas[slot]))
    };
    for (deflection, rotation, inertia, compliance, sign) in [
        (1, 5, section.principal.i2, shear(0), 1.0),
        (2, 4, section.principal.i1, shear(1), -1.0),
    ] {
        let flexural = young * inertia;
        let phi = 12.0 * flexural * compliance / (length * length);
        let plane = bending_plane(flexural, phi, length);
        let dofs = [deflection, rotation, deflection + 6, rotation + 6];
        let signs = [1.0, sign, 1.0, sign];
        for (plane_row, (&dof_a, &sign_a)) in plane.iter().zip(dofs.iter().zip(&signs)) {
            for (&value, (&dof_b, &sign_b)) in plane_row.iter().zip(dofs.iter().zip(&signs)) {
                stiffness[dof_a][dof_b] += sign_a * sign_b * value;
            }
        }
    }
    stiffness
}

/// Felippa's Timoshenko plane beam (ch. 13) on (v₀, θ₀, v₁, θ₁) with
/// θ = dv/dx in the Bernoulli limit: EI/((1 + Φ)L³) times the matrix below.
fn bending_plane(flexural: f64, phi: f64, length: f64) -> [[f64; 4]; 4] {
    let scale = flexural / ((1.0 + phi) * length.powi(3));
    let near = (4.0 + phi) * length * length;
    let far = (2.0 - phi) * length * length;
    let lever = 6.0 * length;
    [
        [12.0, lever, -12.0, lever],
        [lever, near, -lever, far],
        [-12.0, -lever, 12.0, -lever],
        [lever, far, -lever, near],
    ]
    .map(|row| row.map(|value| scale * value))
}

fn length(ends: [[f64; 3]; 2]) -> f64 {
    let span = sub(ends[1], ends[0]);
    dot(span, span).sqrt()
}

fn scaled(vector: [f64; 3], factor: f64) -> [f64; 3] {
    vector.map(|value| factor * value)
}

fn normalized(vector: [f64; 3]) -> [f64; 3] {
    scaled(vector, 1.0 / dot(vector, vector).sqrt())
}
