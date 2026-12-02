// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Beams (KOF-546). A straight prismatic region is modelled as a beam on its
//! centroidal axis x, with its cross-section in the (y, z) plane.
//!
//! [`cross_section_properties`] gives the section's stiffness data from a
//! triangle mesh of the section ([`CrossSectionMesh`]), so the user never
//! types them in: area, centroid, second moments and principal axes, the
//! Saint-Venant torsion constant, the shear centre and shear areas, and the
//! section moduli with the extreme fibres that set them.

pub mod cross_section;
pub mod section_mesh;

pub use cross_section::{
    cross_section_properties, CrossSectionProperties, ExtremeFibres, Fibre, PrincipalAxes,
    SecondMoments, ShearAreas,
};
pub use section_mesh::CrossSectionMesh;
