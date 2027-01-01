// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Frictionless dual mortar contact under large deformation and large
//! sliding: the correction solve of a Newton run on the total-Lagrangian
//! solid ([`crate::hyperelastic::TotalLagrangian`]) with contact.
//!
//! Unlike small sliding ([`crate::contact`]), the mortar integrals — Dⱼⱼ, Mⱼₖ,
//! the nodal normals nⱼ and the weighted gaps g̃ⱼ = nⱼ · (Σₖ Mⱼₖ xₖ − Dⱼⱼ xⱼ) —
//! are taken on the deformed geometry at every iterate, with their exact
//! derivatives ([`crate::mortar_linearised`]). The contact force of slave
//! node j with pressure pⱼ (≥ 0 pressing, the dual multiplier) is
//! −pⱼ·Gⱼ, with Gⱼ = Dⱼⱼ nⱼ on the slave node and −Mⱼₖ nⱼ on master k
//! (Faraji et al. 2022, eqs. 58–59, with the multiplier λⱼ = −pⱼ nⱼ).
//!
//! The dual basis makes D diagonal, so the multipliers are condensed: a
//! closed node's pressure is its share of the out-of-balance force r along
//! its normal, pⱼ = nⱼ · rⱼ / Dⱼⱼ (where contacts meet, see below), and the
//! unknowns are the displacements alone. The equations at an iterate are
//!
//! ```text
//! Φ(u) = r(u) − Σⱼ pⱼ(u) Gⱼ(u) + Σⱼ eⱼ ⊗ nⱼ kⱼ gⱼ(u) = 0 ,
//! ```
//!
//! summed over the closed nodes: on a master node, its share of the
//! slave's normal force; on a slave node, its tangential balance and, along
//! its normal, its gap gⱼ = g̃ⱼ/Dⱼⱼ as a force, times the node's stiffness
//! kⱼ, taken where the node is first covered and kept, so Φ is one function
//! of u. The weighted gap g̃ⱼ would vanish with the share of the node's
//! support the master covers, and with it the row that holds the node; the
//! gap is the node's own at any share ([`crate::mortar_linearised`]).
//!
//! Each correction solves A·Δu = Φ with A = −∂Φ/∂u, the exact derivative
//! — through r (the solid tangent K), the pressures, D, M and the normals —
//! so Newton converges quadratically once the active set has settled. A is
//! not symmetric; it is solved by GMRES ([`crate::gmres`]).
//!
//! GMRES is preconditioned with stage 1's symmetric positive definite
//! system at the iterate: the closed nodes' gaps frozen as linear
//! constraints n·Δuⱼ = Σₖ wⱼₖ n·Δuₖ + sⱼ (wⱼₖ = Mⱼₖ/Dⱼⱼ, Wohlmuth's rotated
//! basis), the solid tangent reduced by them (Tᵀ K T), and that reduced
//! system preconditioned by Gauss–Seidel or multigrid. The frozen
//! constraint is inverted exactly — sⱼ is the gap row's residual over kⱼ —
//! and the solid by one preconditioner sweep; GMRES takes what the frozen
//! system leaves out, the motion of D, M and the normals. The stability of a
//! converged increment is checked by CG on the constrained solid tangent,
//! which breaks down where it is not positive definite.
//!
//! The active set is stage 1's (Hüeber & Wohlmuth 2005): a closed node
//! whose pressure pulls opens, an open node whose gap is negative closes,
//! and the increment has converged once the set stops changing. A node the
//! master surface stops covering leaves the set; one it starts to cover
//! joins it, closed where it overlaps. The integrals' supports change with
//! the segmentation, so the matrix is built anew at every iterate.
//!
//! A support holds the contact along the axes it acts on: a slave node's
//! normal loses its components along those axes, as in stage 1, and a node
//! whose whole normal a support holds carries no condition.
//!
//! Where contacts meet, the nodes are settled at every iterate as small
//! sliding settles them ([`crate::contact`]): a node's slave shares merge
//! where their normals agree and stay conditions of their own at a corner
//! (independent normals), each with its pressure from the node's balance
//! along the normals' dual basis; a slave node among another contact's
//! masters at a corner gets that contact's condition the other way round,
//! which follows the other contact's slave nodes; every other condition
//! stops following slave nodes, their weight handed to its remaining
//! masters with the coefficients of the undeformed surface. A condition the
//! other way round pushes on slave nodes of the other contact, so the
//! pressures of conditions so linked are solved together, and the
//! tangential balance of such a slave node holds those pushes too.
//!
//! A body the supports leave free to move rigidly, which only contact may
//! hold (a loose body, [`crate::loose_body`]), gets the weak springs of
//! small sliding ([`crate::contact`]). Under large deformation:
//!
//! * once released, the springs stay in the balance the corrections are
//!   solved for, anchored again while they hold more than their share
//!   (the `anchor` field); a solution may keep up to the share the caller
//!   allows ([`FiniteContact::new`]) of a body's load in them, which the solve
//!   reports ([`FiniteContact::stabilisation`]) and refuses beyond
//!   ([`FemError::ContactStabilised`]);
//! * the operator is shifted by what it lacks along the rigid motions the
//!   closed gaps leave free, and the frozen system that preconditions it
//!   along all of them ([`crate::loose_body::LooseBody::set_deficit`],
//!   [`crate::loose_body::LooseBody::raise`]); the shift exerts no force;
//! * the preconditioner adds a coarse level on the loose bodies' rigid
//!   motions with the operator itself (`TwoLevel`);
//! * a correction moves the loose bodies rigidly by no more than a trust
//!   radius, at most a contact edge, every other equation solved in full
//!   ([`rigid_trust`]); the radius follows what the line search takes of
//!   the corrections ([`TangentSolver::accepted`]);
//! * a correction that would carry a body further than its own size is
//!   refused, a body its load drives along a motion nothing holds is
//!   carried rigidly to what it meets first
//!   ([`FiniteContact::travel_to_contact`]), and a correction turns a body
//!   by its least-squares rotation exactly
//!   ([`crate::loose_body::LooseBody::turn`]);
//! * the stability check of an increment judges the tangent without the
//!   springs, with the free rigid motions left to the operator
//!   ([`FiniteContact::check_solve`]).
//!
//! Each correction solves the contact problem linearised at the iterate
//! with its gaps as inequalities: it heads for the solution under the
//! closed nodes, stops where an open node meets its master surface, its gap
//! moved to first order, closes the nodes that stop it and solves again
//! from there, until no open node is carried through
//! ([`FiniteContact::block`]). The correction is Newton's step for the set
//! it ends with, so a contact closes in as many iterations however many
//! nodes it closes. The Newton driver's line search
//! ([`crate::nonlinear::NewtonRun`]) then cuts back a correction along
//! which Φ, the gaps' rows with it, does not fall; it measures with the set
//! the correction ended with ([`TangentSolver::solved_imbalance`]).
//!
//! What this solve does not do: contact surfaces must be triangles (linear
//! tetrahedra); a contact acts on the surfaces given and does not grow; a
//! node is not on both sides of one contact; a loose body must meet its
//! contact within its own size.
//!
//! References: M. Faraji, A. Seitz, C. Meier, W. A. Wall, "A mortar finite
//! element formulation for large deformation lubricated contact problems with
//! smooth transition between mixed, elasto-hydrodynamic and full hydrodynamic
//! lubrication", preprint (2022), <https://arxiv.org/abs/2201.01095> (§4.3.2,
//! the contact forces through D and M on the deformed surfaces); T. A. Wiesner,
//! M. Mayr, A. Popp, M. W. Gee, W. A. Wall, "Algebraic multigrid methods for
//! saddle point systems arising from mortar contact formulations", preprint
//! (2019), <https://arxiv.org/abs/1912.09056> (§2.2, the primal–dual active set
//! strategy as a semi-smooth Newton method); S. Hüeber, B. I. Wohlmuth, CMAME
//! 194 (2005) 3147–3166.

use std::collections::btree_map::Entry;
use std::collections::{BTreeMap, BTreeSet};

use crate::amg::Preconditioner;
use crate::cg::{PcgRun, PcgStatus, Restricted, StoppingRule};
use crate::constraints::Dirichlet;
use crate::contact::{
    handover, pair_error, ContactPair, ContactState, UnheldMotion, KEPT_WEIGHT, SAME_SURFACE,
};
use crate::count::{count_as_f64, index_as_u32};
use crate::coupled_static::{
    constrained_reduction, prepare_constrained_static, CoupledReduction, NormalConstraint,
    PreparedMixed,
};
use crate::coupling::DOFS_PER_NODE;
use crate::error::FemError;
use crate::gmres::{GmresRun, GmresSettings, GmresStatus, Preconditioning};
use crate::loose_body::{
    check_held, first_unheld, frozen_stiffness, loose_bodies, springs_at, stabilised, GapRow,
    HeldCondition, LooseBody, RESULTANT_FLOOR,
};
use crate::mesh::{ElementOrder, TetMesh};
use crate::mortar::MortarFace;
use crate::mortar_linearised::{linearised_mortar, weighted_gap, Linear, LinearisedSlave};
use crate::nonlinear::{Settled, SolveProgress, TangentSolver};
use crate::sparse::CsrMatrix;
use crate::static_solve::PreconditionerChoice;
use crate::strong_components::orthonormal_span;
use crate::surface::BoundaryFaces;
use crate::tie::{translations, TieReport};

mod rigid_trust;

use rigid_trust::{
    next_wrench, Bound, LeftForce, LimitedStep, RigidCoarse, RigidMotions, RigidResponse,
    ShiftedOperator, TwoLevel,
};

fn contact_error(reason: String) -> FemError {
    FemError::Contact { reason }
}

/// A contact pair as triangles wound out of their bodies.
#[derive(Debug, Clone)]
struct WoundPair {
    slave: Vec<[usize; 3]>,
    master: Vec<[usize; 3]>,
}

/// Each of `pairs` wound out of its elements ([`wound`]), refusing a pair
/// with a side without faces, a face node outside `mesh`, or a node on both
/// its sides.
fn wound_pairs(mesh: &TetMesh, pairs: &[ContactPair]) -> Result<Vec<WoundPair>, FemError> {
    let mut wound_pairs = Vec::with_capacity(pairs.len());
    for (index, pair) in pairs.iter().enumerate() {
        if pair.slave.is_empty() || pair.master.is_empty() {
            return Err(pair_error(
                &[index],
                pairs.len(),
                "a surface has no faces".to_owned(),
            ));
        }
        let pair = WoundPair {
            slave: wound(&pair.slave, "slave")?,
            master: wound(&pair.master, "master")?,
        };
        let sides: [BTreeSet<usize>; 2] =
            [&pair.slave, &pair.master].map(|faces| faces.iter().flatten().copied().collect());
        if let Some(&node) = sides[0]
            .union(&sides[1])
            .find(|&&node| node >= mesh.node_count())
        {
            return Err(pair_error(
                &[index],
                pairs.len(),
                format!("face node {node} is outside the mesh"),
            ));
        }
        if let Some(node) = sides[0].intersection(&sides[1]).next() {
            return Err(pair_error(
                &[index],
                pairs.len(),
                format!(
                    "node {node} is on both sides: a pair's surfaces must lie on \
                     different parts of the bodies"
                ),
            ));
        }
        wound_pairs.push(pair);
    }
    Ok(wound_pairs)
}

/// The faces of `faces` as triangles whose normal points out of their
/// element, as their element centroids say on the undeformed mesh.
fn wound(faces: &[MortarFace], side: &str) -> Result<Vec<[usize; 3]>, FemError> {
    faces
        .iter()
        .map(|face| {
            let (Ok([first, second, third]), Ok([p0, p1, p2])) = (
                <[usize; 3]>::try_from(face.nodes.as_slice()),
                <[[f64; 3]; 3]>::try_from(face.points.as_slice()),
            ) else {
                return Err(contact_error(format!(
                    "large-deformation contact needs tetrahedra on its surfaces, but the {side} \
                     surface has a face of {} nodes",
                    face.nodes.len()
                )));
            };
            let normal = cross(sub(p1, p0), sub(p2, p0));
            let centroid: [f64; 3] =
                std::array::from_fn(|axis| (p0[axis] + p1[axis] + p2[axis]) / 3.0);
            Ok(if dot(normal, sub(centroid, face.element_centroid)) < 0.0 {
                [first, third, second]
            } else {
                [first, second, third]
            })
        })
        .collect()
}

/// The linear solves that stopped at GMRES's rounding floor
/// ([`crate::gmres::GmresStatus::AtRoundingFloor`]) short of its tolerance.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct RoundingFloor {
    pub solves: usize,
    /// The largest ‖Φ − A·δ‖ / ‖Φ‖ any of them reached, below one.
    pub largest_relative_residual: f64,
}

/// What a loose body's weak springs hold at the last settle.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Stabilisation {
    /// The body's first node.
    pub node: usize,
    /// The springs' resultant (force, moment / size) over the body's load:
    /// the larger of its external load's resultant and the sum of its
    /// contacts' resultants taken one by one, which a body only contact
    /// loads carries as well.
    pub share: f64,
    /// The most `share` may be at a solution ([`FiniteContact::new`]).
    pub limit: f64,
    /// The motion the springs hold the body against.
    pub motion: UnheldMotion,
}

/// Every condition at an iterate, the nodes a support holds along a whole
/// normal, and the nodes where contacts meet ([`FiniteContact::evaluate`]).
type Evaluation = (Vec<Contacting>, Vec<usize>, Vec<usize>);

/// The unit normals of a node's closed conditions and the inverse of their
/// Gram matrix ([`normal_gram`]).
type NormalGram = (Vec<[f64; 3]>, Vec<Vec<f64>>);

/// A closed condition's pressure and the pressure's derivative, by DOF.
type PressureTerm = (f64, BTreeMap<usize, f64>);

/// A condition: its slave node, its pair, and whether it is the pair's
/// condition the other way round, the pair's master side as the slave (see
/// the module notes).
type ConditionKey = (usize, usize, bool);

/// A condition's state across iterates.
#[derive(Debug, Clone, Copy)]
struct NodeStatus {
    closed: bool,
    /// The gap where the solve started (zero for a node first covered later).
    initial_gap: f64,
}

/// One condition's integrals at an iterate, its normal as the supports
/// leave it.
#[derive(Debug, Clone)]
struct Contacting {
    node: usize,
    pair: usize,
    /// Whether the condition is its pair's the other way round.
    reversed: bool,
    /// The pairs whose shares of the node it holds: its own, and another
    /// whose slave surface it was merged with.
    covers: Vec<usize>,
    diagonal: Linear,
    /// ∫ Nⱼ over the node's whole support on its slave surface, covered or
    /// not: the area its pressure is reported over ([`FiniteContact::state`]).
    support: f64,
    masters: Vec<usize>,
    coupling: Vec<Linear>,
    normal: [Linear; 3],
    /// g̃ⱼ with that normal.
    weighted_gap: Linear,
}

impl Contacting {
    /// A pair's integrals of one slave node, before its gap is taken.
    fn share(slave: LinearisedSlave, pair: usize, reversed: bool) -> Self {
        Self {
            node: slave.slave,
            pair,
            reversed,
            covers: vec![pair],
            diagonal: slave.diagonal,
            support: slave.support,
            masters: slave.masters,
            coupling: slave.coupling,
            normal: slave.normal,
            weighted_gap: Linear {
                value: 0.0,
                gradient: Vec::new(),
            },
        }
    }

    fn key(&self) -> ConditionKey {
        (self.node, self.pair, self.reversed)
    }

    /// The gap as a length, g̃ⱼ / Dⱼⱼ.
    fn gap(&self) -> f64 {
        self.weighted_gap.value / self.diagonal.value
    }

    /// ∂gⱼ = (∂g̃ⱼ − gⱼ ∂Dⱼⱼ) / Dⱼⱼ, by coordinate.
    fn gap_gradient(&self) -> Vec<(usize, f64)> {
        let gap = self.gap();
        let mut gradient: BTreeMap<usize, f64> = BTreeMap::new();
        for &(dof, derivative) in &self.weighted_gap.gradient {
            *gradient.entry(dof).or_default() += derivative / self.diagonal.value;
        }
        for &(dof, derivative) in &self.diagonal.gradient {
            *gradient.entry(dof).or_default() -= gap * derivative / self.diagonal.value;
        }
        gradient.into_iter().collect()
    }

    /// The change of [`Contacting::gap`] under the displacement `values`,
    /// to first order.
    fn gap_change(&self, values: &[f64]) -> f64 {
        let along = |value: &Linear| {
            value
                .gradient
                .iter()
                .map(|&(dof, derivative)| derivative * values[dof])
                .sum::<f64>()
        };
        (along(&self.weighted_gap) - self.gap() * along(&self.diagonal)) / self.diagonal.value
    }

    fn normal_value(&self) -> [f64; 3] {
        self.normal.each_ref().map(|component| component.value)
    }

    /// The normal force Pⱼ = pⱼ Dⱼⱼ the condition exerts at `pressure`.
    fn force(&self, pressure: f64) -> f64 {
        pressure * self.diagonal.value
    }

    /// Gⱼ as (DOF, value) pairs: Dⱼⱼ nⱼ on the slave, −Mⱼₖ nⱼ on each master.
    fn force_direction(&self) -> Vec<(usize, f64)> {
        let normal = self.normal_value();
        let mut entries = Vec::with_capacity(3 * (1 + self.masters.len()));
        for (axis, component) in normal.iter().enumerate() {
            entries.push((3 * self.node + axis, self.diagonal.value * component));
        }
        for (&master, value) in self.masters.iter().zip(&self.coupling) {
            for (axis, component) in normal.iter().enumerate() {
                entries.push((3 * master + axis, -value.value * component));
            }
        }
        entries
    }
}

/// The contact at the last settled iterate.
struct Evaluated {
    nodes: Vec<Contacting>,
    /// Slave nodes a support holds along their whole normal.
    held: Vec<usize>,
    /// Pressure per condition of `nodes`, zero where open.
    pressure: Vec<f64>,
    /// The nodes where contacts meet, whose shares were settled.
    shared: Vec<usize>,
    /// The node positions at the iterate, where the loose bodies are
    /// (empty without loose bodies).
    positions: Vec<[f64; 3]>,
}

impl Evaluated {
    /// The force the closed conditions put on the nodes (`count` DOFs, 3
    /// per node): −pⱼ Gⱼ for each condition j (see the module notes), what
    /// the internal force holds besides the supports' reactions (KOF-627).
    fn nodal_force(&self, count: usize) -> Vec<f64> {
        let mut force = vec![0.0; count];
        for (node, &pressure) in self.nodes.iter().zip(&self.pressure) {
            if pressure == 0.0 {
                continue;
            }
            for (dof, value) in node.force_direction() {
                force[dof] -= pressure * value;
            }
        }
        force
    }
}

/// The correction solve in progress, or the stability check.
enum ActiveSolve {
    Correction(Box<Correction>),
    Solved(Box<Solved>),
    /// A second-order correction, solved with the last correction's system
    /// ([`TangentSolver::start_second_order`]).
    SecondOrder(Box<SecondOrderSolve>),
    Check(Box<StabilityCheck>),
}

/// The stability check: CG on the frozen-contact system, restricted off
/// the loose bodies' rigid motions ([`FiniteContact::check_solve`]).
struct StabilityCheck {
    system: Box<dyn Preconditioner>,
    run: PcgRun,
    tangent: CsrMatrix,
}

/// The most a correction moves the loose bodies rigidly.
#[derive(Debug, Clone, Copy)]
struct TrustRadius {
    length: f64,
    /// Whether it is what the line search's cut of the last correction
    /// left ([`TangentSolver::accepted`]).
    cut: bool,
}

impl TrustRadius {
    fn of(length: f64) -> Self {
        Self { length, cut: false }
    }
}

/// How the last correction moved the loose bodies rigidly.
#[derive(Debug, Clone, Copy, Default)]
struct RigidStep {
    /// How far ([`RigidMotions::reach`]).
    reach: f64,
    /// Whether the radius bounded it.
    bounded: bool,
    /// [`TangentSolver::unsolved`] of the correction.
    unsolved: f64,
}

/// A GMRES correction solve.
struct Correction {
    solve: SystemSolve,
    /// The out-of-balance force less the springs' and the supports' motion,
    /// which the solves for a correction share.
    balance: Vec<f64>,
    motion: Dirichlet,
    /// The step taken towards the correction so far: zero, then each point
    /// where the next node closed ([`FiniteContact::block`]).
    taken: Vec<f64>,
    /// GMRES iterations of this correction's earlier solves.
    iterations: usize,
}

/// The solve of a correction's system for a step that moves the loose
/// bodies rigidly by no more than `radius` ([`rigid_trust`]): one GMRES
/// solve where Newton's step stays within it, or where the correction's
/// solve before this one was bounded and its spring does for this one as
/// well.
struct SystemSolve {
    system: CorrectionSystem,
    radius: f64,
    phase: SolvePhase,
    /// The GMRES solve of the phase, `None` once the step is found.
    run: Option<GmresRun>,
    step: Option<LimitedStep>,
    /// GMRES iterations of the phases before.
    iterations: usize,
    rhs: Vec<f64>,
    /// Δu at the supported DOFs, zero elsewhere: the solution is this plus
    /// GMRES's.
    prescribed: Vec<f64>,
}

/// The solve of a second-order correction, the supports held by `motion`.
struct SecondOrderSolve {
    solve: SystemSolve,
    motion: Dirichlet,
}

/// What a [`SystemSolve`] is solving.
enum SolvePhase {
    /// A·δ = Φ, Newton's step.
    Newton,
    /// B·δ₀ = Φ for δ₀ as the step, B with the spring that bounded the
    /// correction's solve before this one ([`LimitedStep::spring`]).
    Damped,
    /// B·δ₀ = Φ, from here on with the system's
    /// [`CorrectionSystem::response`].
    Sprung,
    /// B·p = L·R·w for the wrench w.
    Response {
        wrench: Vec<f64>,
        force: Vec<f64>,
        from: KnownStep,
    },
}

/// The step known while a wrench is solved for.
enum KnownStep {
    /// Newton's, to bound with the wrench along its rigid motion.
    Newton(Vec<f64>),
    /// δ₀.
    Sprung(Vec<f64>),
}

/// A correction solved, no node in its way.
struct Solved {
    system: CorrectionSystem,
    correction: Vec<f64>,
    /// How far it moves the loose bodies rigidly.
    reach: f64,
    /// What it leaves out of balance to move them no further.
    left: Option<LeftForce>,
    /// GMRES iterations of all its solves.
    iterations: usize,
    balance: Vec<f64>,
    motion: Dirichlet,
}

/// What a correction is solved with: the condensed operator and its
/// preconditioner.
struct CorrectionSystem {
    matrix: CsrMatrix,
    /// The solid tangent with the loose bodies' operator springs, which
    /// `matrix` was condensed from.
    tangent: CsrMatrix,
    frozen: FrozenContact,
    /// The loose bodies' rigid motions and the operator on them.
    motions: RigidMotions,
    coarse: RigidCoarse,
    /// The sprung system's answers, once a step had to be bounded: later
    /// solves with this system are bounded with them.
    response: Option<Sprung>,
}

/// The system with the loose bodies' rigid motions sprung, and its answers
/// ([`rigid_trust`]).
struct Sprung {
    response: RigidResponse,
    coarse: RigidCoarse,
}

/// The correction solve of a Newton run with large-deformation contact
/// (see the module notes).
pub struct FiniteContact {
    mesh: TetMesh,
    pairs: Vec<WoundPair>,
    gmres: GmresSettings,
    preconditioner: PreconditionerChoice,
    status: BTreeMap<ConditionKey, NodeStatus>,
    /// kⱼ of each slave node's gap row, fixed where the node is first
    /// covered, so that the equations are one function of u throughout.
    gap_stiffnesses: BTreeMap<ConditionKey, f64>,
    /// The coordinate axis each slave node's tangents are built on, kept
    /// while it stays well away from the normal.
    frame_axes: BTreeMap<ConditionKey, usize>,
    evaluated: Option<Evaluated>,
    active: Option<ActiveSolve>,
    /// The system of the last correction, applied in full, kept until the
    /// next settle for its second-order corrections.
    last: Option<CorrectionSystem>,
    /// Settles so far; the first records the initial gaps and finds the
    /// bodies the supports leave loose.
    settles: usize,
    /// GMRES iterations of the last correction.
    last_iterations: usize,
    /// Bodies the supports leave free to move rigidly, which only contact
    /// may hold (see the module notes).
    loose: Vec<LooseBody>,
    /// The loose bodies' spring force at the last settle, anchored at
    /// `anchor`; part of the balance the corrections are solved for, not of
    /// the one a settle reports.
    spring_force: Vec<f64>,
    /// Where the springs are anchored: the undeformed state until the first
    /// release, then the iterate they were last anchored at (empty for the
    /// undeformed state).
    ///
    /// Released, the springs stay in the balance the corrections are solved
    /// for: the operator needs them along the motions the contact holds
    /// weakly or not at all, and a correction solved with springs the
    /// balance lacks takes the springs' step along such a motion, not
    /// Newton's. Each anchoring starts a proximal-point step, the springs
    /// the proximal term (N. Parikh, S. Boyd, "Proximal Algorithms",
    /// Foundations and Trends in Optimization 1(3), 2014, §4.1, author copy
    /// at <https://web.stanford.edu/~boyd/papers/prox_algs.html>). A step
    /// leaves to nothing what the springs hold only where the contact holds
    /// the motion they are stretched along: a mesh's facets can push a body
    /// along a motion they hold only through their curvature, which the
    /// springs hold about as much of again after each anchoring. So they
    /// are anchored again only while they hold more than their share of a
    /// body's load ([`FiniteContact::stabilisation_share`]) and more of what is left
    /// than the balance with them does, and the balance a settle reports is
    /// the one with the springs.
    anchor: Vec<f64>,
    /// The index of the loose body the last settle found a part of the
    /// out-of-balance force on that nothing holds, with that part.
    unheld: Option<(usize, [f64; 6])>,
    /// What each loose body's springs hold at the last settle.
    stabilisation: Vec<Stabilisation>,
    /// The motion the last settle asks the driver to take before the next
    /// correction, carrying the unheld body to what it meets first, with
    /// the conditions that meet there ([`FiniteContact::travel_to_contact`]).
    travel: Option<(Vec<f64>, Vec<ConditionKey>)>,
    /// Travels taken in a row since the last correction started. Each
    /// closes at least one open condition, so a run longer than there are
    /// conditions reopens what it closed and would not end.
    travels: usize,
    /// Whether the springs have been released in this increment.
    released: bool,
    /// Settles in a row whose active set the correction before left as it
    /// was solved with.
    steady: usize,
    /// The largest load the iterates have seen, Σ|r|, which scales the
    /// round-off floor of the unheld check.
    load_scale: f64,
    /// Corrections applied so far.
    corrections: usize,
    /// Whether a stability check has closed an increment since the last
    /// settle: the next one is under a new load.
    checked: bool,
    /// The largest displacement at the last settle, which scales the gap
    /// tolerance.
    reach: f64,
    /// Whether the last correction closed nodes on its way
    /// ([`Self::block`]).
    closed_on_way: bool,
    /// The conditions travels have closed ([`TangentSolver::travel`])
    /// since the last correction was started: none has been solved with
    /// them yet.
    landed: BTreeSet<ConditionKey>,
    /// The nodes the solves of the correction under way have opened, each
    /// at most once ([`FiniteContact::pulling`]).
    opened_on_way: BTreeSet<ConditionKey>,
    /// The conditions closed in the set the last correction was solved
    /// with, which its line search measures with
    /// ([`TangentSolver::imbalance`]): the set the last settle left, and
    /// the nodes the correction closed on its way.
    held: BTreeSet<ConditionKey>,
    /// |Φ|² where the last correction starts, with the set it ended with,
    /// where it closed nodes on its way.
    solved_imbalance: Option<f64>,
    /// The solves that stopped at GMRES's rounding floor short of its
    /// tolerance ([`FiniteContact::rounding_floor`]).
    rounding_floor: RoundingFloor,
    /// The most of a loose body's load its springs may hold at a solution
    /// ([`FiniteContact::new`]).
    stabilisation_share: f64,
    /// The shortest edge of the contact faces on the undeformed mesh, the
    /// most a correction moves the loose bodies rigidly: Newton's model
    /// follows the mortar integrals only across a face.
    shortest_edge: f64,
    /// The most the next correction moves the loose bodies rigidly
    /// ([`TangentSolver::accepted`]).
    radius: TrustRadius,
    last_step: RigidStep,
    /// The largest out-of-balance resultant on a loose body at the last
    /// settle, per node of the body.
    resultant_per_node: f64,
}

impl FiniteContact {
    /// Contact over `pairs` on `mesh`, each correction solved by GMRES to
    /// `gmres.relative_tolerance`, preconditioned by `preconditioner` on the
    /// frozen-contact system.
    ///
    /// `stabilisation_share` is the most of a loose body's load its weak
    /// springs may hold at a solution. A mesh's facets can push a body
    /// along a motion they barely hold: a curved or slanted surface's
    /// facets lean, and the slave normals lean with them, so the contact
    /// pushes the body sideways by that lean times its load, while their
    /// spread of leans spans the motion as if they held it. Only the
    /// springs hold that push, and anchored again they move the body by
    /// what they held, about the same each time, so the push does not
    /// fall. How much of the load may rest on springs rather than on the
    /// contact is the caller's to decide: up to the share, the springs are
    /// part of the solution and the solve reports what they hold
    /// ([`FiniteContact::stabilisation`]); beyond it, the solve is refused
    /// ([`FemError::ContactStabilised`]).
    ///
    /// # Errors
    /// [`FemError::InvalidSettings`] for a share outside (0, 1);
    /// [`FemError::Contact`] for a quadratic mesh, no pair, a pair without
    /// faces, a face that is not a triangle or has a node outside the mesh,
    /// or a node on more than one contact side.
    pub fn new(
        mesh: &TetMesh,
        pairs: &[ContactPair],
        gmres: GmresSettings,
        preconditioner: PreconditionerChoice,
        stabilisation_share: f64,
    ) -> Result<Self, FemError> {
        if !(stabilisation_share > 0.0 && stabilisation_share < 1.0) {
            return Err(FemError::InvalidSettings {
                reason: "the share of a body's load its stabilising springs may hold must lie \
                         between 0 and 1",
            });
        }
        if mesh.order() != ElementOrder::Linear {
            return Err(contact_error(
                "large-deformation contact needs linear elements: its mortar integrals are \
                 taken over linear triangles"
                    .into(),
            ));
        }
        if pairs.is_empty() {
            return Err(contact_error("no contact pair is given".into()));
        }
        let wound_pairs = wound_pairs(mesh, pairs)?;
        let points = mesh.node_coordinates();
        let faces = || {
            wound_pairs
                .iter()
                .flat_map(|pair| pair.slave.iter().chain(&pair.master))
        };
        let shortest_edge = faces()
            .flat_map(|face| {
                (0..3).map(move |corner| {
                    let [from, to] =
                        [face[corner], face[(corner + 1) % 3]].map(|node| points[node]);
                    dot(sub(to, from), sub(to, from)).sqrt()
                })
            })
            .fold(f64::INFINITY, f64::min);
        if !(shortest_edge > 0.0 && shortest_edge.is_finite()) {
            return Err(contact_error(
                "a contact face has an edge of no length".into(),
            ));
        }
        Ok(Self {
            mesh: mesh.clone(),
            pairs: wound_pairs,
            gmres,
            preconditioner,
            status: BTreeMap::new(),
            gap_stiffnesses: BTreeMap::new(),
            frame_axes: BTreeMap::new(),
            evaluated: None,
            active: None,
            last: None,
            settles: 0,
            last_iterations: 0,
            loose: Vec::new(),
            spring_force: Vec::new(),
            anchor: Vec::new(),
            unheld: None,
            stabilisation: Vec::new(),
            travel: None,
            travels: 0,
            released: false,
            steady: 0,
            load_scale: 0.0,
            corrections: 0,
            checked: false,
            reach: 0.0,
            closed_on_way: false,
            landed: BTreeSet::new(),
            opened_on_way: BTreeSet::new(),
            solved_imbalance: None,
            rounding_floor: RoundingFloor::default(),
            stabilisation_share,
            held: BTreeSet::new(),
            shortest_edge,
            radius: TrustRadius::of(shortest_edge),
            last_step: RigidStep::default(),
            resultant_per_node: 0.0,
        })
    }

    /// Contact over pairs of picked surfaces, each side given by its
    /// vertices; the side with the smaller faces is the slave
    /// ([`ContactPair::between`]). Settings as for [`FiniteContact::new`].
    ///
    /// # Errors
    /// As [`ContactPair::between`] and [`FiniteContact::new`].
    pub fn from_picked_surfaces(
        mesh: &TetMesh,
        sides: &[(Vec<u32>, Vec<u32>)],
        gmres: GmresSettings,
        preconditioner: PreconditionerChoice,
        stabilisation_share: f64,
    ) -> Result<Self, FemError> {
        let boundary = BoundaryFaces::new(mesh);
        let pairs = sides
            .iter()
            .map(|(first, second)| ContactPair::between(mesh, &boundary, first, second))
            .collect::<Result<Vec<_>, _>>()?;
        Self::new(mesh, &pairs, gmres, preconditioner, stabilisation_share)
    }

    /// The contact state at the last settled iterate; `None` before the
    /// first. Gaps and pressures are on the deformed geometry: the pressure
    /// is a force per deformed area.
    ///
    /// A condition's pressure is its normal force Pⱼ = pⱼ Dⱼⱼ over Aⱼ = ∫ Nⱼ,
    /// the area the node stands for on its surface, and `area` is Aⱼ
    /// (KOF-664). That is the lumped L² projection of the multiplier field
    /// Σₖ pₖ ψₖ onto the surface's nodal functions: ∫ ψₖ Nⱼ over the covered
    /// part is δₖⱼ Dⱼⱼ (biorthogonality, see the module notes), so
    /// ∫ (Σₖ pₖ ψₖ) Nⱼ = Pⱼ, and lumping ∫ Nⱼ Nᵢ to the diagonal leaves
    /// Pⱼ / Aⱼ. Where the master covers the whole support, Dⱼⱼ = Aⱼ and it
    /// is the multiplier pⱼ itself. Where it covers a sliver, the multiplier
    /// is the mean over that sliver alone of a force that the condition
    /// gathers from its whole support — a bearing on the master's edge lumped
    /// onto the slave node past it — and grows without bound as the sliver
    /// thins, though the force stays finite.
    #[must_use]
    pub fn state(&self) -> Option<ContactState> {
        let evaluated = self.evaluated.as_ref()?;
        Some(ContactState {
            nodes: evaluated.nodes.iter().map(|node| node.node).collect(),
            pressure: evaluated
                .nodes
                .iter()
                .zip(&evaluated.pressure)
                .map(|(node, &pressure)| node.force(pressure) / node.support)
                .collect(),
            gap: evaluated.nodes.iter().map(Contacting::gap).collect(),
            closed: evaluated
                .nodes
                .iter()
                .map(|node| self.is_closed(node.key()))
                .collect(),
            area: evaluated.nodes.iter().map(|node| node.support).collect(),
            normal: evaluated
                .nodes
                .iter()
                .map(Contacting::normal_value)
                .collect(),
            pairs: evaluated.nodes.iter().map(|node| node.pair).collect(),
            held: evaluated.held.clone(),
            shared: evaluated.shared.clone(),
            grown_faces: 0,
            ties: TieReport::default(),
            nodal_force: evaluated.nodal_force(self.mesh.dof_count()),
        })
    }

    /// What the weak springs of each loose body they hold anything of hold
    /// at the last settle, which the solution keeps up to
    /// [`FiniteContact::stabilisation_share`] of the body's load.
    #[must_use]
    pub fn stabilisation(&self) -> Vec<Stabilisation> {
        self.stabilisation.clone()
    }

    /// The most of a loose body's load its springs may hold at a solution
    /// ([`FiniteContact::new`]).
    #[must_use]
    pub fn stabilisation_share(&self) -> f64 {
        self.stabilisation_share
    }

    /// The solves that stopped at GMRES's rounding floor, short of its
    /// tolerance, over the whole run.
    #[must_use]
    pub fn rounding_floor(&self) -> RoundingFloor {
        self.rounding_floor
    }

    /// A GMRES solution δ of A·δ = Φ, taken as an inexact Newton step where
    /// it stopped at the rounding floor with r = Φ − A·δ, |r| ≤ η·|Φ|: as
    /// A = −∂Φ/∂u, d/dt ½|Φ(u + t·δ)|² at t = 0 is −Φ·(Φ − r) ≤
    /// −(1 − η)·|Φ|², so δ is a descent direction of |Φ|² for η below one,
    /// which the line search then takes (R. S. Dembo, S. C. Eisenstat,
    /// T. Steihaug, "Inexact Newton methods", SIAM J. Numer. Anal. 19 (1982)
    /// 400–408, the forcing term η; not openly available, the inequality
    /// derived here). A floor at or above one is no step and is refused.
    fn accept(&mut self, run: GmresRun) -> Result<(Vec<f64>, usize), FemError> {
        let tolerance = run.tolerance();
        let (solution, outcome) = run.into_solution()?;
        if outcome.at_rounding_floor {
            if outcome.relative_residual >= 1.0 {
                return Err(FemError::GmresNotConverged {
                    iterations: outcome.iterations,
                    relative_residual: outcome.relative_residual,
                    target: tolerance,
                });
            }
            self.rounding_floor.solves += 1;
            self.rounding_floor.largest_relative_residual = self
                .rounding_floor
                .largest_relative_residual
                .max(outcome.relative_residual);
        }
        Ok((solution, outcome.iterations))
    }

    /// GMRES iterations the last correction took.
    #[must_use]
    pub fn last_gmres_iterations(&self) -> usize {
        self.last_iterations
    }

    /// The condensed equations Φ and their derivative A = −∂Φ/∂u at
    /// `displacements` with every condition of the nodes `closed` closed,
    /// the out-of-balance
    /// force `residual` and the solid tangent `tangent` there (see the
    /// module notes). Φ is zero and A an identity row at the DOFs `supports`
    /// prescribes. For checking the linearisation; a solve builds the same
    /// system in [`TangentSolver::start`].
    ///
    /// # Errors
    /// As the mortar integrals on the deformed geometry.
    pub fn condensed_system(
        &mut self,
        displacements: &[f64],
        residual: &[f64],
        tangent: &CsrMatrix,
        supports: &Dirichlet,
        closed: &BTreeSet<usize>,
    ) -> Result<(Vec<f64>, CsrMatrix), FemError> {
        let (nodes, _, _) = self.evaluate(displacements, supports)?;
        self.record_node_scales(&nodes, tangent)?;
        let closed: Vec<bool> = nodes
            .iter()
            .map(|node| closed.contains(&node.node))
            .collect();
        let (phi, rows) = condensed(
            &nodes,
            &closed,
            (&self.gap_stiffnesses, &self.frame_axes),
            residual,
            tangent,
            supports,
        )?;
        Ok((phi, CsrMatrix::from_rows(&rows)?))
    }

    /// kⱼ for each node first covered at this iterate, and the
    /// axis its tangents are built on: the one least aligned with its
    /// normal, chosen anew once the normal has turned to within 60° of it
    /// (|e × n| < ½ would make the tangents ill-defined).
    fn record_node_scales(
        &mut self,
        nodes: &[Contacting],
        tangent: &CsrMatrix,
    ) -> Result<(), FemError> {
        for node in nodes {
            if let Entry::Vacant(entry) = self.gap_stiffnesses.entry(node.key()) {
                entry.insert(node_stiffness(tangent, node.node)?);
            }
            let normal = node.normal_value();
            let keep = self.frame_axes.get(&node.key()).is_some_and(|&axis| {
                let along = normal[axis];
                (1.0 - along * along).sqrt() >= 0.5
            });
            if !keep {
                self.frame_axes.insert(node.key(), least_aligned(normal));
            }
        }
        Ok(())
    }

    fn is_closed(&self, key: ConditionKey) -> bool {
        self.status.get(&key).is_some_and(|status| status.closed)
    }

    /// Every condition's integrals at `displacements`, normals as the
    /// supports leave them, sorted by key; the nodes a support holds along
    /// a whole normal; and the nodes where contacts meet (see the module
    /// notes).
    fn evaluate(
        &self,
        displacements: &[f64],
        supports: &Dirichlet,
    ) -> Result<Evaluation, FemError> {
        let positions = self.positions(displacements);
        let mut pieces = Vec::new();
        for (index, pair) in self.pairs.iter().enumerate() {
            for slave in linearised_mortar(&pair.slave, &pair.master, &positions)? {
                pieces.push(Contacting::share(slave, index, false));
            }
        }
        let (conditions, meeting) = self.settle_shared(pieces, &positions)?;
        let mut nodes = Vec::new();
        let mut held = Vec::new();
        for mut condition in conditions {
            let mask: [bool; 3] =
                std::array::from_fn(|axis| supports.value(3 * condition.node + axis).is_none());
            let Some(normal) = masked_normal(&condition.normal, mask) else {
                held.push(condition.node);
                continue;
            };
            condition.weighted_gap = weighted_gap(
                condition.node,
                &condition.diagonal,
                &condition.masters,
                &condition.coupling,
                &normal,
                &positions,
            );
            condition.normal = normal;
            nodes.push(condition);
        }
        nodes.sort_by_key(Contacting::key);
        held.sort_unstable();
        held.dedup();
        Ok((nodes, held, meeting))
    }

    /// Settle the nodes where contacts meet, as small sliding does (see
    /// the module notes): a node's slave shares merged where their normals
    /// agree and kept apart at a corner; a slave node among another pair's
    /// masters given that pair's condition the other way round where its
    /// normal is independent of the node's own; and every condition
    /// following only nodes no other condition holds, the weight of the
    /// rest handed to its remaining masters at the undeformed points, so
    /// that an affine motion of the master surface moves no gap. Returns the
    /// conditions and the nodes these steps touched, sorted.
    fn settle_shared(
        &self,
        shares: Vec<Contacting>,
        positions: &[[f64; 3]],
    ) -> Result<(Vec<Contacting>, Vec<usize>), FemError> {
        let slave_nodes: BTreeSet<usize> = shares.iter().map(|share| share.node).collect();
        let among_masters: BTreeSet<(usize, usize)> = shares
            .iter()
            .flat_map(|share| {
                share
                    .masters
                    .iter()
                    .filter(|master| slave_nodes.contains(master))
                    .map(move |&master| (master, share.pair))
            })
            .collect();
        let mut touched = BTreeSet::new();
        let mut by_node: BTreeMap<usize, Vec<Contacting>> = BTreeMap::new();
        for share in shares {
            let node = share.node;
            if !add_share(by_node.entry(node).or_default(), share) {
                touched.insert(node);
            }
        }
        let reversed_pairs: BTreeSet<usize> = among_masters.iter().map(|&(_, pair)| pair).collect();
        for pair in reversed_pairs {
            let wound = &self.pairs[pair];
            for slave in linearised_mortar(&wound.master, &wound.slave, positions)? {
                if !among_masters.contains(&(slave.slave, pair)) {
                    continue;
                }
                let reversed = Contacting::share(slave, pair, true);
                if let Some(conditions) = by_node.get_mut(&reversed.node) {
                    if independent_of(conditions, reversed.normal_value()) {
                        touched.insert(reversed.node);
                        conditions.push(reversed);
                    }
                }
            }
        }
        // The (node, pair) of every condition the preferred way round.
        let holds: BTreeSet<(usize, usize)> = by_node
            .iter()
            .flat_map(|(&node, conditions)| {
                conditions
                    .iter()
                    .filter(|condition| !condition.reversed)
                    .flat_map(move |condition| {
                        condition.covers.iter().map(move |&pair| (node, pair))
                    })
            })
            .collect();
        let points = self.mesh.node_coordinates();
        let mut settled = Vec::new();
        for (node, conditions) in by_node {
            for mut condition in conditions {
                let followed: Vec<bool> = condition
                    .masters
                    .iter()
                    .map(|master| {
                        !slave_nodes.contains(master)
                            || condition.reversed
                                && condition
                                    .covers
                                    .iter()
                                    .any(|&pair| holds.contains(&(*master, pair)))
                    })
                    .collect();
                if followed.iter().all(|&kept| kept) {
                    settled.push(condition);
                    continue;
                }
                touched.extend(
                    condition
                        .masters
                        .iter()
                        .zip(&followed)
                        .filter(|(_, &kept)| !kept)
                        .map(|(&master, _)| master),
                );
                if follow_only(&mut condition, &followed, points) {
                    settled.push(condition);
                } else {
                    touched.insert(node);
                }
            }
        }
        Ok((settled, touched.into_iter().collect()))
    }

    /// The bodies `supports` leave free to move rigidly, which only contact
    /// may hold.
    fn find_loose(&self, supports: &Dirichlet) -> Result<Vec<LooseBody>, FemError> {
        let fixed_dofs: Vec<u32> = supports
            .prescribed()
            .map(|(dof, _)| index_as_u32(wide_dof(dof)))
            .collect();
        loose_bodies(&self.mesh, &[], &fixed_dofs)
    }

    /// The node positions at `displacements`.
    fn positions(&self, displacements: &[f64]) -> Vec<[f64; 3]> {
        self.mesh
            .node_coordinates()
            .iter()
            .enumerate()
            .map(|(node, point)| {
                std::array::from_fn(|axis| point[axis] + displacements[3 * node + axis])
            })
            .collect()
    }

    /// The loose bodies' spring force at `displacements`, from where they
    /// are anchored; zero without loose bodies.
    fn springs(
        &self,
        displacements: &[f64],
        tangent: &CsrMatrix,
        supports: &Dirichlet,
    ) -> Vec<f64> {
        if self.anchor.is_empty() {
            return springs_at(&self.loose, displacements, tangent, supports);
        }
        let moved: Vec<f64> = displacements
            .iter()
            .zip(&self.anchor)
            .map(|(value, anchor)| value - anchor)
            .collect();
        springs_at(&self.loose, &moved, tangent, supports)
    }

    /// `residual` less the loose bodies' spring force as the last settle
    /// measured it.
    fn balance(&self, residual: &[f64]) -> Vec<f64> {
        if self.spring_force.is_empty() {
            return residual.to_vec();
        }
        residual
            .iter()
            .zip(&self.spring_force)
            .map(|(force, spring)| force - spring)
            .collect()
    }

    /// Φ at `displacements` with out-of-balance force `residual` and
    /// tangent `tangent`: the mortar integrals taken there, the set the
    /// last settle left held, and the loose bodies' springs in the balance,
    /// as in the settle.
    fn held_balance(
        &self,
        displacements: &[f64],
        residual: &[f64],
        tangent: &CsrMatrix,
        supports: &Dirichlet,
    ) -> Result<Vec<f64>, FemError> {
        let (nodes, _, _) = self.evaluate(displacements, supports)?;
        let covered: BTreeSet<ConditionKey> = nodes.iter().map(Contacting::key).collect();
        // Where the conditions meet on a shared edge, a held node's contact
        // can come to be written by another of its conditions (the other
        // pair's, or its own pair's the other way round) as the surfaces
        // slide: that condition then measures it, closed. A node no
        // condition writes any more has left the other surface, and its
        // DOFs' balance measures it.
        let moved: BTreeSet<usize> = self
            .held
            .difference(&covered)
            .map(|&(node, _, _)| node)
            .collect();
        let closed: Vec<bool> = nodes
            .iter()
            .map(|node| self.held.contains(&node.key()) || moved.contains(&node.node))
            .collect();
        let balance: Vec<f64> = residual
            .iter()
            .zip(self.springs(displacements, tangent, supports))
            .map(|(force, spring)| force - spring)
            .collect();
        condensed_balance(
            &nodes,
            &closed,
            (&self.gap_stiffnesses, &self.frame_axes),
            &balance,
            supports,
        )
    }

    /// What each loose body its springs hold anything of holds at the
    /// iterate: the resultant of
    /// their force over the body's load, the larger of the resultant of
    /// `residual` on it and the sum of the resultants each closed
    /// condition's pressure exerts on it. The second counts a body that only
    /// contact loads, whose contacts balance each other.
    fn held_by_springs(
        &self,
        nodes: &[Contacting],
        pressure: &[f64],
        residual: &[f64],
        positions: &[[f64; 3]],
    ) -> Vec<Stabilisation> {
        self.loose
            .iter()
            .filter_map(|body| {
                let spring = body.resultant_of(&self.spring_force, positions);
                let held = norm(&spring);
                if held == 0.0 {
                    return None;
                }
                let external = norm(&body.resultant_of(residual, positions));
                let carried: f64 = nodes
                    .iter()
                    .zip(pressure)
                    .filter(|&(_, &pressure)| pressure != 0.0)
                    .map(|(node, &pressure)| {
                        let mut wrench = [0.0; 6];
                        for (dof, value) in node.force_direction() {
                            if body.nodes.binary_search(&(dof / 3)).is_ok() {
                                let mut direction = [0.0; 3];
                                direction[dof % 3] = pressure * value;
                                let part = body.wrench(positions[dof / 3], direction);
                                for (sum, part) in wrench.iter_mut().zip(part) {
                                    *sum += part;
                                }
                            }
                        }
                        norm(&wrench)
                    })
                    .sum();
                Some(Stabilisation {
                    node: body.nodes[0],
                    share: held / external.max(carried),
                    limit: self.stabilisation_share,
                    motion: LooseBody::motion(spring),
                })
            })
            .collect()
    }

    /// The closed conditions' pressures out of `balance` and what it leaves
    /// out of balance, zero at the supports.
    fn pressures(
        &self,
        nodes: &[Contacting],
        balance: &[f64],
        supports: &Dirichlet,
    ) -> Result<(Vec<f64>, Vec<f64>), FemError> {
        let closed: Vec<bool> = nodes
            .iter()
            .map(|node| self.is_closed(node.key()))
            .collect();
        let pressure = ClosedPressures::new(nodes, &closed)?.values(nodes, balance);
        let mut free = balance.to_vec();
        for (node, &pressure) in nodes.iter().zip(&pressure) {
            if pressure != 0.0 {
                for (dof, value) in node.force_direction() {
                    free[dof] -= pressure * value;
                }
            }
        }
        for (dof, _) in supports.prescribed() {
            free[dof] = 0.0;
        }
        Ok((pressure, free))
    }

    /// Each closed node's condition as what holds a loose body: its normal,
    /// on the slave node with weight one and on its masters with Mⱼₖ/Dⱼⱼ.
    fn conditions(&self, nodes: &[Contacting]) -> Vec<HeldCondition> {
        nodes
            .iter()
            .filter(|node| self.is_closed(node.key()))
            .map(|node| {
                let weighted = std::iter::once((node.node, 1.0))
                    .chain(
                        node.masters
                            .iter()
                            .zip(&node.coupling)
                            .map(|(&master, value)| (master, value.value / node.diagonal.value)),
                    )
                    .collect();
                (weighted, node.normal_value())
            })
            .collect()
    }

    /// The solve of a correction at the settled iterate, with the closed
    /// set as it stands: for `balance`, the out-of-balance force less the
    /// springs', with the stabilised `tangent` and the supports' `motion`;
    /// `taken` the step taken so far towards the correction and
    /// `iterations` the GMRES iterations of the solves before
    /// ([`FiniteContact::block`]).
    ///
    /// Where the frozen system proves not positive definite, its coarsest
    /// level refusing a Cholesky factor (a Galerkin coarse matrix of a
    /// positive definite one is positive definite), the loose bodies'
    /// springs are raised and the system built again
    /// ([`LooseBody::raise`]). The frozen system only preconditions GMRES,
    /// which solves the operator as it is, so the raise changes how fast
    /// the correction converges, not the correction.
    fn correction_solve(
        &mut self,
        tangent: &CsrMatrix,
        balance: Vec<f64>,
        motion: Dirichlet,
        (taken, iterations): (Vec<f64>, usize),
        damped: Option<(f64, Vec<f64>)>,
    ) -> Result<Correction, FemError> {
        loop {
            match self.correction_system(tangent.clone(), &balance, &motion) {
                Err(error @ FemError::CoarseNotPositiveDefinite { .. }) => {
                    if !self.raise_frozen(tangent) {
                        return Err(error);
                    }
                }
                Err(error) => return Err(error),
                Ok(mut solve) => {
                    if let Some((spring, step)) = damped {
                        self.spring_rigid_motions(&mut solve, &motion, spring)?;
                        let CorrectionSystem {
                            matrix, motions, ..
                        } = &solve.system;
                        let response = &solve.system.sprung()?.response;
                        solve.run = Some(GmresRun::start_from(
                            &mut response.operator(matrix, motions),
                            &solve.rhs,
                            step,
                            self.gmres,
                        )?);
                        solve.phase = SolvePhase::Damped;
                    }
                    return Ok(Correction {
                        solve,
                        balance,
                        motion,
                        taken,
                        iterations,
                    });
                }
            }
        }
    }

    /// The system of a correction from `tangent`, `balance` and `motion`
    /// under the active set ([`FiniteContact::correction_solve`]).
    fn correction_system(
        &self,
        tangent: CsrMatrix,
        balance: &[f64],
        motion: &Dirichlet,
    ) -> Result<SystemSolve, FemError> {
        let evaluated = self.evaluated()?;
        let closed: Vec<bool> = evaluated
            .nodes
            .iter()
            .map(|node| self.is_closed(node.key()))
            .collect();
        let (phi, rows) = condensed(
            &evaluated.nodes,
            &closed,
            (&self.gap_stiffnesses, &self.frame_axes),
            balance,
            &tangent,
            motion,
        )?;
        let matrix = CsrMatrix::from_rows(&rows)?;
        let mut base = vec![0.0; phi.len()];
        for (dof, value) in motion.prescribed() {
            base[dof] = value;
        }
        // Solve for the correction less its prescribed part, which is zero
        // at the supported DOFs as the preconditioner keeps it.
        let mut moved = vec![0.0; phi.len()];
        matrix.mul_vec(&base, &mut moved);
        let mut rhs: Vec<f64> = phi
            .iter()
            .zip(&moved)
            .map(|(value, shift)| value - shift)
            .collect();
        for (dof, _) in motion.prescribed() {
            rhs[dof] = 0.0;
        }
        let constraints = self.frozen_constraints(evaluated);
        let frames: Vec<FrozenFrame> = closed_groups(&evaluated.nodes, &closed)
            .iter()
            .map(|group| {
                let conditions: Vec<&Contacting> =
                    group.iter().map(|&index| &evaluated.nodes[index]).collect();
                let frame = node_frame(&conditions, &self.frame_axes, motion)?;
                Ok(FrozenFrame {
                    node: conditions[0].node,
                    normals: conditions
                        .iter()
                        .map(|condition| condition.normal_value())
                        .collect(),
                    stiffnesses: conditions
                        .iter()
                        .map(|condition| gap_stiffness(&self.gap_stiffnesses, condition.key()))
                        .collect::<Result<_, FemError>>()?,
                    tangents: frame
                        .tangents
                        .iter()
                        .map(|tangent| tangent.each_ref().map(|component| component.value))
                        .collect(),
                    slots: frame.slots,
                })
            })
            .collect::<Result<_, FemError>>()?;
        let frozen = FrozenContact::new(
            &self.mesh,
            frozen_stiffness(&self.loose, &tangent, &tangent),
            &constraints,
            frames,
            motion,
            self.preconditioner,
        )?;
        let run = GmresRun::start(&matrix, &rhs, self.gmres)?;
        let motions = RigidMotions::of(&self.loose, &evaluated.positions, motion)?;
        let coarse =
            RigidCoarse::new(&motions, ShiftedOperator::plain(&matrix)).ok_or_else(|| {
                contact_error(String::from(
                    "the contact operator is singular on the loose bodies' rigid motions \
                     (internal error)",
                ))
            })?;
        Ok(SystemSolve {
            system: CorrectionSystem {
                matrix,
                tangent,
                frozen,
                motions,
                coarse,
                response: None,
            },
            radius: self.radius.length,
            phase: SolvePhase::Newton,
            run: Some(run),
            step: None,
            iterations: 0,
            rhs,
            prescribed: base,
        })
    }

    /// Refuse a loose body that `correction` would carry further than its
    /// own size (see the module notes).
    fn check_flight(&self, correction: &[f64]) -> Result<(), FemError> {
        let evaluated = self.evaluated()?;
        for body in &self.loose {
            if let Some(motion) = body.flight(correction, &evaluated.positions) {
                return Err(FemError::ContactUnheld {
                    node: body.nodes[0],
                    motion,
                });
            }
        }
        Ok(())
    }

    /// Each closed node's gap row, as a loose body's springs see it.
    fn gap_rows(&self, nodes: &[Contacting]) -> Result<Vec<GapRow>, FemError> {
        nodes
            .iter()
            .filter(|node| self.is_closed(node.key()))
            .map(|node| {
                let weighted = std::iter::once((node.node, 1.0))
                    .chain(
                        node.masters
                            .iter()
                            .zip(&node.coupling)
                            .map(|(&master, value)| (master, -value.value / node.diagonal.value)),
                    )
                    .collect();
                let stiffness = gap_stiffness(&self.gap_stiffnesses, node.key())?;
                Ok((weighted, node.normal_value(), stiffness))
            })
            .collect()
    }

    /// Each loose body's deficit ([`LooseBody::set_deficit`]) on the
    /// systems the next correction rests on, under the active set, from
    /// `tangent` with the other bodies' springs: the operator condensed at
    /// `nodes` from `balance`, without and with a unit spring on the body,
    /// and the frozen system with the closed gap rows; the rigid motions
    /// taken at the deformed `positions`.
    fn set_deficits(
        &mut self,
        nodes: &[Contacting],
        balance: &[f64],
        (tangent, supports): (&CsrMatrix, &Dirichlet),
        positions: &[[f64; 3]],
    ) -> Result<(), FemError> {
        let closed: Vec<bool> = nodes
            .iter()
            .map(|node| self.is_closed(node.key()))
            .collect();
        let operator = |matrix: &CsrMatrix| -> Result<CsrMatrix, FemError> {
            let (_, rows) = condensed(
                nodes,
                &closed,
                (&self.gap_stiffnesses, &self.frame_axes),
                balance,
                matrix,
                supports,
            )?;
            CsrMatrix::from_rows(&rows)
        };
        let rows = self.gap_rows(nodes)?;
        let mut systems = Vec::with_capacity(self.loose.len());
        for (index, body) in self.loose.iter().enumerate() {
            let mut others = tangent.clone();
            for (other_index, other) in self.loose.iter().enumerate() {
                if other_index != index {
                    other.add_springs(&mut others, other.spring(tangent));
                }
            }
            let bare = operator(&others)?;
            let mut sprung = others.clone();
            body.add_springs(&mut sprung, 1.0);
            let sprung = operator(&sprung)?;
            systems.push((bare, sprung, others));
        }
        for (body, (bare, sprung, others)) in self.loose.iter_mut().zip(&systems) {
            body.set_deficit((bare, sprung), (others, &rows), positions, supports)?;
        }
        Ok(())
    }

    /// Refuse a loose body nothing holds ([`check_held`]): what holds it is
    /// each closed node's pressure along its normal, on the slave node and
    /// its masters, and the supports, all at the deformed `positions`.
    fn check_held(
        &mut self,
        nodes: &[Contacting],
        free: &[f64],
        positions: &[[f64; 3]],
        supports: &Dirichlet,
        round_off: (&CsrMatrix, &[f64]),
    ) -> Result<(), FemError> {
        let conditions = self.conditions(nodes);
        let floor = RESULTANT_FLOOR * self.gmres.relative_tolerance * self.load_scale;
        check_held(
            &mut self.loose,
            free,
            positions,
            (&conditions, supports),
            round_off,
            floor,
        )
    }

    /// Run at most `budget` more iterations of the solve in progress.
    fn advance_solve(&mut self, budget: usize) -> Result<SolveProgress, FemError> {
        let limit = self.gmres.max_iterations;
        let none_started = || FemError::NonlinearInput {
            reason: String::from("no tangent solve has been started"),
        };
        match self.active.take().ok_or_else(none_started)? {
            ActiveSolve::Correction(mut correction) => {
                let motion = correction.motion.clone();
                let progress = self.advance_system(&mut correction.solve, &motion, budget)?;
                self.active = Some(ActiveSolve::Correction(correction));
                Ok(progress)
            }
            ActiveSolve::SecondOrder(mut second) => {
                let progress = self.advance_system(&mut second.solve, &second.motion, budget)?;
                self.active = Some(ActiveSolve::SecondOrder(second));
                Ok(progress)
            }
            solved @ ActiveSolve::Solved(_) => {
                self.active = Some(solved);
                Ok(SolveProgress {
                    iterations: 0,
                    ready: true,
                })
            }
            check @ ActiveSolve::Check(_) => {
                self.active = Some(check);
                self.advance_check(budget, limit)
            }
        }
    }

    /// Runs the phases of `solve` one after the other ([`SolvePhase`]),
    /// within one budget. Newton's step is the answer where it stays within
    /// the radius; where it does not, or the operator is singular to
    /// working precision along a motion the contact does not hold, the step
    /// is found with the sprung system.
    fn advance_system(
        &mut self,
        solve: &mut SystemSolve,
        motion: &Dirichlet,
        budget: usize,
    ) -> Result<SolveProgress, FemError> {
        let mut iterations = 0;
        while let Some(mut run) = solve.run.take() {
            if iterations >= budget {
                solve.run = Some(run);
                return Ok(SolveProgress {
                    iterations,
                    ready: false,
                });
            }
            let before = run.iterations();
            let done = solve.advance_phase(&mut run, budget - iterations, self.gmres);
            iterations += run.iterations() - before;
            match done {
                Ok(false) => {
                    solve.run = Some(run);
                    continue;
                }
                Ok(true) => {}
                Err(FemError::GmresSingular { .. })
                    if matches!(solve.phase, SolvePhase::Newton) && !self.loose.is_empty() =>
                {
                    solve.iterations += run.iterations();
                    self.spring_rigid_motions(solve, motion, self.conditioning_spring(solve))?;
                    solve.run = Some(GmresRun::start(
                        &solve.system.matrix,
                        &solve.rhs,
                        self.gmres,
                    )?);
                    solve.phase = SolvePhase::Sprung;
                    continue;
                }
                Err(error) => return Err(error),
            }
            let (solution, spent) = self.accept(run)?;
            solve.iterations += spent;
            match std::mem::replace(&mut solve.phase, SolvePhase::Newton) {
                SolvePhase::Newton => {
                    if solve.system.motions.within(&solution, solve.radius) {
                        solve.step = Some(LimitedStep {
                            reach: solve.system.motions.reach(&solution),
                            step: solution,
                            left: None,
                        });
                    } else {
                        self.spring_rigid_motions(solve, motion, self.conditioning_spring(solve))?;
                        let wrench = next_wrench(&[], &solve.system.motions.part_of(&solution))
                            .ok_or_else(no_response)?;
                        self.solve_wrench(solve, KnownStep::Newton(solution), wrench)?;
                    }
                }
                SolvePhase::Damped => {
                    let motions = &solve.system.motions;
                    if !motions.within(&solution, solve.radius) {
                        self.bound(solve, solution)?;
                    } else if motions.fills(&solution, solve.radius) {
                        let response = &solve.system.sprung()?.response;
                        solve.step = Some(response.sprung_step(motions, solution));
                    } else {
                        // The spring is stiffer than it need be: Newton's
                        // step may stay within the radius.
                        solve.system.response = None;
                        solve.run = Some(GmresRun::start(
                            &solve.system.matrix,
                            &solve.rhs,
                            self.gmres,
                        )?);
                    }
                }
                SolvePhase::Sprung => self.bound(solve, solution)?,
                SolvePhase::Response { wrench, from, .. } => {
                    let CorrectionSystem {
                        matrix,
                        motions,
                        response,
                        ..
                    } = &mut solve.system;
                    let response = &mut response.as_mut().ok_or_else(no_response)?.response;
                    response.record(wrench, solution);
                    match from {
                        // Newton's step may have stopped at the rounding
                        // floor of a near singular A, far above that of B.
                        KnownStep::Newton(step) => {
                            let guess = response.sprung_from(motions, step);
                            let mut operator = response.operator(matrix, motions);
                            solve.run = Some(GmresRun::start_from(
                                &mut operator,
                                &solve.rhs,
                                guess,
                                self.gmres,
                            )?);
                            solve.phase = SolvePhase::Sprung;
                        }
                        KnownStep::Sprung(step) => self.bound(solve, step)?,
                    }
                }
            }
        }
        Ok(SolveProgress {
            iterations,
            ready: true,
        })
    }

    /// Put the spring σ = `spring` on the rigid motions of `solve`'s system
    /// ([`RigidResponse`]).
    fn spring_rigid_motions(
        &self,
        solve: &mut SystemSolve,
        motion: &Dirichlet,
        spring: f64,
    ) -> Result<(), FemError> {
        let system = &solve.system;
        let evaluated = self.evaluated()?;
        let closed: Vec<bool> = evaluated
            .nodes
            .iter()
            .map(|node| self.is_closed(node.key()))
            .collect();
        let condensed_from = |force: &[f64]| {
            condensed_balance(
                &evaluated.nodes,
                &closed,
                (&self.gap_stiffnesses, &self.frame_axes),
                force,
                motion,
            )
        };
        // Φ is affine in the force: less the gaps it is L.
        let gaps = condensed_from(&vec![0.0; solve.rhs.len()])?;
        let forces = system
            .motions
            .fields()
            .iter()
            .map(|field| {
                Ok(condensed_from(field)?
                    .iter()
                    .zip(&gaps)
                    .map(|(value, gap)| value - gap)
                    .collect())
            })
            .collect::<Result<Vec<Vec<f64>>, FemError>>()?;
        let response = RigidResponse::new(spring, forces);
        let coarse = RigidCoarse::new(
            &system.motions,
            response.operator(&system.matrix, &system.motions),
        )
        .ok_or_else(|| {
            contact_error(String::from(
                "the contact operator is singular on the loose bodies' sprung rigid motions \
                 (internal error)",
            ))
        })?;
        solve.system.response = Some(Sprung { response, coarse });
        Ok(())
    }

    /// The spring σ to solve for a bounded step with. It drops out of the
    /// step; it is to condition the solves. It is the stiffness at which the
    /// force out of balance on a body moves it by the radius, above which a
    /// motion's own stiffness needs no spring and below which the radius
    /// bounds the motion, and never less than the bodies' own springs.
    fn conditioning_spring(&self, solve: &SystemSolve) -> f64 {
        self.loose
            .iter()
            .map(|body| body.spring(&solve.system.tangent))
            .fold(self.resultant_per_node / solve.radius, f64::max)
    }

    /// Bound the step from δ₀ = `start` with the wrenches solved for so
    /// far, or start `solve` on the next.
    fn bound(&self, solve: &mut SystemSolve, start: Vec<f64>) -> Result<(), FemError> {
        let response = &solve.system.sprung()?.response;
        match response.limit(&solve.system.motions, &start, solve.radius)? {
            Bound::Step(step) => {
                solve.step = Some(step);
                Ok(())
            }
            Bound::Wrench(wrench) => self.solve_wrench(solve, KnownStep::Sprung(start), wrench),
        }
    }

    /// Start `solve` on the answer to `wrench`, the step `from` known.
    fn solve_wrench(
        &self,
        solve: &mut SystemSolve,
        from: KnownStep,
        wrench: Vec<f64>,
    ) -> Result<(), FemError> {
        let force = solve.system.sprung()?.response.force_of(&wrench);
        solve.run = Some(GmresRun::start(&solve.system.matrix, &force, self.gmres)?);
        solve.phase = SolvePhase::Response {
            wrench,
            force,
            from,
        };
        Ok(())
    }

    /// The stability check of `handed`, the tangent of the converged
    /// increment, held by the supports `held` and the closed gaps' frozen
    /// constraints, loaded by `probe`: CG restricted to the motions with no
    /// part along a loose body's rigid motions ([`Restricted`]), whose
    /// stability [`FiniteContact::start_check`] judges on the operator. On
    /// that complement the tangent is checked as it is, with no spring: by
    /// Finsler's lemma it is positive definite there exactly where a stiff
    /// enough spring along the rigid motions alone would make it positive
    /// definite everywhere (P. Finsler, "Über das Vorkommen definiter und
    /// semidefiniter Formen in Scharen quadratischer Formen", Comment. Math.
    /// Helv. 9 (1936) 188–192, open at <https://www.e-periodica.ch>), so a
    /// breakdown is a motion of the deformation itself that loses
    /// stability. The loose bodies' frozen springs are in the
    /// preconditioner alone, raised where it is not positive definite
    /// ([`LooseBody::raise`]), which changes how fast the check converges,
    /// never what it finds.
    fn check_solve(
        &mut self,
        handed: CsrMatrix,
        probe: &[f64],
        held: &Dirichlet,
    ) -> Result<StabilityCheck, FemError> {
        let evaluated = self.evaluated()?;
        let constraints = self.frozen_constraints(evaluated);
        let rows = self.gap_rows(&evaluated.nodes)?;
        let points = evaluated.positions.clone();
        let (dofs, values): (Vec<u32>, Vec<f64>) = held
            .prescribed()
            .map(|(dof, value)| (index_as_u32(wide_dof(dof)), value))
            .unzip();
        let mut load = probe.to_vec();
        for (dof, _) in held.prescribed() {
            load[dof] = 0.0;
        }
        let load = widen(&load);
        let PreparedMixed {
            prepared: operator,
            reduction,
            ..
        } = prepare_constrained_static(
            &self.mesh,
            &handed,
            &[],
            &constraints,
            &dofs,
            &values,
            &load,
            PreconditionerChoice::SymmetricGaussSeidel,
        )?;
        let mut directions = Vec::new();
        for body in &self.loose {
            for field in body.free_rigid_fields(&points, held, &rows, handed.rows())? {
                directions.push(reduction.reduce(&widen(&field))?);
            }
        }
        let preconditioner = loop {
            let tangent = frozen_stiffness(&self.loose, &handed, &handed);
            match prepare_constrained_static(
                &self.mesh,
                &tangent,
                &[],
                &constraints,
                &dofs,
                &values,
                &load,
                self.preconditioner,
            ) {
                Err(error @ FemError::CoarseNotPositiveDefinite { .. }) => {
                    if !self.raise_frozen(&handed) {
                        return Err(error);
                    }
                }
                Err(error) => return Err(error),
                Ok(PreparedMixed { prepared, .. }) => break prepared.system,
            }
        };
        let mut system: Box<dyn Preconditioner> = Box::new(Restricted::new(
            operator.system.into_matrix(),
            preconditioner,
            &directions,
        )?);
        let run = PcgRun::start(
            system.as_mut(),
            &operator.rhs,
            self.gmres.relative_tolerance,
            StoppingRule::PreconditionedNorm,
        )?;
        Ok(StabilityCheck {
            system,
            run,
            tangent: handed,
        })
    }

    /// Raise every loose body's frozen springs ([`LooseBody::raise`]);
    /// whether any was.
    fn raise_frozen(&mut self, tangent: &CsrMatrix) -> bool {
        let mut raised = false;
        for body in &mut self.loose {
            raised |= body.raise(tangent);
        }
        raised
    }

    /// Advances the stability check ([`FiniteContact::check_solve`]).
    fn advance_check(&mut self, budget: usize, limit: usize) -> Result<SolveProgress, FemError> {
        let Some(ActiveSolve::Check(mut check)) = self.active.take() else {
            return Err(FemError::NonlinearInput {
                reason: String::from("no stability check has been started"),
            });
        };
        let before = check.run.iterations();
        let until = before.saturating_add(budget).min(limit);
        let status = check.run.advance(check.system.as_mut(), until)?;
        let ready = status == PcgStatus::Converged;
        if !ready && check.run.iterations() >= limit {
            return Err(FemError::NotConverged {
                iterations: check.run.iterations(),
                relative_residual: check.run.relative_residual(),
                target: check.run.tolerance(),
            });
        }
        let iterations = check.run.iterations() - before;
        self.active = Some(ActiveSolve::Check(check));
        Ok(SolveProgress { iterations, ready })
    }

    /// Where the step from `taken` to `solved` first carries an open node
    /// through its master surface, its gap gⱼ = g̃ⱼ/Dⱼⱼ moved to first order
    /// at the settled iterate, as the fraction of the step, with the nodes
    /// that meet their surface there; `None` where it carries none
    /// through. Beyond the GMRES tolerance times the displacement, a node
    /// crosses.
    ///
    /// Each correction solves the contact problem linearised at the
    /// iterate, its gaps as inequalities, by the primal active-set method:
    /// from no step, it heads for the solution with the nodes closed so
    /// far, stops where an open node meets its surface, closes it, and
    /// solves again from there, until the solution with the closed nodes
    /// leaves every open node open; then it opens the closed nodes that
    /// solution leaves pulling ([`FiniteContact::pulling`]) and solves again.
    /// Every stop closes at least one node, and a node opens at most once
    /// in a correction, so it ends; the correction is the last solution,
    /// and Newton's step for the set it ends with. (J. Nocedal, S. J.
    /// Wright, "Numerical Optimization",
    /// 2nd ed., Springer 2006, §16.5, not openly available; the same method
    /// is written out openly as the active-set method at
    /// <https://en.wikipedia.org/wiki/Active-set_method>.) The steps stop
    /// at contact, so a loose body pivots on the nodes it meets instead of
    /// being carried by its springs; and the Newton iterations a contact
    /// takes to close do not grow with the nodes it closes, which stopping
    /// the correction at the first of them would make one an iteration.
    fn block(
        &self,
        taken: &[f64],
        solved: &[f64],
    ) -> Result<Option<(f64, Vec<ConditionKey>)>, FemError> {
        let evaluated = self.evaluated()?;
        let largest = solved.iter().map(|value| value.abs()).fold(0.0, f64::max);
        let gap_tolerance = self.gmres.relative_tolerance * (self.reach + largest);
        let candidates: Vec<(ConditionKey, f64, f64)> = evaluated
            .nodes
            .iter()
            .filter(|node| !self.is_closed(node.key()))
            .filter_map(|node| {
                let reached = node.gap() + node.gap_change(taken);
                let toward = node.gap_change(solved) - node.gap_change(taken);
                (toward < 0.0 && reached + toward < -gap_tolerance).then_some((
                    node.key(),
                    reached,
                    toward,
                ))
            })
            .collect();
        let step = candidates
            .iter()
            .map(|&(_, reached, toward)| reached.max(0.0) / -toward)
            .fold(1.0, f64::min);
        if step >= 1.0 {
            return Ok(None);
        }
        let meeting: Vec<ConditionKey> = candidates
            .iter()
            .filter(|&&(_, reached, toward)| reached + step * toward <= gap_tolerance)
            .map(|&(key, _, _)| key)
            .collect();
        Ok(Some((step, meeting)))
    }

    /// The closed nodes the solution `solved` of the linearised problem
    /// leaves pulling, beyond the tolerance the settle opens a node at
    /// ([`FiniteContact::update_active_set`]), that no solve of this
    /// correction has opened before: their pressures recovered as the
    /// settle recovers them, from `balance`, the out-of-balance force the
    /// step is to take up, less what it moves it by under `tangent`,
    /// r − K·Δu, which is their pressure to first order where it changes
    /// sign. The supports' `motion` holds their DOFs out of it.
    fn pulling(
        &self,
        balance: &[f64],
        tangent: &CsrMatrix,
        solved: &[f64],
        motion: &Dirichlet,
    ) -> Result<Vec<ConditionKey>, FemError> {
        let evaluated = self.evaluated()?;
        let mut moved = vec![0.0; solved.len()];
        tangent.mul_vec(solved, &mut moved);
        let left: Vec<f64> = balance
            .iter()
            .zip(&moved)
            .map(|(force, shift)| force - shift)
            .collect();
        let (pressure, _) = self.pressures(&evaluated.nodes, &left, motion)?;
        let force = condition_forces(&evaluated.nodes, &pressure);
        let tolerance = self.gmres.relative_tolerance * largest(&force);
        Ok(evaluated
            .nodes
            .iter()
            .zip(&force)
            .filter(|&(node, &force)| {
                self.is_closed(node.key())
                    && force < -tolerance
                    && !self.opened_on_way.contains(&node.key())
            })
            .map(|(node, _)| node.key())
            .collect())
    }

    /// Where the solve just converged met a node on its way
    /// ([`Self::block`]), close the nodes that stopped it and start the
    /// solve from there; returns whether it did.
    fn close_on_the_way(&mut self) -> Result<bool, FemError> {
        let correction = match self.active.take() {
            Some(ActiveSolve::Correction(correction)) => correction,
            other => {
                self.active = other;
                return Ok(false);
            }
        };
        let Correction {
            mut solve,
            balance,
            motion,
            taken,
            iterations,
        } = *correction;
        let prescribed = std::mem::take(&mut solve.prescribed);
        let (system, limited, spent) = solve.into_step()?;
        let spring = limited.spring(&system.motions);
        let LimitedStep { step, reach, left } = limited;
        let solved: Vec<f64> = step
            .iter()
            .zip(&prescribed)
            .map(|(free, fixed)| free + fixed)
            .collect();
        let damped = spring.map(|spring| (spring, step));
        let iterations = iterations + spent;
        let taken = if let Some((step, meeting)) = self.block(&taken, &solved)? {
            for key in meeting {
                if let Some(status) = self.status.get_mut(&key) {
                    status.closed = true;
                }
            }
            taken
                .iter()
                .zip(&solved)
                .map(|(from, to)| from + step * (to - from))
                .collect()
        } else {
            let carried: Vec<f64> = match &left {
                None => balance.clone(),
                Some(left) => balance
                    .iter()
                    .zip(&left.force)
                    .map(|(force, left)| force - left)
                    .collect(),
            };
            let pulling = self.pulling(&carried, &system.tangent, &solved, &motion)?;
            if pulling.is_empty() {
                self.active = Some(ActiveSolve::Solved(Box::new(Solved {
                    system,
                    correction: solved,
                    reach,
                    left,
                    iterations,
                    balance,
                    motion,
                })));
                return Ok(false);
            }
            for key in pulling {
                if let Some(status) = self.status.get_mut(&key) {
                    status.closed = false;
                }
                self.opened_on_way.insert(key);
            }
            solved
        };
        self.closed_on_way = true;
        let next = self.correction_solve(
            &system.tangent,
            balance,
            motion,
            (taken, iterations),
            damped,
        )?;
        self.active = Some(ActiveSolve::Correction(Box::new(next)));
        Ok(true)
    }

    /// The closed nodes' gaps frozen as linear constraints at the iterate.
    fn frozen_constraints(&self, evaluated: &Evaluated) -> Vec<NormalConstraint> {
        evaluated
            .nodes
            .iter()
            .filter(|node| self.is_closed(node.key()))
            .map(|node| NormalConstraint {
                node: node.node,
                normal: node.normal_value(),
                masters: node.masters.clone(),
                weights: node
                    .coupling
                    .iter()
                    .map(|value| value.value / node.diagonal.value)
                    .collect(),
                offset: 0.0,
            })
            .collect()
    }

    fn evaluated(&self) -> Result<&Evaluated, FemError> {
        self.evaluated
            .as_ref()
            .ok_or_else(|| FemError::NonlinearInput {
                reason: String::from("the contact state was not settled before the solve"),
            })
    }

    /// Open the closed nodes that pull, close the open nodes that overlap,
    /// and take in the nodes newly covered; returns (set changed, a closed
    /// node still overlapping). Below `tolerance` times the largest
    /// displacement or normal force, a gap or force carries no sign
    /// (KOF-664).
    fn update_active_set(
        &mut self,
        nodes: &[Contacting],
        pressure: &[f64],
        displacements: &[f64],
    ) -> (bool, bool) {
        let tolerance = self.gmres.relative_tolerance;
        self.reach = displacements
            .iter()
            .map(|value| value.abs())
            .fold(0.0, f64::max);
        let gap_tolerance = tolerance * self.reach;
        let force = condition_forces(nodes, pressure);
        let force_tolerance = tolerance * largest(&force);
        let first = self.settles == 0;
        let covered: BTreeSet<ConditionKey> = nodes.iter().map(Contacting::key).collect();
        let mut flipped = std::mem::take(&mut self.closed_on_way);
        for (key, status) in &mut self.status {
            if status.closed && !covered.contains(key) {
                status.closed = false;
                flipped = true;
            }
        }
        let mut overlap = false;
        for (node, &force) in nodes.iter().zip(&force) {
            let gap = node.gap();
            match self.status.get_mut(&node.key()) {
                None => {
                    self.status.insert(
                        node.key(),
                        NodeStatus {
                            closed: gap <= 0.0,
                            initial_gap: if first { gap } else { 0.0 },
                        },
                    );
                    flipped |= !first && gap <= 0.0;
                    overlap |= gap < -gap_tolerance;
                }
                Some(status) => {
                    // A node a travel closed holds nothing yet: the
                    // residual at it is not its pressure until a correction
                    // has been solved with it closed, which opens it where
                    // it pulls ([`FiniteContact::pulling`]).
                    let flip = if status.closed {
                        !self.landed.contains(&node.key()) && force < -force_tolerance
                    } else {
                        gap < -gap_tolerance
                    };
                    if flip {
                        status.closed = !status.closed;
                        flipped = true;
                    } else if status.closed && gap.abs() > gap_tolerance {
                        overlap = true;
                    }
                }
            }
        }
        (flipped, overlap)
    }

    /// The force on the free DOFs of moving each closed node out of its
    /// overlap at the start along its normal (see [`Settled::load`]).
    fn imposed_load(&self, nodes: &[Contacting], tangent: &CsrMatrix, supports: &Dirichlet) -> f64 {
        let count = tangent.rows();
        let mut imposed = vec![0.0; count];
        for node in nodes {
            let Some(status) = self.status.get(&node.key()) else {
                continue;
            };
            if status.closed && status.initial_gap < 0.0 {
                for (axis, component) in node.normal_value().iter().enumerate() {
                    imposed[3 * node.node + axis] += component * status.initial_gap;
                }
            }
        }
        let mut force = vec![0.0; count];
        tangent.mul_vec(&imposed, &mut force);
        force
            .iter()
            .enumerate()
            .filter(|(dof, _)| supports.value(*dof).is_none())
            .map(|(_, value)| value * value)
            .sum::<f64>()
            .sqrt()
    }
    /// The motion that carries loose body `index` along the rigid motion
    /// the part `unheld` of its out-of-balance resultant that nothing holds
    /// drives, to where an open node of `nodes` first meets the other
    /// surface, its gap followed to first order as a correction's is
    /// ([`FiniteContact::block`]), with the conditions that meet there;
    /// `None` where no open node lies ahead.
    ///
    /// A rigid motion leaves the body's internal force as it is, so along a
    /// motion nothing holds no correction lowers the out-of-balance force:
    /// Newton's step there is the weak springs' flight, which the line
    /// search cuts back as it lowers nothing, and the body would cross the
    /// gap an edge a correction at best. Along the motion the potential of
    /// its load falls (the steepest descent of the body's rigid motions,
    /// the resultant taken as force and moment over the body's size), and
    /// the body is carried until a node meets the surface it faces.
    fn travel_to_contact(
        &self,
        index: usize,
        unheld: [f64; 6],
        nodes: &[Contacting],
        positions: &[[f64; 3]],
        supports: &Dirichlet,
    ) -> Option<(Vec<f64>, Vec<ConditionKey>)> {
        let body = &self.loose[index];
        let length = norm(&unheld);
        let twist = unheld.map(|value| value / length);
        let field = body.motion_field(twist, positions, supports, self.mesh.dof_count());
        // The twist is of unit length, so a gap's rate is a fraction of its
        // motion: one below the solve's tolerance is round-off.
        let ahead: Vec<(ConditionKey, f64, f64)> = nodes
            .iter()
            .filter(|node| !self.is_closed(node.key()))
            .filter_map(|node| {
                let rate = node.gap_change(&field);
                (rate < -self.gmres.relative_tolerance).then(|| (node.key(), node.gap(), rate))
            })
            .collect();
        let distance = ahead
            .iter()
            .map(|&(_, gap, rate)| gap.max(0.0) / -rate)
            .fold(f64::INFINITY, f64::min);
        if !distance.is_finite() {
            return None;
        }
        let tolerance = self.gmres.relative_tolerance * (self.reach + distance);
        let meeting = ahead
            .iter()
            .filter(|&&(_, gap, rate)| gap + distance * rate <= tolerance)
            .map(|&(key, _, _)| key)
            .collect();
        Some((
            field.iter().map(|value| distance * value).collect(),
            meeting,
        ))
    }

    /// The loose bodies' share of a settle: the first body a part of the
    /// out-of-balance force drives in a motion nothing holds, carried to
    /// what it meets first ([`FiniteContact::travel_to_contact`]), and
    /// otherwise, at a steady iterate, whether each body is held
    /// ([`FiniteContact::check_held`]). True where the springs are to be
    /// released: the first steady check after a correction.
    fn settle_loose(
        &mut self,
        nodes: &[Contacting],
        free: &[f64],
        supports: &Dirichlet,
        (tangent, displacements): (&CsrMatrix, &[f64]),
    ) -> Result<bool, FemError> {
        let positions = self.positions(displacements);
        let conditions = self.conditions(nodes);
        self.unheld = first_unheld(
            &self.loose,
            free,
            &positions,
            (&conditions, supports),
            (tangent, displacements),
            RESULTANT_FLOOR * self.gmres.relative_tolerance * self.load_scale,
        );
        self.travel = self.unheld.and_then(|(index, unheld)| {
            self.travel_to_contact(index, unheld, nodes, &positions, supports)
        });
        if self.travel.is_some() {
            // On its way to what will hold it, the body is not checked.
            for body in &mut self.loose {
                body.resultant = None;
            }
            return Ok(false);
        }
        if self.steady == 0 {
            for body in &mut self.loose {
                body.resultant = None;
            }
            return Ok(false);
        }
        if !self.released && self.corrections == 0 {
            return Ok(false);
        }
        // Once released, what is out of balance without the springs: a body
        // they alone hold keeps it.
        self.check_held(nodes, free, &positions, supports, (tangent, displacements))?;
        Ok(!self.released)
    }
}

impl TangentSolver for FiniteContact {
    /// Takes the mortar integrals at the iterate, measures the closed nodes'
    /// pressures from the residual, takes their reactions out of it and
    /// updates the active set (see the module notes).
    fn settle(
        &mut self,
        displacements: &[f64],
        residual: Vec<f64>,
        tangent: &CsrMatrix,
        supports: &Dirichlet,
    ) -> Result<Settled, FemError> {
        let count = self.mesh.dof_count();
        if displacements.len() != count || residual.len() != count {
            return Err(FemError::DisplacementLength {
                len: displacements.len().min(residual.len()),
                count,
            });
        }
        self.last = None;
        self.travel = None;
        if self.settles == 0 {
            self.loose = self.find_loose(supports)?;
        }
        self.load_scale = self
            .load_scale
            .max(residual.iter().map(|value| value.abs()).sum());
        self.spring_force = self.springs(displacements, tangent, supports);
        let (nodes, held, shared) = self.evaluate(displacements, supports)?;
        self.record_node_scales(&nodes, tangent)?;
        let balance = self.balance(&residual);
        let (mut pressure, sprung) = self.pressures(&nodes, &balance, supports)?;
        let (unsprung_pressure, free) = if self.loose.is_empty() {
            (pressure.clone(), sprung.clone())
        } else {
            self.pressures(&nodes, &residual, supports)?
        };
        let (flipped, overlap) = self.update_active_set(&nodes, &pressure, displacements);
        if !self.loose.is_empty() {
            let positions = self.positions(displacements);
            self.resultant_per_node = self
                .loose
                .iter()
                .map(|body| {
                    norm(&body.resultant_of(&free, &positions)) / count_as_f64(body.nodes.len())
                })
                .fold(0.0, f64::max);
            // The springs cover what the operator the next correction is
            // solved with lacks along each body's rigid motions.
            self.set_deficits(&nodes, &balance, (tangent, supports), &positions)?;
        }
        let load = self.imposed_load(&nodes, tangent, supports);
        self.load_scale = self.load_scale.max(load);
        // Only an iterate balanced under the set it was solved with tells a
        // held body from one nothing holds: one that changes the set or
        // closes an overlap is on its way, and so is the first of an
        // increment, under its new load.
        let new_load = std::mem::take(&mut self.checked);
        if new_load {
            self.released = false;
            self.radius = TrustRadius::of(self.shortest_edge);
        }
        self.steady = if flipped || overlap || new_load {
            0
        } else {
            self.steady + 1
        };
        let release = if self.loose.is_empty() {
            false
        } else {
            self.settle_loose(&nodes, &free, supports, (tangent, displacements))?
        };
        let positions = if self.loose.is_empty() {
            Vec::new()
        } else {
            self.positions(displacements)
        };
        self.stabilisation = self.held_by_springs(&nodes, &pressure, &residual, &positions);
        let overheld = self
            .stabilisation
            .iter()
            .any(|held| held.share > self.stabilisation_share);
        // Anchored here, the springs carry nothing: the next corrections
        // take out the share they held. Once released, they are anchored
        // again only while they hold more than their share of a
        // body's load, and more of what is left than the balance with them
        // does: within their share they may hold it at a solution.
        let anchored =
            release || (self.released && overheld && distance(&free, &sprung) > norm(&sprung));
        if anchored {
            self.released = true;
            self.anchor = displacements.to_vec();
            self.spring_force.fill(0.0);
            pressure = unsprung_pressure;
            self.stabilisation.clear();
        }
        let overheld = overheld && !anchored;
        self.settles += 1;
        let reported = if anchored { free } else { sprung };
        self.evaluated = Some(Evaluated {
            nodes,
            held,
            pressure,
            shared,
            positions,
        });
        self.held = self
            .status
            .iter()
            .filter(|(_, status)| status.closed)
            .map(|(&key, _)| key)
            .collect();
        Ok(Settled {
            residual: reported,
            pending: flipped || overlap || overheld,
            changed: flipped,
            load,
        })
    }

    /// |Φ|² of [`FiniteContact::held_balance`].
    fn imbalance(
        &self,
        displacements: &[f64],
        residual: &[f64],
        tangent: &CsrMatrix,
        supports: &Dirichlet,
    ) -> Result<Option<f64>, FemError> {
        let phi = self.held_balance(displacements, residual, tangent, supports)?;
        Ok(Some(phi.iter().map(|value| value * value).sum()))
    }

    /// Solves with the last correction's system, kept where that correction
    /// was applied in full, for Φ as [`TangentSolver::imbalance`] measures
    /// it, under the set that correction ended with. It closes no node on
    /// the way: it moves the nodes by the second-order error of the
    /// correction, and an overlap it leaves the next settle closes. It
    /// takes out the second-order error of a step, so it moves the loose
    /// bodies rigidly by no more than that step did.
    fn start_second_order(
        &mut self,
        displacements: &[f64],
        residual: &[f64],
        tangent: &CsrMatrix,
        supports: &Dirichlet,
    ) -> Result<bool, FemError> {
        let Some(system) = self.last.take() else {
            return Ok(false);
        };
        let mut rhs = self.held_balance(displacements, residual, tangent, supports)?;
        for (dof, _) in supports.prescribed() {
            rhs[dof] = 0.0;
        }
        let run = GmresRun::start(&system.matrix, &rhs, self.gmres)?;
        let phase = if system.response.is_some() {
            SolvePhase::Sprung
        } else {
            SolvePhase::Newton
        };
        self.active = Some(ActiveSolve::SecondOrder(Box::new(SecondOrderSolve {
            solve: SystemSolve {
                system,
                radius: self.last_step.reach,
                phase,
                run: Some(run),
                step: None,
                iterations: 0,
                prescribed: vec![0.0; rhs.len()],
                rhs,
            },
            motion: supports.with_values(|_, _| 0.0),
        })));
        Ok(true)
    }

    fn finish_second_order(&mut self) -> Result<Option<Vec<f64>>, FemError> {
        match self.active.take() {
            Some(ActiveSolve::SecondOrder(second)) => {
                let (system, LimitedStep { step, .. }, _) = second.solve.into_step()?;
                self.last = Some(system);
                Ok(Some(step))
            }
            other => {
                self.active = other;
                Err(FemError::NonlinearInput {
                    reason: String::from("no second-order correction has been started"),
                })
            }
        }
    }

    fn unsolved(&self) -> f64 {
        self.last_step.unsolved
    }

    /// Takes the radius of the next correction from how much of this one
    /// the line search took: a trust region whose rejected step is
    /// backtracked along rather than solved again (J. Nocedal, Y. Yuan,
    /// "Combining trust region and line search techniques", in *Advances in
    /// Nonlinear Programming*, Kluwer 1998, author copy at
    /// <https://ftp.cc.ac.cn/pub/yyx/papers/p912.pdf>).
    ///
    /// A correction solves its linear equations in full but for the rigid
    /// motion, whose error grows with the square of its length. The line
    /// search took the fraction α where the error α²·E that the correction
    /// leaves and the share α it takes out balance, so E is about 1/α of Φ,
    /// and a correction √α times as long rigidly, all else in full, leaves
    /// an error of the order of Φ. One taken in full at the radius doubles
    /// it, up to a contact edge. Where that shorter correction is cut as
    /// well, the error was not the rigid motion's (nodes that close or open,
    /// or meet another facet, leave one too), and holding the bodies back
    /// only leaves more out of balance: the radius is a contact edge again.
    fn accepted(&mut self, fraction: f64) {
        let radius = self.radius;
        self.radius.cut = false;
        if fraction < 1.0 {
            if radius.cut {
                self.radius.length = self.shortest_edge;
            } else if self.last_step.reach > 0.0 {
                let length = fraction.sqrt() * self.last_step.reach;
                self.radius = TrustRadius {
                    length: length.min(self.shortest_edge),
                    cut: true,
                };
            }
        } else if self.last_step.bounded {
            self.radius.length = (2.0 * radius.length).min(self.shortest_edge);
        }
    }

    /// Solves for the correction from the settled closed set, and closes
    /// on the way every node its step would carry through the other
    /// surface ([`FiniteContact::block`]).
    fn start(
        &mut self,
        tangent: CsrMatrix,
        residual: Vec<f64>,
        prescribed: &Dirichlet,
    ) -> Result<(), FemError> {
        let tangent = stabilised(&self.loose, &tangent).unwrap_or(tangent);
        let balance = self.balance(&residual);
        let taken = vec![0.0; balance.len()];
        self.travels = 0;
        self.opened_on_way.clear();
        self.landed.clear();
        let correction =
            self.correction_solve(&tangent, balance, prescribed.clone(), (taken, 0), None)?;
        self.last = None;
        self.active = Some(ActiveSolve::Correction(Box::new(correction)));
        Ok(())
    }
    /// A loose body that part of the out-of-balance force nothing holds is
    /// still driving at the last settle: an increment that has not
    /// converged with it is one the contact does not hold.
    ///
    /// Or a loose body its springs hold more of the load of than their
    /// share ([`FiniteContact::stabilisation_share`]).
    fn unconverged(&self) -> Option<FemError> {
        self.unheld
            .map(|(index, unheld)| FemError::ContactUnheld {
                node: self.loose[index].nodes[0],
                motion: LooseBody::motion(unheld),
            })
            .or_else(|| {
                self.stabilisation
                    .iter()
                    .find(|held| held.share > self.stabilisation_share)
                    .map(|held| FemError::ContactStabilised {
                        node: held.node,
                        share: held.share,
                        limit: self.stabilisation_share,
                        motion: held.motion,
                    })
            })
    }

    /// The motion the last settle found carries a loose body to what it
    /// meets first ([`FiniteContact::travel_to_contact`]), where the part
    /// of its resultant that nothing holds is more than `floor`; the nodes
    /// that meet there are closed, and the springs' anchor moves with the
    /// body.
    fn travel(&mut self, floor: f64) -> Result<Option<Vec<f64>>, FemError> {
        let Some((_, unheld)) = self.unheld else {
            return Ok(None);
        };
        if norm(&unheld) <= floor {
            return Ok(None);
        }
        let Some((motion, meeting)) = self.travel.take() else {
            return Ok(None);
        };
        if self.travels == self.status.len() {
            return Err(FemError::ContactLanding {
                travels: self.travels,
            });
        }
        self.travels += 1;
        // The springs hold the body near where it was, not against the
        // motion that carries it: they move with it.
        if self.anchor.is_empty() {
            self.anchor.clone_from(&motion);
        } else {
            for (anchor, delta) in self.anchor.iter_mut().zip(&motion) {
                *anchor += delta;
            }
        }
        for key in meeting {
            if let Some(status) = self.status.get_mut(&key) {
                status.closed = true;
                self.landed.insert(key);
                self.closed_on_way = true;
            }
        }
        Ok(Some(motion))
    }

    /// Refuses a loose body the condensed operator leaves unstable
    /// ([`LooseBody::unstable`]), and checks the rest of the tangent
    /// ([`FiniteContact::check_solve`]).
    fn start_check(
        &mut self,
        tangent: CsrMatrix,
        probe: Vec<f64>,
        held: &Dirichlet,
    ) -> Result<(), FemError> {
        self.checked = true;
        if self.loose.iter().any(LooseBody::unstable) {
            return Err(FemError::NotPositiveDefinite { iteration: 0 });
        }
        let check = self.check_solve(tangent, &probe, held)?;
        self.active = Some(ActiveSolve::Check(Box::new(check)));
        Ok(())
    }

    /// Runs the solves of a correction one after the other, as each meets
    /// a node on its way ([`FiniteContact::block`]), within one budget.
    fn advance(&mut self, budget: usize) -> Result<SolveProgress, FemError> {
        let mut iterations = 0;
        loop {
            let progress = self.advance_solve(budget - iterations)?;
            iterations += progress.iterations;
            if !progress.ready {
                return Ok(SolveProgress {
                    iterations,
                    ready: false,
                });
            }
            if !self.close_on_the_way()? {
                return Ok(SolveProgress {
                    iterations,
                    ready: true,
                });
            }
            if iterations >= budget {
                return Ok(SolveProgress {
                    iterations,
                    ready: false,
                });
            }
        }
    }

    fn finish(&mut self) -> Result<(Vec<f64>, CsrMatrix), FemError> {
        let active = self.active.take().ok_or_else(|| FemError::NonlinearInput {
            reason: String::from("no tangent solve has been started"),
        })?;
        match active {
            ActiveSolve::Solved(solved) => {
                let Solved {
                    system,
                    correction,
                    reach,
                    left,
                    iterations,
                    balance,
                    motion,
                } = *solved;
                self.last_step = RigidStep {
                    reach,
                    bounded: left.is_some(),
                    unsolved: 0.0,
                };
                self.last_iterations = iterations;
                self.corrections += 1;
                self.check_flight(&correction)?;
                self.solved_imbalance = None;
                if self.closed_on_way || left.is_some() {
                    self.held = self
                        .status
                        .iter()
                        .filter(|(_, status)| status.closed)
                        .map(|(&key, _)| key)
                        .collect();
                    let evaluated = self.evaluated()?;
                    let closed: Vec<bool> = evaluated
                        .nodes
                        .iter()
                        .map(|node| self.held.contains(&node.key()))
                        .collect();
                    let phi = condensed_balance(
                        &evaluated.nodes,
                        &closed,
                        (&self.gap_stiffnesses, &self.frame_axes),
                        &balance,
                        &motion,
                    )?;
                    self.solved_imbalance = Some(phi.iter().map(|value| value * value).sum());
                    self.last_step.unsolved = left.map_or(0.0, |left| inner(&phi, &left.condensed));
                }
                // The preconditioner multiplies by the stiffness, so the
                // kept system needs its own.
                let stiffness = system.tangent.clone();
                self.last = Some(system);
                Ok((correction, stiffness))
            }
            ActiveSolve::Correction(correction) => {
                self.active = Some(ActiveSolve::Correction(correction));
                Err(FemError::NonlinearInput {
                    reason: String::from("the correction solve has not converged"),
                })
            }
            ActiveSolve::SecondOrder(second) => {
                self.active = Some(ActiveSolve::SecondOrder(second));
                Err(FemError::NonlinearInput {
                    reason: String::from(
                        "a second-order correction is finished by finish_second_order",
                    ),
                })
            }
            ActiveSolve::Check(check) => {
                let StabilityCheck { run, tangent, .. } = *check;
                run.into_solution()?;
                Ok((vec![0.0; tangent.rows()], tangent))
            }
        }
    }

    fn solved_imbalance(&self) -> Option<f64> {
        self.solved_imbalance
    }

    /// Turns each loose body by the rotation the correction asks of it
    /// ([`LooseBody::turn`]), from where the nodes stand at `base`.
    fn retract(&self, base: &[f64], correction: &[f64], step: f64) -> Option<Vec<f64>> {
        if self.loose.is_empty() {
            return None;
        }
        let points = self.positions(base);
        let mut moved: Vec<f64> = base
            .iter()
            .zip(correction)
            .map(|(from, delta)| from + step * delta)
            .collect();
        for body in &self.loose {
            body.turn(correction, &points, step, &mut moved);
        }
        Some(moved)
    }
}

fn no_response() -> FemError {
    contact_error("a bounded step without its response (internal error)".into())
}

impl CorrectionSystem {
    fn sprung(&self) -> Result<&Sprung, FemError> {
        self.response.as_ref().ok_or_else(no_response)
    }
}

impl SystemSolve {
    /// Advance `run`, the GMRES solve of the phase under way, by at most
    /// `budget` iterations; whether it has finished.
    ///
    /// # Errors
    /// [`FemError::GmresNotConverged`] at the solve's own limit, and GMRES's
    /// errors.
    fn advance_phase(
        &mut self,
        run: &mut GmresRun,
        budget: usize,
        settings: GmresSettings,
    ) -> Result<bool, FemError> {
        let CorrectionSystem {
            matrix,
            frozen,
            motions,
            coarse,
            response,
            ..
        } = &mut self.system;
        let (sprung, rhs) = match &self.phase {
            SolvePhase::Newton => (None, &self.rhs),
            SolvePhase::Damped | SolvePhase::Sprung => (response.as_ref(), &self.rhs),
            SolvePhase::Response { force, .. } => (response.as_ref(), force),
        };
        let (mut operator, coarse) = match sprung {
            None => (ShiftedOperator::plain(matrix), &*coarse),
            Some(sprung) => (sprung.response.operator(matrix, motions), &sprung.coarse),
        };
        let mut preconditioner = TwoLevel {
            frozen,
            coarse,
            motions,
            operator,
        };
        let until = run
            .iterations()
            .saturating_add(budget)
            .min(settings.max_iterations);
        let finished =
            run.advance(&mut operator, &mut preconditioner, rhs, until)? != GmresStatus::Running;
        if !finished && run.iterations() >= settings.max_iterations {
            return Err(FemError::GmresNotConverged {
                iterations: run.iterations(),
                relative_residual: run.relative_residual(),
                target: run.tolerance(),
            });
        }
        Ok(finished)
    }

    /// The step found, less the supports' motion, with the GMRES iterations
    /// it took.
    fn into_step(self) -> Result<(CorrectionSystem, LimitedStep, usize), FemError> {
        let step = self.step.ok_or_else(|| FemError::NonlinearInput {
            reason: String::from("the correction solve has not converged"),
        })?;
        Ok((self.system, step, self.iterations))
    }
}

/// The normal `normal` without its components along the axes a support
/// holds (`free[axis]` false), made unit again, with its derivative: n' =
/// v/|v|, v = S·n, dn' = (I − n'⊗n')·S·dn / |v|. `None` where the supports
/// hold the whole normal.
fn masked_normal(normal: &[Linear; 3], free: [bool; 3]) -> Option<[Linear; 3]> {
    if free.iter().all(|&axis| axis) {
        return Some(normal.clone());
    }
    let masked: [Linear; 3] = std::array::from_fn(|axis| {
        if free[axis] {
            normal[axis].clone()
        } else {
            Linear::default()
        }
    });
    let values = masked.each_ref().map(|component| component.value);
    if dot(values, values).sqrt() <= 1e-12 {
        return None;
    }
    Some(normalised(&masked))
}

/// v/|v| with its derivative (I − u⊗u)·dv/|v|, u = v/|v|.
fn normalised(vector: &[Linear; 3]) -> [Linear; 3] {
    let values = vector.each_ref().map(|component| component.value);
    let length = dot(values, values).sqrt();
    let unit = values.map(|value| value / length);
    std::array::from_fn(|row| {
        let mut gradient: BTreeMap<usize, f64> = BTreeMap::new();
        for (column, component) in vector.iter().enumerate() {
            let projector = f64::from(u8::from(row == column)) - unit[row] * unit[column];
            if projector == 0.0 {
                continue;
            }
            for &(dof, derivative) in &component.gradient {
                *gradient.entry(dof).or_default() += projector * derivative / length;
            }
        }
        Linear {
            value: unit[row],
            gradient: gradient.into_iter().collect(),
        }
    })
}

/// Σ factor·value, with its derivative.
fn combination(terms: &[(f64, &Linear)]) -> Linear {
    let mut gradient: BTreeMap<usize, f64> = BTreeMap::new();
    let mut value = 0.0;
    for &(factor, term) in terms {
        value += factor * term.value;
        for &(dof, derivative) in &term.gradient {
            *gradient.entry(dof).or_default() += factor * derivative;
        }
    }
    Linear {
        value,
        gradient: gradient.into_iter().collect(),
    }
}

/// a·b with its derivative a·db + b·da.
fn product(lhs: &Linear, rhs: &Linear) -> Linear {
    let mut gradient: BTreeMap<usize, f64> = BTreeMap::new();
    for &(dof, derivative) in &lhs.gradient {
        *gradient.entry(dof).or_default() += rhs.value * derivative;
    }
    for &(dof, derivative) in &rhs.gradient {
        *gradient.entry(dof).or_default() += lhs.value * derivative;
    }
    Linear {
        value: lhs.value * rhs.value,
        gradient: gradient.into_iter().collect(),
    }
}

/// a × b with its derivative.
fn cross_linear(lhs: &[Linear; 3], rhs: &[Linear; 3]) -> [Linear; 3] {
    std::array::from_fn(|axis| {
        let (next, after) = ((axis + 1) % 3, (axis + 2) % 3);
        let ahead = product(&lhs[next], &rhs[after]);
        let behind = product(&lhs[after], &rhs[next]);
        combination(&[(1.0, &ahead), (-1.0, &behind)])
    })
}

/// A coordinate axis as a constant vector.
fn axis_vector(axis: usize) -> [Linear; 3] {
    std::array::from_fn(|component| Linear {
        value: f64::from(u8::from(component == axis)),
        gradient: Vec::new(),
    })
}

/// How a closed slave node's own rows hold its equations: the DOFs its
/// supports leave free, the first taking the weighted gap and each other one
/// the balance along a tangent.
struct SlaveFrame {
    slots: Vec<usize>,
    tangents: Vec<[Linear; 3]>,
}

/// The rows and tangents of `node` (see [`SlaveFrame`]): free of supports,
/// t₁ = (e × n)/|e × n| on the node's axis e and t₂ = n × t₁; with one
/// axis supported, the one tangent (e × n)/|e × n| on that axis, which lies
/// in the free plane; with two, none.
fn slave_frame(node: &Contacting, axis: usize, supports: &Dirichlet) -> SlaveFrame {
    let free: Vec<usize> = (0..3)
        .filter(|&component| supports.value(3 * node.node + component).is_none())
        .collect();
    let slots: Vec<usize> = free
        .iter()
        .map(|&component| 3 * node.node + component)
        .collect();
    let tangents = match free.len() {
        3 => {
            let first = normalised(&cross_linear(&axis_vector(axis), &node.normal));
            let second = cross_linear(&node.normal, &first);
            vec![first, second]
        }
        2 => {
            let held = (0..3)
                .find(|component| !free.contains(component))
                .unwrap_or(axis);
            vec![normalised(&cross_linear(&axis_vector(held), &node.normal))]
        }
        _ => Vec::new(),
    };
    SlaveFrame { slots, tangents }
}

/// The coordinate axis least aligned with `normal`, which the tangents are
/// built on.
fn least_aligned(normal: [f64; 3]) -> usize {
    (0..3)
        .min_by(|&first, &second| normal[first].abs().total_cmp(&normal[second].abs()))
        .unwrap_or(0)
}

fn frame_axis(
    frame_axes: &BTreeMap<ConditionKey, usize>,
    key: ConditionKey,
) -> Result<usize, FemError> {
    frame_axes
        .get(&key)
        .copied()
        .ok_or_else(|| FemError::NonlinearInput {
            reason: format!("slave node {} has no tangent frame (internal error)", key.0),
        })
}

/// The rows and tangents of a node with the closed `conditions` (see
/// [`SlaveFrame`]): with one, as [`slave_frame`]; with several, their gap
/// rows on the first of the node's free DOFs, and on the rest the tangent
/// across both normals where two conditions leave a free direction.
///
/// # Errors
/// [`FemError::Contact`] for more closed conditions than the supports leave
/// the node free directions.
fn node_frame(
    conditions: &[&Contacting],
    frame_axes: &BTreeMap<ConditionKey, usize>,
    supports: &Dirichlet,
) -> Result<SlaveFrame, FemError> {
    let first = conditions[0];
    if conditions.len() == 1 {
        return Ok(slave_frame(
            first,
            frame_axis(frame_axes, first.key())?,
            supports,
        ));
    }
    let slots: Vec<usize> = (0..3)
        .filter(|&component| supports.value(3 * first.node + component).is_none())
        .map(|component| 3 * first.node + component)
        .collect();
    if conditions.len() > slots.len() {
        return Err(contact_error(format!(
            "node {} holds {} contact conditions but its supports leave it {} free directions",
            first.node,
            conditions.len(),
            slots.len()
        )));
    }
    let tangents = if conditions.len() == 2 && slots.len() == 3 {
        vec![normalised(&cross_linear(
            &conditions[0].normal,
            &conditions[1].normal,
        ))]
    } else {
        Vec::new()
    };
    Ok(SlaveFrame { slots, tangents })
}

/// The closed conditions of each node, as indices into `nodes` (sorted by
/// key, so by node), node by node.
fn closed_groups(nodes: &[Contacting], closed: &[bool]) -> Vec<Vec<usize>> {
    let mut groups: Vec<Vec<usize>> = Vec::new();
    for (index, node) in nodes.iter().enumerate() {
        if !closed[index] {
            continue;
        }
        match groups.last_mut() {
            Some(group) if nodes[group[0]].node == node.node => group.push(index),
            _ => groups.push(vec![index]),
        }
    }
    groups
}

/// The normals' Gram matrix H, Hₐᵦ = nₐ · nᵦ, of a node's closed conditions
/// and its inverse.
///
/// # Errors
/// [`FemError::Contact`] where the supports have left the normals dependent.
fn normal_gram(conditions: &[&Contacting]) -> Result<NormalGram, FemError> {
    let normals: Vec<[f64; 3]> = conditions
        .iter()
        .map(|condition| condition.normal_value())
        .collect();
    let gram: Vec<Vec<f64>> = normals
        .iter()
        .map(|lhs| normals.iter().map(|rhs| dot(*lhs, *rhs)).collect())
        .collect();
    let inverse = small_inverse(&gram).ok_or_else(|| {
        contact_error(format!(
            "the supports at node {} leave its contact normals dependent",
            conditions[0].node
        ))
    })?;
    Ok((normals, inverse))
}

/// Linked conditions (indices into the nodes) and the inverse of their S.
type LinkedSet = (Vec<usize>, Vec<Vec<f64>>);

/// The root of `index`'s set in the union–find forest `root` (a parent per
/// member, a root its own), with `index` hung on it directly.
fn set_root(root: &mut BTreeMap<usize, usize>, index: usize) -> usize {
    let mut at = index;
    while let Some(&up) = root.get(&at) {
        if up == at {
            break;
        }
        at = up;
    }
    root.insert(index, at);
    at
}

/// The closed conditions' pressures, solved together: on a slave node j
/// that is also a master of other closed conditions (an edge two contacts
/// share, held the other way round), their pushes reach j too. Each closed
/// condition a of j is measured along its dual direction dₐ (dₐ · nᵦ = δₐᵦ
/// over j's closed normals, dₐ = Σᵦ (H⁻¹)ₐᵦ nᵦ), where it holds j's
/// balance: dₐ · (rⱼ − Σₖ pₖ Gₖⱼ) = 0, with Gₖⱼ = Dₖ nₖ on k's slave node and
/// −Mₖⱼ nₖ on k's masters. So S p = b with Sₐₐ = Dₐ,
/// Sₐₖ = −Mₖⱼ (dₐ · nₖ) and bₐ = dₐ · rⱼ, one small system per set of
/// conditions so linked; without a link pₐ = dₐ · rⱼ / Dₐ. The small-sliding
/// contact solves its forces the same way (`ContactCg`'s `closed_forces`).
struct ClosedPressures {
    groups: Vec<Vec<usize>>,
    /// The group of each closed slave node.
    group_of: BTreeMap<usize, usize>,
    /// dₐ of each closed condition, by index into the nodes.
    duals: BTreeMap<usize, [f64; 3]>,
    /// Each link: (a, k, position of a's node among k's masters).
    links: Vec<(usize, usize, usize)>,
    /// Each linked set of conditions with the inverse of its S; a condition
    /// in none stands alone.
    components: Vec<LinkedSet>,
}

impl ClosedPressures {
    /// # Errors
    /// [`FemError::Contact`] where the supports leave a node's normals
    /// dependent, or where linked conditions hold the same motion.
    fn new(nodes: &[Contacting], closed: &[bool]) -> Result<Self, FemError> {
        let groups = closed_groups(nodes, closed);
        let mut group_of = BTreeMap::new();
        let mut duals = BTreeMap::new();
        for (position, group) in groups.iter().enumerate() {
            group_of.insert(nodes[group[0]].node, position);
            let conditions: Vec<&Contacting> = group.iter().map(|&index| &nodes[index]).collect();
            let (normals, inverse) = normal_gram(&conditions)?;
            for (&index, row) in group.iter().zip(&inverse) {
                let dual: [f64; 3] = std::array::from_fn(|axis| {
                    row.iter()
                        .zip(&normals)
                        .map(|(entry, normal)| entry * normal[axis])
                        .sum()
                });
                duals.insert(index, dual);
            }
        }
        let mut links = Vec::new();
        for group in &groups {
            for &pushing in group {
                for (position, master) in nodes[pushing].masters.iter().enumerate() {
                    if let Some(&reached) = group_of.get(master) {
                        links.extend(
                            groups[reached]
                                .iter()
                                .map(|&index| (index, pushing, position)),
                        );
                    }
                }
            }
        }
        let components = Self::components(nodes, &links, &duals)?;
        Ok(Self {
            groups,
            group_of,
            duals,
            links,
            components,
        })
    }

    /// The linked sets of conditions and the inverses of their S.
    fn components(
        nodes: &[Contacting],
        links: &[(usize, usize, usize)],
        duals: &BTreeMap<usize, [f64; 3]>,
    ) -> Result<Vec<LinkedSet>, FemError> {
        let mut root: BTreeMap<usize, usize> = BTreeMap::new();
        for &(measured, pushing, _) in links {
            root.entry(measured).or_insert(measured);
            root.entry(pushing).or_insert(pushing);
            let (lhs, rhs) = (set_root(&mut root, measured), set_root(&mut root, pushing));
            root.insert(lhs, rhs);
        }
        let mut members: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
        let linked: Vec<usize> = root.keys().copied().collect();
        for index in linked {
            let top = set_root(&mut root, index);
            members.entry(top).or_default().push(index);
        }
        members
            .into_values()
            .map(|component| {
                let place: BTreeMap<usize, usize> = component
                    .iter()
                    .enumerate()
                    .map(|(position, &index)| (index, position))
                    .collect();
                let mut matrix = vec![vec![0.0; component.len()]; component.len()];
                for (position, &index) in component.iter().enumerate() {
                    matrix[position][position] = nodes[index].diagonal.value;
                }
                for &(measured, pushing, master) in links {
                    if let (Some(&row), Some(&column)) = (place.get(&measured), place.get(&pushing))
                    {
                        matrix[row][column] -= nodes[pushing].coupling[master].value
                            * dot(duals[&measured], nodes[pushing].normal_value());
                    }
                }
                let inverse = small_inverse(&matrix).ok_or_else(|| {
                    let held: Vec<usize> =
                        component.iter().map(|&index| nodes[index].node).collect();
                    contact_error(format!(
                        "the contact pressures of nodes {held:?} cannot be told apart: their \
                         conditions hold the same motion (internal error)"
                    ))
                })?;
                Ok((component, inverse))
            })
            .collect()
    }

    /// The pressure of each condition (zero where open) out of `residual`.
    fn values(&self, nodes: &[Contacting], residual: &[f64]) -> Vec<f64> {
        let mut pressure = vec![0.0; nodes.len()];
        for (&index, dual) in &self.duals {
            let node = nodes[index].node;
            let measured: f64 = (0..3)
                .map(|axis| dual[axis] * residual[3 * node + axis])
                .sum();
            pressure[index] = measured / nodes[index].diagonal.value;
        }
        for (component, inverse) in &self.components {
            let measured: Vec<f64> = component
                .iter()
                .map(|&index| pressure[index] * nodes[index].diagonal.value)
                .collect();
            for (&index, row) in component.iter().zip(inverse) {
                pressure[index] = row
                    .iter()
                    .zip(&measured)
                    .map(|(entry, value)| entry * value)
                    .sum();
            }
        }
        pressure
    }

    /// Each closed condition's pressure and its derivative, by index into
    /// the nodes. Differentiating Dₐ pₐ = dₐ · r̃ⱼ, with r̃ⱼ = rⱼ +
    /// Σₖ pₖ Mₖⱼ nₖ the force the node's own conditions hold, gives
    /// S ∂p = Dₐ ∂p̃ₐ + Σₖ pₖ ((dₐ · nₖ) ∂Mₖⱼ + Mₖⱼ dₐ · ∂nₖ), where ∂p̃ₐ is the
    /// derivative [`group_pressure_terms`] takes at r̃ⱼ with ∂r̃ⱼ = −Kⱼ.
    ///
    /// # Errors
    /// As [`normal_gram`].
    fn terms(
        &self,
        nodes: &[Contacting],
        residual: &[f64],
        tangent: &CsrMatrix,
    ) -> Result<BTreeMap<usize, PressureTerm>, FemError> {
        let pressure = self.values(nodes, residual);
        let mut held: BTreeMap<usize, [f64; 3]> = self
            .group_of
            .keys()
            .map(|&node| {
                (
                    node,
                    [
                        residual[3 * node],
                        residual[3 * node + 1],
                        residual[3 * node + 2],
                    ],
                )
            })
            .collect();
        for group in &self.groups {
            for &pushing in group {
                let normal = nodes[pushing].normal_value();
                for (master, coupling) in
                    nodes[pushing].masters.iter().zip(&nodes[pushing].coupling)
                {
                    if let Some(force) = held.get_mut(master) {
                        for axis in 0..3 {
                            force[axis] += pressure[pushing] * coupling.value * normal[axis];
                        }
                    }
                }
            }
        }
        let mut terms: BTreeMap<usize, PressureTerm> = BTreeMap::new();
        for group in &self.groups {
            let force = held[&nodes[group[0]].node];
            for (&index, (_, gradient)) in group
                .iter()
                .zip(group_pressure_terms(nodes, group, force, tangent)?)
            {
                let diagonal = nodes[index].diagonal.value;
                let scaled = gradient
                    .into_iter()
                    .map(|(dof, value)| (dof, diagonal * value))
                    .collect();
                terms.insert(index, (pressure[index], scaled));
            }
        }
        for &(measured, pushing, master) in &self.links {
            let dual = self.duals[&measured];
            let pushing_node = &nodes[pushing];
            let coupling = &pushing_node.coupling[master];
            let along = dot(dual, pushing_node.normal_value());
            let gradient = &mut terms
                .get_mut(&measured)
                .ok_or_else(|| {
                    contact_error(String::from(
                        "a linked condition has no pressure (internal error)",
                    ))
                })?
                .1;
            for &(dof, derivative) in &coupling.gradient {
                *gradient.entry(dof).or_default() += pressure[pushing] * along * derivative;
            }
            for (axis, component) in pushing_node.normal.iter().enumerate() {
                for &(dof, derivative) in &component.gradient {
                    *gradient.entry(dof).or_default() +=
                        pressure[pushing] * coupling.value * dual[axis] * derivative;
                }
            }
        }
        // ∂p = S⁻¹ (the right-hand sides above); alone, S = Dₐ.
        let mut solved: BTreeMap<usize, PressureTerm> = BTreeMap::new();
        for (component, inverse) in &self.components {
            for (&index, row) in component.iter().zip(inverse) {
                let mut gradient: BTreeMap<usize, f64> = BTreeMap::new();
                for (entry, other) in row.iter().zip(component) {
                    for (&dof, &value) in &terms[other].1 {
                        *gradient.entry(dof).or_default() += entry * value;
                    }
                }
                solved.insert(index, (pressure[index], gradient));
            }
        }
        for (index, (_, gradient)) in &mut terms {
            if let Some((_, linked)) = solved.remove(index) {
                *gradient = linked;
            } else {
                let diagonal = nodes[*index].diagonal.value;
                for derivative in gradient.values_mut() {
                    *derivative /= diagonal;
                }
            }
        }
        Ok(terms)
    }
}

/// Each closed condition of `group` with its pressure and the pressure's
/// derivative ∂p: from H q = b, bₐ = nₐ · rⱼ, ∂q = H⁻¹ (∂b − ∂H q) with
/// ∂bₐ = rⱼ · ∂nₐ − nₐ · Kⱼ (r = f − f₍int₎) and ∂Hₐᵦ = ∂nₐ · nᵦ + nₐ · ∂nᵦ;
/// then pₐ = qₐ / Dₐ, ∂pₐ = ∂qₐ / Dₐ − pₐ ∂Dₐ / Dₐ.
///
/// # Errors
/// As [`normal_gram`].
fn group_pressure_terms(
    nodes: &[Contacting],
    group: &[usize],
    force: [f64; 3],
    tangent: &CsrMatrix,
) -> Result<Vec<PressureTerm>, FemError> {
    let conditions: Vec<&Contacting> = group.iter().map(|&index| &nodes[index]).collect();
    let node = conditions[0].node;
    let (normals, inverse) = normal_gram(&conditions)?;
    let along: Vec<f64> = normals.iter().map(|normal| dot(*normal, force)).collect();
    let shares: Vec<f64> = inverse
        .iter()
        .map(|row| {
            row.iter()
                .zip(&along)
                .map(|(entry, value)| entry * value)
                .sum()
        })
        .collect();
    // Σᵦ nᵦ qᵦ, which ∂nₐ meets in ∂H q.
    let carried: [f64; 3] = std::array::from_fn(|axis| {
        normals
            .iter()
            .zip(&shares)
            .map(|(normal, share)| normal[axis] * share)
            .sum()
    });
    // ∂bₐ − (∂H q)ₐ for each condition.
    let rhs: Vec<BTreeMap<usize, f64>> = conditions
        .iter()
        .zip(&normals)
        .map(|(condition, normal)| {
            let mut gradient: BTreeMap<usize, f64> = BTreeMap::new();
            for (axis, component) in condition.normal.iter().enumerate() {
                for &(dof, derivative) in &component.gradient {
                    *gradient.entry(dof).or_default() += (force[axis] - carried[axis]) * derivative;
                }
                let range = tangent.row_range(3 * node + axis);
                for (&column, &value) in tangent.columns()[range.clone()]
                    .iter()
                    .zip(&tangent.values()[range])
                {
                    *gradient.entry(column as usize).or_default() -= normal[axis] * value;
                }
            }
            // −nₐ · Σᵦ qᵦ ∂nᵦ.
            for (other, &share) in conditions.iter().zip(&shares) {
                for (axis, component) in other.normal.iter().enumerate() {
                    for &(dof, derivative) in &component.gradient {
                        *gradient.entry(dof).or_default() -= normal[axis] * share * derivative;
                    }
                }
            }
            gradient
        })
        .collect();
    Ok(conditions
        .iter()
        .enumerate()
        .map(|(row, condition)| {
            let diagonal = condition.diagonal.value;
            let pressure = shares[row] / diagonal;
            let mut gradient: BTreeMap<usize, f64> = BTreeMap::new();
            for (entry, part) in inverse[row].iter().zip(&rhs) {
                for (&dof, &value) in part {
                    *gradient.entry(dof).or_default() += entry * value / diagonal;
                }
            }
            for &(dof, derivative) in &condition.diagonal.gradient {
                *gradient.entry(dof).or_default() -= pressure * derivative / diagonal;
            }
            (pressure, gradient)
        })
        .collect())
}

/// The inverse of the small square `matrix` by Gauss–Jordan elimination
/// with partial pivoting; `None` where it is singular to round-off.
fn small_inverse(matrix: &[Vec<f64>]) -> Option<Vec<Vec<f64>>> {
    let size = matrix.len();
    let scale = matrix
        .iter()
        .flatten()
        .map(|value| value.abs())
        .fold(0.0, f64::max);
    let mut work: Vec<Vec<f64>> = matrix
        .iter()
        .enumerate()
        .map(|(row, values)| {
            let mut extended = values.clone();
            extended.extend((0..size).map(|col| if col == row { 1.0 } else { 0.0 }));
            extended
        })
        .collect();
    for col in 0..size {
        let pivot = (col..size)
            .max_by(|&lhs, &rhs| work[lhs][col].abs().total_cmp(&work[rhs][col].abs()))?;
        if work[pivot][col].abs() <= f64::EPSILON * scale * count_as_f64(size) {
            return None;
        }
        work.swap(col, pivot);
        let lead = work[col][col];
        for value in &mut work[col] {
            *value /= lead;
        }
        let pivot_row = work[col].clone();
        for (row, values) in work.iter_mut().enumerate() {
            if row == col {
                continue;
            }
            let factor = values[col];
            for (value, &lead) in values.iter_mut().zip(&pivot_row) {
                *value -= factor * lead;
            }
        }
    }
    Some(work.into_iter().map(|row| row[size..].to_vec()).collect())
}

/// Add a pair's share of a node to its `conditions`: merged into one whose
/// normal agrees, else as a condition of its own where its normal is
/// independent of theirs, else in place of the condition it is closest to
/// if it is the larger share. Returns whether it was merged or the first.
fn add_share(conditions: &mut Vec<Contacting>, share: Contacting) -> bool {
    if conditions.is_empty() {
        conditions.push(share);
        return true;
    }
    let normal = share.normal_value();
    if let Some(same) = conditions
        .iter_mut()
        .find(|condition| dot(condition.normal_value(), normal) >= SAME_SURFACE)
    {
        *same = merged(same, &share);
        return true;
    }
    if independent_of(conditions, normal) {
        conditions.push(share);
        return false;
    }
    if let Some(closest) = conditions.iter_mut().max_by(|first, second| {
        dot(first.normal_value(), normal).total_cmp(&dot(second.normal_value(), normal))
    }) {
        if share.diagonal.value > closest.diagonal.value {
            *closest = share;
        }
    }
    false
}

/// Whether a node with `conditions` can hold one more with the unit
/// `normal`: it has fewer than three, and each normal, `normal` last, is at
/// least [`SAME_SURFACE`]'s angle away from the span of those before it.
fn independent_of(conditions: &[Contacting], normal: [f64; 3]) -> bool {
    if conditions.len() >= 3 {
        return false;
    }
    let normals: Vec<[f64; 3]> = conditions
        .iter()
        .map(Contacting::normal_value)
        .chain([normal])
        .collect();
    orthonormal_span(&normals, (1.0 - SAME_SURFACE * SAME_SURFACE).sqrt()).is_some()
}

/// Each condition's normal force Pⱼ = pⱼ Dⱼⱼ at the `pressure` of each.
fn condition_forces(nodes: &[Contacting], pressure: &[f64]) -> Vec<f64> {
    nodes
        .iter()
        .zip(pressure)
        .map(|(node, &pressure)| node.force(pressure))
        .collect()
}

/// The largest magnitude among `values`, zero for none.
fn largest(values: &[f64]) -> f64 {
    values.iter().map(|value| value.abs()).fold(0.0, f64::max)
}

/// One node's two shares of one surface as one condition, as one contact
/// over both would integrate it: D and each master's M summed, the normal
/// the D-weighted mean of theirs, held by the pair of the larger share.
fn merged(first: &Contacting, second: &Contacting) -> Contacting {
    let diagonal = combination(&[(1.0, &first.diagonal), (1.0, &second.diagonal)]);
    let mut coupling: BTreeMap<usize, Linear> = BTreeMap::new();
    for share in [first, second] {
        for (&master, value) in share.masters.iter().zip(&share.coupling) {
            let summed = match coupling.get(&master) {
                Some(before) => combination(&[(1.0, before), (1.0, value)]),
                None => value.clone(),
            };
            coupling.insert(master, summed);
        }
    }
    let weighted: [Linear; 3] = std::array::from_fn(|axis| {
        combination(&[
            (1.0, &product(&first.diagonal, &first.normal[axis])),
            (1.0, &product(&second.diagonal, &second.normal[axis])),
        ])
    });
    let larger = if second.diagonal.value > first.diagonal.value {
        second
    } else {
        first
    };
    let mut covers: Vec<usize> = first.covers.iter().chain(&second.covers).copied().collect();
    covers.sort_unstable();
    covers.dedup();
    Contacting {
        node: first.node,
        pair: larger.pair,
        reversed: false,
        covers,
        diagonal,
        support: first.support + second.support,
        masters: coupling.keys().copied().collect(),
        coupling: coupling.into_values().collect(),
        normal: normalised(&weighted),
        weighted_gap: larger.weighted_gap.clone(),
    }
}

/// Let `condition` follow only the masters `followed` marks, each other
/// master's Mⱼₖ handed to them as the combination of them that has its
/// place at the undeformed `points` ([`handover`]); its coefficients do not
/// depend on the displacement, so the derivative is the same combination.
/// Returns whether the condition stays: not where the kept masters hold
/// less than [`KEPT_WEIGHT`] of the weights.
fn follow_only(condition: &mut Contacting, followed: &[bool], points: &[[f64; 3]]) -> bool {
    let total: f64 = condition.coupling.iter().map(|value| value.value).sum();
    let held: f64 = condition
        .coupling
        .iter()
        .zip(followed)
        .filter(|(_, &kept)| kept)
        .map(|(value, _)| value.value)
        .sum();
    let kept: Vec<usize> = condition
        .masters
        .iter()
        .zip(followed)
        .filter(|(_, &kept)| kept)
        .map(|(&master, _)| master)
        .collect();
    if kept.is_empty() || held < KEPT_WEIGHT * total {
        return false;
    }
    let (kept_values, left_values): (Vec<_>, Vec<_>) = condition
        .masters
        .iter()
        .zip(&condition.coupling)
        .zip(followed)
        .partition(|(_, &kept)| kept);
    let left: Vec<usize> = left_values.iter().map(|((&master, _), _)| master).collect();
    let coefficients = handover(condition.normal_value(), &kept, &left, points);
    let coupling: Vec<Linear> = kept_values
        .iter()
        .enumerate()
        .map(|(column, ((_, value), _))| {
            let mut terms: Vec<(f64, &Linear)> = vec![(1.0, *value)];
            terms.extend(
                left_values
                    .iter()
                    .zip(&coefficients)
                    .map(|(((_, dropped), _), combination)| (combination[column], *dropped)),
            );
            combination(&terms)
        })
        .collect();
    condition.masters = kept;
    condition.coupling = coupling;
    true
}

/// kⱼ: the mean of the solid tangent's diagonal over a node's DOFs, the
/// scale that turns its gap row into a force.
///
/// # Errors
/// [`FemError::Contact`] for a node without stiffness: no element holds it,
/// so it cannot be on a contact surface.
fn node_stiffness(tangent: &CsrMatrix, node: usize) -> Result<f64, FemError> {
    let mean = (0..3)
        .map(|axis| tangent.diagonal(3 * node + axis).abs())
        .sum::<f64>()
        / 3.0;
    if mean > 0.0 && mean.is_finite() {
        Ok(mean)
    } else {
        Err(contact_error(format!(
            "contact node {node} has no stiffness (tangent diagonal {mean}) — is it on an \
             element?"
        )))
    }
}

/// A matrix row by row, as (column, value) entries.
type Rows = Vec<Vec<(usize, f64)>>;

/// Φ, and A row by row.
type Condensed = (Vec<f64>, Rows);

/// Φ and the rows of A = −∂Φ/∂u (see the module notes) for the contact
/// `nodes`, `closed` saying which are, each gap row scaled by its node's
/// kⱼ in `gap_stiffnesses` and its tangents built on its axis in `frame_axes`,
/// at the out-of-balance force
/// `residual` and solid tangent `tangent`; at the DOFs `supports`
/// prescribes, Φ is zero and A's row the identity.
fn condensed(
    nodes: &[Contacting],
    closed: &[bool],
    (gap_stiffnesses, frame_axes): (&BTreeMap<ConditionKey, f64>, &BTreeMap<ConditionKey, usize>),
    residual: &[f64],
    tangent: &CsrMatrix,
    supports: &Dirichlet,
) -> Result<Condensed, FemError> {
    let count = tangent.rows();
    let mut rows: Rows = (0..count)
        .map(|row| {
            let range = tangent.row_range(row);
            tangent.columns()[range.clone()]
                .iter()
                .zip(&tangent.values()[range])
                .map(|(&column, &value)| (column as usize, value))
                .collect()
        })
        .collect();
    let mut phi = residual.to_vec();
    let pressures = ClosedPressures::new(nodes, closed)?;
    for (index, (pressure, gradient)) in pressures.terms(nodes, residual, tangent)? {
        add_pressure_terms(&nodes[index], pressure, &gradient, &mut phi, &mut rows);
    }
    let groups = pressures.groups;
    // The closed slave nodes' own rows replace what the loop above wrote
    // there.
    for group in &groups {
        let conditions: Vec<&Contacting> = group.iter().map(|&index| &nodes[index]).collect();
        let frame = node_frame(&conditions, frame_axes, supports)?;
        let stiffnesses: Vec<f64> = conditions
            .iter()
            .map(|condition| gap_stiffness(gap_stiffnesses, condition.key()))
            .collect::<Result<_, _>>()?;
        set_slave_rows(&conditions, &frame, &stiffnesses, &mut phi, &mut rows);
    }
    for (dof, _) in supports.prescribed() {
        phi[dof] = 0.0;
        rows[dof] = vec![(dof, 1.0)];
    }
    Ok((phi, rows))
}

/// A closed condition's share of Φ = r − p·G and of A outside its own
/// rows, its pressure p and ∂p given: −p·G on its slave and masters, and
/// A += G ⊗ ∂p + p ∂G.
fn add_pressure_terms(
    node: &Contacting,
    pressure: f64,
    pressure_gradient: &BTreeMap<usize, f64>,
    phi: &mut [f64],
    rows: &mut Rows,
) {
    let normal = node.normal_value();
    let diagonal = node.diagonal.value;
    let direction = node.force_direction();
    for &(dof, value) in &direction {
        phi[dof] -= pressure * value;
    }
    // A += G ⊗ ∂p.
    for &(row, value) in &direction {
        rows[row].extend(
            pressure_gradient
                .iter()
                .map(|(&column, &derivative)| (column, value * derivative)),
        );
    }
    // A += p ∂G: on the slave p (nₐ dD + D dnₐ), on master k
    // −p (nₐ dMₖ + Mₖ dnₐ).
    for (axis, component) in node.normal.iter().enumerate() {
        let row = &mut rows[3 * node.node + axis];
        for &(dof, derivative) in &node.diagonal.gradient {
            row.push((dof, pressure * normal[axis] * derivative));
        }
        for &(dof, derivative) in &component.gradient {
            row.push((dof, pressure * diagonal * derivative));
        }
        for (&master, value) in node.masters.iter().zip(&node.coupling) {
            let row = &mut rows[3 * master + axis];
            for &(dof, derivative) in &value.gradient {
                row.push((dof, -pressure * normal[axis] * derivative));
            }
            for &(dof, derivative) in &component.gradient {
                row.push((dof, -pressure * value.value * derivative));
            }
        }
    }
}

/// A node's own rows (see [`SlaveFrame`]) for its closed `conditions`: each
/// one's gap times its stiffness in `stiffnesses`, and the balance Φⱼ
/// along each tangent, with their rows of A: −k ∂g, and −∂(t·Φⱼ) =
/// −Φⱼ·∂t + tᵀAⱼ. Φⱼ and Aⱼ are what `phi` and `rows` hold on the node
/// before: r less every closed condition's push, its own (normal to the
/// tangents) and those of conditions it is a master of.
fn set_slave_rows(
    conditions: &[&Contacting],
    frame: &SlaveFrame,
    stiffnesses: &[f64],
    phi: &mut [f64],
    rows: &mut Rows,
) {
    let node = conditions[0].node;
    let balance: [f64; 3] = std::array::from_fn(|axis| phi[3 * node + axis]);
    let balance_rows: [Vec<(usize, f64)>; 3] =
        std::array::from_fn(|axis| rows[3 * node + axis].clone());
    set_slave_balance(conditions, frame, stiffnesses, phi);
    for ((condition, &stiffness), &slot) in conditions.iter().zip(stiffnesses).zip(&frame.slots) {
        rows[slot] = condition
            .gap_gradient()
            .into_iter()
            .map(|(dof, derivative)| (dof, -stiffness * derivative))
            .collect();
    }
    for (tangent_vector, &slot) in frame.tangents.iter().zip(&frame.slots[conditions.len()..]) {
        let mut row: Vec<(usize, f64)> = Vec::new();
        for (axis, component) in tangent_vector.iter().enumerate() {
            row.extend(
                component
                    .gradient
                    .iter()
                    .map(|&(dof, derivative)| (dof, -balance[axis] * derivative)),
            );
            row.extend(
                balance_rows[axis]
                    .iter()
                    .map(|&(column, value)| (column, component.value * value)),
            );
        }
        rows[slot] = row;
    }
}

/// The share of Φ on a node's own rows, as [`set_slave_rows`] writes it:
/// each closed condition's gap times its stiffness in `stiffnesses`,
/// and along each tangent the balance `phi` holds on the node before.
fn set_slave_balance(
    conditions: &[&Contacting],
    frame: &SlaveFrame,
    stiffnesses: &[f64],
    phi: &mut [f64],
) {
    let node = conditions[0].node;
    let balance: [f64; 3] = std::array::from_fn(|axis| phi[3 * node + axis]);
    for ((condition, &stiffness), &slot) in conditions.iter().zip(stiffnesses).zip(&frame.slots) {
        phi[slot] = stiffness * condition.gap();
    }
    for (tangent_vector, &slot) in frame.tangents.iter().zip(&frame.slots[conditions.len()..]) {
        phi[slot] = (0..3)
            .map(|axis| tangent_vector[axis].value * balance[axis])
            .sum();
    }
}

/// Φ of [`condensed`] without A, which needs no tangent: the closed
/// conditions' pressures out of `residual`, their pushes taken out of it,
/// and the closed slave nodes' own rows.
fn condensed_balance(
    nodes: &[Contacting],
    closed: &[bool],
    (gap_stiffnesses, frame_axes): (&BTreeMap<ConditionKey, f64>, &BTreeMap<ConditionKey, usize>),
    residual: &[f64],
    supports: &Dirichlet,
) -> Result<Vec<f64>, FemError> {
    let pressures = ClosedPressures::new(nodes, closed)?;
    let mut phi = residual.to_vec();
    for (node, pressure) in nodes.iter().zip(pressures.values(nodes, residual)) {
        if pressure != 0.0 {
            for (dof, value) in node.force_direction() {
                phi[dof] -= pressure * value;
            }
        }
    }
    for group in &pressures.groups {
        let conditions: Vec<&Contacting> = group.iter().map(|&index| &nodes[index]).collect();
        let frame = node_frame(&conditions, frame_axes, supports)?;
        let stiffnesses: Vec<f64> = conditions
            .iter()
            .map(|condition| gap_stiffness(gap_stiffnesses, condition.key()))
            .collect::<Result<_, _>>()?;
        set_slave_balance(&conditions, &frame, &stiffnesses, &mut phi);
    }
    for (dof, _) in supports.prescribed() {
        phi[dof] = 0.0;
    }
    Ok(phi)
}

fn gap_stiffness(
    gap_stiffnesses: &BTreeMap<ConditionKey, f64>,
    key: ConditionKey,
) -> Result<f64, FemError> {
    gap_stiffnesses
        .get(&key)
        .copied()
        .ok_or_else(|| FemError::NonlinearInput {
            reason: format!("slave node {} has no gap scale (internal error)", key.0),
        })
}

/// A closed slave node as the preconditioner sees it: its rows (gap first,
/// then the tangents'), its normal and tangents at the iterate, and kⱼ.
struct FrozenFrame {
    node: usize,
    /// The normal and stiffness kⱼ of each closed condition, on the first
    /// slots in that order.
    normals: Vec<[f64; 3]>,
    stiffnesses: Vec<f64>,
    tangents: Vec<[f64; 3]>,
    slots: Vec<usize>,
}

/// The preconditioner of the condensed system (see the module notes): the
/// closed nodes' gaps frozen as linear constraints, the solid tangent
/// reduced by them and preconditioned by one sweep of the chosen
/// preconditioner.
struct FrozenContact {
    system: Box<dyn Preconditioner>,
    reduction: CoupledReduction,
    /// The reduced unknowns the supports and constraints hold.
    held: Vec<bool>,
    stiffness: CsrMatrix,
    /// Each node's rows, normals, tangents and stiffnesses kⱼ.
    closed: Vec<FrozenFrame>,
    supported: Vec<bool>,
}

impl FrozenContact {
    fn new(
        mesh: &TetMesh,
        stiffness: CsrMatrix,
        constraints: &[NormalConstraint],
        closed: Vec<FrozenFrame>,
        supports: &Dirichlet,
        preconditioner: PreconditionerChoice,
    ) -> Result<Self, FemError> {
        let (dofs, _): (Vec<u32>, Vec<f64>) = supports
            .prescribed()
            .map(|(dof, value)| (index_as_u32(wide_dof(dof)), value))
            .unzip();
        let zeros = vec![0.0; dofs.len()];
        let PreparedMixed {
            prepared,
            reduction,
            ..
        } = prepare_constrained_static(
            mesh,
            &stiffness,
            &[],
            constraints,
            &dofs,
            &zeros,
            &vec![0.0; DOFS_PER_NODE * mesh.node_count()],
            preconditioner,
        )?;
        let (_, held) = constrained_reduction(mesh, &[], constraints, &dofs, &zeros)?;
        let mut supported = vec![false; stiffness.rows()];
        for (dof, _) in supports.prescribed() {
            supported[dof] = true;
        }
        Ok(Self {
            system: prepared.system,
            reduction,
            held,
            stiffness,
            closed,
            supported,
        })
    }
}

impl Preconditioning for FrozenContact {
    fn apply(&mut self, input: &[f64], output: &mut [f64]) -> Result<(), FemError> {
        let count = input.len();
        let mut offsets = vec![0.0; count];
        let mut tangential = input.to_vec();
        for frame in &self.closed {
            // The offset δ with nₐ · δ = gₐ / kₐ on each closed condition.
            let count = frame.normals.len();
            let wanted: Vec<f64> = frame.slots[..count]
                .iter()
                .zip(&frame.stiffnesses)
                .map(|(&slot, stiffness)| input[slot] / stiffness)
                .collect();
            let gram: Vec<Vec<f64>> = frame
                .normals
                .iter()
                .map(|lhs| frame.normals.iter().map(|rhs| dot(*lhs, *rhs)).collect())
                .collect();
            let inverse = small_inverse(&gram).ok_or_else(|| {
                contact_error(format!(
                    "the contact normals at node {} are dependent",
                    frame.node
                ))
            })?;
            let mut along_tangents = [0.0; 3];
            for (tangent, &slot) in frame.tangents.iter().zip(&frame.slots[count..]) {
                for axis in 0..3 {
                    along_tangents[axis] += tangent[axis] * input[slot];
                }
            }
            for axis in 0..3 {
                offsets[3 * frame.node + axis] = frame
                    .normals
                    .iter()
                    .zip(&inverse)
                    .map(|(normal, row)| {
                        normal[axis]
                            * row
                                .iter()
                                .zip(&wanted)
                                .map(|(entry, value)| entry * value)
                                .sum::<f64>()
                    })
                    .sum();
                tangential[3 * frame.node + axis] = along_tangents[axis];
            }
        }
        let mut pushed = vec![0.0; count];
        self.stiffness.mul_vec(&offsets, &mut pushed);
        for ((value, push), &supported) in tangential.iter_mut().zip(&pushed).zip(&self.supported) {
            *value = if supported { 0.0 } else { *value - push };
        }
        let mut reduced = self.reduction.reduce(&widen(&tangential))?;
        for (value, &held) in reduced.iter_mut().zip(&self.held) {
            if held {
                *value = 0.0;
            }
        }
        let mut solved = vec![0.0; reduced.len()];
        self.system.apply(&reduced, &mut solved);
        let full = translations(&self.reduction.expand(&solved));
        for (((out, value), offset), &supported) in output
            .iter_mut()
            .zip(&full)
            .zip(&offsets)
            .zip(&self.supported)
        {
            *out = if supported { 0.0 } else { value + offset };
        }
        Ok(())
    }
}

/// A 3-per-node DOF in the 6-per-node numbering of the coupled reduction.
fn wide_dof(dof: usize) -> usize {
    DOFS_PER_NODE * (dof / 3) + dof % 3
}

fn widen(values: &[f64]) -> Vec<f64> {
    values
        .chunks(3)
        .flat_map(|node| [node[0], node[1], node[2], 0.0, 0.0, 0.0])
        .collect()
}

fn sub(lhs: [f64; 3], rhs: [f64; 3]) -> [f64; 3] {
    [lhs[0] - rhs[0], lhs[1] - rhs[1], lhs[2] - rhs[2]]
}

fn dot(lhs: [f64; 3], rhs: [f64; 3]) -> f64 {
    lhs[0] * rhs[0] + lhs[1] * rhs[1] + lhs[2] * rhs[2]
}

fn cross(lhs: [f64; 3], rhs: [f64; 3]) -> [f64; 3] {
    [
        lhs[1] * rhs[2] - lhs[2] * rhs[1],
        lhs[2] * rhs[0] - lhs[0] * rhs[2],
        lhs[0] * rhs[1] - lhs[1] * rhs[0],
    ]
}

/// x · y.
fn inner(lhs: &[f64], rhs: &[f64]) -> f64 {
    lhs.iter().zip(rhs).map(|(left, right)| left * right).sum()
}

/// ‖x‖.
fn norm(values: &[f64]) -> f64 {
    inner(values, values).sqrt()
}

/// ‖x − y‖.
fn distance(lhs: &[f64], rhs: &[f64]) -> f64 {
    lhs.iter()
        .zip(rhs)
        .map(|(left, right)| (left - right).powi(2))
        .sum::<f64>()
        .sqrt()
}
