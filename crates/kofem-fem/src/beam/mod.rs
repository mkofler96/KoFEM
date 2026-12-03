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
//!
//! [`BeamMesh`] holds two-node Timoshenko elements ([`beam_stiffness`]), each
//! with a [`BeamSection`], a material and the direction of its section's y
//! axis, and [`solve_beam_static`] solves a beam-only model with six DOFs per
//! node (u, v, w, θx, θy, θz), as the pure-shell path does.

pub mod cross_section;
pub mod element;
pub mod mesh;
pub mod section_mesh;
pub mod solve;

pub use cross_section::{
    cross_section_properties, CrossSectionProperties, ExtremeFibres, Fibre, PrincipalAxes,
    SecondMoments, ShearAreas,
};
pub use element::{beam_axes, beam_stiffness, BeamSection, BEAM_ELEMENT_DOFS};
pub use mesh::{BeamMesh, MAX_BEAM_VERTICES};
pub use section_mesh::CrossSectionMesh;
pub use solve::{
    assemble_beam_stiffness, beam_constraints, prepare_beam_static, solve_beam_static,
    BeamSolution, BEAM_NODE_DOFS,
};
