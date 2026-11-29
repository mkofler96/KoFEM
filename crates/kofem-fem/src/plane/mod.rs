// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! 2D linear elasticity (KOF-520): linear (3-node) and quadratic (6-node)
//! triangles with two DOFs per node, under plane stress or plane strain.
//!
//! # The 2D model
//!
//! The mesh is a triangulation of a planar face in 3D coordinates, with the
//! plane's orthonormal frame ([`PlaneFrame`]: an origin and the axes u, v
//! and normal = u × v). [`PlaneMesh::new`] projects every vertex onto
//! (u, v) and refuses one that lies off the plane. Everything after that is
//! in the frame: node coordinates (u, v), displacements (ux along u, uy
//! along v), stresses σxx = σuu, σyy = σvv, τxy = τuv, and edge loads and
//! supports. [`PlaneMesh::translations`] maps displacements back to x, y, z.
//!
//! The triangles are given by their three corners. A quadratic mesh adds one
//! node at the midpoint of each edge, numbered after the vertices in the
//! order the edges first appear (triangle by triangle, edges 0–1, 1–2,
//! 2–0), as the solid path generates its order-2 nodes. Node n carries DOFs
//! 2n (ux) and 2n + 1 (uy).
//!
//! Every model has a thickness t (mm). Under plane stress it is the plate
//! thickness; under plane strain it is the depth of the slice the model
//! stands for. Either way the element stiffness is t·∫BᵀDB dA and the edge
//! loads are totals over that thickness, so a pressure gives stresses
//! independent of t and a total force gives stresses proportional to 1/t.
//!
//! Loads and supports act on edge groups ([`PlaneLoadCase`]): each group is
//! a list of boundary edges given as vertex pairs. A support holds ux, uy or
//! both of every node on its edges (a quadratic edge's midpoint included) at
//! a prescribed value, zero for a fixed support. A load is a total force
//! (Fu, Fv) spread over the group by edge length, or a pressure p normal to
//! each edge, positive pushing into the part.
//!
//! # Results
//!
//! [`plane_stresses`] at each triangle's centre and [`plane_corner_stresses`]
//! at its corners give σxx, σyy, τxy and the out-of-plane component: σzz =
//! ν(σxx + σyy) under plane strain, εzz = −ν/E·(σxx + σyy) under plane
//! stress. [`PlaneStress::von_mises`] and [`PlaneStress::principal`] include
//! the out-of-plane stress. [`plane_reactions`] gives each support's reaction.

pub mod element;
pub mod frame;
pub mod load_case;
pub mod mesh;
pub mod solve;
pub mod stress;

pub use frame::PlaneFrame;
pub use load_case::{AppliedCase, EdgeGroup, EdgeLoad, EdgeLoadKind, EdgeSupport, PlaneLoadCase};
pub use mesh::{Idealisation, PlaneMaterial, PlaneMesh, PlaneSection};
pub use solve::{
    assemble_plane_stiffness, prepare_plane_static, solve_plane_static, PlanePreconditioner,
    PlaneSolution, PreparedPlane, PLANE_NODE_DOFS,
};
pub use stress::{
    plane_corner_stresses, plane_reactions, plane_stresses, PlaneReactions, PlaneStress,
};
