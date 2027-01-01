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
//!
//! [`beam_section_forces`] gives N, Vy, Vz, T, My, Mz at both ends of every
//! element, [`SectionStress`] the stress at a point of the section, and
//! [`BeamRegion`] the stress at each vertex of the region's display
//! tessellation, so a beam is drawn as its own shape.
//!
//! `section_joint` joins a beam's end to the solid face it is cut from, and
//! [`plate_behind_joint`] finds the joints on a plate too thin for it.

pub mod axis_node;
pub mod cross_section;
pub mod element;
pub mod face_section;
pub mod mesh;
pub mod plate_behind;
pub mod section_forces;
pub(crate) mod section_joint;
pub mod section_mesh;
pub mod section_stress;
pub mod solve;
pub mod surface_display;
pub mod surface_stress;

pub use axis_node::{axis_station, nearest_axis_point, thread_axis_node, AxisNode};
pub use cross_section::{
    cross_section_properties, CrossSectionProperties, ExtremeFibres, Fibre, PrincipalAxes,
    SecondMoments, ShearAreas,
};
pub use element::{beam_axes, beam_stiffness, BeamSection, BEAM_ELEMENT_DOFS};
pub use face_section::{beam_axis_points, beam_face_section, FaceSection};
pub use mesh::{beam_ends, BeamEnd, BeamMesh, MAX_BEAM_VERTICES};
pub use plate_behind::{plate_behind_joint, JointFace};
pub use section_forces::{beam_reactions, beam_section_forces, SectionForces};
pub use section_mesh::CrossSectionMesh;
pub use section_stress::{PointStress, SectionStress};
pub use solve::{
    assemble_beam_stiffness, beam_constraints, prepare_beam_static, solve_beam_static,
    BeamSolution, BEAM_NODE_DOFS,
};
pub use surface_display::{beam_shape, BeamShape, SolvedBeam, SurfaceDisplay};
pub use surface_stress::{display_volume_shares, BeamRegion, SurfacePoint};
