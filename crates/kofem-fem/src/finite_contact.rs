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
//! (Popp, Gitterle, Gee & Wall 2010, eq. 19 with z = p·n).
//!
//! The dual basis makes D diagonal, so the multipliers are condensed: a
//! closed node's pressure is its share of the out-of-balance force r along
//! its normal, pⱼ = nⱼ · rⱼ / Dⱼⱼ, and the unknowns are the displacements
//! alone. The equations at an iterate are
//!
//! ```text
//! Φ(u) = r(u) − Σⱼ pⱼ(u) Gⱼ(u) + Σⱼ eⱼ ⊗ nⱼ cⱼ g̃ⱼ(u) = 0 ,
//! ```
//!
//! summed over the closed nodes: on a master node, its share of the
//! slave's normal force; on a slave node, its tangential balance and, along
//! its normal, the weighted gap, scaled to a force by cⱼ = kⱼ/Dⱼⱼ (kⱼ the
//! node's stiffness), taken where the node is first covered and kept, so Φ
//! is one function of u. Each correction solves A·Δu = Φ with A = −∂Φ/∂u,
//! the exact derivative — through r (the solid tangent K), the pressures,
//! D, M and the normals — so Newton converges quadratically once the active
//! set has settled. A is not symmetric; it is solved by GMRES
//! ([`crate::gmres`]).
//!
//! GMRES is preconditioned with stage 1's symmetric positive definite
//! system at the iterate: the closed nodes' gaps frozen as linear
//! constraints n·Δuⱼ = Σₖ wⱼₖ n·Δuₖ + sⱼ (wⱼₖ = Mⱼₖ/Dⱼⱼ, Wohlmuth's rotated
//! basis), the solid tangent reduced by them (Tᵀ K T), and that reduced
//! system preconditioned by Gauss–Seidel or multigrid. The frozen
//! constraint is inverted exactly — sⱼ is the gap row's residual over kⱼ —
//! and the solid by one preconditioner sweep; GMRES takes what the frozen
//! system leaves out, the motion of D, M and the normals. The stability of a
//! converged increment is checked by CG on that symmetric system, which
//! breaks down where the constrained solid tangent is not positive definite.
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
//! What this solve does not do: contact surfaces must be triangles (linear
//! tetrahedra); a contact acts on the surfaces given and does not grow; a
//! node is on one side of one contact; every body must be held by its
//! supports — a body that only contact holds is refused, its weak springs
//! being a small-sliding feature.
//!
//! References: A. Popp, M. Gitterle, M. W. Gee, W. A. Wall, "A dual mortar
//! approach for 3D finite deformation contact with consistent
//! linearization", IJNME 83 (2010) 1428–1465 (not openly available);
//! A. Popp, M. W. Gee, W. A. Wall, IJNME 79 (2009) 1354–1391; S. Hüeber,
//! B. I. Wohlmuth, CMAME 194 (2005) 3147–3166.

use std::collections::btree_map::Entry;
use std::collections::{BTreeMap, BTreeSet};

use crate::amg::Preconditioner;
use crate::cg::{PcgRun, PcgStatus, StoppingRule};
use crate::constraints::Dirichlet;
use crate::contact::{ContactPair, ContactState};
use crate::count::index_as_u32;
use crate::coupled_static::{
    constrained_reduction, prepare_constrained_static, CoupledReduction, NormalConstraint,
    PreparedMixed,
};
use crate::coupling::DOFS_PER_NODE;
use crate::error::FemError;
use crate::gmres::{GmresRun, GmresSettings, GmresStatus, Preconditioning};
use crate::mesh::{ElementOrder, TetMesh};
use crate::mortar::MortarFace;
use crate::mortar_linearised::{linearised_mortar, weighted_gap, Linear};
use crate::nonlinear::{Settled, SolveProgress, TangentSolver};
use crate::rigid_body::{free_rigid_motions, RigidBodyModel};
use crate::sparse::CsrMatrix;
use crate::static_solve::PreconditionerChoice;
use crate::surface::BoundaryFaces;
use crate::tie::{translations, TieReport};

fn contact_error(reason: String) -> FemError {
    FemError::Contact { reason }
}

/// A contact pair as triangles wound out of their bodies.
#[derive(Debug, Clone)]
struct WoundPair {
    slave: Vec<[usize; 3]>,
    master: Vec<[usize; 3]>,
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

/// A slave node's state across iterates.
#[derive(Debug, Clone, Copy)]
struct NodeStatus {
    closed: bool,
    /// The gap where the solve started (zero for a node first covered later).
    initial_gap: f64,
}

/// One slave node's integrals at an iterate, its normal as the supports
/// leave it.
#[derive(Debug, Clone)]
struct Contacting {
    node: usize,
    /// The contact pair the condition comes from, an index into the pairs.
    pair: usize,
    diagonal: Linear,
    masters: Vec<usize>,
    coupling: Vec<Linear>,
    normal: [Linear; 3],
    /// g̃ⱼ with that normal.
    weighted_gap: Linear,
}

impl Contacting {
    /// The gap as a length, g̃ⱼ / Dⱼⱼ.
    fn gap(&self) -> f64 {
        self.weighted_gap.value / self.diagonal.value
    }

    fn normal_value(&self) -> [f64; 3] {
        self.normal.each_ref().map(|component| component.value)
    }

    /// pⱼ = nⱼ · rⱼ / Dⱼⱼ.
    fn pressure(&self, residual: &[f64]) -> f64 {
        let normal = self.normal_value();
        (0..3)
            .map(|axis| normal[axis] * residual[3 * self.node + axis])
            .sum::<f64>()
            / self.diagonal.value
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
    /// Pressure per node of `nodes`, zero where open.
    pressure: Vec<f64>,
}

/// The correction solve in progress, or the stability check.
enum ActiveSolve {
    Correction(Box<Correction>),
    Check(Box<StabilityCheck>),
}

/// The stability check: CG on the frozen-contact system.
struct StabilityCheck {
    system: Box<dyn Preconditioner>,
    run: PcgRun,
    tangent: CsrMatrix,
}

/// A GMRES correction solve.
struct Correction {
    matrix: CsrMatrix,
    rhs: Vec<f64>,
    /// Δu at the supported DOFs, zero elsewhere: the correction is this plus
    /// GMRES's solution.
    prescribed: Vec<f64>,
    run: GmresRun,
    frozen: FrozenContact,
}

/// The correction solve of a Newton run with large-deformation contact
/// (see the module notes).
pub struct FiniteContact {
    mesh: TetMesh,
    pairs: Vec<WoundPair>,
    gmres: GmresSettings,
    preconditioner: PreconditionerChoice,
    status: BTreeMap<usize, NodeStatus>,
    /// cⱼ of each slave node's gap row, fixed where the node is first
    /// covered, so that the equations are one function of u throughout.
    gap_scales: BTreeMap<usize, f64>,
    /// The coordinate axis each slave node's tangents are built on, kept
    /// while it stays well away from the normal.
    frame_axes: BTreeMap<usize, usize>,
    evaluated: Option<Evaluated>,
    active: Option<ActiveSolve>,
    /// Settles so far; the first records the initial gaps and checks that
    /// the supports hold every body.
    settles: usize,
    /// GMRES iterations of the last correction.
    last_iterations: usize,
}

impl FiniteContact {
    /// Contact over `pairs` on `mesh`, each correction solved by GMRES to
    /// `gmres.relative_tolerance`, preconditioned by `preconditioner` on the
    /// frozen-contact system.
    ///
    /// # Errors
    /// [`FemError::Contact`] for a quadratic mesh, no pair, a pair without
    /// faces, a face that is not a triangle or has a node outside the mesh,
    /// or a node on more than one contact side.
    pub fn new(
        mesh: &TetMesh,
        pairs: &[ContactPair],
        gmres: GmresSettings,
        preconditioner: PreconditionerChoice,
    ) -> Result<Self, FemError> {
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
        let mut wound_pairs = Vec::with_capacity(pairs.len());
        let mut side_of: BTreeMap<usize, (usize, &str)> = BTreeMap::new();
        for (index, pair) in pairs.iter().enumerate() {
            if pair.slave.is_empty() || pair.master.is_empty() {
                return Err(contact_error(format!(
                    "contact pair {index}: a surface has no faces"
                )));
            }
            let pair = WoundPair {
                slave: wound(&pair.slave, "slave")?,
                master: wound(&pair.master, "master")?,
            };
            for (faces, name) in [(&pair.slave, "slave"), (&pair.master, "master")] {
                let nodes: BTreeSet<usize> = faces.iter().flatten().copied().collect();
                for node in nodes {
                    if node >= mesh.node_count() {
                        return Err(contact_error(format!(
                            "contact pair {index}: face node {node} is outside the mesh"
                        )));
                    }
                    if let Some((other, other_side)) = side_of.insert(node, (index, name)) {
                        return Err(contact_error(format!(
                            "node {node} is on the {other_side} side of contact pair {other} and \
                             the {name} side of contact pair {index} — under large deformation \
                             a node can be on one contact side only; join the surfaces into one \
                             contact"
                        )));
                    }
                }
            }
            wound_pairs.push(pair);
        }
        Ok(Self {
            mesh: mesh.clone(),
            pairs: wound_pairs,
            gmres,
            preconditioner,
            status: BTreeMap::new(),
            gap_scales: BTreeMap::new(),
            frame_axes: BTreeMap::new(),
            evaluated: None,
            active: None,
            settles: 0,
            last_iterations: 0,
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
    ) -> Result<Self, FemError> {
        let boundary = BoundaryFaces::new(mesh);
        let pairs = sides
            .iter()
            .map(|(first, second)| ContactPair::between(mesh, &boundary, first, second))
            .collect::<Result<Vec<_>, _>>()?;
        Self::new(mesh, &pairs, gmres, preconditioner)
    }

    /// The contact state at the last settled iterate; `None` before the
    /// first. Gaps and pressures are on the deformed geometry: the pressure
    /// is a force per deformed area.
    #[must_use]
    pub fn state(&self) -> Option<ContactState> {
        let evaluated = self.evaluated.as_ref()?;
        Some(ContactState {
            nodes: evaluated.nodes.iter().map(|node| node.node).collect(),
            pressure: evaluated.pressure.clone(),
            gap: evaluated.nodes.iter().map(Contacting::gap).collect(),
            closed: evaluated
                .nodes
                .iter()
                .map(|node| self.is_closed(node.node))
                .collect(),
            area: evaluated
                .nodes
                .iter()
                .map(|node| node.diagonal.value)
                .collect(),
            pairs: evaluated.nodes.iter().map(|node| node.pair).collect(),
            held: evaluated.held.clone(),
            shared: Vec::new(),
            grown_faces: 0,
            ties: TieReport::default(),
        })
    }

    /// GMRES iterations the last correction took.
    #[must_use]
    pub fn last_gmres_iterations(&self) -> usize {
        self.last_iterations
    }

    /// The condensed equations Φ and their derivative A = −∂Φ/∂u at
    /// `displacements` with the nodes `closed` closed, the out-of-balance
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
        let (nodes, _) = self.evaluate(displacements, supports)?;
        self.record_node_scales(&nodes, tangent)?;
        let closed: Vec<bool> = nodes
            .iter()
            .map(|node| closed.contains(&node.node))
            .collect();
        let (phi, rows) = condensed(
            &nodes,
            &closed,
            (&self.gap_scales, &self.frame_axes),
            residual,
            tangent,
            supports,
        )?;
        Ok((phi, CsrMatrix::from_rows(&rows)?))
    }

    /// cⱼ = kⱼ / Dⱼⱼ for each node first covered at this iterate, and the
    /// axis its tangents are built on: the one least aligned with its
    /// normal, chosen anew once the normal has turned to within 60° of it
    /// (|e × n| < ½ would make the tangents ill-defined).
    fn record_node_scales(
        &mut self,
        nodes: &[Contacting],
        tangent: &CsrMatrix,
    ) -> Result<(), FemError> {
        for node in nodes {
            if let Entry::Vacant(entry) = self.gap_scales.entry(node.node) {
                entry.insert(node_stiffness(tangent, node.node)? / node.diagonal.value);
            }
            let normal = node.normal_value();
            let keep = self.frame_axes.get(&node.node).is_some_and(|&axis| {
                let along = normal[axis];
                (1.0 - along * along).sqrt() >= 0.5
            });
            if !keep {
                self.frame_axes.insert(node.node, least_aligned(normal));
            }
        }
        Ok(())
    }

    fn is_closed(&self, node: usize) -> bool {
        self.status.get(&node).is_some_and(|status| status.closed)
    }

    /// Every slave node's integrals at `displacements`, normals as the
    /// supports leave them, and the nodes a support holds along their whole
    /// normal.
    fn evaluate(
        &self,
        displacements: &[f64],
        supports: &Dirichlet,
    ) -> Result<(Vec<Contacting>, Vec<usize>), FemError> {
        let positions: Vec<[f64; 3]> = self
            .mesh
            .node_coordinates()
            .iter()
            .enumerate()
            .map(|(node, point)| {
                std::array::from_fn(|axis| point[axis] + displacements[3 * node + axis])
            })
            .collect();
        let mut nodes = Vec::new();
        let mut held = Vec::new();
        for (index, pair) in self.pairs.iter().enumerate() {
            for slave in linearised_mortar(&pair.slave, &pair.master, &positions)? {
                let mask: [bool; 3] =
                    std::array::from_fn(|axis| supports.value(3 * slave.slave + axis).is_none());
                let Some(normal) = masked_normal(&slave.normal, mask) else {
                    held.push(slave.slave);
                    continue;
                };
                let weighted_gap = weighted_gap(
                    slave.slave,
                    &slave.diagonal,
                    &slave.masters,
                    &slave.coupling,
                    &normal,
                    &positions,
                );
                nodes.push(Contacting {
                    node: slave.slave,
                    pair: index,
                    diagonal: slave.diagonal,
                    masters: slave.masters,
                    coupling: slave.coupling,
                    normal,
                    weighted_gap,
                });
            }
        }
        nodes.sort_by_key(|node| node.node);
        held.sort_unstable();
        Ok((nodes, held))
    }

    /// Refuse a body the supports leave free to move rigidly: only contact
    /// would hold it, which this solve does not stabilise.
    fn check_supported(&self, supports: &Dirichlet) -> Result<(), FemError> {
        let positions: Vec<f64> = self.mesh.vertices().iter().flatten().copied().collect();
        let mut element_offsets = vec![0];
        let mut element_nodes = Vec::new();
        for element in 0..self.mesh.element_count() {
            element_nodes.extend_from_slice(self.mesh.element_nodes(element));
            element_offsets.push(index_as_u32(element_nodes.len()));
        }
        let element_labels: Vec<u32> = (0..self.mesh.element_count()).map(index_as_u32).collect();
        let fixed_dofs: Vec<u32> = supports
            .prescribed()
            .map(|(dof, _)| index_as_u32(wide_dof(dof)))
            .collect();
        let motions = free_rigid_motions(&RigidBodyModel {
            positions: &positions,
            element_offsets: &element_offsets,
            element_nodes: &element_nodes,
            element_labels: &element_labels,
            rotational_nodes: &[],
            links: &[],
            contacts: &[],
            fixed_dofs: &fixed_dofs,
        })?;
        if let Some(motion) = motions.first() {
            let node = motion
                .labels
                .first()
                .map_or(0, |&element| self.mesh.element_nodes(element as usize)[0]);
            return Err(contact_error(format!(
                "the body of node {node} is held only by contact — a large-deformation solve \
                 with contact needs supports that hold every body; support it, or solve \
                 without large deformation"
            )));
        }
        Ok(())
    }

    /// The closed nodes' gaps frozen as linear constraints at the iterate.
    fn frozen_constraints(&self, evaluated: &Evaluated) -> Vec<NormalConstraint> {
        evaluated
            .nodes
            .iter()
            .filter(|node| self.is_closed(node.node))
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
    /// displacement or pressure, a gap or pressure carries no sign.
    fn update_active_set(
        &mut self,
        nodes: &[Contacting],
        pressure: &[f64],
        displacements: &[f64],
    ) -> (bool, bool) {
        let tolerance = self.gmres.relative_tolerance;
        let gap_tolerance = tolerance
            * displacements
                .iter()
                .map(|value| value.abs())
                .fold(0.0, f64::max);
        let pressure_tolerance =
            tolerance * pressure.iter().map(|value| value.abs()).fold(0.0, f64::max);
        let first = self.settles == 0;
        let covered: BTreeSet<usize> = nodes.iter().map(|node| node.node).collect();
        let mut flipped = false;
        for (node, status) in &mut self.status {
            if status.closed && !covered.contains(node) {
                status.closed = false;
                flipped = true;
            }
        }
        let mut overlap = false;
        for (node, &pressure) in nodes.iter().zip(pressure) {
            let gap = node.gap();
            match self.status.get_mut(&node.node) {
                None => {
                    self.status.insert(
                        node.node,
                        NodeStatus {
                            closed: gap <= 0.0,
                            initial_gap: if first { gap } else { 0.0 },
                        },
                    );
                    flipped |= !first && gap <= 0.0;
                    overlap |= gap < -gap_tolerance;
                }
                Some(status) => {
                    let flip = if status.closed {
                        pressure < -pressure_tolerance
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
            let Some(status) = self.status.get(&node.node) else {
                continue;
            };
            if status.closed && status.initial_gap < 0.0 {
                for (axis, component) in node.normal_value().iter().enumerate() {
                    imposed[3 * node.node + axis] = component * status.initial_gap;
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
        if self.settles == 0 {
            self.check_supported(supports)?;
        }
        let (nodes, held) = self.evaluate(displacements, supports)?;
        self.record_node_scales(&nodes, tangent)?;
        let pressure: Vec<f64> = nodes
            .iter()
            .map(|node| {
                if self.is_closed(node.node) {
                    node.pressure(&residual)
                } else {
                    0.0
                }
            })
            .collect();
        let mut free = residual;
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
        let (flipped, overlap) = self.update_active_set(&nodes, &pressure, displacements);
        let load = self.imposed_load(&nodes, tangent, supports);
        self.settles += 1;
        self.evaluated = Some(Evaluated {
            nodes,
            held,
            pressure,
        });
        Ok(Settled {
            residual: free,
            pending: flipped || overlap,
            load,
        })
    }

    fn start(
        &mut self,
        tangent: CsrMatrix,
        residual: Vec<f64>,
        prescribed: &Dirichlet,
    ) -> Result<(), FemError> {
        let evaluated = self.evaluated()?;
        let closed: Vec<bool> = evaluated
            .nodes
            .iter()
            .map(|node| self.is_closed(node.node))
            .collect();
        let (phi, rows) = condensed(
            &evaluated.nodes,
            &closed,
            (&self.gap_scales, &self.frame_axes),
            &residual,
            &tangent,
            prescribed,
        )?;
        let matrix = CsrMatrix::from_rows(&rows)?;
        let mut base = vec![0.0; phi.len()];
        for (dof, value) in prescribed.prescribed() {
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
        for (dof, _) in prescribed.prescribed() {
            rhs[dof] = 0.0;
        }
        let constraints = self.frozen_constraints(evaluated);
        let frames: Vec<FrozenFrame> = evaluated
            .nodes
            .iter()
            .zip(&closed)
            .filter(|(_, &closed)| closed)
            .map(|(node, _)| {
                let scale = gap_scale(&self.gap_scales, node.node)?;
                let frame = slave_frame(node, frame_axis(&self.frame_axes, node.node)?, prescribed);
                Ok(FrozenFrame {
                    node: node.node,
                    normal: node.normal_value(),
                    stiffness: scale * node.diagonal.value,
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
            tangent,
            &constraints,
            frames,
            prescribed,
            self.preconditioner,
        )?;
        let run = GmresRun::start(&matrix, &rhs, self.gmres)?;
        self.active = Some(ActiveSolve::Correction(Box::new(Correction {
            matrix,
            rhs,
            prescribed: base,
            run,
            frozen,
        })));
        Ok(())
    }

    fn start_check(
        &mut self,
        tangent: CsrMatrix,
        probe: Vec<f64>,
        held: &Dirichlet,
    ) -> Result<(), FemError> {
        let evaluated = self.evaluated()?;
        let constraints = self.frozen_constraints(evaluated);
        let (dofs, values): (Vec<u32>, Vec<f64>) = held
            .prescribed()
            .map(|(dof, value)| (index_as_u32(wide_dof(dof)), value))
            .unzip();
        let mut load = probe;
        for (dof, _) in held.prescribed() {
            load[dof] = 0.0;
        }
        let PreparedMixed { mut prepared, .. } = prepare_constrained_static(
            &self.mesh,
            &tangent,
            &[],
            &constraints,
            &dofs,
            &values,
            &widen(&load),
            self.preconditioner,
        )?;
        let run = PcgRun::start(
            prepared.system.as_mut(),
            &prepared.rhs,
            self.gmres.relative_tolerance,
            StoppingRule::ResidualNorm,
        )?;
        self.active = Some(ActiveSolve::Check(Box::new(StabilityCheck {
            system: prepared.system,
            run,
            tangent,
        })));
        Ok(())
    }

    fn advance(&mut self, budget: usize) -> Result<SolveProgress, FemError> {
        let limit = self.gmres.max_iterations;
        let active = self
            .active
            .as_mut()
            .ok_or_else(|| FemError::NonlinearInput {
                reason: String::from("no tangent solve has been started"),
            })?;
        match active {
            ActiveSolve::Correction(correction) => {
                let Correction {
                    matrix,
                    rhs,
                    run,
                    frozen,
                    ..
                } = correction.as_mut();
                let before = run.iterations();
                let until = before.saturating_add(budget).min(limit);
                let ready = run.advance(matrix, frozen, rhs, until)? == GmresStatus::Converged;
                if !ready && run.iterations() >= limit {
                    return Err(FemError::GmresNotConverged {
                        iterations: run.iterations(),
                        relative_residual: run.relative_residual(),
                        target: run.tolerance(),
                    });
                }
                Ok(SolveProgress {
                    iterations: run.iterations() - before,
                    ready,
                })
            }
            ActiveSolve::Check(check) => {
                let StabilityCheck { system, run, .. } = check.as_mut();
                let before = run.iterations();
                let until = before.saturating_add(budget).min(limit);
                let ready = run.advance(system.as_mut(), until)? == PcgStatus::Converged;
                if !ready && run.iterations() >= limit {
                    return Err(FemError::NotConverged {
                        iterations: run.iterations(),
                        relative_residual: run.relative_residual(),
                        target: run.tolerance(),
                    });
                }
                Ok(SolveProgress {
                    iterations: run.iterations() - before,
                    ready,
                })
            }
        }
    }

    fn finish(&mut self) -> Result<(Vec<f64>, CsrMatrix), FemError> {
        let active = self.active.take().ok_or_else(|| FemError::NonlinearInput {
            reason: String::from("no tangent solve has been started"),
        })?;
        match active {
            ActiveSolve::Correction(correction) => {
                let Correction {
                    prescribed,
                    run,
                    frozen,
                    ..
                } = *correction;
                let (solution, iterations) = run.into_solution()?;
                self.last_iterations = iterations;
                let correction = solution
                    .iter()
                    .zip(&prescribed)
                    .map(|(free, fixed)| free + fixed)
                    .collect();
                Ok((correction, frozen.stiffness))
            }
            ActiveSolve::Check(check) => {
                let StabilityCheck { run, tangent, .. } = *check;
                run.into_solution()?;
                Ok((vec![0.0; tangent.rows()], tangent))
            }
        }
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

fn frame_axis(frame_axes: &BTreeMap<usize, usize>, node: usize) -> Result<usize, FemError> {
    frame_axes
        .get(&node)
        .copied()
        .ok_or_else(|| FemError::NonlinearInput {
            reason: format!("slave node {node} has no tangent frame (internal error)"),
        })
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
/// cⱼ in `gap_scales` and its tangents built on its axis in `frame_axes`,
/// at the out-of-balance force
/// `residual` and solid tangent `tangent`; at the DOFs `supports`
/// prescribes, Φ is zero and A's row the identity.
fn condensed(
    nodes: &[Contacting],
    closed: &[bool],
    (gap_scales, frame_axes): (&BTreeMap<usize, f64>, &BTreeMap<usize, usize>),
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
    for (node, _) in nodes.iter().zip(closed).filter(|(_, &closed)| closed) {
        add_pressure_terms(node, residual, tangent, &mut phi, &mut rows);
    }
    // The closed slave nodes' own rows replace what the loop above wrote
    // there.
    for (node, _) in nodes.iter().zip(closed).filter(|(_, &closed)| closed) {
        let frame = slave_frame(node, frame_axis(frame_axes, node.node)?, supports);
        let scale = gap_scale(gap_scales, node.node)?;
        set_slave_rows(
            node,
            &frame,
            scale,
            (residual, tangent),
            &mut phi,
            &mut rows,
        );
    }
    for (dof, _) in supports.prescribed() {
        phi[dof] = 0.0;
        rows[dof] = vec![(dof, 1.0)];
    }
    Ok((phi, rows))
}

/// A closed node's share of Φ = r − p·G and of A outside its own rows:
/// −p·G on its slave and masters, and A += G ⊗ ∂p + p ∂G.
fn add_pressure_terms(
    node: &Contacting,
    residual: &[f64],
    tangent: &CsrMatrix,
    phi: &mut [f64],
    rows: &mut Rows,
) {
    let normal = node.normal_value();
    let diagonal = node.diagonal.value;
    let pressure = node.pressure(residual);
    let direction = node.force_direction();
    for &(dof, value) in &direction {
        phi[dof] -= pressure * value;
    }
    // ∂p = (Σₐ rₐ dnₐ − Σₐ nₐ K_a,·) / D − p dD / D.
    let mut pressure_gradient: BTreeMap<usize, f64> = BTreeMap::new();
    for (axis, component) in node.normal.iter().enumerate() {
        let force = residual[3 * node.node + axis];
        for &(dof, derivative) in &component.gradient {
            *pressure_gradient.entry(dof).or_default() += force * derivative / diagonal;
        }
        let row = 3 * node.node + axis;
        let range = tangent.row_range(row);
        for (&column, &value) in tangent.columns()[range.clone()]
            .iter()
            .zip(&tangent.values()[range])
        {
            *pressure_gradient.entry(column as usize).or_default() -=
                normal[axis] * value / diagonal;
        }
    }
    for &(dof, derivative) in &node.diagonal.gradient {
        *pressure_gradient.entry(dof).or_default() -= pressure * derivative / diagonal;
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

/// A closed slave node's own rows (see [`SlaveFrame`]): the weighted gap,
/// scaled by `scale`, and the balance along each tangent, with their rows
/// of A: −c ∂g̃, and −∂(t·r) = −r·∂t + tᵀK.
fn set_slave_rows(
    node: &Contacting,
    frame: &SlaveFrame,
    scale: f64,
    (residual, tangent): (&[f64], &CsrMatrix),
    phi: &mut [f64],
    rows: &mut Rows,
) {
    let own = |axis: usize| residual[3 * node.node + axis];
    let gap_slot = frame.slots[0];
    phi[gap_slot] = scale * node.weighted_gap.value;
    rows[gap_slot] = node
        .weighted_gap
        .gradient
        .iter()
        .map(|&(dof, derivative)| (dof, -scale * derivative))
        .collect();
    for (tangent_vector, &slot) in frame.tangents.iter().zip(&frame.slots[1..]) {
        phi[slot] = (0..3)
            .map(|axis| tangent_vector[axis].value * own(axis))
            .sum();
        let mut row: Vec<(usize, f64)> = Vec::new();
        for (axis, component) in tangent_vector.iter().enumerate() {
            row.extend(
                component
                    .gradient
                    .iter()
                    .map(|&(dof, derivative)| (dof, -own(axis) * derivative)),
            );
            let range = tangent.row_range(3 * node.node + axis);
            row.extend(
                tangent.columns()[range.clone()]
                    .iter()
                    .zip(&tangent.values()[range])
                    .map(|(&column, &value)| (column as usize, component.value * value)),
            );
        }
        rows[slot] = row;
    }
}

fn gap_scale(gap_scales: &BTreeMap<usize, f64>, node: usize) -> Result<f64, FemError> {
    gap_scales
        .get(&node)
        .copied()
        .ok_or_else(|| FemError::NonlinearInput {
            reason: format!("slave node {node} has no gap scale (internal error)"),
        })
}

/// A closed slave node as the preconditioner sees it: its rows (gap first,
/// then the tangents'), its normal and tangents at the iterate, and kⱼ.
struct FrozenFrame {
    node: usize,
    normal: [f64; 3],
    stiffness: f64,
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
    /// Each closed node's rows, normal, tangents and stiffness kⱼ.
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
            let gap = input[frame.slots[0]];
            let mut along_tangents = [0.0; 3];
            for (tangent, &slot) in frame.tangents.iter().zip(&frame.slots[1..]) {
                for axis in 0..3 {
                    along_tangents[axis] += tangent[axis] * input[slot];
                }
            }
            for axis in 0..3 {
                offsets[3 * frame.node + axis] = gap / frame.stiffness * frame.normal[axis];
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
