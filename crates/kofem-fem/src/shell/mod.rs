// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Kirchhoff (shear-free) flat-facet shells: OPT drilling membrane + DKT
//! bending per triangle, 6 DOFs per node (u, v, w, θx, θy, θz), with a
//! thickness and a material per facet. The DKT enforces the Kirchhoff
//! constraint discretely, so the element needs only the C⁰ triangle meshes the
//! surface mesher produces. The membrane is the OPT drilling element (KOF-453):
//! a CST membrane with a fictitious drilling spring locks curved shells.

pub mod assembly;
pub mod edge_load;
pub mod element;
pub mod laminate;
pub mod membrane;
pub mod mesh;
pub mod normals;
pub mod ply;
pub mod solve;
pub mod stress;

pub use assembly::{assemble_shell_stiffness, SHELL_NODE_DOFS};
pub use edge_load::shell_edge_drilling_moments;
pub use element::facet_stiffness;
pub use laminate::{Lamina, Laminate, Ply, ShellSection, Strengths};
pub use mesh::{ShellMesh, MAX_SHELL_VERTICES};
pub use ply::{
    shell_ply_failure, shell_ply_stresses, FailureEnvelope, PlyFailure, PlyStresses, PlySurface,
    Worst,
};
pub use solve::{
    prepare_shell_static, shell_constraints, shell_rotations, shell_translations,
    solve_shell_static, ShellSolution,
};
pub use stress::{
    shell_corner_stress_tensors, shell_stress_tensors, shell_von_mises, ShellSurface,
};
