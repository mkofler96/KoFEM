// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Linear-elastic finite elements for KoFEM: linear and quadratic tetrahedra
//! and hexahedra, Kirchhoff shell facets, plane stress and plane strain
//! triangles, two-node Timoshenko beams and their cross-section properties,
//! sparse assembly, Dirichlet elimination, surface-to-point couplings,
//! constraint ties with dual mortar weights, a preconditioned
//! conjugate-gradient solve, a Newton driver for nonlinear solves
//! (frictionless contact, and a compressible Neo-Hookean solid for large
//! deformation) and SIMP topology optimization.
//! Pure Rust with no I/O or clock, so the same code runs natively under
//! `cargo test` and in the browser through `kofem-wasm`.
//!
//! MFEM attribution: this module reimplements the linear-elastic formulation
//! and iterative-solver approach used by KoFEM's MFEM-based engine. MFEM and
//! its contributors are the upstream numerical implementation reference.
//! See `../NOTICE.md` for source references and `../LICENSE-MFEM` for MFEM's
//! copyright notice and BSD-3-Clause terms, retained alongside KoFEM's license.

pub mod amg;
pub mod assembly;
pub mod axisymmetric_shell;
pub mod beam;
pub mod body_load;
pub mod boundary_summary;
pub mod cg;
pub mod constraints;
pub mod contact;
pub mod convergence;
pub mod count;
pub mod coupled_static;
pub mod coupling;
pub mod dense_eigen;
pub mod element;
pub mod error;
pub mod extremum;
pub mod failure_class;
pub mod field_expression;
pub mod field_peak;
pub mod field_statistics;
pub mod finite_contact;
pub mod general_contact;
pub mod gmres;
pub mod grid;
pub mod hyperelastic;
pub mod incomplete_cholesky;
pub mod interface_split;
mod loose_body;
pub mod material;
pub mod mesh;
pub mod mesh_estimate;
pub mod mesh_outline;
pub mod mesh_statistics;
pub mod moment_load;
pub mod mortar;
pub mod mortar_linearised;
pub mod nonlinear;
pub mod patch_recovery;
pub mod piece;
pub mod planar_extrusion;
pub mod plane;
pub mod reactions;
pub mod report;
pub mod rigid_body;
pub mod round_faces;
pub mod safety_factor;
pub mod section;
pub mod shell;
pub mod sparse;
pub mod static_solve;
pub mod stress;
mod strong_components;
pub mod surface;
pub mod tet_quality;
pub mod thermal;
pub mod tie;
pub mod topology;
pub mod transition;
pub mod wall_bending;

pub use amg::{
    AmgSettings, LevelInfo, NodeBlock, Preconditioner, SmoothedAggregation, SymmetricGaussSeidel,
};
pub use assembly::assemble_stiffness;
pub use body_load::{body_load, RigidAcceleration};
pub use boundary_summary::{
    force_summary, moment_summary, pressure_summary, section_edge_length, selected_area,
    ForceSummary, MomentSummary, PressureSummary, SelectedArea,
};
pub use cg::{
    solve_pcg, solve_pcg_with, CgOutcome, CgSettings, PcgRun, PcgStatus, Restricted, StoppingRule,
};
pub use constraints::{
    apply_dirichlet, eliminate_dirichlet, holding_unused_nodes, Dirichlet, EliminatedEntries,
};
pub use count::{count_as_f64, floor_index, index_as_u32};
pub use coupled_static::{
    constrained_reduction, mixed_residual, prepare_constrained_static, prepare_coupled_static,
    prepare_mixed_static, solve_coupled_static, solve_mixed_static, AppliedPreconditioner,
    BeamPart, CoupledReduction, CoupledSolution, MixedParts, MixedPreconditioner, NormalConstraint,
    PreparedMixed, ShellPart,
};
pub use coupling::{
    patch_spans_a_surface, Coupling, CouplingConstraints, CouplingKind, ALL_DOFS, DOFS_PER_NODE,
};
pub use error::{FemError, SectionError};
pub use failure_class::{FailureClass, NumericalReason, INTERNAL_FORCE};
pub use field_expression::{FieldExpression, FieldExpressionError};
pub use field_peak::{
    field_peak, BoundaryGroup, Condition, CouplingSurface, FieldPeak, PeakInput, PickGeometry,
    Selection,
};
pub use field_statistics::{
    element_node_percentiles, grouped_element_statistics, nodal_percentiles, nodal_volume_shares,
    weighted_percentiles, ElementMesh, GroupStatistics, StatisticsMesh,
};
pub use incomplete_cholesky::IncompleteCholesky;
pub use interface_split::{split_interfaces, surface_owners, InterfaceSplit, InterfaceSplitError};
pub use material::{Isotropic, MaterialLaw};
pub use mesh::{ElementOrder, ElementShape, Pieces, SolidNodes, TetMesh};
pub use mesh_outline::{outer_faces, unique_edges, OuterFaces};
pub use mesh_statistics::{
    body_statistics, mesh_mean_edge_length, mesh_node_count, BodyMesh, BodyStatistics, EdgeMesh,
};
pub use mortar::{mortar_integrals, mortar_weights, MortarFace, MortarRow, SlaveIntegrals};
pub use patch_recovery::{
    element_nodal_field, element_nodal_von_mises, nodal_recovery, nodal_recovery_corners,
    AveragingOptions, NodalAveraging,
};
pub use planar_extrusion::extrude_planar_surface;
pub use reactions::{
    fold_onto_vertices, fold_onto_vertices_at, load_on_held_nodes, narrow_to_translations,
    nodal_residual, summarize_reactions, summarize_reactions_at, summarize_solid_reactions,
    summarize_solid_reactions_at, widen_translations, with_outward_normals, NodalReaction,
    ReactionSummary, SupportReaction,
};
pub use report::{report_stats, ReportStats, ReportStress};
pub use rigid_body::{free_rigid_motions, FreeMotion, RigidBodyModel, RigidContact, RigidLink};
pub use safety_factor::{safety_factors, SafetyFactor, SafetyInput, SafetyScope, SafetyStress};
pub use section::{section_cut, SectionCut, SectionMesh, SectionPlane};
pub use shell::{
    assemble_shell_stiffness, prepare_shell_static, shell_constraints, shell_corner_stress_tensors,
    shell_edge_drilling_moments, shell_rotations, shell_stress_tensors, shell_translations,
    shell_von_mises, solve_shell_static, ShellMesh, ShellSolution, ShellSurface,
};
pub use sparse::CsrMatrix;
pub use static_solve::{
    prepare_ic_static, prepare_static, solve_static, IcPreconditioner, PreconditionerChoice,
    PreparedIc, PreparedStatic, StaticSolution,
};
pub use stress::{corner_stress_tensors, stress_tensors, tensor_von_mises, von_mises};
pub use surface::{slab_area_shares, BoundaryFaces, SurfaceLoadKind, SurfaceLoadReport};
pub use tet_quality::{tet_quality, TetQuality};
pub use thermal::{
    corner_stress_tensors_thermal, thermal_load, thermal_strain_at_centre,
    thermal_strains_at_centres,
};
pub use tie::{
    node_ties, prepare_tied_static, solve_tied_static, tie_couplings, translations, NodeTie,
    PreparedTied, TieReport, TiedSolution, VertexTies,
};
pub use transition::{find_interface_faces, Diagonal, InterfaceFace};
pub use wall_bending::{
    linear_tet_bending_ratio, solid_strain_energy, wall_bending, TetMaterial, WallBending,
    WallFaces, LINEAR_TET_LOCKING,
};
