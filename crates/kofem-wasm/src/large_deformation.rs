// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Browser bindings for large deformation (`kofem_fem::hyperelastic`): the
//! total-Lagrangian solve, each material with its own law (KOF-503), with or
//! without frictionless contact (`kofem_fem::finite_contact`, KOF-487), as a
//! run the worker advances in steps, one Newton iteration at a time, and the
//! Cauchy stress of its solution.

use kofem_fem::contact::{ContactState, UnheldMotion};
use kofem_fem::finite_contact::{FiniteContact, RoundingFloor, Stabilisation};
use kofem_fem::gmres::GmresSettings;
use kofem_fem::hyperelastic::{cauchy_corner_stress_tensors, cauchy_von_mises, TotalLagrangian};
use kofem_fem::index_as_u32;
use kofem_fem::nonlinear::{DirichletCg, NewtonRun, NewtonSettings, NewtonSolution, NewtonStatus};
use kofem_fem::{FemError, MaterialLaw};
use wasm_bindgen::prelude::*;

use crate::contact::{ContactPairs, ContactSolution};
use crate::{preconditioner_name, to_js, ElasticModel, ElasticSolution, SolveOptions};

/// Krylov vectors per GMRES cycle in the contact solve (KOF-487: on the
/// ironing benchmark 30 converges as fast as unrestarted GMRES).
const GMRES_RESTART: usize = 30;

/// Approximate eigenvectors each GMRES restart carries into the next cycle
/// (KOF-603), k of GMRES-DR(m, k) with m = [`GMRES_RESTART`]: as R. B.
/// Morgan and W. Wilcox run it, GMRES-DR(25, 10), ten harmonic Ritz
/// vectors deflating the eigenvalues nearest zero, which a restart would
/// otherwise discard, and with ten their projection works where five fall
/// short ("Deflated iterative methods for linear equations with multiple
/// right-hand sides", <https://arxiv.org/abs/math-ph/0405053>, Examples 1
/// and 3). The m − k = 20 new Krylov directions of each cycle are as many
/// as in theirs.
const GMRES_DEFLATION: usize = 10;

/// The most of a body's load the app lets the contact solve's weak springs
/// hold at a solution, where contact alone holds the body
/// ([`FiniteContact::new`]): 0.1 %, the limit the maintainer set for
/// KoFEM's contact solves (KOF-597). The solve states the share the springs
/// held and refuses one past this limit, naming both.
const STABILISATION_SHARE: f64 = 1e-3;

#[wasm_bindgen]
impl ElasticModel {
    /// Set the law of each material, in the order of the constructor's
    /// `materials`: `"linearElastic"` (St. Venant–Kirchhoff under large
    /// deformation) or `"neoHookean"`. Every material is linear elastic
    /// until this is called. Only large deformation reads the laws: under
    /// small deformation both are Hooke's law.
    ///
    /// # Errors
    /// A name other than those two, or not one law per material; the laws
    /// are then left as they were.
    #[wasm_bindgen(js_name = setMaterialLaws)]
    pub fn set_material_laws(&mut self, names: Vec<String>) -> Result<(), JsError> {
        let laws = names
            .into_iter()
            .map(|name| match name.as_str() {
                "linearElastic" => Ok(MaterialLaw::LinearElastic),
                "neoHookean" => Ok(MaterialLaw::NeoHookean),
                other => Err(JsError::new(&format!(
                    "unknown material law {other:?}; expected \"linearElastic\" or \"neoHookean\""
                ))),
            })
            .collect::<Result<Vec<_>, _>>()?;
        self.mesh
            .set_material_laws(&laws)
            .map_err(|error| to_js(&error))
    }

    /// Solve with large deformation: each material with its E, ν and law
    /// (`setMaterialLaws`), the loads and prescribed
    /// displacements applied over `increments` equal load increments, each
    /// solved by Newton's method within `max_iterations` iterations.
    /// Constraints and forces as for `startSolve`, 3 per node; the forces
    /// keep their direction (dead loads). Each correction solve stops at the
    /// options' tolerance and fails after their iteration budget; the
    /// out-of-balance force is held to the same tolerance. Needs no assembly.
    ///
    /// # Errors
    /// Malformed constraints or forces, a law name other than the two, not
    /// one law per material, or a zero increment count or iteration limit.
    #[wasm_bindgen(js_name = startLargeDeformationSolve)]
    pub fn start_large_deformation_solve(
        &self,
        fixed_dofs: &[u32],
        fixed_values: &[f64],
        forces: &[f64],
        options: &SolveOptions,
        increments: u32,
        max_iterations: usize,
    ) -> Result<LargeDeformationRun, JsError> {
        let run = NewtonRun::start(
            TotalLagrangian::new(&self.mesh),
            DirichletCg::new(&self.mesh, options.settings, options.preconditioner),
            &self.mesh,
            fixed_dofs,
            fixed_values,
            forces,
            NewtonSettings {
                increments,
                max_iterations,
                tolerance: options.settings.relative_tolerance,
            },
        )
        .map_err(|error| to_js(&error))?;
        Ok(LargeDeformationRun {
            run: Driver::Plain(Box::new(run)),
            unheld: None,
            stabilised_share: None,
            status: NewtonStatus::Solving {
                increment: 1,
                iteration: 1,
                cg_iterations: 0,
            },
            increments,
            preconditioner: preconditioner_name(options.preconditioner).to_owned(),
            vertex_count: self.mesh.vertex_count(),
        })
    }

    /// `startLargeDeformationSolve` with frictionless contact over
    /// `contacts`: the mortar integrals taken on the deformed geometry at
    /// every Newton iteration, each correction solved by GMRES to the
    /// options' tolerance within their iteration budget, preconditioned by
    /// their preconditioner. Contact surfaces must be triangles of linear
    /// tetrahedra. A body only contact holds is carried across its gaps as
    /// in the linear contact solve; one its load drives in a motion contact
    /// cannot hold is refused (`unheldNode`).
    ///
    /// # Errors
    /// As `startLargeDeformationSolve`, and a contact pair whose sides name
    /// no boundary face, are not triangles, or share a node with each
    /// other.
    #[allow(
        clippy::too_many_arguments,
        reason = "the large-deformation solve's inputs plus the contact pairs"
    )]
    #[wasm_bindgen(js_name = startLargeDeformationContactSolve)]
    pub fn start_large_deformation_contact_solve(
        &self,
        contacts: &ContactPairs,
        fixed_dofs: &[u32],
        fixed_values: &[f64],
        forces: &[f64],
        options: &SolveOptions,
        increments: u32,
        max_iterations: usize,
    ) -> Result<LargeDeformationRun, JsError> {
        let solver = FiniteContact::from_picked_surfaces(
            &self.mesh,
            &contacts.sides,
            GmresSettings {
                relative_tolerance: options.settings.relative_tolerance,
                restart: GMRES_RESTART,
                deflation: GMRES_DEFLATION,
                max_iterations: options.settings.max_iterations,
            },
            options.preconditioner,
            STABILISATION_SHARE,
        )
        .map_err(|error| to_js(&error))?;
        let run = NewtonRun::start(
            TotalLagrangian::new(&self.mesh),
            solver,
            &self.mesh,
            fixed_dofs,
            fixed_values,
            forces,
            NewtonSettings {
                increments,
                max_iterations,
                tolerance: options.settings.relative_tolerance,
            },
        )
        .map_err(|error| to_js(&error))?;
        Ok(LargeDeformationRun {
            run: Driver::Contact(Box::new(run)),
            unheld: None,
            stabilised_share: None,
            status: NewtonStatus::Solving {
                increment: 1,
                iteration: 1,
                cg_iterations: 0,
            },
            increments,
            preconditioner: preconditioner_name(options.preconditioner).to_owned(),
            vertex_count: self.mesh.vertex_count(),
        })
    }

    /// The Cauchy stress of every element at each of its corner vertices,
    /// laid out as `stressTensors`, for a large-deformation solution.
    ///
    /// # Errors
    /// A displacement array that does not fit the mesh, or one that turns an
    /// element inside out.
    #[wasm_bindgen(js_name = cauchyStressTensors)]
    pub fn cauchy_stress_tensors(&self, displacements: &[f64]) -> Result<Vec<f64>, JsError> {
        cauchy_corner_stress_tensors(&self.mesh, displacements)
            .map(|tensors| tensors.into_iter().flatten().collect())
            .map_err(|error| to_js(&error))
    }

    /// Von Mises stress of the Cauchy stress of every element at its centre,
    /// as `vonMises` gives the linear one.
    ///
    /// # Errors
    /// As `cauchyStressTensors`.
    #[wasm_bindgen(js_name = cauchyVonMises)]
    pub fn cauchy_von_mises(&self, displacements: &[f64]) -> Result<Vec<f64>, JsError> {
        cauchy_von_mises(&self.mesh, displacements).map_err(|error| to_js(&error))
    }
}

/// The Newton run of a large-deformation solve, without or with contact.
enum Driver {
    Plain(Box<NewtonRun<TotalLagrangian, DirichletCg>>),
    Contact(Box<NewtonRun<TotalLagrangian, FiniteContact>>),
}

impl Driver {
    fn advance(&mut self, budget: usize) -> Result<NewtonStatus, FemError> {
        match self {
            Self::Plain(run) => run.advance(budget),
            Self::Contact(run) => run.advance(budget),
        }
    }

    fn contact_state(&self) -> Option<ContactState> {
        match self {
            Self::Plain(_) => None,
            Self::Contact(run) => run.solver().state(),
        }
    }

    /// The solution, and with contact its state, the body whose springs
    /// hold the largest share of its load, and the corrections that stopped
    /// at GMRES's rounding floor.
    fn into_solution(self) -> Result<DriverSolution, FemError> {
        match self {
            Self::Plain(run) => Ok((run.into_solution()?, None, RoundingFloor::default())),
            Self::Contact(run) => {
                let state = run.solver().state();
                let largest = run
                    .solver()
                    .stabilisation()
                    .into_iter()
                    .max_by(|first, second| first.share.total_cmp(&second.share));
                let floor = run.solver().rounding_floor();
                Ok((
                    run.into_solution()?,
                    state.map(|state| (state, largest)),
                    floor,
                ))
            }
        }
    }
}

/// The contact at a large-deformation solution, and the body whose springs
/// hold the largest share of its load.
type ContactAtSolution = (ContactState, Option<Stabilisation>);

/// What the run solved, and with contact the corrections that stopped at
/// GMRES's rounding floor.
type DriverSolution = (NewtonSolution, Option<ContactAtSolution>, RoundingFloor);

/// A large-deformation solve in progress (from
/// `ElasticModel.startLargeDeformationSolve` or
/// `startLargeDeformationContactSolve`).
#[wasm_bindgen]
pub struct LargeDeformationRun {
    run: Driver,
    /// Why the solve was refused, when a body only contact holds is loaded
    /// in a motion nothing holds, or one its weak springs hold more than
    /// their share of the load of.
    unheld: Option<(usize, UnheldMotion)>,
    /// That share and the most it may be, when the springs held too much.
    stabilised_share: Option<(f64, f64)>,
    status: NewtonStatus,
    increments: u32,
    preconditioner: String,
    /// The mesh's vertices: the nodes the app has, numbered first.
    vertex_count: usize,
}

#[wasm_bindgen]
impl LargeDeformationRun {
    /// Spend at most `budget` more CG iterations; returns after each Newton
    /// iteration, when the budget runs out, or once the last increment has
    /// converged. Returns whether it has.
    ///
    /// # Errors
    /// A correction solve that fails, an increment that does not converge
    /// within the iteration limit, an element turned inside out, or a
    /// tangent that is no longer positive definite (the model buckles), or a
    /// body only contact holds that its load drives in a motion nothing
    /// holds, or that its weak stabilising springs hold more than their
    /// share of the load of (then `unheldNode` names it, and
    /// `stabilisedShare` gives that share).
    pub fn advance(&mut self, budget: usize) -> Result<bool, JsError> {
        self.status = match self.run.advance(budget) {
            Ok(status) => status,
            Err(error) => {
                match error {
                    FemError::ContactUnheld { node, motion } => {
                        self.unheld = Some((node, motion));
                    }
                    FemError::ContactStabilised {
                        node,
                        share,
                        limit,
                        motion,
                    } => {
                        self.unheld = Some((node, motion));
                        self.stabilised_share = Some((share, limit));
                    }
                    _ => {}
                }
                return Err(to_js(&error));
            }
        };
        Ok(self.status == NewtonStatus::Converged)
    }

    /// After `advance` refused a body whose weak stabilising springs held
    /// more than their share of its load, that share; the body and the
    /// motion the springs held it against are `unheldNode` and
    /// `unheldDirection`.
    #[wasm_bindgen(getter, js_name = stabilisedShare)]
    #[must_use]
    pub fn stabilised_share(&self) -> Option<f64> {
        self.stabilised_share.map(|(share, _)| share)
    }

    /// With `stabilisedShare`, the most of a body's load the springs may
    /// hold.
    #[wasm_bindgen(getter, js_name = stabilisedLimit)]
    #[must_use]
    pub fn stabilised_limit(&self) -> Option<f64> {
        self.stabilised_share.map(|(_, limit)| limit)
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

    /// The load increment being solved, from 1.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn increment(&self) -> u32 {
        match self.status {
            NewtonStatus::Solving { increment, .. }
            | NewtonStatus::Iterated { increment, .. }
            | NewtonStatus::Travelled { increment, .. }
            | NewtonStatus::Checking { increment, .. } => increment,
            NewtonStatus::Converged => self.increments,
        }
    }

    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn increments(&self) -> u32 {
        self.increments
    }

    /// Newton iterations of the current increment finished so far.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn iteration(&self) -> usize {
        match self.status {
            NewtonStatus::Solving { iteration, .. } => iteration.saturating_sub(1),
            NewtonStatus::Iterated { iteration, .. }
            | NewtonStatus::Travelled { iteration, .. } => iteration,
            NewtonStatus::Checking { .. } | NewtonStatus::Converged => 0,
        }
    }

    /// Whether the last `advance` returned after a finished Newton
    /// iteration or a travel, so `relativeResidual` belongs to it.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn iterated(&self) -> bool {
        matches!(
            self.status,
            NewtonStatus::Iterated { .. } | NewtonStatus::Travelled { .. }
        )
    }

    /// Travels of the current increment so far, where the last `advance`
    /// returned after one: a body held only by contact carried to what
    /// holds it, which spends no Newton iteration; 0 otherwise.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn travels(&self) -> usize {
        match self.status {
            NewtonStatus::Travelled { travels, .. } => travels,
            _ => 0,
        }
    }

    /// The out-of-balance force after the last iteration or travel,
    /// relative to the load; NaN unless `iterated`.
    #[wasm_bindgen(getter, js_name = relativeResidual)]
    #[must_use]
    pub fn relative_residual(&self) -> f64 {
        match self.status {
            NewtonStatus::Iterated {
                relative_residual, ..
            }
            | NewtonStatus::Travelled {
                relative_residual, ..
            } => relative_residual,
            _ => f64::NAN,
        }
    }

    /// The preconditioner, in words for the solve log.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn preconditioner(&self) -> String {
        self.preconditioner.clone()
    }

    /// Closed (touching) slave nodes in the current active set; 0 without
    /// contact.
    #[wasm_bindgen(getter, js_name = closedNodes)]
    #[must_use]
    pub fn closed_nodes(&self) -> usize {
        self.run.contact_state().map_or(0, |state| {
            state.closed.iter().filter(|&&closed| closed).count()
        })
    }

    /// Slave nodes the master surface covers at the current iterate; 0
    /// without contact.
    #[wasm_bindgen(getter, js_name = slaveNodes)]
    #[must_use]
    pub fn slave_nodes(&self) -> usize {
        self.run
            .contact_state()
            .map_or(0, |state| state.nodes.len())
    }

    /// The solution, once converged. Consumes the run.
    ///
    /// # Errors
    /// The run has not converged.
    pub fn finish(self) -> Result<LargeDeformationSolution, JsError> {
        let (solution, contact, rounding_floor) =
            self.run.into_solution().map_err(|error| to_js(&error))?;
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
        Ok(LargeDeformationSolution {
            elastic: ElasticSolution {
                full_dofs: solution.displacements.clone(),
                displacements: solution.displacements,
                iterations: cg_iterations,
                relative_residual: solution.relative_residual,
                unused_vertices: solution.unused_vertices,
                level_sizes: Vec::new(),
                reduction: None,
                internal_force: Some(solution.internal_force),
                contact_force: contact.as_ref().map(|(state, _)| state.nodal_force.clone()),
            },
            iterations,
            contact,
            rounding_floor,
            vertex_count: self.vertex_count,
        })
    }
}

/// A converged large-deformation solve.
#[wasm_bindgen]
pub struct LargeDeformationSolution {
    elastic: ElasticSolution,
    iterations: usize,
    contact: Option<ContactAtSolution>,
    rounding_floor: RoundingFloor,
    vertex_count: usize,
}

#[wasm_bindgen]
impl LargeDeformationSolution {
    /// The displacements as a solid solve's solution, for support reactions
    /// (from the internal force). Its `iterations` are the CG iterations of
    /// every correction and stability check; its `relativeResidual` the
    /// final out-of-balance force. Read stresses with `cauchyVonMises` and
    /// `cauchyStressTensors`.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn elastic(&self) -> ElasticSolution {
        self.elastic.clone()
    }

    /// Newton iterations over all increments.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn iterations(&self) -> usize {
        self.iterations
    }

    /// The contact corrections whose GMRES solve stopped at the rounding
    /// floor short of its tolerance, taken as inexact Newton steps.
    #[wasm_bindgen(getter, js_name = roundingFloorSolves)]
    #[must_use]
    pub fn rounding_floor_solves(&self) -> usize {
        self.rounding_floor.solves
    }

    /// The largest relative residual those solves reached; 0 without any.
    #[wasm_bindgen(getter, js_name = roundingFloorResidual)]
    #[must_use]
    pub fn rounding_floor_residual(&self) -> f64 {
        self.rounding_floor.largest_relative_residual
    }

    /// The contact at the solution — pressures (force per deformed area),
    /// gaps and status of every slave node — for a solve with contact;
    /// undefined without.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn contact(&self) -> Option<ContactSolution> {
        self.contact.as_ref().map(|contact| {
            ContactSolution::new(
                self.elastic.clone(),
                contact.clone(),
                self.iterations,
                self.vertex_count,
            )
        })
    }
}
