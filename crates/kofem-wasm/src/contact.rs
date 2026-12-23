// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Browser bindings for frictionless contact (`kofem_fem::contact`): the
//! picked surface pairs, and the contact solve as a run the worker advances
//! in steps, one active-set iteration at a time.

use kofem_fem::contact::{ContactCg, ContactState, Sliding, UnheldMotion};
use kofem_fem::finite_contact::Stabilisation;
use kofem_fem::general_contact::{GeneralContact, GeneralReport, DEFAULT_ROUNDS};
use kofem_fem::index_as_u32;
use kofem_fem::nonlinear::{LinearElastic, NewtonRun, NewtonStatus};
use kofem_fem::widen_translations;
use kofem_fem::FemError;
use kofem_fem::TetMesh;
use wasm_bindgen::prelude::*;

use crate::{to_js, ElasticSolution};

/// Contact pairs for `ElasticModel.startContactSolve`: each pair is two
/// picked surfaces, given by their vertices. The solve finds the boundary
/// faces of each and makes the finer side the slave.
#[wasm_bindgen]
#[derive(Default)]
pub struct ContactPairs {
    pub(crate) sides: Vec<(Vec<u32>, Vec<u32>)>,
}

#[wasm_bindgen]
impl ContactPairs {
    #[wasm_bindgen(constructor)]
    #[must_use]
    pub fn new() -> ContactPairs {
        ContactPairs::default()
    }

    /// Add the pair between the surfaces of the vertices `side_a` and
    /// `side_b`.
    pub fn add(&mut self, side_a: &[u32], side_b: &[u32]) {
        self.sides.push((side_a.to_vec(), side_b.to_vec()));
    }

    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn count(&self) -> usize {
        self.sides.len()
    }
}

/// Contact between all bodies for `ElasticModel.startContactSolve`: faces
/// within `limit` (a length) of each other are paired before the solve; by
/// default 1 % of the model's bounding box diagonal. With `finite_sliding`
/// the pairs found slide finitely (`kofem_fem::contact::Sliding::Finite`).
#[wasm_bindgen]
pub struct GeneralContactOptions {
    limit: Option<f64>,
    finite_sliding: bool,
}

#[wasm_bindgen]
impl GeneralContactOptions {
    #[wasm_bindgen(constructor)]
    #[must_use]
    pub fn new(limit: Option<f64>, finite_sliding: bool) -> GeneralContactOptions {
        GeneralContactOptions {
            limit,
            finite_sliding,
        }
    }
}

impl GeneralContactOptions {
    /// The settings on `mesh`.
    pub(crate) fn settings(&self, mesh: &TetMesh) -> Result<GeneralContact, FemError> {
        let limit = match self.limit {
            Some(limit) => limit,
            None => GeneralContact::default_limit(mesh),
        };
        GeneralContact::new(limit, DEFAULT_ROUNDS)
    }

    /// How the pairs found slide.
    pub(crate) fn sliding(&self) -> Sliding {
        sliding(self.finite_sliding)
    }
}

/// Finite sliding where `finite`, else small.
pub(crate) fn sliding(finite: bool) -> Sliding {
    if finite {
        Sliding::Finite
    } else {
        Sliding::Small
    }
}

/// The sliding of each picked contact from its flag in `flags`: 1 for
/// finite sliding, 0 for small.
///
/// # Errors
/// A flag other than 0 or 1.
pub(crate) fn picked_sliding(flags: &[u8]) -> Result<Vec<Sliding>, JsError> {
    flags
        .iter()
        .enumerate()
        .map(|(index, &flag)| match flag {
            0 | 1 => Ok(sliding(flag == 1)),
            _ => Err(JsError::new(&format!(
                "contact {index}: finite sliding flag {flag}, expected 0 or 1"
            ))),
        })
        .collect()
}

/// A contact solve in progress (from `ElasticModel.startContactSolve`).
#[wasm_bindgen]
pub struct ContactRun {
    pub(crate) run: NewtonRun<LinearElastic, ContactCg>,
    /// Why the solve was refused, when a body only contact holds is loaded
    /// in a motion nothing holds.
    pub(crate) unheld: Option<(usize, UnheldMotion)>,
    /// Why the solve was refused, when reaching the contact that holds a
    /// body would carry it further than its own size: a vertex of it, how
    /// far and its size.
    pub(crate) travel: Option<(usize, f64, f64)>,
    pub(crate) status: NewtonStatus,
    pub(crate) preconditioner: String,
    /// The mesh's vertices: the nodes the app has, numbered first.
    pub(crate) vertex_count: usize,
}

#[wasm_bindgen]
impl ContactRun {
    /// Spend at most `budget` more CG iterations; returns after each
    /// active-set iteration, when the budget runs out, or once converged.
    /// Returns whether the solve has converged.
    ///
    /// # Errors
    /// A correction solve that fails, an active set that has not settled
    /// within the iteration limit, or a body only contact holds that its
    /// load drives in a motion nothing holds (then `unheldNode` names it).
    pub fn advance(&mut self, budget: usize) -> Result<bool, JsError> {
        self.status = match self.run.advance(budget) {
            Ok(status) => status,
            Err(error) => {
                match error {
                    FemError::ContactUnheld { node, motion } => self.unheld = Some((node, motion)),
                    FemError::ContactTravel { node, travel, size } => {
                        self.travel = Some((node, travel, size));
                    }
                    _ => {}
                }
                return Err(to_js(&error));
            }
        };
        Ok(self.status == NewtonStatus::Converged)
    }

    /// After `advance` refused a body that reaching its contact would carry
    /// further than its own size: a vertex of it.
    #[wasm_bindgen(getter, js_name = travelNode)]
    #[must_use]
    pub fn travel_node(&self) -> Option<u32> {
        self.travel.map(|(node, _, _)| index_as_u32(node))
    }

    /// How far the solve would carry that body, in model units.
    #[wasm_bindgen(getter, js_name = travelDistance)]
    #[must_use]
    pub fn travel_distance(&self) -> Option<f64> {
        self.travel.map(|(_, travel, _)| travel)
    }

    /// That body's size, its bounding-box diagonal.
    #[wasm_bindgen(getter, js_name = travelSize)]
    #[must_use]
    pub fn travel_size(&self) -> Option<f64> {
        self.travel.map(|(_, _, size)| size)
    }

    /// After `advance` refused a body only contact holds: a vertex of it.
    #[wasm_bindgen(getter, js_name = unheldNode)]
    #[must_use]
    pub fn unheld_node(&self) -> Option<u32> {
        self.unheld.map(|(node, _)| index_as_u32(node))
    }

    /// The motion its load drives it in: a line, or with `unheldTurns` an
    /// axis, both as [`UnheldMotion`] gives them.
    #[wasm_bindgen(getter, js_name = unheldDirection)]
    #[must_use]
    pub fn unheld_direction(&self) -> Option<Vec<f64>> {
        self.unheld.map(|(_, motion)| match motion {
            UnheldMotion::Along(direction) | UnheldMotion::About(direction) => direction.to_vec(),
        })
    }

    /// Whether that motion turns about the axis rather than moving along it.
    #[wasm_bindgen(getter, js_name = unheldTurns)]
    #[must_use]
    pub fn unheld_turns(&self) -> bool {
        matches!(self.unheld, Some((_, UnheldMotion::About(_))))
    }

    /// Active-set iterations finished so far.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn iteration(&self) -> usize {
        match self.status {
            NewtonStatus::Solving { iteration, .. } => iteration.saturating_sub(1),
            NewtonStatus::Iterated { iteration, .. }
            | NewtonStatus::Travelled { iteration, .. } => iteration,
            // Linear elasticity has no stability check to run.
            NewtonStatus::Checking { .. } | NewtonStatus::Converged => 0,
        }
    }

    /// CG iterations spent on the correction being solved, while it is.
    #[wasm_bindgen(getter, js_name = cgIterations)]
    #[must_use]
    pub fn cg_iterations(&self) -> usize {
        match self.status {
            NewtonStatus::Solving { cg_iterations, .. } => cg_iterations,
            _ => 0,
        }
    }

    /// The out-of-balance force after the last iteration, relative to the
    /// load.
    #[wasm_bindgen(getter, js_name = relativeResidual)]
    #[must_use]
    pub fn relative_residual(&self) -> f64 {
        match self.status {
            NewtonStatus::Iterated {
                relative_residual, ..
            } => relative_residual,
            _ => f64::NAN,
        }
    }

    /// Closed (touching) contact conditions in the current active set: one
    /// per slave node, or one per contact on an edge two contacts share.
    #[wasm_bindgen(getter, js_name = closedNodes)]
    #[must_use]
    pub fn closed_nodes(&self) -> usize {
        self.run.solver().state().map_or(0, |state| {
            state.closed.iter().filter(|&&closed| closed).count()
        })
    }

    /// Contact conditions: one per slave node, or one per contact on an edge
    /// two contacts share.
    #[wasm_bindgen(getter, js_name = slaveNodes)]
    #[must_use]
    pub fn slave_nodes(&self) -> usize {
        self.run
            .solver()
            .state()
            .map_or(0, |state| state.nodes.len())
    }

    /// Rounds general contact has added contact after a solve so far;
    /// undefined without general contact.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn rounds(&self) -> Option<usize> {
        self.run
            .solver()
            .general_report()
            .map(|report| report.rounds)
    }

    /// The preconditioner, in words for the solve log.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn preconditioner(&self) -> String {
        self.preconditioner.clone()
    }

    /// The solution, once converged. Consumes the run.
    ///
    /// # Errors
    /// The run has not converged.
    pub fn finish(self) -> Result<ContactSolution, JsError> {
        let state = self
            .run
            .solver()
            .state()
            .ok_or_else(|| JsError::new("contact: the solve has not started"))?;
        let general = self
            .run
            .solver()
            .general_report()
            .map(|report| GeneralContactReport {
                report: report.clone(),
                touching_interfaces: state.touching_interfaces(),
            });
        let reduction = self.run.solver().tie_reduction().cloned();
        let solution = self.run.into_solution().map_err(|error| to_js(&error))?;
        let iterations = solution
            .increments
            .iter()
            .map(|increment| increment.iterations)
            .sum();
        let cg_iterations = solution
            .increments
            .iter()
            .map(|increment| increment.cg_iterations)
            .sum();
        Ok(ContactSolution {
            general,
            stabilisation: None,
            elastic: ElasticSolution {
                // A tied solve's reactions go through its ties, which take
                // all six DOFs of a node.
                full_dofs: if reduction.is_some() {
                    widen_translations(&solution.displacements)
                } else {
                    solution.displacements.clone()
                },
                displacements: solution.displacements,
                iterations: cg_iterations,
                relative_residual: solution.relative_residual,
                unused_vertices: solution.unused_vertices,
                level_sizes: Vec::new(),
                reduction,
                internal_force: None,
                contact_force: Some(state.nodal_force.clone()),
            },
            state,
            iterations,
            vertex_count: self.vertex_count,
        })
    }
}

/// A converged contact solve: the displacements, and the pressure and gap of
/// every slave vertex. On second-order elements the edge, face and centre
/// nodes carry conditions too (`kofem_fem::mortar`); the app has no node
/// for them, so the per-node data are the vertices', while `force` sums
/// every slave node.
#[wasm_bindgen]
pub struct ContactSolution {
    elastic: ElasticSolution,
    state: ContactState,
    iterations: usize,
    vertex_count: usize,
    general: Option<GeneralContactReport>,
    /// The body whose weak springs hold the largest share of its load, under
    /// large deformation.
    stabilisation: Option<Stabilisation>,
}

impl ContactSolution {
    /// `values`, one per slave node of the state, at the slave vertices.
    fn at_vertices<T: Copy>(&self, values: &[T]) -> Vec<T> {
        self.state
            .nodes
            .iter()
            .zip(values)
            .filter(|&(&node, _)| node < self.vertex_count)
            .map(|(_, &value)| value)
            .collect()
    }
}

impl ContactSolution {
    /// The solution `elastic` with its contact `state` over picked contacts
    /// only, reached in `iterations` Newton (active-set) iterations, on a
    /// mesh of `vertex_count` vertices, the body whose springs hold the
    /// largest share of its load `stabilisation`.
    pub(crate) fn new(
        elastic: ElasticSolution,
        (state, stabilisation): (ContactState, Option<Stabilisation>),
        iterations: usize,
        vertex_count: usize,
    ) -> Self {
        Self {
            elastic,
            state,
            iterations,
            vertex_count,
            general: None,
            stabilisation,
        }
    }
}

#[wasm_bindgen]
impl ContactSolution {
    /// The displacements as a solid solve's solution, for stresses and
    /// support reactions. Its `iterations` are the CG iterations of every
    /// correction; its `relativeResidual` the final out-of-balance force.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn elastic(&self) -> ElasticSolution {
        self.elastic.clone()
    }

    /// Active-set iterations until the set stopped changing; under large
    /// deformation, the Newton iterations of every increment.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn iterations(&self) -> usize {
        self.iterations
    }

    /// The slave vertices under a contact condition.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn nodes(&self) -> Vec<u32> {
        self.at_vertices(&self.state.nodes)
            .into_iter()
            .map(index_as_u32)
            .collect()
    }

    /// Contact pressure per slave vertex (force per area, ≥ 0 pressing).
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn pressure(&self) -> Vec<f64> {
        self.at_vertices(&self.state.pressure)
    }

    /// Gap per slave vertex along its normal (≥ 0 apart).
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn gap(&self) -> Vec<f64> {
        self.at_vertices(&self.state.gap)
    }

    /// 1 where a slave vertex is closed (touching), 0 where open.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn closed(&self) -> Vec<u8> {
        self.at_vertices(&self.state.closed)
            .into_iter()
            .map(u8::from)
            .collect()
    }

    /// The area each slave vertex's pressure is taken over: pressure times area
    /// is its normal force (see `ContactState::area`).
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn area(&self) -> Vec<f64> {
        self.at_vertices(&self.state.area)
    }

    /// The unit direction each slave vertex's condition holds it along, 3
    /// per vertex: the outward normal of the vertex's own surface, less what
    /// a support holds. The condition pushes the vertex with
    /// −pressure·area·normal.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn normal(&self) -> Vec<f64> {
        self.at_vertices(&self.state.normal)
            .into_iter()
            .flatten()
            .collect()
    }

    /// The contact pair each slave vertex's condition belongs to, as an
    /// index into the pairs given; from their count on, pairs the contacts
    /// grew into.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn pairs(&self) -> Vec<u32> {
        self.at_vertices(&self.state.pairs)
            .into_iter()
            .map(index_as_u32)
            .collect()
    }

    /// The total normal force the contact carries, over every slave node.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn force(&self) -> f64 {
        self.state.force()
    }

    /// Slave vertices a support holds along their whole normal: they keep
    /// the support and carry no contact condition.
    #[wasm_bindgen(getter, js_name = heldNodes)]
    #[must_use]
    pub fn held_nodes(&self) -> usize {
        self.state.held.len()
    }

    /// Nodes on an edge two contacts share: slave nodes another contact no
    /// longer follows, and nodes that gave up a condition there.
    #[wasm_bindgen(getter, js_name = sharedNodes)]
    #[must_use]
    pub fn shared_nodes(&self) -> usize {
        self.state.shared.len()
    }

    /// Outer faces the contacts grew over where their bodies overlapped
    /// outside the picked surfaces.
    #[wasm_bindgen(getter, js_name = grownFaces)]
    #[must_use]
    pub fn grown_faces(&self) -> usize {
        self.state.grown_faces
    }

    /// Nodes the model's ties tie; 0 without ties.
    #[wasm_bindgen(getter, js_name = tiedNodes)]
    #[must_use]
    pub fn tied_nodes(&self) -> usize {
        self.state.ties.tied_nodes
    }

    /// What contact between all bodies found; undefined without it.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn general(&self) -> Option<GeneralContactReport> {
        self.general.clone()
    }

    /// Under large deformation, a vertex of the body only contact holds
    /// whose weak stabilising springs hold the largest share of its load
    /// at the solution; undefined where the springs hold nothing.
    #[wasm_bindgen(getter, js_name = stabilisedNode)]
    #[must_use]
    pub fn stabilised_node(&self) -> Option<u32> {
        self.stabilisation.map(|held| index_as_u32(held.node))
    }

    /// That share, at most `stabilisedLimit`.
    #[wasm_bindgen(getter, js_name = stabilisedShare)]
    #[must_use]
    pub fn stabilised_share(&self) -> Option<f64> {
        self.stabilisation.map(|held| held.share)
    }

    /// With `stabilisedShare`, the most of a body's load the springs may
    /// hold.
    #[wasm_bindgen(getter, js_name = stabilisedLimit)]
    #[must_use]
    pub fn stabilised_limit(&self) -> Option<f64> {
        self.stabilisation.map(|held| held.limit)
    }
}

/// What contact between all bodies found in a converged solve.
#[wasm_bindgen]
#[derive(Clone)]
pub struct GeneralContactReport {
    report: GeneralReport,
    touching_interfaces: usize,
}

#[wasm_bindgen]
impl GeneralContactReport {
    /// The candidate limit the search used (a length).
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn limit(&self) -> f64 {
        self.report.limit
    }

    /// The interfaces of the solve, picked and found, and how many touch.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn interfaces(&self) -> usize {
        self.report.interfaces
    }

    #[wasm_bindgen(getter, js_name = touchingInterfaces)]
    #[must_use]
    pub fn touching_interfaces(&self) -> usize {
        self.touching_interfaces
    }

    /// The candidate face pairs found, and those left out because they would
    /// have put a face on both sides of an interface.
    #[wasm_bindgen(getter, js_name = candidatePairs)]
    #[must_use]
    pub fn candidate_pairs(&self) -> usize {
        self.report.pairs
    }

    #[wasm_bindgen(getter, js_name = leftOut)]
    #[must_use]
    pub fn left_out(&self) -> usize {
        self.report.left_out
    }

    /// Rounds that added contact where the deformed surfaces passed through
    /// each other.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn rounds(&self) -> usize {
        self.report.rounds
    }

    /// Bodies that overlap before loading: per pair of bodies, a vertex of
    /// each (2 per overlap).
    #[wasm_bindgen(getter, js_name = overlapVertices)]
    #[must_use]
    pub fn overlap_vertices(&self) -> Vec<u32> {
        self.report
            .overlaps
            .iter()
            .flat_map(|overlap| overlap.nodes.map(index_as_u32))
            .collect()
    }

    /// The largest overlap of each pair of bodies.
    #[wasm_bindgen(getter, js_name = overlapDepths)]
    #[must_use]
    pub fn overlap_depths(&self) -> Vec<f64> {
        self.report
            .overlaps
            .iter()
            .map(|overlap| overlap.depth)
            .collect()
    }

    /// Gaps narrower than their elements, one per interface: a slave vertex
    /// at the narrowest.
    #[wasm_bindgen(getter, js_name = narrowGapVertices)]
    #[must_use]
    pub fn narrow_gap_vertices(&self) -> Vec<u32> {
        self.report
            .narrow_gaps
            .iter()
            .map(|gap| index_as_u32(gap.node))
            .collect()
    }

    /// The middle of each narrow gap, 3 per gap.
    #[wasm_bindgen(getter, js_name = narrowGapPoints)]
    #[must_use]
    pub fn narrow_gap_points(&self) -> Vec<f64> {
        self.report
            .narrow_gaps
            .iter()
            .flat_map(|gap| gap.point)
            .collect()
    }

    /// Each narrow gap's width.
    #[wasm_bindgen(getter, js_name = narrowGapWidths)]
    #[must_use]
    pub fn narrow_gap_widths(&self) -> Vec<f64> {
        self.report
            .narrow_gaps
            .iter()
            .map(|gap| gap.width)
            .collect()
    }

    /// The size of the elements around each narrow gap.
    #[wasm_bindgen(getter, js_name = narrowGapElementSizes)]
    #[must_use]
    pub fn narrow_gap_element_sizes(&self) -> Vec<f64> {
        self.report
            .narrow_gaps
            .iter()
            .map(|gap| gap.element_size)
            .collect()
    }
}
