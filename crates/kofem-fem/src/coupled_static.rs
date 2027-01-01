// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! One linear-elastic load case on a tetrahedral mesh with couplings, and
//! optionally Kirchhoff shell facets over the same node pool — the master–slave
//! reduction `K_r = TᵀKT`, arranged so the multigrid preconditioner can take
//! it.
//!
//! The full numbering has six DOFs per node (6·node + component). A node's
//! translations are unknowns unless a coupling eliminates them; its rotations
//! exist only on shell nodes and coupling reference points (elsewhere a solid
//! node has no rotational stiffness, and they are held at zero). The solid
//! tets stiffen the translations, the shell facets all six DOFs of their
//! nodes. The reduced system keeps the independent DOFs in blocks of three —
//! a node's translations, or its rotations — so the multigrid sees the node
//! blocks it aggregates; a rotation block gets rotation near-null-space
//! modes. A block of which a coupling eliminates only some components keeps
//! those as rows held at zero, and the coupling restores their value after
//! the solve.
//!
//! On a quadratic mesh the edge nodes are nodes of the numbering too
//! (vertices first, then one node per edge, as in [`TetMesh`]). Callers name
//! vertices only, so the solve brings the edge nodes along, as the uncoupled
//! solve extends vertex supports to them:
//!
//! * an edge whose two ends a kinematic coupling grips joins that coupling,
//!   so the surface stays rigid between its corners. The edges are found by
//!   vertex adjacency, not from the picked faces, so an edge off the surface
//!   whose ends the coupling both grips (a chord through the solid) joins
//!   too; on the rigid body its ends already move with, its midpoint
//!   following that motion is consistent;
//! * a distributing coupling over a surface (a picked face, see
//!   [`CouplingKind::DistributingSurface`]) weights its nodes by their share
//!   of the surface's area, the nodal shares of a uniform pressure: on a
//!   quadratic face those sit on the edge nodes, so the coupling grips them
//!   and not the corners. A centred force is then exactly a uniform traction
//!   on the surface, on linear and quadratic faces alike;
//! * the joint of a beam to the face it is cut from
//!   ([`CouplingKind::BeamSection`]) grips the face's corners and edge nodes;
//! * any other distributing coupling (a tie's node-to-patch coupling) keeps
//!   the nodes and weights it names;
//! * an edge node whose two ends follow couplings in a translation, and that
//!   no coupling grips itself, follows their mean in it — the linear
//!   interpolation along the edge, e.g. across the face of a tie;
//! * where every corner of a boundary face is fixed or prescribed in a
//!   translation, the face's edge nodes get the mean of their two ends, as
//!   in the uncoupled solve; an edge through the interior stays free.
//!
//! Shell facets ([`ShellPart`]) and beam elements ([`BeamPart`]) have six
//! DOFs on every node, over the same node pool as the tets, linear or
//! quadratic: on a quadratic mesh their nodes are vertices of the pool, and
//! no facet or beam uses an edge node. A shell joins a solid through the
//! relaxed MPC or the shell footprint, whose solid nodes are vertices, so an
//! edge node of the solid follows them as above. A beam end joins a solid
//! face, or a shell's facets, through a beam section joint or a distributing
//! coupling whose reference node is the end node (see
//! [`prepare_mixed_static`]); a model may have shells and beams together
//! ([`MixedParts`]), as a screw joins a sheet to a solid part.

use std::collections::BTreeMap;

use crate::amg::{NodeBlock, Preconditioner, SmoothedAggregation, SymmetricGaussSeidel};
use crate::beam::section_joint::{section_joint, JointTriangle};
use crate::beam::{BeamEnd, BeamMesh};
use crate::cg::{solve_pcg_with, CgSettings};
use crate::constraints::{eliminate_dirichlet, Dirichlet, EliminatedEntries};
use crate::count::index_as_u32;
use crate::coupling::{Coupling, CouplingConstraints, CouplingKind, DOFS_PER_NODE};
use crate::error::FemError;
use crate::incomplete_cholesky::IncompleteCholesky;
use crate::mesh::{cross, dot, sub, TetMesh};
use crate::shell::{ShellMesh, SHELL_NODE_DOFS};
use crate::sparse::CsrMatrix;
use crate::static_solve::{
    check_forces, extend_to_boundary_nodes, PreconditionerChoice, PreparedStatic,
};
use crate::strong_components::{dual_basis, orthonormal_span, solve_components, Combination};
use crate::surface::BoundaryFaces;
use crate::LevelInfo;

/// "No reduced unknown" in [`CoupledReduction`]'s slot table.
const NO_SLOT: u32 = u32::MAX;

/// A node whose displacement along a unit `normal` follows other nodes with
/// an offset, and is free in the tangent plane:
///
/// ```text
/// n · u_node = Σₖ wₖ n · u_k + offset .
/// ```
///
/// The reduction gives the node Wohlmuth's rotated basis: its block holds
/// the displacement along n (held, and given by the equation) and along two
/// tangents (free unknowns). A node may carry two or three constraints whose
/// normals are independent (a contact node on two surfaces at an edge): its
/// block then holds the span of the normals, given by the equations
/// together, and one tangent or none. A support on the node may act only
/// along a coordinate axis orthogonal to every normal; it then holds that
/// tangent. An active contact node is such a constraint
/// ([`crate::contact`]), its offset the gap still open.
#[derive(Debug, Clone, PartialEq)]
pub struct NormalConstraint {
    pub node: usize,
    pub normal: [f64; 3],
    pub masters: Vec<usize>,
    pub weights: Vec<f64>,
    pub offset: f64,
}

/// A linear combination of reduced unknowns plus an offset.
#[derive(Debug, Clone)]
struct Affine {
    terms: BTreeMap<usize, f64>,
    offset: f64,
}

impl Combination for Affine {
    fn zero() -> Self {
        Self {
            terms: BTreeMap::new(),
            offset: 0.0,
        }
    }

    fn add_scaled(&mut self, factor: f64, other: &Self) {
        for (&slot, &value) in &other.terms {
            *self.terms.entry(slot).or_default() += factor * value;
        }
        self.offset += factor * other.offset;
    }
}

/// `vector` scaled to unit length.
fn unit(vector: [f64; 3]) -> [f64; 3] {
    let length = dot(vector, vector).sqrt();
    vector.map(|component| component / length)
}

/// One translation DOF of a node under a [`NormalConstraint`] in reduced
/// unknowns: Σ coefficient · u\[slot\] + offset.
#[derive(Debug, Clone)]
struct OffsetRow {
    terms: Vec<(usize, f64)>,
    offset: f64,
}

/// How the full 6-per-node DOFs map onto the reduced system: the reduced
/// unknown of each independent DOF, the coupling equations that give
/// every dependent DOF, and the rows of the nodes under a
/// [`NormalConstraint`] (`u = T·u_r + c`, c the offsets).
#[derive(Debug, Clone)]
pub struct CoupledReduction {
    constraints: CouplingConstraints,
    /// Reduced unknown of each full DOF's block position, or `NO_SLOT` for a
    /// rotation of a node that has none. A dependent DOF inside a kept block
    /// has a slot too, held at zero in the solve. The block of a node under a
    /// normal constraint holds the components along its frame instead.
    slot_of: Vec<u32>,
    /// The full DOF of each reduced unknown.
    dof_of_slot: Vec<usize>,
    /// The translation DOFs of the nodes under a normal constraint.
    offset_rows: BTreeMap<usize, OffsetRow>,
    /// The frame of each node under a normal constraint: its block's
    /// components.
    frames: BTreeMap<usize, Frame>,
}

/// Wohlmuth's rotated basis at a node under normal constraints: an
/// orthonormal basis whose first `held` axes span the constraints' normals
/// and whose others are tangents, and for each tangent the coordinate axis
/// it is, with its sign, where a support holds that axis.
#[derive(Debug, Clone)]
struct Frame {
    axes: [[f64; 3]; 3],
    /// How many normal constraints the node carries (1 to 3): the first
    /// `held` axes are held, and given by the constraints.
    held: usize,
    /// The constraints on the node, as indices into the constraints given,
    /// in their order.
    constraints: Vec<usize>,
    /// The dual basis of the constraints' unit normals nₐ: the bₐ in their
    /// span with n꜀ · bₐ = 1 for c = a and 0 otherwise, so
    /// u = Σₐ bₐ (nₐ · u) + tangents.
    duals: Vec<[f64; 3]>,
    /// Per axis: the coordinate axis a support holds along it, and its sign;
    /// `None` on the held axes.
    supported: [Option<(usize, f64)>; 3],
}

/// What a support on a translation of a node under a normal constraint
/// holds.
enum FramedSupport {
    /// The node has no normal constraint.
    Unframed,
    /// The tangent in this reduced unknown, which is ±the support's axis.
    Tangent { slot: usize, sign: f64 },
    /// Nothing: the support's axis has a normal component.
    AcrossNormal,
}

impl CoupledReduction {
    /// Calls `visit(slot, coefficient)` for each term of a full DOF in reduced
    /// unknowns: itself, its coupling equation, or its normal constraint's
    /// row; nothing for a rotation of a node that has none. A coupling
    /// equation that follows a node under a normal constraint follows that
    /// node's row, since its reduced unknowns are along its frame.
    fn for_each_term(&self, dof: usize, mut visit: impl FnMut(usize, f64)) {
        if let Some(row) = self.offset_rows.get(&dof) {
            for &(slot, coefficient) in &row.terms {
                visit(slot, coefficient);
            }
        } else if let Some(row) = self.constraints.row(dof) {
            for &(independent, coefficient) in row {
                match self.offset_rows.get(&independent) {
                    Some(framed) => {
                        for &(slot, along) in &framed.terms {
                            visit(slot, coefficient * along);
                        }
                    }
                    None => visit(self.slot_of[independent] as usize, coefficient),
                }
            }
        } else if self.slot_of[dof] != NO_SLOT {
            visit(self.slot_of[dof] as usize, 1.0);
        }
    }

    /// Unknowns of the reduced system.
    #[must_use]
    pub fn reduced_count(&self) -> usize {
        self.dof_of_slot.len()
    }

    /// The offset c of a full DOF in `u = T·u_r + c`: zero but on a node
    /// under a normal constraint, or coupled to one.
    fn offset(&self, dof: usize) -> f64 {
        let own = |dof: usize| self.offset_rows.get(&dof).map_or(0.0, |row| row.offset);
        match self.constraints.row(dof) {
            Some(row) => row
                .iter()
                .map(|&(independent, coefficient)| coefficient * own(independent))
                .sum(),
            None => own(dof),
        }
    }

    /// All 6·node DOFs from a reduced solution: independent DOFs directly,
    /// dependent ones through their coupling or normal constraint, absent
    /// rotations zero.
    #[must_use]
    pub fn expand(&self, reduced: &[f64]) -> Vec<f64> {
        let mut full = vec![0.0; self.slot_of.len()];
        for (dof, value) in full.iter_mut().enumerate() {
            let mut sum = self.offset(dof);
            self.for_each_term(dof, |slot, coefficient| sum += coefficient * reduced[slot]);
            *value = sum;
        }
        full
    }

    /// The reduced unknowns of the displacements `full` (6 per node): each
    /// independent DOF's own value, and on a node under normal constraints
    /// its components along its frame. [`CoupledReduction::expand`] of them
    /// is the motion with the same independent DOFs that satisfies every
    /// coupling and normal constraint.
    ///
    /// # Errors
    /// Displacements of the wrong length.
    pub fn restrict(&self, full: &[f64]) -> Result<Vec<f64>, FemError> {
        if full.len() != self.slot_of.len() {
            return Err(FemError::DisplacementLength {
                len: full.len(),
                count: self.slot_of.len(),
            });
        }
        let mut reduced: Vec<f64> = self.dof_of_slot.iter().map(|&dof| full[dof]).collect();
        for (&node, frame) in &self.frames {
            let first = DOFS_PER_NODE * node;
            for (component, axis) in frame.axes.iter().enumerate() {
                reduced[self.slot_of[first + component] as usize] =
                    (0..3).map(|along| axis[along] * full[first + along]).sum();
            }
        }
        Ok(reduced)
    }

    /// The generalised residual Tᵀr of a full residual `residual` (6 per
    /// node), one entry per reduced unknown.
    ///
    /// # Errors
    /// A residual of the wrong length.
    pub fn reduce(&self, residual: &[f64]) -> Result<Vec<f64>, FemError> {
        if residual.len() != self.slot_of.len() {
            return Err(FemError::ForceLength {
                len: residual.len(),
                count: self.slot_of.len(),
            });
        }
        let mut reduced = vec![0.0; self.reduced_count()];
        for (dof, &value) in residual.iter().enumerate() {
            if value != 0.0 {
                self.for_each_term(dof, |slot, coefficient| {
                    reduced[slot] += coefficient * value;
                });
            }
        }
        Ok(reduced)
    }

    /// Reduced unknowns back on the full DOFs they stand for (6 per node):
    /// an independent DOF's own value; on a node under normal constraints,
    /// its tangential components turned back into x, y, z (those along the
    /// normals are held); zero on a dependent DOF.
    #[must_use]
    pub fn place(&self, reduced: &[f64]) -> Vec<f64> {
        let mut out = vec![0.0; self.slot_of.len()];
        for (slot, &dof) in self.dof_of_slot.iter().enumerate() {
            if !self.constraints.is_dependent(dof) && !self.offset_rows.contains_key(&dof) {
                out[dof] = reduced[slot];
            }
        }
        for (&node, frame) in &self.frames {
            let first = DOFS_PER_NODE * node;
            for tangent in frame.held..3 {
                let value = reduced[self.slot_of[first + tangent] as usize];
                for axis in 0..3 {
                    out[first + axis] += frame.axes[tangent][axis] * value;
                }
            }
        }
        out
    }

    /// Generalised reaction at every independent DOF, Tᵀ(K·u − f), from the
    /// full DOFs `dofs` and full loads `forces` (both 6 per node): the force
    /// (or moment) a support must apply there. Zero at free DOFs, up to the
    /// solver tolerance; zero at dependent DOFs, whose reaction is carried
    /// by the independent DOFs they follow. `stiffness` is the solid one (3
    /// per node), so this holds for a model without shell facets only; see
    /// [`CoupledReduction::mixed_reactions`] for one with them.
    ///
    /// # Errors
    /// Vectors of the wrong length.
    pub fn reactions(
        &self,
        stiffness: &CsrMatrix,
        dofs: &[f64],
        forces: &[f64],
    ) -> Result<Vec<f64>, FemError> {
        self.mixed_reactions(stiffness, &[], dofs, forces)
    }

    /// As [`CoupledReduction::reactions`], for a mixed model: `solid` is the
    /// solid stiffness (3 per node) and `rotating` the stiffness of its shell
    /// facets and of its beam elements, each 6 per node over the same nodes
    /// (none for a model with neither).
    ///
    /// # Errors
    /// Vectors or matrices of the wrong size.
    pub fn mixed_reactions(
        &self,
        solid: &CsrMatrix,
        rotating: &[&CsrMatrix],
        dofs: &[f64],
        forces: &[f64],
    ) -> Result<Vec<f64>, FemError> {
        let count = self.slot_of.len();
        if dofs.len() != count {
            return Err(FemError::DisplacementLength {
                len: dofs.len(),
                count,
            });
        }
        let residual = mixed_residual(solid, rotating, dofs, forces)?;
        let reduced = self.reduce(&residual)?;
        Ok(self.place(&reduced))
    }
}

/// The residual K·u − f of a mixed model at every DOF before the coupling
/// reduction (6 per node): `solid` is the solid stiffness (3 per node) and
/// `rotating` the stiffness of its shell facets and beam elements (6 per
/// node). At a node a coupling makes dependent it is the force that coupling
/// exerts on the node, which [`CoupledReduction::mixed_reactions`] carries
/// onto the nodes the coupling follows; summed over a coupling's nodes it is
/// the force the coupling passes on.
///
/// # Errors
/// Vectors or matrices of the wrong size.
pub fn mixed_residual(
    solid: &CsrMatrix,
    rotating: &[&CsrMatrix],
    dofs: &[f64],
    forces: &[f64],
) -> Result<Vec<f64>, FemError> {
    let count = dofs.len();
    if forces.len() != count {
        return Err(FemError::ForceLength {
            len: forces.len(),
            count,
        });
    }
    let nodes = count / DOFS_PER_NODE;
    if !count.is_multiple_of(DOFS_PER_NODE) || solid.rows() != 3 * nodes {
        return Err(FemError::CouplingInput {
            reason: format!("the stiffness has {} rows for {nodes} nodes", solid.rows()),
        });
    }
    let translations: Vec<f64> = (0..3 * nodes)
        .map(|index| dofs[DOFS_PER_NODE * (index / 3) + index % 3])
        .collect();
    let mut solid_internal = vec![0.0; 3 * nodes];
    solid.mul_vec(&translations, &mut solid_internal);
    let mut internal = vec![0.0; count];
    for (index, value) in solid_internal.iter().enumerate() {
        internal[DOFS_PER_NODE * (index / 3) + index % 3] = *value;
    }
    for rotating in rotating {
        if rotating.rows() != count {
            return Err(FemError::CouplingInput {
                reason: format!(
                    "the shell or beam stiffness has {} rows for {nodes} nodes",
                    rotating.rows()
                ),
            });
        }
        let mut rotating_internal = vec![0.0; count];
        rotating.mul_vec(dofs, &mut rotating_internal);
        for (total, value) in internal.iter_mut().zip(&rotating_internal) {
            *total += value;
        }
    }
    let residual: Vec<f64> = internal
        .iter()
        .zip(forces)
        .map(|(own, force)| own - force)
        .collect();
    Ok(residual)
}

#[derive(Debug, Clone)]
pub struct CoupledSolution {
    /// Six DOFs per node, translations then rotations; rotations are zero on
    /// nodes that have none.
    pub dofs: Vec<f64>,
    pub iterations: usize,
    pub relative_residual: f64,
    /// Multigrid levels (unknowns, non-zeros), finest first; empty for
    /// Gauss–Seidel.
    pub levels: Vec<LevelInfo>,
}

/// Solve one coupled load case in one go (see [`prepare_coupled_static`]).
///
/// # Errors
/// As [`prepare_coupled_static`], plus a CG breakdown or non-convergence.
#[allow(
    clippy::too_many_arguments,
    reason = "the load case's parts, as the uncoupled solve_static takes them, plus the couplings"
)]
pub fn solve_coupled_static(
    mesh: &TetMesh,
    stiffness: &CsrMatrix,
    couplings: &[Coupling],
    fixed_dofs: &[u32],
    fixed_values: &[f64],
    forces: &[f64],
    settings: CgSettings,
    preconditioner: PreconditionerChoice,
) -> Result<CoupledSolution, FemError> {
    let PreparedMixed {
        mut prepared,
        reduction,
        ..
    } = prepare_coupled_static(
        mesh,
        stiffness,
        couplings,
        fixed_dofs,
        fixed_values,
        forces,
        preconditioner,
    )?;
    let (reduced, outcome) = solve_pcg_with(prepared.system.as_mut(), &prepared.rhs, settings)?;
    Ok(CoupledSolution {
        dofs: reduction.expand(&reduced),
        iterations: outcome.iterations,
        relative_residual: outcome.relative_residual,
        levels: prepared.levels,
    })
}

/// Check one coupled load case and set up its reduced system for CG.
///
/// `stiffness` is what `assemble_stiffness` built for `mesh`, of linear or
/// quadratic elements. `fixed_dofs`/`fixed_values` and `forces` use the
/// 6-per-node numbering over every node, edge nodes included (see the
/// module notes for how vertex couplings and supports reach those):
/// a fixed or prescribed rotation, or a moment, is valid on a coupling
/// reference point only — except a zero rotation on another node, which
/// holds a DOF that is held anyway. Every other node that nothing stiffens
/// (a vertex no element or coupling uses) is held at zero, after checking
/// that nothing loads it.
///
/// # Errors
/// Malformed couplings (see [`CouplingConstraints::build`])
/// or a cycle of them, malformed forces or constraints, a constraint on a DOF
/// a coupling eliminates, a rotation load or prescribed rotation on a node
/// without rotations, a load on a DOF nothing stiffens, or a multigrid setup
/// that finds the model under-constrained.
pub fn prepare_coupled_static(
    mesh: &TetMesh,
    stiffness: &CsrMatrix,
    couplings: &[Coupling],
    fixed_dofs: &[u32],
    fixed_values: &[f64],
    forces: &[f64],
    preconditioner: PreconditionerChoice,
) -> Result<PreparedMixed, FemError> {
    refuse_shell_couplings(couplings)?;
    prepare_reduced(
        mesh,
        stiffness,
        MixedParts::default(),
        couplings,
        &[],
        fixed_dofs,
        fixed_values,
        forces,
        MixedPreconditioner::Choice(preconditioner),
    )
}

/// The relaxed MPC and the shell footprint tie a shell to a solid: a model
/// without shell elements cannot have them.
fn refuse_shell_couplings(couplings: &[Coupling]) -> Result<(), FemError> {
    if let Some(index) = couplings.iter().position(|coupling| {
        matches!(
            coupling.kind,
            CouplingKind::RelaxedMpc { .. } | CouplingKind::ShellFootprint
        )
    }) {
        return Err(FemError::Coupling {
            coupling: index,
            reason: "it ties a shell to a solid, but the model has no shell elements".into(),
        });
    }
    Ok(())
}

/// The shell facets of a mixed model and their assembled stiffness
/// (`assemble_shell_stiffness`), over the same node pool as the solid mesh.
#[derive(Clone, Copy)]
pub struct ShellPart<'a> {
    pub mesh: &'a ShellMesh,
    pub stiffness: &'a CsrMatrix,
}

/// The beam elements of a mixed model and their assembled stiffness
/// ([`crate::beam::assemble_beam_stiffness`]), over the solid mesh's node
/// pool: the beam mesh's vertices are the solid mesh's nodes (on a quadratic
/// mesh its edge nodes too), and no beam node is a node of a solid element.
#[derive(Clone, Copy)]
pub struct BeamPart<'a> {
    pub mesh: &'a BeamMesh,
    pub stiffness: &'a CsrMatrix,
}

/// The six-DOF elements of a mixed model: shell facets, beams, both or
/// neither. A beam joins a shell through a coupling, never at a shared node.
#[derive(Clone, Copy, Default)]
pub struct MixedParts<'a> {
    pub shell: Option<ShellPart<'a>>,
    pub beam: Option<BeamPart<'a>>,
}

/// The preconditioner a mixed solve asks for.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum MixedPreconditioner {
    /// One of the solid solve's preconditioners.
    Choice(PreconditionerChoice),
    /// IC(0) of `K_r` + shift·diag, the coupled solves' default, falling back
    /// to symmetric Gauss–Seidel when no shift lets it factor.
    IncompleteCholesky,
}

/// The preconditioner a mixed solve ended up with.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum AppliedPreconditioner {
    SymmetricGaussSeidel,
    SmoothedAggregation,
    /// IC(0) of `K_r` + shift·diag(`K_r`).
    IncompleteCholesky {
        shift: f64,
    },
    /// IC(0) was asked for, but every shift broke down.
    GaussSeidelAfterIncompleteCholesky,
}

/// A coupled or mixed load case ready for CG (see [`prepare_coupled_static`]
/// and [`prepare_mixed_static`]).
pub struct PreparedMixed {
    /// The reduced system, its preconditioner and right-hand side.
    /// `unused_vertices` counts the nodes held at zero because nothing
    /// stiffens them.
    pub prepared: PreparedStatic,
    pub reduction: CoupledReduction,
    pub preconditioner: AppliedPreconditioner,
    eliminated: EliminatedEntries,
    /// The reduced unknowns held at zero because nothing stiffens them: they
    /// take no load.
    unstiffened: Vec<usize>,
}

impl PreparedMixed {
    /// The right-hand side of another load case, `forces` (6 per node), on
    /// the prepared system, which one assembly and one preconditioner then
    /// serve for all of them. It is the one a set-up of its own makes of
    /// `forces`.
    ///
    /// # Errors
    /// Forces that do not fit, a load the system has no unknown or no
    /// stiffness for, or a system with gap offsets, whose forces on the free
    /// unknowns need the unreduced stiffness.
    pub fn further_load(&self, forces: &[f64]) -> Result<Vec<f64>, FemError> {
        if !self.reduction.offset_rows.is_empty() {
            return Err(FemError::CouplingInput {
                reason: "a further load case needs a system without gap offsets".into(),
            });
        }
        check_forces(forces, self.reduction.slot_of.len())?;
        let load = reduced_load(&self.reduction, forces)?;
        if let Some(&slot) = self.unstiffened.iter().find(|&&slot| load[slot] != 0.0) {
            return Err(load_without_stiffness(&self.reduction, slot));
        }
        Ok(self
            .eliminated
            .right_hand_side(self.prepared.system.matrix(), &load))
    }
}

fn load_without_stiffness(reduction: &CoupledReduction, slot: usize) -> FemError {
    let dof = reduction.dof_of_slot[slot];
    FemError::LoadWithoutStiffness {
        node: dof / DOFS_PER_NODE,
        component: dof % DOFS_PER_NODE,
    }
}

/// Solve one mixed load case in one go (see [`prepare_mixed_static`]).
///
/// # Errors
/// As [`prepare_mixed_static`], plus a CG breakdown or non-convergence.
#[allow(
    clippy::too_many_arguments,
    reason = "the coupled load case's parts plus the six-DOF elements"
)]
pub fn solve_mixed_static(
    mesh: &TetMesh,
    stiffness: &CsrMatrix,
    parts: MixedParts<'_>,
    couplings: &[Coupling],
    fixed_dofs: &[u32],
    fixed_values: &[f64],
    forces: &[f64],
    settings: CgSettings,
    preconditioner: MixedPreconditioner,
) -> Result<CoupledSolution, FemError> {
    let PreparedMixed {
        mut prepared,
        reduction,
        ..
    } = prepare_mixed_static(
        mesh,
        stiffness,
        parts,
        couplings,
        fixed_dofs,
        fixed_values,
        forces,
        preconditioner,
    )?;
    let (reduced, outcome) = solve_pcg_with(prepared.system.as_mut(), &prepared.rhs, settings)?;
    Ok(CoupledSolution {
        dofs: reduction.expand(&reduced),
        iterations: outcome.iterations,
        relative_residual: outcome.relative_residual,
        levels: prepared.levels,
    })
}

/// Check one mixed load case and set up its reduced system for CG: the solid
/// tets of `mesh` (stiffness from `assemble_stiffness`) and the six-DOF
/// elements of `parts` over the same node pool — shell facets, beams, both
/// or neither — joined by `couplings`.
/// Rotations are unknowns on shell and beam nodes and on the reference
/// points of every coupling but a shell footprint (whose reference is a
/// solid node).
///
/// A beam joins the solid face it is cut from through
/// [`CouplingKind::BeamSection`] with its end node as the reference node: the
/// beam's stiffness at that node is carried by the face's nodes, and the face
/// stays flexible. The end node must sit at the centroid of the face (see
/// [`JOINT_TOLERANCE`]), else the joint would bridge a gap or an eccentricity
/// no model states. A beam end joins shell facets through a
/// [`CouplingKind::DistributingSurface`], the weights on shell nodes their
/// shares of the facets' area; no node may belong to a beam and a shell facet
/// both. A support or load on a beam's free end acts on its end node.
///
/// A coupling may also have a node inside a beam as its reference node, the
/// point the model states it acts through — a bolt's axis tied to the bore
/// it bears on (KOF-658). An RBE3 there makes the node's six DOFs follow
/// the coupled nodes, the beams on both sides of it carried by them; an
/// RBE2 keeps the node independent and moves the coupled nodes rigidly
/// with it.
///
/// `fixed_dofs`/`fixed_values` and `forces` use the 6-per-node numbering: a
/// fixed or prescribed rotation, or a moment, is valid on a node with
/// rotations only — except a zero rotation on another node, which holds a
/// DOF that is held anyway. Every node that nothing stiffens (no element or
/// coupling uses it) is held at zero, after checking that nothing loads it.
///
/// `mesh` may be linear or quadratic; the shell mesh is built over its nodes
/// (see the module notes for its edge nodes).
///
/// # Errors
/// A shell or beam mesh over another node pool, a beam node that a solid
/// element uses too, a node of a beam and a shell facet both, a shell
/// coupling (relaxed MPC or footprint) without shell facets, a beam joint at
/// a beam end off the centroid of its face, malformed
/// couplings (see [`CouplingConstraints::build`]) or a cycle of them,
/// malformed forces or constraints, a constraint on a DOF a coupling
/// eliminates, a rotation load or prescribed rotation on a node without
/// rotations, a load on a DOF nothing stiffens, or a multigrid setup that
/// finds the model under-constrained.
#[allow(
    clippy::too_many_arguments,
    reason = "the coupled load case's parts plus the six-DOF elements"
)]
pub fn prepare_mixed_static(
    mesh: &TetMesh,
    stiffness: &CsrMatrix,
    parts: MixedParts<'_>,
    couplings: &[Coupling],
    fixed_dofs: &[u32],
    fixed_values: &[f64],
    forces: &[f64],
    preconditioner: MixedPreconditioner,
) -> Result<PreparedMixed, FemError> {
    if parts.shell.is_none() {
        refuse_shell_couplings(couplings)?;
    }
    prepare_reduced(
        mesh,
        stiffness,
        parts,
        couplings,
        &[],
        fixed_dofs,
        fixed_values,
        forces,
        preconditioner,
    )
}

/// How far a beam end node may lie from the centroid of the solid face it
/// joins, as a fraction of the face's size (the largest distance of a
/// coupled node from that centroid). A mesh of a curved section boundary
/// moves the face's centroid off the CAD centroid the beam sits on by a
/// small fraction of this; a larger offset is a beam that does not end on
/// the face.
pub const JOINT_TOLERANCE: f64 = 1e-2;

/// The beam mesh must be built over the solid mesh's nodes (vertices, then
/// on a quadratic mesh its other nodes): the same points, in the same order,
/// and no node of a solid element may be a beam node.
fn check_beam_part(mesh: &TetMesh, part: BeamPart<'_>) -> Result<(), FemError> {
    let nodes = mesh.node_count();
    let fail = |reason: String| Err(FemError::CouplingInput { reason });
    if part.mesh.vertex_count() != nodes {
        return fail(format!(
            "the beam mesh has {} vertices, but the solid mesh {nodes} nodes — both must share \
             one node pool",
            part.mesh.vertex_count()
        ));
    }
    #[allow(
        clippy::float_cmp,
        reason = "one node pool means bit-identical coordinates, not nearby ones"
    )]
    let moved =
        (0..nodes).find(|&node| part.mesh.vertices()[node] != mesh.node_coordinates()[node]);
    if let Some(node) = moved {
        return fail(format!(
            "node {node} lies at {:?} in the beam mesh but at {:?} in the solid mesh — both \
             must share one node pool",
            part.mesh.vertices()[node],
            mesh.node_coordinates()[node]
        ));
    }
    if part.stiffness.rows() != SHELL_NODE_DOFS * nodes {
        return fail(format!(
            "the beam stiffness has {} rows for {nodes} nodes",
            part.stiffness.rows()
        ));
    }
    if let Some(node) =
        (0..nodes).find(|&node| mesh.is_used(node) && part.mesh.used_vertices()[node])
    {
        return fail(format!(
            "node {node} belongs to a beam element and a solid element — a beam joins a solid \
             through a coupling of its end node to the solid's face, not at a shared node"
        ));
    }
    Ok(())
}

/// Check every joint of a beam end to a solid: each distributing coupling
/// (with its surface weights derived, see [`surface_couplings`]) whose
/// reference node is a beam end must have that end at the weighted centroid
/// of the coupled nodes within [`JOINT_TOLERANCE`]. A distributing coupling
/// at a node inside a beam is no such joint and is not checked here.
fn check_beam_joints(beam: &BeamMesh, couplings: &[Coupling]) -> Result<(), FemError> {
    let used = beam.used_vertices();
    let points = beam.vertices();
    for (index, coupling) in couplings.iter().enumerate() {
        let node = coupling.reference;
        if coupling.kind != CouplingKind::Distributing || !used.get(node).copied().unwrap_or(false)
        {
            continue;
        }
        let fail = |reason: String| {
            Err(FemError::Coupling {
                coupling: index,
                reason,
            })
        };
        let Some(end) = beam.beam_ends().iter().find(|end| end.vertex == node) else {
            continue;
        };
        // CouplingConstraints::build checks these too, but only after this
        // check reads the coupling.
        if let Some(&coupled) = coupling
            .nodes
            .iter()
            .find(|&&coupled| coupled >= points.len())
        {
            return fail(format!(
                "coupled node {coupled} is out of range (the model has {} nodes)",
                points.len()
            ));
        }
        if !coupling.weights.is_empty() && coupling.weights.len() != coupling.nodes.len() {
            return fail(format!(
                "{} weights for {} coupled nodes",
                coupling.weights.len(),
                coupling.nodes.len()
            ));
        }
        let equal = coupling.weights.is_empty();
        let weight = |position: usize| {
            if equal {
                1.0
            } else {
                coupling.weights[position]
            }
        };
        let total: f64 = (0..coupling.nodes.len()).map(weight).sum();
        let mut centroid = [0.0; 3];
        for (position, &coupled) in coupling.nodes.iter().enumerate() {
            for (sum, value) in centroid.iter_mut().zip(points[coupled]) {
                *sum += weight(position) * value / total;
            }
        }
        let size = coupling
            .nodes
            .iter()
            .map(|&coupled| {
                let offset = sub(points[coupled], centroid);
                dot(offset, offset).sqrt()
            })
            .fold(0.0, f64::max);
        check_joint_place(end, points[node], centroid, size).or_else(fail)?;
    }
    Ok(())
}

/// Whether a beam's end at `at` lies at the `centroid` of the face it joins,
/// `size` across, within [`JOINT_TOLERANCE`]; why not otherwise.
fn check_joint_place(
    end: &BeamEnd,
    at: [f64; 3],
    centroid: [f64; 3],
    size: f64,
) -> Result<(), String> {
    let node = end.vertex;
    let tolerance = JOINT_TOLERANCE * size;
    let offset = sub(centroid, at);
    let along = dot(offset, end.outward);
    let across = sub(offset, end.outward.map(|component| along * component));
    let across = dot(across, across).sqrt();
    if across > tolerance {
        return Err(format!(
            "the centroid of the face it joins beam end node {node} to lies {across:.4} mm \
             off the beam axis (tolerance {tolerance:.4} mm) — a beam must end at the \
             centroid of the face it joins"
        ));
    }
    if along.abs() > tolerance {
        return Err(format!(
            "beam end node {node} lies {:.4} mm from the face it joins, along the beam axis \
             (tolerance {tolerance:.4} mm) — a beam joins a solid on the face, not across \
             a gap",
            along.abs()
        ));
    }
    Ok(())
}

/// Check one solid load case with normal constraints ([`NormalConstraint`],
/// with offsets) and set up its reduced system for CG: the reduction of
/// [`prepare_coupled_static`], in which each constrained node also follows
/// its masters along its normal. The right-hand side is `Tᵀ(f − K·c)`, c the
/// offsets, so [`CoupledReduction::expand`] of the solution satisfies every
/// constraint exactly.
///
/// # Errors
/// As [`prepare_coupled_static`], plus a normal constraint on a node a
/// coupling makes dependent, with a zero normal, or on a node whose normals
/// are not independent, constraints that follow each other round a cycle
/// that leaves them undetermined, and a support along a constrained node's
/// normal ([`FemError::ConstraintOnCoupledDof`]).
#[allow(
    clippy::too_many_arguments,
    reason = "the coupled load case's parts plus the normal constraints"
)]
pub fn prepare_constrained_static(
    mesh: &TetMesh,
    stiffness: &CsrMatrix,
    couplings: &[Coupling],
    normal_constraints: &[NormalConstraint],
    fixed_dofs: &[u32],
    fixed_values: &[f64],
    forces: &[f64],
    preconditioner: PreconditionerChoice,
) -> Result<PreparedMixed, FemError> {
    refuse_shell_couplings(couplings)?;
    prepare_reduced(
        mesh,
        stiffness,
        MixedParts::default(),
        couplings,
        normal_constraints,
        fixed_dofs,
        fixed_values,
        forces,
        MixedPreconditioner::Choice(preconditioner),
    )
}

/// [`prepare_mixed_static`] with normal constraints.
#[allow(
    clippy::too_many_arguments,
    reason = "the mixed load case's parts plus the normal constraints"
)]
fn prepare_reduced(
    mesh: &TetMesh,
    stiffness: &CsrMatrix,
    rotating: MixedParts<'_>,
    couplings: &[Coupling],
    normal_constraints: &[NormalConstraint],
    fixed_dofs: &[u32],
    fixed_values: &[f64],
    forces: &[f64],
    preconditioner: MixedPreconditioner,
) -> Result<PreparedMixed, FemError> {
    check_load_case(mesh, stiffness, fixed_dofs, fixed_values, forces)?;
    let RotatingNodes {
        shell: shell_used,
        beam: beam_used,
        any: rotating_used,
    } = rotating_nodes(mesh, rotating)?;
    let resolved = surface_couplings(mesh, rotating, couplings)?;
    if let Some(part) = rotating.beam {
        check_beam_joints(part.mesh, &resolved)?;
    }
    let couplings = &resolved;
    let ReductionSetup {
        reduction,
        blocks,
        solid_used,
        fixed_dofs,
        fixed_values,
    } = ReductionSetup::new(
        mesh,
        &rotating_used,
        couplings,
        normal_constraints,
        fixed_dofs,
        fixed_values,
    )?;
    let mut parts = vec![StiffnessPart {
        matrix: stiffness,
        node_dofs: 3,
        used: &solid_used,
    }];
    if let (Some(part), Some(used)) = (rotating.shell, &shell_used) {
        parts.push(StiffnessPart {
            matrix: part.stiffness,
            node_dofs: SHELL_NODE_DOFS,
            used,
        });
    }
    if let (Some(part), Some(used)) = (rotating.beam, &beam_used) {
        parts.push(StiffnessPart {
            matrix: part.stiffness,
            node_dofs: SHELL_NODE_DOFS,
            used,
        });
    }
    let mut matrix = reduced_stiffness(&reduction, &parts, blocks.points.len())?;
    let mut rhs = if reduction.offset_rows.is_empty() {
        reduced_load(&reduction, forces)?
    } else {
        reduced_load(&reduction, &offset_load(&reduction, &parts, forces))?
    };
    let mut prescribed = reduced_constraints(&reduction, &fixed_dofs, &fixed_values)?;
    let supported: Vec<bool> = prescribed.iter().map(Option::is_some).collect();
    let held_nodes = hold_unstiffened(&reduction, &blocks, &matrix, &rhs, &mut prescribed)?;
    let unstiffened = (0..prescribed.len())
        .filter(|&slot| prescribed[slot].is_some() && !supported[slot])
        .collect();
    let (dofs, values): (Vec<u32>, Vec<f64>) = prescribed
        .iter()
        .enumerate()
        .filter_map(|(slot, value)| value.map(|value| (index_as_u32(slot), value)))
        .unzip();
    let dirichlet = Dirichlet::new(reduction.reduced_count(), &dofs, &values)?;
    let eliminated = eliminate_dirichlet(&mut matrix, &mut rhs, &dirichlet);

    let constrained: Vec<bool> = prescribed.iter().map(Option::is_some).collect();
    let (system, levels, applied) =
        mixed_preconditioner(matrix, &blocks, &constrained, preconditioner)?;
    Ok(PreparedMixed {
        prepared: PreparedStatic {
            system,
            rhs,
            levels,
            unused_vertices: held_nodes,
            eliminated: None,
        },
        reduction,
        preconditioner: applied,
        eliminated,
        unstiffened,
    })
}

/// The nodes the shell facets and the beams of a mixed model use, each
/// flag per node of the pool, and those either uses (empty without either).
struct RotatingNodes {
    shell: Option<Vec<bool>>,
    beam: Option<Vec<bool>>,
    any: Vec<bool>,
}

/// Check the shell and beam parts against the mesh and each other, and
/// flag the nodes they use.
fn rotating_nodes(mesh: &TetMesh, rotating: MixedParts<'_>) -> Result<RotatingNodes, FemError> {
    let shell = rotating
        .shell
        .map(|part| {
            check_shell_part(mesh, part)?;
            Ok::<_, FemError>(
                (0..part.mesh.vertex_count())
                    .map(|node| part.mesh.is_used(node))
                    .collect::<Vec<bool>>(),
            )
        })
        .transpose()?;
    let beam = rotating
        .beam
        .map(|part| {
            check_beam_part(mesh, part)?;
            Ok::<_, FemError>(part.mesh.used_vertices().to_vec())
        })
        .transpose()?;
    let any = match (&shell, &beam) {
        (Some(on_shell), Some(on_beam)) => {
            if let Some(node) = (0..mesh.node_count()).find(|&node| on_shell[node] && on_beam[node])
            {
                return Err(FemError::CouplingInput {
                    reason: format!(
                        "node {node} belongs to a beam element and a shell facet — a beam joins \
                         a shell through a coupling of its end node to the shell's facets, not \
                         at a shared node"
                    ),
                });
            }
            on_shell
                .iter()
                .zip(on_beam)
                .map(|(&shell_node, &beam_node)| shell_node || beam_node)
                .collect()
        }
        (Some(used), None) | (None, Some(used)) => used.clone(),
        (None, None) => Vec::new(),
    };
    Ok(RotatingNodes { shell, beam, any })
}

/// The reduction of a mixed load case and what building it needed: which
/// nodes the solid part uses, and the supports extended to the
/// boundary nodes.
struct ReductionSetup {
    reduction: CoupledReduction,
    blocks: Blocks,
    solid_used: Vec<bool>,
    fixed_dofs: Vec<u32>,
    fixed_values: Vec<f64>,
}

impl ReductionSetup {
    /// `couplings` with their surface couplings resolved
    /// ([`surface_couplings`]); `rotating_used` flags the nodes a shell facet
    /// or beam element uses (empty without either).
    fn new(
        mesh: &TetMesh,
        rotating_used: &[bool],
        couplings: &[Coupling],
        normal_constraints: &[NormalConstraint],
        fixed_dofs: &[u32],
        fixed_values: &[f64],
    ) -> Result<Self, FemError> {
        let solid_used: Vec<bool> = (0..mesh.node_count())
            .map(|node| mesh.is_used(node))
            .collect();
        let mut has_rotation = rotating_used.to_vec();
        has_rotation.resize(mesh.node_count(), false);
        for coupling in couplings {
            // A footprint's and a tie's reference is a solid node.
            if matches!(
                coupling.kind,
                CouplingKind::ShellFootprint | CouplingKind::Tie { .. }
            ) {
                continue;
            }
            // So is a gap tie's distributing reference: a node of the other
            // face, which only its translation joins. A free point, which no
            // element uses, carries rotations a moment can load.
            if coupling.kind == CouplingKind::Distributing
                && solid_used.get(coupling.reference).copied().unwrap_or(false)
                && !rotating_used
                    .get(coupling.reference)
                    .copied()
                    .unwrap_or(false)
            {
                continue;
            }
            if let Some(flag) = has_rotation.get_mut(coupling.reference) {
                *flag = true;
            }
        }
        let (fixed_dofs, fixed_values) =
            supports_with_boundary_nodes(mesh, fixed_dofs, fixed_values);
        let mut supported = vec![false; DOFS_PER_NODE * mesh.node_count()];
        for &dof in &fixed_dofs {
            if let Some(flag) = supported.get_mut(dof as usize) {
                *flag = true;
            }
        }
        let (reduction, blocks) = CoupledReduction::new(
            mesh,
            &has_rotation,
            couplings,
            normal_constraints,
            &supported,
        )?;
        Ok(Self {
            reduction,
            blocks,
            solid_used,
            fixed_dofs,
            fixed_values,
        })
    }
}

/// The reduction of [`prepare_constrained_static`] without its system, and
/// which reduced unknowns the supports and the normal constraints hold —
/// to measure a residual against the constraints (Tᵀr off the held
/// unknowns) between solves.
///
/// # Errors
/// As [`prepare_constrained_static`], for the parts it checks.
pub fn constrained_reduction(
    mesh: &TetMesh,
    couplings: &[Coupling],
    normal_constraints: &[NormalConstraint],
    fixed_dofs: &[u32],
    fixed_values: &[f64],
) -> Result<(CoupledReduction, Vec<bool>), FemError> {
    refuse_shell_couplings(couplings)?;
    let couplings = &surface_couplings(mesh, MixedParts::default(), couplings)?;
    let setup = ReductionSetup::new(
        mesh,
        &[],
        couplings,
        normal_constraints,
        fixed_dofs,
        fixed_values,
    )?;
    let held = reduced_constraints(&setup.reduction, &setup.fixed_dofs, &setup.fixed_values)?
        .iter()
        .map(Option::is_some)
        .collect();
    Ok((setup.reduction, held))
}

/// A preconditioner over the reduced system, its multigrid levels (empty
/// unless multigrid) and what it ended up as.
type BuiltPreconditioner = (
    Box<dyn Preconditioner>,
    Vec<LevelInfo>,
    AppliedPreconditioner,
);

/// The preconditioner of a mixed solve over the reduced `matrix`.
/// `constrained` marks the reduced unknowns held by a Dirichlet condition.
fn mixed_preconditioner(
    matrix: CsrMatrix,
    blocks: &Blocks,
    constrained: &[bool],
    preconditioner: MixedPreconditioner,
) -> Result<BuiltPreconditioner, FemError> {
    Ok(match preconditioner {
        MixedPreconditioner::Choice(PreconditionerChoice::SymmetricGaussSeidel) => (
            Box::new(SymmetricGaussSeidel::new(matrix)),
            Vec::new(),
            AppliedPreconditioner::SymmetricGaussSeidel,
        ),
        MixedPreconditioner::Choice(PreconditionerChoice::SmoothedAggregation(amg_settings)) => {
            let amg = SmoothedAggregation::with_node_blocks(
                matrix,
                &blocks.points,
                &blocks.kinds,
                constrained,
                amg_settings,
            )?;
            let levels = amg.levels();
            (
                Box::new(amg),
                levels,
                AppliedPreconditioner::SmoothedAggregation,
            )
        }
        MixedPreconditioner::IncompleteCholesky => match IncompleteCholesky::new(matrix) {
            Ok(factored) => {
                let shift = factored.shift();
                (
                    Box::new(factored),
                    Vec::new(),
                    AppliedPreconditioner::IncompleteCholesky { shift },
                )
            }
            Err(matrix) => (
                Box::new(SymmetricGaussSeidel::new(matrix)),
                Vec::new(),
                AppliedPreconditioner::GaussSeidelAfterIncompleteCholesky,
            ),
        },
    })
}

/// The shell mesh must be built over the solid mesh's node pool: the same
/// nodes (vertices, then on a quadratic mesh its other nodes), in the same
/// order.
fn check_shell_part(mesh: &TetMesh, part: ShellPart<'_>) -> Result<(), FemError> {
    let nodes = mesh.node_count();
    if part.mesh.vertex_count() != nodes {
        return Err(FemError::CouplingInput {
            reason: format!(
                "the shell mesh has {} vertices, but the solid mesh {nodes} — both must share \
                 one node pool",
                part.mesh.vertex_count()
            ),
        });
    }
    #[allow(
        clippy::float_cmp,
        reason = "one node pool means bit-identical coordinates, not nearby ones"
    )]
    let moved =
        (0..nodes).find(|&node| part.mesh.vertices()[node] != mesh.node_coordinates()[node]);
    if let Some(node) = moved {
        return Err(FemError::CouplingInput {
            reason: format!(
                "vertex {node} lies at {:?} in the shell mesh but at {:?} in the solid mesh — \
                 both must share one node pool",
                part.mesh.vertices()[node],
                mesh.node_coordinates()[node]
            ),
        });
    }
    if part.stiffness.rows() != SHELL_NODE_DOFS * nodes {
        return Err(FemError::CouplingInput {
            reason: format!(
                "the shell stiffness has {} rows for {nodes} nodes",
                part.stiffness.rows()
            ),
        });
    }
    Ok(())
}

/// Check the parts of a coupled load case against the mesh.
fn check_load_case(
    mesh: &TetMesh,
    stiffness: &CsrMatrix,
    fixed_dofs: &[u32],
    fixed_values: &[f64],
    forces: &[f64],
) -> Result<(), FemError> {
    let nodes = mesh.node_count();
    let max_nodes = u32::MAX as usize / DOFS_PER_NODE;
    if nodes > max_nodes {
        return Err(FemError::TooManyNodes {
            count: nodes,
            max: max_nodes,
        });
    }
    if stiffness.rows() != 3 * nodes {
        return Err(FemError::CouplingInput {
            reason: format!(
                "the stiffness has {} rows for {nodes} nodes",
                stiffness.rows()
            ),
        });
    }
    let dof_count = DOFS_PER_NODE * nodes;
    check_forces(forces, dof_count)?;
    if fixed_dofs.len() != fixed_values.len() {
        return Err(FemError::ConstraintValueCount {
            dofs: fixed_dofs.len(),
            values: fixed_values.len(),
        });
    }
    Ok(())
}

/// The node blocks of the reduced system, three unknowns each.
struct Blocks {
    /// Position of each block's node.
    points: Vec<[f64; 3]>,
    /// Whether a block holds a reference point's rotations.
    rotation: Vec<bool>,
    /// What each block's unknowns are, for multigrid.
    kinds: Vec<NodeBlock>,
}

impl CoupledReduction {
    /// The couplings' equations and the reduced blocks: a node's translations
    /// unless a coupling eliminates all three, and the rotations of a node
    /// with rotations (`has_rotation`, one flag per node) likewise. On a
    /// quadratic mesh the couplings reach the edge nodes first (see the
    /// module notes).
    ///
    /// Each node under normal constraints keeps its translation block, in
    /// the frame of [`frame_of`] (`supported` flags the full DOFs a support
    /// holds), and follows its masters through their own terms.
    fn new(
        mesh: &TetMesh,
        has_rotation: &[bool],
        couplings: &[Coupling],
        normal_constraints: &[NormalConstraint],
        supported: &[bool],
    ) -> Result<(Self, Blocks), FemError> {
        let points = mesh.node_coordinates();
        let nodes = points.len();
        let extended = couplings_with_edge_nodes(mesh, couplings);
        let mut constraints = CouplingConstraints::build(points, &extended, has_rotation)?;
        let vertices = mesh.vertex_count();
        for (edge, &[first, second]) in mesh.edges().iter().enumerate() {
            constraints.follow_edge_ends(vertices + edge, [first as usize, second as usize])?;
        }
        constraints.resolve_chains()?;

        let mut slot_of = vec![NO_SLOT; DOFS_PER_NODE * nodes];
        let mut dof_of_slot: Vec<usize> = Vec::new();
        let mut blocks = Blocks {
            points: Vec::new(),
            rotation: Vec::new(),
            kinds: Vec::new(),
        };
        let frames = constraint_frames(&constraints, normal_constraints, supported)?;
        for (node, (&point, &rotates)) in points.iter().zip(has_rotation).enumerate() {
            for rotation in [false, true] {
                if rotation && !rotates {
                    continue;
                }
                let first = DOFS_PER_NODE * node + if rotation { 3 } else { 0 };
                if (first..first + 3).all(|dof| constraints.is_dependent(dof)) {
                    continue;
                }
                for (dof, slot) in slot_of.iter_mut().enumerate().skip(first).take(3) {
                    *slot = index_as_u32(dof_of_slot.len());
                    dof_of_slot.push(dof);
                }
                blocks.points.push(point);
                blocks.rotation.push(rotation);
                blocks.kinds.push(match (rotation, frames.get(&node)) {
                    (true, _) => NodeBlock::Rotation,
                    (false, Some(frame)) => NodeBlock::Frame(frame.axes),
                    (false, None) => NodeBlock::Translation,
                });
            }
        }
        for dof in 0..slot_of.len() {
            let Some(row) = constraints.row(dof) else {
                continue;
            };
            if let Some(&(missing, _)) = row
                .iter()
                .find(|&&(other, _)| slot_of[other] == NO_SLOT || constraints.is_dependent(other))
            {
                return Err(FemError::CouplingInput {
                    reason: format!(
                        "node {} DOF {} follows DOF {} of node {}, which is not an unknown \
                         of the system (internal error)",
                        dof / DOFS_PER_NODE,
                        dof % DOFS_PER_NODE,
                        missing % DOFS_PER_NODE,
                        missing / DOFS_PER_NODE
                    ),
                });
            }
        }
        let mut reduction = Self {
            constraints,
            slot_of,
            dof_of_slot,
            offset_rows: BTreeMap::new(),
            frames,
        };
        reduction.offset_rows = reduction.normal_rows(normal_constraints)?;
        Ok((reduction, blocks))
    }

    /// The rows of the translation DOFs of every node under normal
    /// constraints, in the reduced unknowns of its own frame and its masters'
    /// terms. Each constraint gives its node's displacement along its normal,
    /// yₐ = nₐ · u = Σₖ wₖ nₐ · uₖ + offset, and with the dual basis bₐ of the
    /// node's normals
    ///
    /// ```text
    /// u = Σₐ bₐ yₐ + Σₜ t · u[t]   (t the frame's tangents).
    /// ```
    ///
    /// A master may be under normal constraints itself (a second-order
    /// contact node follows the corners of its slave edge, [`crate::mortar`];
    /// a contact node on two surfaces follows the other surface's slave
    /// nodes), or be coupled to a node that is: its yₐ enter the equation. Constraints that follow each other
    /// round a cycle are solved together ([`crate::strong_components`]); a
    /// cycle that leaves them undetermined is refused.
    fn normal_rows(
        &self,
        normal_constraints: &[NormalConstraint],
    ) -> Result<BTreeMap<usize, OffsetRow>, FemError> {
        for constraint in normal_constraints {
            self.check_constraint(constraint)?;
        }
        // Each equation yᵢ − Σ꜀ (wₖ nᵢ · b꜀) y꜀ = (terms of the masters under
        // no constraint, and of the constrained masters' tangents) + offset.
        let mut equations: Vec<Vec<(usize, f64)>> = Vec::with_capacity(normal_constraints.len());
        let mut known: Vec<Affine> = Vec::with_capacity(normal_constraints.len());
        for (index, constraint) in normal_constraints.iter().enumerate() {
            let normal = unit(constraint.normal);
            let mut row = BTreeMap::from([(index, 1.0)]);
            let mut terms: BTreeMap<usize, f64> = BTreeMap::new();
            let mut follow = |dof: usize, factor: f64| {
                let (node, axis) = (dof / DOFS_PER_NODE, dof % DOFS_PER_NODE);
                let Some(frame) = self.frames.get(&node).filter(|_| axis < 3) else {
                    if self.slot_of[dof] != NO_SLOT {
                        *terms.entry(self.slot_of[dof] as usize).or_default() += factor;
                    }
                    return;
                };
                for tangent in frame.held..3 {
                    let slot = self.slot_of[DOFS_PER_NODE * node + tangent] as usize;
                    *terms.entry(slot).or_default() += factor * frame.axes[tangent][axis];
                }
                for (&followed, dual) in frame.constraints.iter().zip(&frame.duals) {
                    *row.entry(followed).or_default() -= factor * dual[axis];
                }
            };
            for (&master, &weight) in constraint.masters.iter().zip(&constraint.weights) {
                for (axis, &component) in normal.iter().enumerate() {
                    let dof = DOFS_PER_NODE * master + axis;
                    match self.constraints.row(dof) {
                        Some(coupled) => {
                            for &(independent, coefficient) in coupled {
                                follow(independent, weight * component * coefficient);
                            }
                        }
                        None => follow(dof, weight * component),
                    }
                }
            }
            equations.push(row.into_iter().collect());
            known.push(Affine {
                terms,
                offset: constraint.offset,
            });
        }
        let along = solve_components(&equations, &known).map_err(|component| {
            let nodes: Vec<usize> = component
                .iter()
                .map(|&index| normal_constraints[index].node)
                .collect();
            FemError::CouplingInput {
                reason: format!(
                    "the normal constraints of nodes {nodes:?} follow each other round a cycle \
                     that leaves them undetermined — two of them hold the same motion"
                ),
            }
        })?;
        let mut rows = BTreeMap::new();
        for (&node, frame) in &self.frames {
            let first = DOFS_PER_NODE * node;
            for axis in 0..3 {
                let mut row = Affine::zero();
                for (&index, dual) in frame.constraints.iter().zip(&frame.duals) {
                    row.add_scaled(dual[axis], &along[index]);
                }
                for tangent in frame.held..3 {
                    let slot = self.slot_of[first + tangent] as usize;
                    *row.terms.entry(slot).or_default() += frame.axes[tangent][axis];
                }
                rows.insert(
                    first + axis,
                    OffsetRow {
                        terms: row
                            .terms
                            .into_iter()
                            .filter(|&(_, coefficient)| coefficient != 0.0)
                            .collect(),
                        offset: row.offset,
                    },
                );
            }
        }
        Ok(rows)
    }

    /// Refuse a constraint whose weights do not match its masters, with a
    /// non-finite weight or offset, or with a master that is the node itself
    /// or outside the model.
    fn check_constraint(&self, constraint: &NormalConstraint) -> Result<(), FemError> {
        let fail = |reason: String| FemError::CouplingInput { reason };
        let node = constraint.node;
        if constraint.masters.len() != constraint.weights.len() {
            return Err(fail(format!(
                "the normal constraint of node {node} has {} masters but {} weights",
                constraint.masters.len(),
                constraint.weights.len()
            )));
        }
        if !constraint.offset.is_finite()
            || constraint.weights.iter().any(|weight| !weight.is_finite())
        {
            return Err(fail(format!(
                "the normal constraint of node {node} has a non-finite weight or offset"
            )));
        }
        for &master in &constraint.masters {
            if master == node {
                return Err(fail(format!("node {node} follows itself along its normal")));
            }
            if master >= self.slot_of.len() / DOFS_PER_NODE {
                return Err(fail(format!(
                    "node {node} follows node {master} along its normal, which is out of range"
                )));
            }
        }
        Ok(())
    }

    /// What a support on full DOF `dof` holds if the DOF is a translation of
    /// a node under a normal constraint.
    fn framed_support(&self, dof: usize) -> FramedSupport {
        let (node, axis) = (dof / DOFS_PER_NODE, dof % DOFS_PER_NODE);
        let Some(frame) = self.frames.get(&node) else {
            return FramedSupport::Unframed;
        };
        if axis >= 3 {
            return FramedSupport::Unframed;
        }
        frame
            .supported
            .iter()
            .enumerate()
            .find_map(|(tangent, held)| match *held {
                Some((held_axis, sign)) if held_axis == axis => Some(FramedSupport::Tangent {
                    slot: self.slot_of[DOFS_PER_NODE * node + tangent] as usize,
                    sign,
                }),
                _ => None,
            })
            .unwrap_or(FramedSupport::AcrossNormal)
    }
}

/// Normals of one node whose Gram–Schmidt remainder is below this fraction
/// of a unit vector are not independent: round-off apart, one lies in the
/// span of the others.
const DEPENDENT_NORMALS: f64 = 1e-9;

/// The frame of each node under normal constraints ([`frame_of`]).
///
/// # Errors
/// A node outside the mesh, with a zero or non-finite normal, with more
/// constraints than three or normals that are not independent, or one a
/// coupling makes dependent.
fn constraint_frames(
    constraints: &CouplingConstraints,
    normal_constraints: &[NormalConstraint],
    supported: &[bool],
) -> Result<BTreeMap<usize, Frame>, FemError> {
    let nodes = supported.len() / DOFS_PER_NODE;
    let fail = |reason: String| FemError::CouplingInput { reason };
    let mut of_node: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
    for (index, constraint) in normal_constraints.iter().enumerate() {
        let node = constraint.node;
        if node >= nodes {
            return Err(fail(format!(
                "node {node} of a normal constraint is out of range (the model has {nodes} nodes)"
            )));
        }
        if (0..3).any(|axis| constraints.is_dependent(DOFS_PER_NODE * node + axis)) {
            return Err(fail(format!(
                "node {node} follows a normal and a coupling or tie at once — a node can follow \
                 one of them only"
            )));
        }
        let length = dot(constraint.normal, constraint.normal).sqrt();
        if !(length.is_finite() && length > 0.0) {
            return Err(fail(format!(
                "the normal of node {node} is {:?}, not a direction",
                constraint.normal
            )));
        }
        of_node.entry(node).or_default().push(index);
    }
    of_node
        .into_iter()
        .map(|(node, indices)| {
            if indices.len() > 3 {
                return Err(fail(format!(
                    "node {node} has {} normal constraints — a node can follow at most three \
                     independent normals",
                    indices.len()
                )));
            }
            let normals: Vec<[f64; 3]> = indices
                .iter()
                .map(|&index| unit(normal_constraints[index].normal))
                .collect();
            let held = &supported[DOFS_PER_NODE * node..DOFS_PER_NODE * node + 3];
            let frame = frame_of(&normals, held, indices).ok_or_else(|| {
                fail(format!(
                    "node {node} has normal constraints along directions that are not \
                     independent ({normals:?}) — it can follow one condition per direction"
                ))
            })?;
            Ok((node, frame))
        })
        .collect()
}

/// The frame of a node under the constraints `constraints` with the unit
/// `normals`, `supported` flagging the translations a support holds; `None`
/// where the normals are not independent. With one normal n, (n, t₁, t₂):
/// t₁ the first coordinate axis a support holds that is orthogonal to n,
/// else the axis least aligned with n made orthogonal to it; t₂ = n × t₁,
/// which is ±the second such axis where a support holds two (n is then the
/// third axis). With two, the normals made orthonormal and their cross
/// product, the tangent, which is the supported axis where a support holds
/// one orthogonal to both normals; with three, the normals made orthonormal.
/// A support along an axis with a normal component gets no tangent:
/// [`reduced_constraints`] refuses it.
fn frame_of(normals: &[[f64; 3]], supported: &[bool], constraints: Vec<usize>) -> Option<Frame> {
    let axis_vector = |axis: usize| {
        let mut vector = [0.0; 3];
        vector[axis] = 1.0;
        vector
    };
    let span = orthonormal_span(normals, DEPENDENT_NORMALS)?;
    let held: Vec<usize> = (0..3)
        .filter(|&axis| supported[axis] && normals.iter().all(|normal| normal[axis] == 0.0))
        .collect();
    let mut supported_axes = [None; 3];
    let axes = match span.as_slice() {
        [normal] => {
            let normal = *normal;
            let tangent = if let Some(&axis) = held.first() {
                axis_vector(axis)
            } else {
                let axis = (0..3)
                    .min_by(|&first, &second| normal[first].abs().total_cmp(&normal[second].abs()))
                    .unwrap_or(0);
                let raw = axis_vector(axis);
                let along = dot(raw, normal);
                unit(sub(raw, normal.map(|component| along * component)))
            };
            let bitangent = cross(normal, tangent);
            supported_axes[1] = held.first().map(|&axis| (axis, 1.0));
            supported_axes[2] = held.get(1).map(|&axis| (axis, bitangent[axis].signum()));
            [normal, tangent, bitangent]
        }
        [first, second] => {
            let tangent = if let Some(&axis) = held.first() {
                supported_axes[2] = Some((axis, 1.0));
                axis_vector(axis)
            } else {
                cross(*first, *second)
            };
            [*first, *second, tangent]
        }
        [first, second, third] => [*first, *second, *third],
        _ => return None,
    };
    let duals = dual_basis(normals)?;
    Some(Frame {
        axes,
        held: span.len(),
        constraints,
        duals,
        supported: supported_axes,
    })
}

/// `f_r = Tᵀf`. A moment on a node without rotations has nowhere to act.
fn reduced_load(reduction: &CoupledReduction, forces: &[f64]) -> Result<Vec<f64>, FemError> {
    let mut rhs = vec![0.0; reduction.reduced_count()];
    for (dof, &force) in forces.iter().enumerate() {
        if force == 0.0 {
            continue;
        }
        if !reduction.constraints.is_dependent(dof) && reduction.slot_of[dof] == NO_SLOT {
            return Err(FemError::RotationWithoutDof {
                node: dof / DOFS_PER_NODE,
                component: dof % DOFS_PER_NODE,
                what: "moment",
            });
        }
        reduction.for_each_term(dof, |slot, coefficient| rhs[slot] += coefficient * force);
    }
    Ok(rhs)
}

/// `f − K·c`: the loads less the force of the offsets c over every stiffness
/// part, so that the reduced system solves for `u − c`.
fn offset_load(
    reduction: &CoupledReduction,
    parts: &[StiffnessPart<'_>],
    forces: &[f64],
) -> Vec<f64> {
    let mut out = forces.to_vec();
    for part in parts {
        let size = part.matrix.rows();
        let offsets: Vec<f64> = (0..size)
            .map(|index| reduction.offset(part.full_dof(index)))
            .collect();
        let mut force = vec![0.0; size];
        part.matrix.mul_vec(&offsets, &mut force);
        for (index, value) in force.into_iter().enumerate() {
            out[part.full_dof(index)] -= value;
        }
    }
    out
}

/// The prescribed value of each reduced unknown: the caller's conditions,
/// then zero for the dependent components of a kept block (the coupling
/// restores their value after the solve).
fn reduced_constraints(
    reduction: &CoupledReduction,
    fixed_dofs: &[u32],
    fixed_values: &[f64],
) -> Result<Vec<Option<f64>>, FemError> {
    let dof_count = reduction.slot_of.len();
    let mut prescribed: Vec<Option<f64>> = vec![None; reduction.reduced_count()];
    for (&dof, &value) in fixed_dofs.iter().zip(fixed_values) {
        let index = dof as usize;
        if index >= dof_count {
            return Err(FemError::DofOutOfRange {
                dof,
                count: dof_count,
            });
        }
        if !value.is_finite() {
            return Err(FemError::NonFinite {
                what: "a prescribed displacement",
                value,
            });
        }
        let (node, component) = (index / DOFS_PER_NODE, index % DOFS_PER_NODE);
        let what = if value == 0.0 { "fixed" } else { "prescribed" };
        let (slot, value) = match reduction.framed_support(index) {
            FramedSupport::Tangent { slot, sign } => (index_as_u32(slot), sign * value),
            FramedSupport::AcrossNormal => {
                return Err(FemError::ConstraintOnCoupledDof {
                    node,
                    component,
                    what,
                });
            }
            FramedSupport::Unframed => (reduction.slot_of[index], value),
        };
        if reduction.constraints.is_dependent(index) {
            return Err(FemError::ConstraintOnCoupledDof {
                node,
                component,
                what,
            });
        }
        if slot == NO_SLOT {
            // A rotation of a node without rotations is held at zero anyway.
            if value != 0.0 {
                return Err(FemError::RotationWithoutDof {
                    node,
                    component,
                    what: "prescribed rotation",
                });
            }
            continue;
        }
        let entry = &mut prescribed[slot as usize];
        #[allow(
            clippy::float_cmp,
            reason = "a DOF prescribed twice is consistent only with the identical value"
        )]
        match *entry {
            Some(first) if first != value => {
                return Err(FemError::ConflictingConstraint {
                    dof,
                    first,
                    second: value,
                });
            }
            _ => *entry = Some(value),
        }
    }
    for (slot, &dof) in reduction.dof_of_slot.iter().enumerate() {
        if reduction.constraints.is_dependent(dof) {
            prescribed[slot] = Some(0.0);
        }
    }
    // The normal components of a node under normal constraints are their
    // equations'.
    for (&node, frame) in &reduction.frames {
        for held in 0..frame.held {
            prescribed[reduction.slot_of[DOFS_PER_NODE * node + held] as usize] = Some(0.0);
        }
    }
    Ok(prescribed)
}

/// Hold at zero every free unknown nothing stiffens — its whole row is zero,
/// as `K_r` is positive semi-definite — unless it is loaded. Returns how many
/// nodes had all three translations held.
fn hold_unstiffened(
    reduction: &CoupledReduction,
    blocks: &Blocks,
    matrix: &CsrMatrix,
    rhs: &[f64],
    prescribed: &mut [Option<f64>],
) -> Result<usize, FemError> {
    let mut held_nodes = 0;
    for (block, &rotation) in blocks.rotation.iter().enumerate() {
        let mut held = 0;
        for slot in 3 * block..3 * block + 3 {
            if prescribed[slot].is_some() || matrix.diagonal(slot) != 0.0 {
                continue;
            }
            if rhs[slot] != 0.0 {
                return Err(load_without_stiffness(reduction, slot));
            }
            prescribed[slot] = Some(0.0);
            held += 1;
        }
        if held == 3 && !rotation {
            held_nodes += 1;
        }
    }
    Ok(held_nodes)
}

/// One assembled stiffness over the node pool, `node_dofs` DOFs per node
/// (3 for the solid tets, 6 for the shell facets): row `node_dofs·node + c`
/// is full DOF `6·node + c`, and the matrix stores `node_dofs`-square node
/// blocks. `used[node]` says whether any element of this part uses the node.
struct StiffnessPart<'a> {
    matrix: &'a CsrMatrix,
    node_dofs: usize,
    used: &'a [bool],
}

impl StiffnessPart<'_> {
    /// The full (6 per node) DOF of a row or column of this part.
    fn full_dof(&self, index: usize) -> usize {
        DOFS_PER_NODE * (index / self.node_dofs) + index % self.node_dofs
    }
}

/// `K_r = Σ TᵀKT` over the reduced blocks and every stiffness part: the
/// pattern from the node graphs of the parts through the coupling equations,
/// then the values.
fn reduced_stiffness(
    reduction: &CoupledReduction,
    parts: &[StiffnessPart<'_>],
    blocks: usize,
) -> Result<CsrMatrix, FemError> {
    let nodes = reduction.slot_of.len() / DOFS_PER_NODE;
    // Blocks each node's DOFs reach, translations only or all six: its own,
    // or those it follows.
    let reach = |components: usize| -> Vec<Vec<u32>> {
        (0..nodes)
            .map(|node| {
                let mut list = Vec::new();
                for component in 0..components {
                    reduction.for_each_term(DOFS_PER_NODE * node + component, |slot, _| {
                        list.push(index_as_u32(slot / 3));
                    });
                }
                list.sort_unstable();
                list.dedup();
                list
            })
            .collect()
    };
    let translation_blocks = reach(3);
    let all_blocks = if parts.iter().any(|part| part.node_dofs == DOFS_PER_NODE) {
        reach(DOFS_PER_NODE)
    } else {
        Vec::new()
    };
    let mut adjacency: Vec<Vec<u32>> = (0..blocks).map(|block| vec![index_as_u32(block)]).collect();
    let mut reached: Vec<u32> = Vec::new();
    for part in parts {
        let blocks_of_node = if part.node_dofs == DOFS_PER_NODE {
            &all_blocks
        } else {
            &translation_blocks
        };
        for (node, own) in blocks_of_node.iter().enumerate() {
            // A node no element of this part uses has all-zero rows here: it
            // adds no entry. Skipping it matters for a distributing reference
            // point, which would otherwise join every pair of its coupled
            // nodes.
            if own.is_empty() || !part.used[node] {
                continue;
            }
            reached.clear();
            // The pattern stores node blocks: every node_dofs-th column of
            // the node's first row is one neighbour.
            let row = part.matrix.row_range(part.node_dofs * node);
            for &column in part.matrix.columns()[row].iter().step_by(part.node_dofs) {
                reached.extend_from_slice(&blocks_of_node[column as usize / part.node_dofs]);
            }
            reached.sort_unstable();
            reached.dedup();
            for &block in own {
                adjacency[block as usize].extend_from_slice(&reached);
            }
        }
    }
    for list in &mut adjacency {
        list.sort_unstable();
        list.dedup();
    }
    let mut matrix = CsrMatrix::from_node_pattern(&adjacency);
    drop(adjacency);

    let mut row_terms: Vec<(usize, f64)> = Vec::new();
    let mut column_terms: Vec<(usize, f64)> = Vec::new();
    for part in parts {
        let stiffness = part.matrix;
        for row in 0..part.node_dofs * nodes {
            row_terms.clear();
            reduction.for_each_term(part.full_dof(row), |slot, coefficient| {
                row_terms.push((slot, coefficient));
            });
            if row_terms.is_empty() {
                continue;
            }
            for index in stiffness.row_range(row) {
                let value = stiffness.values()[index];
                if value == 0.0 {
                    continue;
                }
                column_terms.clear();
                reduction.for_each_term(
                    part.full_dof(stiffness.columns()[index] as usize),
                    |slot, coefficient| {
                        column_terms.push((slot, coefficient));
                    },
                );
                for &(lhs, lhs_coefficient) in &row_terms {
                    for &(rhs, rhs_coefficient) in &column_terms {
                        let at = matrix
                            .find(lhs, rhs)
                            .ok_or_else(|| FemError::CouplingInput {
                                reason: "the reduced stiffness pattern misses an entry \
                                         (internal error)"
                                    .into(),
                            })?;
                        matrix.values_mut()[at] += lhs_coefficient * rhs_coefficient * value;
                    }
                }
            }
        }
    }
    Ok(matrix)
}

/// Each surface coupling with the weights it stands for, every other coupling
/// unchanged. A [`CouplingKind::DistributingSurface`] becomes a distributing
/// coupling weighted by its nodes' shares of the area of the boundary
/// triangles whose corners it names, and of the shell facets whose corners it
/// names; a named node on no such face carries no area and drops out. A
/// [`CouplingKind::BeamSection`] gets its factors from the triangles it names.
///
/// # Errors
/// [`FemError::Coupling`] for a coupled node out of range, a surface coupling
/// whose nodes include no whole face, or a beam section joint whose triangles
/// are not on the boundary or are not a flat face across a beam's end.
fn surface_couplings(
    mesh: &TetMesh,
    parts: MixedParts<'_>,
    couplings: &[Coupling],
) -> Result<Vec<Coupling>, FemError> {
    let over_surface = |kind| {
        matches!(
            kind,
            CouplingKind::DistributingSurface | CouplingKind::BeamSection
        )
    };
    if !couplings.iter().any(|coupling| over_surface(coupling.kind)) {
        return Ok(couplings.to_vec());
    }
    let boundary = BoundaryFaces::new(mesh);
    let mut member = vec![false; mesh.node_count()];
    couplings
        .iter()
        .enumerate()
        .map(|(index, coupling)| {
            if !over_surface(coupling.kind) {
                return Ok(coupling.clone());
            }
            let fail = |reason: String| FemError::Coupling {
                coupling: index,
                reason,
            };
            if coupling.kind == CouplingKind::BeamSection {
                return named_triangles(mesh, &boundary, &coupling.nodes)
                    .and_then(|triangles| {
                        beam_section_coupling(mesh, parts.beam, coupling.reference, &triangles)
                    })
                    .map_err(fail);
            }
            for &node in &coupling.nodes {
                let flag = member.get_mut(node).ok_or_else(|| {
                    fail(format!(
                        "coupled node {node} is out of range (the model has {} nodes)",
                        mesh.node_count()
                    ))
                })?;
                *flag = true;
            }
            let triangles = gripped_triangles(mesh, &boundary, parts.shell, |vertex| {
                member[vertex as usize]
            });
            for &node in &coupling.nodes {
                member[node] = false;
            }
            if triangles.is_empty() {
                return Err(fail(
                    "its nodes include no whole face of the boundary, so there is no surface \
                     area to weight them by — pick the faces of a surface, or make the \
                     coupling kinematic"
                        .into(),
                ));
            }
            let (nodes, weights) = area_shares(mesh.vertices(), &triangles).into_iter().unzip();
            Ok(Coupling {
                reference: coupling.reference,
                nodes,
                weights,
                kind: CouplingKind::Distributing,
            })
        })
        .collect()
}

/// The boundary triangles whose corners `nodes` holds, three for each.
fn named_triangles(
    mesh: &TetMesh,
    boundary: &BoundaryFaces,
    nodes: &[usize],
) -> Result<Vec<JointTriangle>, String> {
    let (corners, []) = nodes.as_chunks::<3>() else {
        return Err(format!(
            "a beam section joint takes three corners for each triangle of its face, but it has \
             {} nodes",
            nodes.len()
        ));
    };
    if corners.is_empty() {
        return Err("the face of a beam section joint has no triangles".into());
    }
    let corners = corners
        .iter()
        .map(|&triangle| match triangle.map(u32::try_from) {
            [Ok(first), Ok(second), Ok(third)] => Ok([first, second, third]),
            _ => Err(format!("a corner of triangle {triangle:?} is out of range")),
        })
        .collect::<Result<Vec<_>, _>>()?;
    boundary
        .named_triangles(mesh, &corners)
        .map_err(|triangle| {
            format!("the triangle {triangle:?} of its face is not on the solid's boundary")
        })
}

/// The triangles of a coupled surface: the solid's boundary triangles and the
/// shell facets whose three corners all satisfy `grips`. A shell facet has
/// no edge nodes, also on a quadratic mesh.
fn gripped_triangles(
    mesh: &TetMesh,
    boundary: &BoundaryFaces,
    shell: Option<ShellPart<'_>>,
    grips: impl Fn(u32) -> bool,
) -> Vec<JointTriangle> {
    let mut triangles = boundary.gripped_triangles(mesh, &grips);
    if let Some(part) = shell {
        triangles.extend(
            part.mesh
                .triangles()
                .iter()
                .filter(|corners| corners.iter().all(|&corner| grips(corner)))
                .map(|&corners| JointTriangle {
                    corners,
                    edge_nodes: None,
                }),
        );
    }
    triangles
}

/// Each node's share of the area of `triangles`, the nodal shares of a
/// uniform pressure: a third on each edge node of a quadratic triangle, on
/// each corner of any other.
fn area_shares(points: &[[f64; 3]], triangles: &[JointTriangle]) -> BTreeMap<usize, f64> {
    let mut shares = BTreeMap::new();
    for triangle in triangles {
        let [first, second, third] = triangle.corners.map(|corner| points[corner as usize]);
        let doubled = cross(sub(second, first), sub(third, first));
        let share = dot(doubled, doubled).sqrt() / 6.0;
        for node in triangle.edge_nodes.unwrap_or(triangle.corners) {
            *shares.entry(node as usize).or_insert(0.0) += share;
        }
    }
    shares
}

/// The joint of the beam that ends at node `reference` to the face made of
/// `triangles` (see [`section_joint`]); why there is none otherwise.
fn beam_section_coupling(
    mesh: &TetMesh,
    beam: Option<BeamPart<'_>>,
    reference: usize,
    triangles: &[JointTriangle],
) -> Result<Coupling, String> {
    let ending = beam.and_then(|part| {
        let mut ends = part.mesh.beam_ends().iter();
        let end = ends.find(|end| end.vertex == reference)?;
        Some((part.mesh, end))
    });
    let Some((beam, end)) = ending else {
        return Err(format!(
            "no beam ends at its reference node {reference}: a beam section joint joins a \
             beam's end to the face the beam is cut from"
        ));
    };
    let points = mesh.node_coordinates();
    let at = points[reference];
    let poisson = beam.material(end.element).poisson();
    let joint = section_joint(points, triangles, end.outward, at, poisson)
        .map_err(|error| format!("beam end node {reference}: {error}"))?;
    let size = joint
        .nodes
        .iter()
        .map(|&node| {
            let offset = sub(points[node], joint.centroid);
            dot(offset, offset).sqrt()
        })
        .fold(0.0, f64::max);
    check_joint_place(end, at, joint.centroid, size)?;
    Ok(Coupling {
        reference,
        nodes: joint.nodes,
        weights: joint.forces.into_flattened().into_flattened(),
        kind: CouplingKind::BeamSection,
    })
}

/// On a quadratic mesh, each kinematic coupling with every edge node whose two
/// ends it grips (see the module notes); an edge node the coupling already
/// names keeps its place. Every other coupling (a tie names its edge nodes
/// itself, see [`crate::tie::node_ties`]), and every coupling on a linear
/// mesh, unchanged.
fn couplings_with_edge_nodes(mesh: &TetMesh, couplings: &[Coupling]) -> Vec<Coupling> {
    let edges = mesh.edges();
    if edges.is_empty() {
        return couplings.to_vec();
    }
    let vertices = mesh.vertex_count();
    // Edges at each vertex, as (edge, other end), in CSR form.
    let mut start = vec![0usize; vertices + 1];
    for &[first, second] in edges {
        start[first as usize + 1] += 1;
        start[second as usize + 1] += 1;
    }
    for vertex in 0..vertices {
        start[vertex + 1] += start[vertex];
    }
    let mut fill = start.clone();
    let mut incident = vec![(0usize, 0usize); start[vertices]];
    for (edge, &[first, second]) in edges.iter().enumerate() {
        let (first, second) = (first as usize, second as usize);
        incident[fill[first]] = (edge, second);
        fill[first] += 1;
        incident[fill[second]] = (edge, first);
        fill[second] += 1;
    }
    // Whether a node is in the coupling being extended; cleared again after
    // each coupling.
    let mut member = vec![false; mesh.node_count()];
    couplings
        .iter()
        .map(|coupling| {
            let mut extended = coupling.clone();
            if !matches!(coupling.kind, CouplingKind::Kinematic { .. }) {
                return extended;
            }
            for &node in &coupling.nodes {
                if let Some(flag) = member.get_mut(node) {
                    *flag = true;
                }
            }
            for &node in &coupling.nodes {
                if node >= vertices {
                    continue;
                }
                for &(edge, other) in &incident[start[node]..start[node + 1]] {
                    let edge_node = vertices + edge;
                    if other < node || !member[other] || member[edge_node] {
                        continue;
                    }
                    extended.nodes.push(edge_node);
                    member[edge_node] = true;
                }
            }
            for &node in &extended.nodes {
                if let Some(flag) = member.get_mut(node) {
                    *flag = false;
                }
            }
            extended
        })
        .collect()
}

/// The caller's supports plus, on a quadratic mesh, the translations they
/// imply for the edge and face nodes of the supported boundary faces — the
/// rule of the uncoupled solve (`prepare_static`). A node DOF the caller
/// prescribes keeps the caller's value. DOFs out of range pass through for
/// `reduced_constraints` to refuse.
fn supports_with_boundary_nodes(
    mesh: &TetMesh,
    fixed_dofs: &[u32],
    fixed_values: &[f64],
) -> (Vec<u32>, Vec<f64>) {
    let mut dofs = fixed_dofs.to_vec();
    let mut values = fixed_values.to_vec();
    extend_to_boundary_nodes(
        mesh,
        DOFS_PER_NODE,
        fixed_dofs,
        fixed_values,
        &mut dofs,
        &mut values,
    );
    (dofs, values)
}
