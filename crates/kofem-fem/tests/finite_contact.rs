// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Frictionless dual mortar contact under large deformation and large
//! sliding (KOF-487): the mortar integrals taken on the deformed geometry
//! at every Newton iteration, with their consistent linearisation, solved
//! by GMRES.
//!
//! * The condensed contact equations' derivative matches central
//!   differences, with every covered node closed and with the active set
//!   only partly closed, on non-matching meshes sliding across each other.
//! * Patch test under large deformation: two Neo-Hookean blocks with
//!   non-matching meshes, compressed by a fifth of their height, transmit a
//!   uniform contact pressure (Cauchy, on the deformed area) exactly, every
//!   correction meeting the GMRES tolerance.
//! * A block slid across another while pressed into it converges
//!   quadratically once the active set has settled.
//! * A block lowered tilted onto another comes to rest in as many
//!   iterations on a finer mesh: each correction closes on the way every
//!   node its step would carry through the other surface.
//! * A deep overlap left by a correction that moved a body across its gap
//!   is pushed apart, also where the two blocks' outer edges lie flush.
//! * A body only contact holds is pressed on across a gap without drifting
//!   (weak springs, as under small deformation), and a load along the
//!   contact that nothing holds is refused with its motion.
//! * The line search measures |Φ|² of the condensed equations with the set
//!   the settle left, and with the set a correction ended with where it
//!   closed nodes on the way: the correction is Newton's step for that set,
//!   lowering it at the rate −2·|Φ|².
//! * A column only contact holds stands below its buckling load and is
//!   refused past it: the stability check judges the deformation with the
//!   free rigid motions left out, not with springs that hide the buckling.
//! * Surfaces of hexahedra are refused.
//! * The state names the pair each node's condition belongs to.
//! * A block bearing on the edge of a narrower strip reports each node's
//!   force over the node's whole area on its surface, also where the strip
//!   covers a sliver of its support, and no closed node pulls (KOF-664).

#![allow(
    clippy::expect_used,
    clippy::cast_precision_loss,
    clippy::cast_possible_truncation,
    reason = "test fixtures: small structured meshes whose indices fit any integer type, and a \
              fixture that fails to build should abort the test"
)]

#[allow(
    dead_code,
    reason = "the stacked-blocks fixture serves the small-sliding contact tests as well; this \
              file uses part of it"
)]
mod stacked;

use std::collections::BTreeSet;

use kofem_fem::constraints::Dirichlet;
use kofem_fem::contact::{ContactPair, ContactState, UnheldMotion};
use kofem_fem::finite_contact::{FiniteContact, RoundingFloor, Stabilisation};
use kofem_fem::gmres::GmresSettings;
use kofem_fem::hyperelastic::TotalLagrangian;
use kofem_fem::nonlinear::{
    NewtonRun, NewtonSettings, NewtonStatus, NonlinearProblem, Settled, TangentSolver,
};
use kofem_fem::{
    AmgSettings, CsrMatrix, FemError, Isotropic, MaterialLaw, MortarFace, PreconditionerChoice,
    TetMesh,
};
use stacked::{stacked, symmetry_supports, Block, Shape, Stacked, POISSON};

const GMRES: GmresSettings = GmresSettings {
    relative_tolerance: 1e-12,
    restart: 30,
    deflation: 10,
    max_iterations: 2_000,
};

const YOUNG: f64 = 100.0;

/// The most of a loose body's load its springs may hold at a solution, as
/// the app sets it.
const SHARE: f64 = 1e-3;

fn multigrid() -> PreconditionerChoice {
    PreconditionerChoice::SmoothedAggregation(AmgSettings::default())
}

/// Two Neo-Hookean blocks of tetrahedra, the finer above, `gap` apart.
fn blocks(lower_cells: [usize; 3], upper_cells: [usize; 3], gap: f64) -> Stacked {
    let mut model = stacked(
        Block {
            cells: lower_cells,
            height: 1.0,
            shape: Shape::Tet,
            young: YOUNG,
        },
        Block {
            cells: upper_cells,
            height: 0.5,
            shape: Shape::Tet,
            young: YOUNG,
        },
        gap,
    );
    model
        .mesh
        .set_material_laws(&[MaterialLaw::NeoHookean, MaterialLaw::NeoHookean])
        .expect("two materials");
    model
}

fn pair(model: &Stacked) -> ContactPair {
    ContactPair {
        slave: model.upper_bottom.clone(),
        master: model.lower_top.clone(),
    }
}

fn evaluate(problem: &mut TotalLagrangian, displacements: &[f64]) -> (Vec<f64>, CsrMatrix) {
    let mut tangent = problem.tangent_pattern();
    let force = problem
        .internal_force_and_tangent(displacements, &mut tangent)
        .expect("a valid state");
    (force, tangent)
}

/// The out-of-balance force −`f_int` at `displacements` (no load), zero at
/// the supports, and the tangent.
fn residual_at(
    problem: &mut TotalLagrangian,
    displacements: &[f64],
    supports: &Dirichlet,
) -> (Vec<f64>, CsrMatrix) {
    let (force, tangent) = evaluate(problem, displacements);
    let mut residual: Vec<f64> = force.iter().map(|value| -value).collect();
    for (dof, _) in supports.prescribed() {
        residual[dof] = 0.0;
    }
    (residual, tangent)
}

/// A deformed state of the two blocks: the upper one pushed into the lower
/// one, slid across it and warped, the lower one warped too.
fn sliding_state(model: &Stacked) -> Vec<f64> {
    let mut displacements = vec![0.0; model.mesh.dof_count()];
    for (node, point) in model.vertices.iter().enumerate() {
        let [along_x, along_y, along_z] = *point;
        let warp = [
            0.02 * (3.0 * along_y + along_z).sin(),
            0.015 * (2.0 * along_x - along_z).cos(),
            0.01 * (4.0 * along_x * along_y).sin(),
        ];
        let slide = if node >= model.first_upper {
            [0.0731, -0.0412, -0.012 - 0.008 * along_x * along_y]
        } else {
            [0.0; 3]
        };
        for axis in 0..3 {
            displacements[3 * node + axis] = warp[axis] + slide[axis];
        }
    }
    displacements
}

#[test]
fn the_condensed_equations_derivative_matches_central_differences() {
    let model = blocks([2, 2, 2], [3, 3, 1], 0.0);
    let mesh = &model.mesh;
    let bottom: Vec<u32> = model
        .vertices
        .iter()
        .enumerate()
        .filter(|(_, point)| point[2] == 0.0)
        .flat_map(|(node, _)| (0..3).map(move |axis| (3 * node + axis) as u32))
        .collect();
    let supports =
        Dirichlet::new(mesh.dof_count(), &bottom, &vec![0.0; bottom.len()]).expect("supports");
    let mut contact =
        FiniteContact::new(mesh, &[pair(&model)], GMRES, multigrid(), SHARE).expect("a valid pair");
    let mut problem = TotalLagrangian::new(mesh);
    let state = sliding_state(&model);
    let slave_nodes: BTreeSet<usize> = model
        .upper_bottom
        .iter()
        .flat_map(|face| face.nodes.clone())
        .collect();
    let every_other: BTreeSet<usize> = slave_nodes.iter().copied().step_by(2).collect();
    for closed in [&slave_nodes, &every_other] {
        let (residual, tangent) = residual_at(&mut problem, &state, &supports);
        let (_, matrix) = contact
            .condensed_system(&state, &residual, &tangent, &supports, closed)
            .expect("valid integrals");
        let step = 1e-7;
        let mut worst: f64 = 0.0;
        let mut checked = 0;
        for column in 0..mesh.dof_count() {
            if supports.value(column).is_some() {
                continue;
            }
            let mut shifted = |sign: f64| {
                let mut moved = state.clone();
                moved[column] += sign * step;
                let (residual, tangent) =
                    residual_at(&mut TotalLagrangian::new(mesh), &moved, &supports);
                contact
                    .condensed_system(&moved, &residual, &tangent, &supports, closed)
                    .expect("valid integrals")
                    .0
            };
            let (ahead, behind) = (shifted(1.0), shifted(-1.0));
            let scale = (0..mesh.dof_count())
                .map(|row| {
                    matrix
                        .find(row, column)
                        .map_or(0.0, |at| matrix.values()[at].abs())
                })
                .fold(0.0, f64::max);
            for row in 0..mesh.dof_count() {
                if supports.value(row).is_some() {
                    continue;
                }
                let analytic = matrix
                    .find(row, column)
                    .map_or(0.0, |at| matrix.values()[at]);
                let difference = -(ahead[row] - behind[row]) / (2.0 * step);
                let error = (analytic - difference).abs() / scale;
                assert!(
                    error <= 1e-5,
                    "A[{row}, {column}] = {analytic}, central difference {difference} \
                     ({} of {} slave nodes closed)",
                    closed.len(),
                    slave_nodes.len()
                );
                worst = worst.max(error);
            }
            checked += 1;
        }
        println!(
            "{} of {} slave nodes closed: {checked} columns, worst relative error {worst:.2e}",
            closed.len(),
            slave_nodes.len()
        );
    }
}

/// The supports of a block pair pressed and slid: the lower bottom held,
/// the upper top moved by (`slide`, 0, −`press`); as (DOF, value).
fn pressed_and_slid(model: &Stacked, press: f64, slide: f64) -> (Vec<u32>, Vec<f64>) {
    let top = model.lower_height + model.upper.height;
    let mut dofs = Vec::new();
    let mut values = Vec::new();
    for (node, point) in model.vertices.iter().enumerate() {
        let moved = if point[2] == 0.0 {
            Some([0.0; 3])
        } else if (point[2] - top).abs() < 1e-12 {
            Some([slide, 0.0, -press])
        } else {
            None
        };
        if let Some(value) = moved {
            for (axis, component) in value.into_iter().enumerate() {
                dofs.push((3 * node + axis) as u32);
                values.push(component);
            }
        }
    }
    (dofs, values)
}

/// The patch test's supports: symmetry planes x = 0 and y = 0, the bottom
/// on rollers, the upper top pushed down by `press` and free to spread.
fn patch_supports(model: &Stacked, press: f64) -> (Vec<u32>, Vec<f64>) {
    let top = model
        .vertices
        .iter()
        .map(|point| point[2])
        .fold(f64::NEG_INFINITY, f64::max);
    let (mut dofs, mut values) = model.symmetry_supports();
    for (node, point) in model.vertices.iter().enumerate() {
        if (point[2] - top).abs() < 1e-12 {
            dofs.push((3 * node + 2) as u32);
            values.push(-press);
        }
    }
    (dofs, values)
}

/// A Newton run with large-deformation contact to the end, with the GMRES
/// iterations of each correction and the contact state after each iterate.
struct Run {
    displacements: Vec<f64>,
    internal_force: Vec<f64>,
    state: ContactState,
    /// Per increment: (relative residual, closed set changed) per iteration.
    history: Vec<Vec<(f64, bool)>>,
    gmres_iterations: Vec<usize>,
    rounding_floor: RoundingFloor,
}

fn run(
    mesh: &TetMesh,
    pairs: &[ContactPair],
    supports: (&[u32], &[f64]),
    increments: u32,
) -> Result<Run, FemError> {
    run_loaded(
        mesh,
        pairs,
        supports,
        &vec![0.0; mesh.dof_count()],
        increments,
    )
}

/// [`run`] with the nodal `forces` (3 per node).
fn run_loaded(
    mesh: &TetMesh,
    pairs: &[ContactPair],
    (dofs, values): (&[u32], &[f64]),
    forces: &[f64],
    increments: u32,
) -> Result<Run, FemError> {
    let solver = FiniteContact::new(mesh, pairs, GMRES, multigrid(), SHARE)?;
    let mut newton = NewtonRun::start(
        TotalLagrangian::new(mesh),
        solver,
        mesh,
        dofs,
        values,
        forces,
        NewtonSettings {
            increments,
            max_iterations: 30,
            tolerance: 1e-10,
        },
    )?;
    let mut history: Vec<Vec<(f64, bool)>> = Vec::new();
    let mut gmres_iterations = Vec::new();
    let closed_set = |newton: &NewtonRun<TotalLagrangian, FiniteContact>| -> Vec<usize> {
        newton.solver().state().map_or_else(Vec::new, |state| {
            state
                .nodes
                .iter()
                .zip(&state.closed)
                .filter(|(_, &closed)| closed)
                .map(|(&node, _)| node)
                .collect()
        })
    };
    let mut before = closed_set(&newton);
    loop {
        match newton.advance(usize::MAX)? {
            NewtonStatus::Converged => break,
            NewtonStatus::Iterated {
                increment,
                iteration,
                relative_residual,
            } => {
                let now = closed_set(&newton);
                if iteration == 1 {
                    history.push(Vec::new());
                }
                assert_eq!(history.len(), increment as usize);
                if let Some(last) = history.last_mut() {
                    last.push((relative_residual, now != before));
                }
                before = now;
                gmres_iterations.push(newton.solver().last_gmres_iterations());
            }
            // A travel is no Newton iteration: what it closes is not the
            // next iteration's change of set.
            NewtonStatus::Travelled { .. } => before = closed_set(&newton),
            NewtonStatus::Solving { .. } | NewtonStatus::Checking { .. } => {}
        }
    }
    let state = newton.solver().state().expect("settled");
    let rounding_floor = newton.solver().rounding_floor();
    let solution = newton.into_solution()?;
    Ok(Run {
        displacements: solution.displacements,
        internal_force: solution.internal_force,
        state,
        history,
        gmres_iterations,
        rounding_floor,
    })
}

#[test]
fn the_patch_test_passes_under_large_deformation() {
    let model = blocks([2, 2, 2], [3, 3, 2], 0.0);
    let press = 0.3;
    let (dofs, values) = patch_supports(&model, press);
    let outcome = run(&model.mesh, &[pair(&model)], (&dofs, &values), 4).expect("converges");
    let state = &outcome.state;
    assert_eq!(
        state.nodes.len(),
        16,
        "every bottom node of the upper block"
    );
    assert!(state.closed.iter().all(|&closed| closed));
    let mean = state.force() / state.area.iter().sum::<f64>();
    let spread = state
        .pressure
        .iter()
        .map(|pressure| (pressure - mean).abs())
        .fold(0.0, f64::max);
    // The reaction on the pressed top, which the contact must pass on.
    let top = model.lower_height + model.upper.height;
    let reaction: f64 = model
        .vertices
        .iter()
        .enumerate()
        .filter(|(_, point)| (point[2] - top).abs() < 1e-12)
        .map(|(node, _)| outcome.internal_force[3 * node + 2])
        .sum();
    println!(
        "patch test, compressed {:.0} %: pressure {mean:.6} (spread {:.2e}), contact force {:.6}, \
         top reaction {:.6}, deformed area {:.6}",
        100.0 * press / 1.5,
        spread / mean,
        state.force(),
        -reaction,
        state.area.iter().sum::<f64>()
    );
    assert!(mean > 0.0);
    assert!(spread <= 1e-8 * mean, "pressures {:?}", state.pressure);
    assert!((state.force() + reaction).abs() <= 1e-8 * state.force());
    // Homogeneous: every node of both blocks at the same lateral stretch.
    let stretch = |node: usize, axis: usize| {
        let point = model.vertices[node][axis];
        (point > 0.0).then(|| (point + outcome.displacements[3 * node + axis]) / point)
    };
    let lateral: Vec<f64> = (0..model.vertices.len())
        .flat_map(|node| [stretch(node, 0), stretch(node, 1)])
        .flatten()
        .collect();
    let first = lateral[0];
    assert!(first > 1.02, "the blocks spread out: stretch {first}");
    assert!(lateral
        .iter()
        .all(|value| (value - first).abs() <= 1e-8 * first));
    // Well conditioned: every correction meets the GMRES tolerance.
    assert_eq!(outcome.rounding_floor, RoundingFloor::default());
}

#[test]
fn newton_converges_quadratically_once_the_active_set_has_settled() {
    let model = blocks([2, 2, 2], [3, 3, 1], 0.0);
    let (dofs, values) = pressed_and_slid(&model, 0.08, 0.25);
    let outcome = run(&model.mesh, &[pair(&model)], (&dofs, &values), 5).expect("converges");
    let mut pairs = 0;
    for (increment, iterations) in outcome.history.iter().enumerate() {
        println!(
            "increment {}: residuals {:?}",
            increment + 1,
            iterations
                .iter()
                .map(|(residual, changed)| format!(
                    "{residual:.1e}{}",
                    if *changed { "*" } else { "" }
                ))
                .collect::<Vec<_>>()
        );
        // Pairs of iterations with the same active set before and after,
        // in the range where neither the start nor round-off dominates.
        for window in iterations.windows(2) {
            let [(previous, _), (next, changed)] = [window[0], window[1]];
            if changed || previous > 1e-2 || next < 1e-11 {
                continue;
            }
            let order = next.log10() / previous.log10();
            assert!(
                order >= 1.8,
                "increment {}: residual {previous:.2e} → {next:.2e}, order {order:.2}",
                increment + 1
            );
            pairs += 1;
        }
    }
    assert!(
        pairs >= 3,
        "{pairs} pairs of iterations under a settled set"
    );
    println!(
        "GMRES iterations per correction: {:?}",
        outcome.gmres_iterations
    );
    assert!(outcome.state.closed.iter().any(|&closed| closed));
}

/// The faces of `faces` whose corners all lie in `inside` along x.
fn strip(faces: &[MortarFace], inside: impl Fn(f64) -> bool) -> Vec<MortarFace> {
    faces
        .iter()
        .filter(|face| face.points.iter().all(|point| inside(point[0])))
        .cloned()
        .collect()
}

#[test]
fn the_state_names_the_pair_of_each_node() {
    // Two pairs on separate strips, x ≤ 1/3 and x ≥ 2/3 of the lower top,
    // with the upper bottom's strips x ≤ 1/4 and x ≥ 3/4 inside them, so no
    // node is on two contact sides.
    let model = blocks([3, 3, 2], [4, 4, 1], 0.0);
    let left = |along_x: f64| along_x <= 1.0 / 3.0 + 1e-12;
    let right = |along_x: f64| along_x >= 2.0 / 3.0 - 1e-12;
    let pairs = [
        ContactPair {
            slave: strip(&model.upper_bottom, |along_x| along_x <= 0.25 + 1e-12),
            master: strip(&model.lower_top, left),
        },
        ContactPair {
            slave: strip(&model.upper_bottom, |along_x| along_x >= 0.75 - 1e-12),
            master: strip(&model.lower_top, right),
        },
    ];
    let (dofs, values) = pressed_and_slid(&model, 0.05, 0.0);
    let outcome = run(&model.mesh, &pairs, (&dofs, &values), 2).expect("converges");
    let state = &outcome.state;
    assert_eq!(state.pairs.len(), state.nodes.len());
    let expected: Vec<usize> = state
        .nodes
        .iter()
        .map(|&node| usize::from(model.vertices[node][0] > 0.5))
        .collect();
    assert_eq!(state.pairs, expected, "nodes {:?}", state.nodes);
    assert_eq!(
        expected.iter().filter(|&&pair| pair == 0).count(),
        10,
        "the two columns of five slave nodes at x ≤ 1/4"
    );
    assert_eq!(expected.iter().filter(|&&pair| pair == 1).count(), 10);
}

#[test]
fn contact_surfaces_of_hexahedra_are_refused() {
    let model = stacked(
        Block {
            cells: [2, 2, 1],
            height: 1.0,
            shape: Shape::Hex,
            young: YOUNG,
        },
        Block {
            cells: [3, 3, 1],
            height: 0.5,
            shape: Shape::Tet,
            young: YOUNG,
        },
        0.0,
    );
    let refused = FiniteContact::new(&model.mesh, &[pair(&model)], GMRES, multigrid(), SHARE);
    assert!(
        matches!(&refused, Err(FemError::Contact { reason }) if reason.contains("tetrahedra")),
        "{:?}",
        refused.err()
    );
}

#[test]
fn a_share_for_the_springs_outside_zero_to_one_is_refused() {
    let model = blocks([1, 1, 1], [1, 1, 1], 0.0);
    for share in [0.0, -1e-3, 1.0, f64::NAN] {
        let refused = FiniteContact::new(&model.mesh, &[pair(&model)], GMRES, multigrid(), share);
        assert!(
            matches!(refused, Err(FemError::InvalidSettings { .. })),
            "share {share}"
        );
    }
}

/// The upper block `gap` above the lower one with no support of its own:
/// only the contact can hold it, and only along z. The lower block is held
/// by symmetry supports.
fn resting(gap: f64) -> (Stacked, Vec<u32>, Vec<f64>) {
    let model = blocks([2, 2, 2], [3, 3, 2], gap);
    let (dofs, values) = symmetry_supports(&model.vertices[..model.first_upper]);
    (model, dofs, values)
}

/// The upper block's top loaded by a uniform dead traction per undeformed
/// area, `lateral` along x and `vertical` along z.
fn top_load(model: &Stacked, lateral: f64, vertical: f64) -> Vec<f64> {
    let mut forces = model.top_traction(|_, _| vertical);
    let along_x = model.top_traction(|_, _| lateral);
    for node in 0..model.vertices.len() {
        forces[3 * node] = along_x[3 * node + 2];
    }
    forces
}

/// Pressed down across its gap, a body only contact holds comes to rest on
/// the other: the weak springs keep the first corrections finite, every
/// node closes, the contact carries the whole load and the block does not
/// drift along the surface it could slide on.
#[test]
fn a_body_only_contact_holds_is_pressed_on_across_a_gap() {
    let traction = -2.0;
    let (model, dofs, values) = resting(0.05);
    let forces = top_load(&model, 0.0, traction);
    let outcome =
        run_loaded(&model.mesh, &[pair(&model)], (&dofs, &values), &forces, 2).expect("converges");
    let state = &outcome.state;
    assert!(
        state.closed.iter().all(|&closed| closed),
        "every node closed"
    );
    // The top is 1 × 1: the dead load is the traction.
    assert!(
        (state.force() + traction).abs() <= 1e-8 * traction.abs(),
        "contact force {} carries the load {}",
        state.force(),
        -traction
    );
    // A 2 % compression spreads the block by about ν · 2 % of its width.
    let slide = (model.first_upper..model.vertices.len())
        .flat_map(|node| [0, 1].map(|axis| outcome.displacements[3 * node + axis]))
        .map(f64::abs)
        .fold(0.0, f64::max);
    assert!(slide <= 0.01, "slid {slide:e}");
}

/// Loaded across a gap of three contact edges, a body only contact holds
/// is carried to the other in one motion and comes to rest on it: a rigid
/// motion leaves its out-of-balance force as it was, so no correction of
/// Newton's lowers it, and the body is moved along it to where it first
/// meets the other surface (KOF-597).
#[test]
fn a_body_only_contact_holds_is_carried_across_a_wide_gap_onto_the_other() {
    let traction = -2.0;
    let (model, dofs, values) = resting(1.0);
    let forces = top_load(&model, 0.0, traction);
    let outcome =
        run_loaded(&model.mesh, &[pair(&model)], (&dofs, &values), &forces, 1).expect("converges");
    let state = &outcome.state;
    assert!(
        state.closed.iter().all(|&closed| closed),
        "every node closed"
    );
    assert!(
        (state.force() + traction).abs() <= 1e-8 * traction.abs(),
        "contact force {} carries the load {}",
        state.force(),
        -traction
    );
}

/// A load along the contact that nothing holds is refused, and named: the
/// block slides off the other, each correction carrying it along the load
/// by no more than a contact edge, and once the increment's iterations are
/// spent the refusal names the block a part of the load still drives that
/// nothing holds.
#[test]
fn a_load_along_the_contact_that_nothing_holds_is_refused() {
    let (model, dofs, values) = resting(0.05);
    let forces = top_load(&model, 0.5, -2.0);
    let error = run_loaded(&model.mesh, &[pair(&model)], (&dofs, &values), &forces, 1)
        .err()
        .expect("refused");
    assert!(
        matches!(error, FemError::ContactUnheld { node, .. } if node >= model.first_upper),
        "refused at a node of the upper block, got {error:?}"
    );
}

/// `model` with its upper block's bottom tilted: each upper node raised by
/// `slope` times its x, so the gap grows from `x = 0` to `x = 1`.
fn tilted(model: Stacked, slope: f64) -> Stacked {
    let first = model.first_upper;
    moved(model, |node, point| {
        if node >= first {
            [point[0], point[1], point[2] + slope * point[0]]
        } else {
            point
        }
    })
}

/// The rotation by `angle` about the y axis.
fn turning(angle: f64) -> [[f64; 3]; 3] {
    let (sine, cosine) = angle.sin_cos();
    [[cosine, 0.0, sine], [0.0, 1.0, 0.0], [-sine, 0.0, cosine]]
}

fn rotate(rotation: &[[f64; 3]; 3], vector: [f64; 3]) -> [f64; 3] {
    rotation.map(|row| {
        row.iter()
            .zip(vector)
            .map(|(entry, value)| entry * value)
            .sum()
    })
}

/// `model` with every node moved to `place(node, point)`, meshed anew.
fn moved(mut model: Stacked, place: impl Fn(usize, [f64; 3]) -> [f64; 3]) -> Stacked {
    let first = model.first_upper;
    for (node, point) in model.vertices.iter_mut().enumerate() {
        *point = place(node, *point);
    }
    let flat: Vec<f64> = model.vertices.iter().flatten().copied().collect();
    let tets: Vec<u32> = model.mesh.tets().iter().flatten().copied().collect();
    let material: Vec<u32> = model
        .mesh
        .tets()
        .iter()
        .map(|tet| u32::from(tet[0] as usize >= first))
        .collect();
    model.mesh = TetMesh::new(
        &flat,
        &tets,
        &material,
        vec![
            Isotropic::new(0, model.lower.young, POISSON).expect("valid material"),
            Isotropic::new(1, model.upper.young, POISSON).expect("valid material"),
        ],
    )
    .expect("a valid moved mesh");
    model
        .mesh
        .set_material_laws(&[MaterialLaw::NeoHookean, MaterialLaw::NeoHookean])
        .expect("two materials");
    for face in model
        .upper_bottom
        .iter_mut()
        .chain(model.upper_top.iter_mut())
        .chain(model.lower_top.iter_mut())
    {
        face.points = face
            .nodes
            .iter()
            .map(|&node| model.vertices[node])
            .collect();
        let element = model
            .mesh
            .tets()
            .iter()
            .find(|tet| face.nodes.iter().all(|node| tet.contains(&(*node as u32))))
            .expect("each face bounds a tetrahedron");
        face.element_centroid = std::array::from_fn(|axis| {
            element
                .iter()
                .map(|&node| model.vertices[node as usize][axis])
                .sum::<f64>()
                / 4.0
        });
    }
    model
}

/// The state gives each condition the outward unit normal of its node's own
/// surface on the deformed geometry, so the forces −pⱼ Dⱼⱼ nⱼ the
/// conditions exert balance the load on a body only contact holds, pressed
/// across a contact turned away from the axes.
#[test]
fn the_forces_along_the_conditions_normals_balance_the_load_of_a_turned_contact() {
    let rotation = turning(0.3);
    let model = moved(blocks([2, 2, 2], [3, 3, 2], 0.05), |_, point| {
        rotate(&rotation, point)
    });
    let dofs: Vec<u32> = (0..3 * model.first_upper as u32).collect();
    let values = vec![0.0; dofs.len()];
    let pressing = top_load(&model, 0.0, -2.0);
    let forces: Vec<f64> = pressing
        .chunks(3)
        .flat_map(|force| rotate(&rotation, [0.0, 0.0, force[2]]))
        .collect();
    let outcome =
        run_loaded(&model.mesh, &[pair(&model)], (&dofs, &values), &forces, 2).expect("converges");
    let state = &outcome.state;
    assert!(
        state.closed.iter().all(|&closed| closed),
        "every node closed"
    );
    let load: [f64; 3] = std::array::from_fn(|axis| forces.iter().skip(axis).step_by(3).sum());
    let mut contact = [0.0; 3];
    for (index, normal) in state.normal.iter().enumerate() {
        let length = normal.iter().map(|value| value * value).sum::<f64>().sqrt();
        assert!((length - 1.0).abs() <= 1e-12, "normal {normal:?}");
        for axis in 0..3 {
            contact[axis] -= state.pressure[index] * state.area[index] * normal[axis];
        }
    }
    let size = load.iter().map(|value| value * value).sum::<f64>().sqrt();
    for axis in 0..3 {
        assert!(
            (contact[axis] + load[axis]).abs() <= 1e-8 * size,
            "contact force {contact:?} against the load {load:?}"
        );
    }
}

/// Newton iterations for the tilted upper block of `upper_cells` to come
/// to rest under the pressing traction.
fn tilted_block_iterations(upper_cells: [usize; 3]) -> usize {
    let model = tilted(blocks([2, 2, 2], upper_cells, 0.02), 0.05);
    // Held across on the symmetry planes, so the tilted surface's normals
    // do not push it aside: it comes down, and closes by deforming.
    let (dofs, values) = symmetry_supports(&model.vertices);
    let forces = top_load(&model, 0.0, -2.0);
    let outcome = run_loaded(&model.mesh, &[pair(&model)], (&dofs, &values), &forces, 1)
        .expect("comes to rest");
    assert!(
        outcome.state.closed.iter().all(|&closed| closed),
        "the whole bottom closed"
    );
    let iterations = outcome.history[0].len();
    println!(
        "{upper_cells:?}: {iterations} iterations, {:?}",
        outcome.history[0]
    );
    iterations
}

/// A block lowered tilted onto another closes its contact from one edge to
/// the other, and comes to rest in as many Newton iterations on a mesh with
/// twice the nodes along that way: each correction solves the linearised
/// contact to its own active set, closing on the way every node its step
/// would carry through the other surface, rather than stopping at the first
/// and leaving the next to the next iteration.
#[test]
fn a_tilted_block_comes_to_rest_in_iterations_independent_of_its_mesh() {
    let coarse = tilted_block_iterations([4, 4, 2]);
    let fine = tilted_block_iterations([8, 8, 2]);
    assert!(
        fine <= coarse + 1,
        "{fine} iterations on the fine mesh, {coarse} on the coarse"
    );
}

/// A tilted block pressed near its high end is carried across its gap onto
/// its low edge and pivots down onto the rest, which lifts the low edge off
/// again: within one correction, the solve closes the nodes its step
/// carries through the other surface and then opens the closed nodes its
/// solution leaves pulling, so after the iteration that carries it its
/// contact settles in the two corrections the closing alone takes, on
/// either mesh.
#[test]
fn a_block_pivoting_off_the_edge_it_landed_on_settles_in_two_corrections() {
    for cells in [[3, 3, 2], [6, 6, 2]] {
        let model = tilted(blocks([2, 2, 2], cells, 0.02), 0.05);
        let (dofs, values) = symmetry_supports(&model.vertices);
        let forces = model.top_traction(|along, _| if along >= 0.75 { -2.0 } else { 0.0 });
        let outcome = run_loaded(&model.mesh, &[pair(&model)], (&dofs, &values), &forces, 1)
            .expect("comes to rest");
        let state = &outcome.state;
        assert!(
            state.closed.iter().any(|&closed| !closed) && state.closed.iter().any(|&closed| closed),
            "part of the bottom closed, part open"
        );
        let changes = outcome.history[0]
            .iter()
            .skip(1)
            .filter(|&&(_, changed)| changed)
            .count();
        assert!(
            changes <= 2,
            "{cells:?}: the set changed in {changes} iterations, {:?}",
            outcome.history[0]
        );
    }
}

/// The first correction of an increment moves a body across its gap without
/// contact, so it can leave a deep overlap (here a fifth of the upper
/// block's height) — and the coincident outer edges of the two blocks make
/// the segmentation degenerate there. The next corrections push it apart
/// and the patch test's uniform pressure comes out.
#[test]
fn a_deep_overlap_left_by_the_first_correction_is_pushed_apart() {
    let gap = 0.5;
    let mut model = stacked(
        Block {
            cells: [2, 2, 4],
            height: 10.0,
            shape: Shape::Tet,
            young: YOUNG,
        },
        Block {
            cells: [3, 3, 4],
            height: 10.0,
            shape: Shape::Tet,
            young: YOUNG,
        },
        gap,
    );
    model
        .mesh
        .set_material_laws(&[MaterialLaw::NeoHookean, MaterialLaw::NeoHookean])
        .expect("two materials");
    // The first of five increments moves the upper block 0.9 down, 0.4 into
    // the lower one.
    let (dofs, values) = patch_supports(&model, gap + 4.0);
    let outcome = run(&model.mesh, &[pair(&model)], (&dofs, &values), 5).expect("converges");
    let state = &outcome.state;
    assert!(state.closed.iter().all(|&closed| closed));
    let mean = state.force() / state.area.iter().sum::<f64>();
    let spread = state
        .pressure
        .iter()
        .map(|pressure| (pressure - mean).abs())
        .fold(0.0, f64::max);
    println!(
        "deep overlap: first increment's residuals {:?}, pressure {mean:.6}, spread {:.2e}",
        outcome.history[0],
        spread / mean
    );
    assert!(spread <= 1e-8 * mean, "pressures {:?}", state.pressure);
}

/// |Φ|² of the condensed equations at `displacements`, the nodes `closed`
/// closed.
fn condensed_imbalance(
    contact: &mut FiniteContact,
    mesh: &TetMesh,
    displacements: &[f64],
    supports: &Dirichlet,
    closed: &BTreeSet<usize>,
) -> f64 {
    let (residual, tangent) = residual_at(&mut TotalLagrangian::new(mesh), displacements, supports);
    let (phi, _) = contact
        .condensed_system(displacements, &residual, &tangent, supports, closed)
        .expect("valid integrals");
    phi.iter().map(|value| value * value).sum()
}

#[test]
fn the_line_search_measures_the_condensed_equations_with_the_set_solved_with() {
    // Of the slid state's twelve covered nodes, about half overlap.
    let model = blocks([2, 2, 2], [3, 3, 1], 0.0125);
    let mesh = &model.mesh;
    let (dofs, values) = patch_supports(&model, 0.05);
    let supports = Dirichlet::new(mesh.dof_count(), &dofs, &values).expect("supports");
    let mut contact =
        FiniteContact::new(mesh, &[pair(&model)], GMRES, multigrid(), SHARE).expect("a valid pair");
    let mut problem = TotalLagrangian::new(mesh);
    let start = sliding_state(&model);
    let (residual, tangent) = residual_at(&mut problem, &start, &supports);
    contact
        .settle(&start, residual.clone(), &tangent, &supports)
        .expect("settles");
    let closed_at = |contact: &FiniteContact| -> BTreeSet<usize> {
        let state = contact.state().expect("settled");
        state
            .nodes
            .iter()
            .zip(&state.closed)
            .filter(|(_, &closed)| closed)
            .map(|(&node, _)| node)
            .collect()
    };
    let settled = closed_at(&contact);
    let measured = contact
        .imbalance(&start, &residual, &tangent, &supports)
        .expect("measures")
        .expect("a contact solve searches its corrections");
    let condensed = condensed_imbalance(&mut contact, mesh, &start, &supports, &settled);
    assert!(
        (measured - condensed).abs() <= 1e-12 * condensed,
        "measured {measured}, condensed {condensed}"
    );

    let prescribed = supports.with_values(|dof, value| value - start[dof]);
    contact
        .start(tangent, residual.clone(), &prescribed)
        .expect("starts");
    while !contact.advance(usize::MAX).expect("solves").ready {}
    let (correction, _) = contact.finish().expect("finishes");
    let solved = closed_at(&contact);
    assert!(
        solved.is_superset(&settled) && solved.len() > settled.len(),
        "the correction closed no node on the way: {} of {} closed",
        solved.len(),
        settled.len()
    );
    let from = contact
        .solved_imbalance()
        .expect("a correction that closed nodes measures with them");
    let condensed = condensed_imbalance(&mut contact, mesh, &start, &supports, &solved);
    assert!(
        (from - condensed).abs() <= 1e-12 * condensed,
        "measured {from}, condensed with the set solved with {condensed}"
    );

    let step = 1e-7;
    let moved: Vec<f64> = start
        .iter()
        .zip(&correction)
        .map(|(from, delta)| from + step * delta)
        .collect();
    let moved_supports = supports.with_values(|dof, _| moved[dof]);
    let after = condensed_imbalance(&mut contact, mesh, &moved, &moved_supports, &solved);
    let slope = (after - from) / step;
    let expected = -2.0 * from;
    println!(
        "closed {} then {} of the slave nodes: slope {slope:.6e}, expected {expected:.6e}",
        settled.len(),
        solved.len()
    );
    assert!(
        (slope - expected).abs() <= 1e-4 * expected.abs(),
        "slope {slope}, expected {expected}"
    );
}

/// A correction's rigid rotation of a body only contact holds is applied
/// as the rotation itself, not along its tangent line, which would stretch
/// the body by half the angle squared: distances between the body's nodes
/// stay as they were, and the rest of the model moves along the line.
#[test]
fn a_loose_body_turns_by_the_rotation_a_correction_asks_for() {
    let (model, dofs, values) = resting(0.05);
    let mesh = &model.mesh;
    let supports = Dirichlet::new(mesh.dof_count(), &dofs, &values).expect("supports");
    let mut contact =
        FiniteContact::new(mesh, &[pair(&model)], GMRES, multigrid(), SHARE).expect("a valid pair");
    let start = vec![0.0; mesh.dof_count()];
    let (residual, tangent) = residual_at(&mut TotalLagrangian::new(mesh), &start, &supports);
    contact
        .settle(&start, residual, &tangent, &supports)
        .expect("settles");
    let upper = model.first_upper..model.vertices.len();
    let count = upper.len() as f64;
    let centre: [f64; 3] = std::array::from_fn(|axis| {
        upper
            .clone()
            .map(|node| model.vertices[node][axis])
            .sum::<f64>()
            / count
    });
    // A quarter-radian turn about z and a small one about x, as the
    // linearised rotation ω × (x − c).
    let spin = [0.05, 0.0, 0.25];
    let mut correction = vec![0.0; mesh.dof_count()];
    for node in upper.clone() {
        let arm: [f64; 3] = std::array::from_fn(|axis| model.vertices[node][axis] - centre[axis]);
        let turn = [
            spin[1] * arm[2] - spin[2] * arm[1],
            spin[2] * arm[0] - spin[0] * arm[2],
            spin[0] * arm[1] - spin[1] * arm[0],
        ];
        correction[3 * node..3 * node + 3].copy_from_slice(&turn);
    }
    let moved = contact
        .retract(&start, &correction, 1.0)
        .expect("a loose body turns along its rotation");
    let at = |node: usize| -> [f64; 3] {
        std::array::from_fn(|axis| model.vertices[node][axis] + moved[3 * node + axis])
    };
    let distance = |lhs: [f64; 3], rhs: [f64; 3]| -> f64 {
        (0..3)
            .map(|axis| (lhs[axis] - rhs[axis]).powi(2))
            .sum::<f64>()
            .sqrt()
    };
    let mut worst: f64 = 0.0;
    for first in upper.clone() {
        for second in upper.clone().filter(|&node| node > first) {
            let before = distance(model.vertices[first], model.vertices[second]);
            worst = worst.max((distance(at(first), at(second)) - before).abs() / before);
        }
    }
    assert!(worst <= 1e-12, "a distance changed by {worst:e} of itself");
    assert!(
        moved[..3 * model.first_upper]
            .iter()
            .all(|&value| value == 0.0),
        "the held block stays"
    );
}

/// The resting block, touching the other, slid by 0.1 along x, pressed by
/// `traction` and settled until its closed set stays: its springs,
/// anchored where it started, stretched by the slide, which nothing else
/// drives. Returns the solver, the load and what the
/// last settle reported.
fn slid_settle(traction: f64) -> (Stacked, FiniteContact, Vec<f64>, Settled) {
    let (model, dofs, values) = resting(0.0);
    let mesh = &model.mesh;
    let supports = Dirichlet::new(mesh.dof_count(), &dofs, &values).expect("supports");
    let mut contact =
        FiniteContact::new(mesh, &[pair(&model)], GMRES, multigrid(), SHARE).expect("a valid pair");
    let mut slid = vec![0.0; mesh.dof_count()];
    for node in model.first_upper..model.vertices.len() {
        slid[3 * node] = 0.1;
    }
    let (mut residual, tangent) = residual_at(&mut TotalLagrangian::new(mesh), &slid, &supports);
    for (force, load) in residual.iter_mut().zip(top_load(&model, 0.0, traction)) {
        *force += load;
    }
    let mut settled = contact
        .settle(&slid, residual.clone(), &tangent, &supports)
        .expect("settles");
    for _ in 0..3 {
        if !settled.changed {
            break;
        }
        settled = contact
            .settle(&slid, residual.clone(), &tangent, &supports)
            .expect("settles");
    }
    assert!(!settled.changed, "the closed set stays");
    (model, contact, residual, settled)
}

/// The force along x the springs hold in what a settle reported, and the
/// load on the upper block.
fn held_force(model: &Stacked, residual: &[f64], reported: &[f64]) -> (f64, f64) {
    let upper = model.first_upper..model.vertices.len();
    let held: f64 = upper
        .clone()
        .map(|node| residual[3 * node] - reported[3 * node])
        .sum();
    let load: f64 = upper.map(|node| residual[3 * node + 2]).sum();
    (held.abs(), load.abs())
}

/// The weak springs that keep a loose body's corrections finite are part of
/// the balance a settle reports, which the driver tests, and the settle says
/// what share of the body's load they hold: slid along the contact it rests
/// on, a block's stretched springs hold it against the slide, and the
/// settle names that share and motion.
#[test]
fn a_settle_reports_the_balance_with_the_springs_and_the_share_they_hold() {
    let (model, contact, residual, settled) = slid_settle(-2.0);
    let (held, load) = held_force(&model, &residual, &settled.residual);
    assert!(held > 0.0, "the stretched springs hold the block");
    let [stabilised] = contact.stabilisation()[..] else {
        panic!("one loose body: {:?}", contact.stabilisation());
    };
    assert_eq!(stabilised.node, model.first_upper);
    let ratio = stabilised.share * load / held;
    assert!(
        (0.9..=1.1).contains(&ratio),
        "share {:e} of a load {load:e}, the springs holding {held:e}",
        stabilised.share
    );
    assert!(
        matches!(stabilised.motion, UnheldMotion::Along(direction) if direction[0].abs() > 0.99),
        "held against the slide along x: {:?}",
        stabilised.motion
    );
    assert!(stabilised.share < SHARE, "a small share");
    assert!(!settled.pending, "within the share, nothing is pending");
    assert!(
        contact.unconverged().is_none(),
        "nothing refused: {:?}",
        contact.unconverged()
    );
}

/// Springs that hold more than [`SHARE`] of a body's load
/// keep its settle pending, and an increment that ends so is refused,
/// naming the body and the motion they hold it against.
#[test]
fn springs_that_hold_more_than_their_share_refuse_the_increment() {
    let (_, pressed, ..) = slid_settle(-2.0);
    let [Stabilisation { share, .. }] = pressed.stabilisation()[..] else {
        panic!("one loose body");
    };
    // The springs hold the same force under any load: three times the
    // share under a load so much lighter.
    let (model, contact, _, settled) = slid_settle(-2.0 * share / (3.0 * SHARE));
    assert!(settled.pending, "the springs hold too much to converge");
    match contact.unconverged() {
        Some(FemError::ContactStabilised {
            node,
            share,
            limit,
            motion: UnheldMotion::Along(direction),
        }) => {
            assert_eq!(node, model.first_upper);
            assert_eq!(limit, SHARE);
            assert!(
                (2.5 * SHARE..=3.5 * SHARE).contains(&share),
                "share {share:e}"
            );
            assert!(direction[0].abs() > 0.99, "along x: {direction:?}");
        }
        other => panic!("refused as stabilised: {other:?}"),
    }
}

/// A body that the contact holds on one side only slides along it until a
/// contact within its reach holds it. The lower block's top is a V groove
/// with flanks of slope 0.2 meeting at x = ½; the upper block's bottom is
/// the same V, its tip half a lower cell short of the groove's and high
/// enough that it rests on the groove's left flank alone. Pressed down,
/// it slides down that flank, along a motion only the weak springs hold,
/// until its right flank meets the groove's: the tips meet, the flanks
/// carry the whole load, and nothing is left overlapping.
#[test]
fn a_body_a_light_load_drives_along_the_contact_slides_onto_what_holds_it() {
    let slope = 0.2;
    let groove = 0.5;
    let reach = 1.0 / 12.0;
    let width = 7.0 / 12.0;
    let gap = slope * reach + 0.02;
    let mut model = stacked(
        Block {
            cells: [6, 3, 2],
            height: 1.0,
            shape: Shape::Tet,
            young: YOUNG,
        },
        Block {
            cells: [4, 3, 2],
            height: 0.5,
            shape: Shape::Tet,
            young: YOUNG,
        },
        gap,
    );
    model
        .mesh
        .set_material_laws(&[MaterialLaw::NeoHookean, MaterialLaw::NeoHookean])
        .expect("two materials");
    let first = model.first_upper;
    let lower_height = model.lower_height;
    let upper_base = lower_height + gap;
    let upper_height = model.upper.height;
    // Half of a model symmetric about y = 0: the upper block is held there
    // too, so that only the motions along the contact are left to it.
    let (mut dofs, mut values) = symmetry_supports(&model.vertices[..first]);
    for (node, point) in model.vertices.iter().enumerate().skip(first) {
        if point[1] == 0.0 {
            dofs.push(3 * node as u32 + 1);
            values.push(0.0);
        }
    }
    let tip = groove - reach;
    let model = moved(model, |node, point| {
        if node >= first {
            let along = tip - width / 2.0 + width * point[0];
            let below_top = 1.0 - (point[2] - upper_base) / upper_height;
            [
                along,
                point[1],
                point[2] + slope * (along - tip).abs() * below_top,
            ]
        } else {
            let rise = slope * (point[0] - groove).abs() * point[2] / lower_height;
            [point[0], point[1], point[2] + rise]
        }
    });
    let contact = ContactPair {
        slave: model.lower_top.clone(),
        master: model.upper_bottom.clone(),
    };
    let forces = top_load(&model, 0.0, -2.0);
    let outcome = run_loaded(&model.mesh, &[contact], (&dofs, &values), &forces, 1)
        .expect("held in the groove");
    let slid = (first..model.vertices.len())
        .map(|node| outcome.displacements[3 * node])
        .sum::<f64>()
        / (model.vertices.len() - first) as f64;
    assert!(
        (slid - reach).abs() <= 0.05 * reach,
        "slid {slid} into the groove {reach} away"
    );
    let load: [f64; 3] = std::array::from_fn(|axis| forces.iter().skip(axis).step_by(3).sum());
    let mut carried = [0.0; 3];
    for (index, normal) in outcome.state.normal.iter().enumerate() {
        for axis in 0..3 {
            // The slave nodes are the lower block's: the upper one gets the
            // opposite of their push.
            carried[axis] +=
                outcome.state.pressure[index] * outcome.state.area[index] * normal[axis];
        }
    }
    // Along y the symmetry plane holds the block as well.
    for axis in [0, 2] {
        assert!(
            (carried[axis] + load[axis]).abs() <= 1e-8 * 2.0,
            "contact force {carried:?} against the load {load:?}"
        );
    }
}

/// A block resting in a V-groove of `slope` (rising from x = 0.5 to both
/// sides), held along y on its face at y = 0, pushed down by 2 and sideways
/// along x by `ratio` times what the groove holds, F = ratio · s · W.
/// Returns the nodal forces and the solve in one increment.
fn grooved(slope: f64, ratio: f64) -> (Vec<f64>, Result<Run, FemError>) {
    let model = blocks([2, 2, 2], [3, 3, 2], 0.05);
    let first = model.first_upper;
    let lower_height = model.lower_height;
    let model = moved(model, |node, point| {
        let rise = slope * (point[0] - 0.5).abs();
        let share = if node >= first {
            1.0
        } else {
            point[2] / lower_height
        };
        [point[0], point[1], point[2] + share * rise]
    });
    let (mut dofs, mut values) = symmetry_supports(&model.vertices[..first]);
    for (node, point) in model.vertices.iter().enumerate().skip(first) {
        if point[1] == 0.0 {
            dofs.push(3 * node as u32 + 1);
            values.push(0.0);
        }
    }
    let vertical: f64 = -2.0;
    let forces = top_load(&model, ratio * slope * vertical.abs(), vertical);
    let outcome = run_loaded(&model.mesh, &[pair(&model)], (&dofs, &values), &forces, 1);
    (forces, outcome)
}

/// Assert that the contact of the groove `outcome` carries the load
/// `forces` along x and z (along y the face at y = 0 holds the block as
/// well).
fn assert_carried_by_the_groove(forces: &[f64], outcome: &Run, case: &str) {
    let state = &outcome.state;
    let load: [f64; 3] = std::array::from_fn(|axis| forces.iter().skip(axis).step_by(3).sum());
    // The slave nodes are the upper block's: a condition pushes its node
    // with −pressure · area · normal.
    let carried: [f64; 3] = std::array::from_fn(|axis| {
        (0..state.nodes.len())
            .map(|index| -state.pressure[index] * state.area[index] * state.normal[index][axis])
            .sum()
    });
    for axis in [0, 2] {
        assert!(
            (carried[axis] + load[axis]).abs() <= 1e-8 * load[2].abs(),
            "{case}: contact force {carried:?} against the load {load:?}"
        );
    }
}

/// A block in a shallow groove, its slope 0.02, pushed sideways by a
/// twentieth of what the slope holds: the push needs a pressure difference
/// between the flanks of F/s, which takes a shift or tilt far beyond the
/// elastic displacements, and the block is carried onto the flank that
/// holds it rather than refused before it gets there (KOF-604).
#[test]
fn a_block_a_shallow_groove_holds_is_carried_onto_its_flank() {
    let (forces, outcome) = grooved(0.02, 0.05);
    assert_carried_by_the_groove(&forces, &outcome.expect("held by the groove"), "slope 0.02");
}

/// The pushes of KOF-604's table are carried, and with room: each in no
/// more than two thirds of the 30 iterations the app gives an increment
/// (`max_iterations` of [`run_loaded`]), so that a finer mesh or a rounder
/// flank does not tip one over the limit. Holding them takes a tilt or a
/// slide many times the elastic displacements, along which the closed gaps
/// hold the block only by the slope.
#[test]
fn a_block_a_groove_holds_is_carried_at_the_pushes_it_holds() {
    let mut failures = Vec::new();
    for (slope, ratio) in [
        (1e-3, 0.15),
        (1e-3, 0.25),
        (1e-3, 0.5),
        (1e-2, 0.25),
        (1e-2, 0.5),
        (2e-2, 0.15),
        (2e-2, 0.25),
        (2e-2, 0.5),
        (3e-2, 0.15),
    ] {
        let case = format!("slope {slope}, F = {ratio} · s · W");
        let (forces, outcome) = grooved(slope, ratio);
        match outcome {
            Ok(outcome) => {
                assert_carried_by_the_groove(&forces, &outcome, &case);
                let iterations = outcome.history[0].len();
                if iterations > 20 {
                    failures.push(format!("{case}: {iterations} iterations"));
                }
            }
            Err(error) => failures.push(format!("{case}: {error}")),
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

/// Holding the block within reach of the groove costs about one more linear
/// solve a correction, not one for each of its rigid motions: a correction
/// that closes nodes one after the other solves again for each, and a part
/// that hangs in a slot closes a dozen (the hook interlock example).
#[test]
fn bounding_a_rigid_motion_costs_few_linear_solves() {
    for (slope, ratio) in [(1e-3, 0.5), (1e-2, 0.5), (2e-2, 0.5)] {
        let outcome = grooved(slope, ratio).1.expect("held by the groove");
        let spent: usize = outcome.gmres_iterations.iter().sum();
        // A solve that nothing bounds, near the converged state.
        let newton = *outcome.gmres_iterations.last().expect("an iteration");
        let solves = spent / (newton * outcome.gmres_iterations.len());
        assert!(
            solves <= 4,
            "slope {slope}, F = {ratio} · s · W: {:?}",
            outcome.gmres_iterations
        );
    }
}

/// A column 8 tall on a 1 × 1 base, standing on the lower block with no
/// support of its own, its top pushed down by `load_over_euler` times
/// Euler's load π²·E·I/(4·L²) of a column clamped at its foot (the gap rows
/// hold the foot's rotation, nothing holds it sideways or the top).
fn loose_column(load_over_euler: f64, increments: u32) -> Result<Run, FemError> {
    let mut model = stacked(
        Block {
            cells: [2, 2, 2],
            height: 1.0,
            shape: Shape::Tet,
            young: YOUNG,
        },
        Block {
            cells: [2, 2, 16],
            height: 8.0,
            shape: Shape::Tet,
            young: YOUNG,
        },
        0.0,
    );
    model
        .mesh
        .set_material_laws(&[MaterialLaw::NeoHookean, MaterialLaw::NeoHookean])
        .expect("two materials");
    let (dofs, values) = symmetry_supports(&model.vertices[..model.first_upper]);
    let (length, inertia) = (model.upper.height, 1.0 / 12.0);
    let euler = std::f64::consts::PI.powi(2) * YOUNG * inertia / (4.0 * length * length);
    let forces = top_load(&model, 0.0, -load_over_euler * euler);
    run_loaded(
        &model.mesh,
        &[pair(&model)],
        (&dofs, &values),
        &forces,
        increments,
    )
}

/// The stability check judges the deformation of a body only contact
/// holds, its free rigid motions left to the operator: below its buckling
/// load the column stands straight, past it the solve is refused. On this
/// mesh the same column held by supports buckles between 1.6 and 1.8 times
/// Euler's load (linear tetrahedra are stiff in bending).
#[test]
fn a_loose_column_below_its_buckling_load_stands_straight() {
    let outcome = loose_column(0.8, 2).expect("stable");
    let sideways = outcome.displacements.chunks(3).fold(0.0_f64, |max, node| {
        max.max(node[0].abs()).max(node[1].abs())
    });
    // Spread by the compression alone: ν·σ/E of its unit width.
    assert!(sideways <= 1e-3, "the column moved sideways by {sideways}");
}

/// Loaded in steps, the column stands below its buckling load too: as the
/// second increment converges, the force out of balance on it falls from
/// round-off to a few times the solve's tolerance and back, which is no
/// motion its load drives it in.
#[test]
fn a_loose_column_loaded_in_steps_below_its_buckling_load_stands() {
    for load_over_euler in [1.0, 1.4] {
        let outcome = loose_column(load_over_euler, 2)
            .unwrap_or_else(|error| panic!("{load_over_euler} × Euler's load: {error}"));
        let sideways = outcome.displacements.chunks(3).fold(0.0_f64, |max, node| {
            max.max(node[0].abs()).max(node[1].abs())
        });
        // Spread by the compression alone: ν·σ/E of its unit width, σ the
        // load over the unit area. A slide or a tilt would move it further.
        let euler = std::f64::consts::PI.powi(2) * YOUNG / (12.0 * 4.0 * 8.0 * 8.0);
        let spread = POISSON * load_over_euler * euler / YOUNG;
        assert!(
            sideways <= spread,
            "{load_over_euler} × Euler's load: the column moved sideways by {sideways}, \
             more than its spread {spread}"
        );
    }
}

#[test]
fn a_loose_column_past_its_buckling_load_is_refused_as_unstable() {
    // Increment 1 (Euler's load) is stable; increment 2 (twice it) is not.
    let error = loose_column(2.0, 2).err().expect("unstable");
    assert!(
        matches!(
            error,
            FemError::TangentNotPositiveDefinite {
                increment: 2,
                increments: 2,
                ..
            }
        ),
        "{error}"
    );
}

/// ∫ Nⱼ over the faces of `faces` around each node, on the geometry the
/// `displacements` (3 per node) leave: a third of each triangle's area to
/// each of its corners.
fn nodal_areas(
    faces: &[MortarFace],
    vertices: &[[f64; 3]],
    displacements: &[f64],
) -> std::collections::BTreeMap<usize, f64> {
    let at = |node: usize| -> [f64; 3] {
        std::array::from_fn(|axis| vertices[node][axis] + displacements[3 * node + axis])
    };
    let mut areas = std::collections::BTreeMap::new();
    for face in faces {
        let corner = at(face.nodes[0]);
        let edge = |to: usize| -> [f64; 3] {
            let point = at(face.nodes[to]);
            std::array::from_fn(|axis| point[axis] - corner[axis])
        };
        let (first, second) = (edge(1), edge(2));
        let cross = [
            first[1] * second[2] - first[2] * second[1],
            first[2] * second[0] - first[0] * second[2],
            first[0] * second[1] - first[1] * second[0],
        ];
        let area = cross.iter().map(|value| value * value).sum::<f64>().sqrt() / 2.0;
        for &node in &face.nodes {
            *areas.entry(node).or_default() += area / 3.0;
        }
    }
    areas
}

/// A finer block overhangs a narrower strip of the lower block's top and is
/// pressed on its overhang, so it bears on the strip's edge, where the slave
/// nodes just past it have a sliver of their support covered (KOF-664).
#[test]
fn a_block_bearing_on_the_edge_of_a_strip_reports_its_force_over_the_nodes_area() {
    // The strip's edge a ten-thousandth of the upper mesh's spacing past
    // the upper nodes at x = 0.5: the nodes at x = 0.75 have that sliver of
    // their support covered, as the tab's nodes past the slot floor's edge.
    let edge = 0.5 + 0.25e-4;
    let model = blocks([2, 2, 2], [4, 4, 2], 0.0);
    let first_upper = model.first_upper;
    let model = moved(model, |node, point| {
        if node < first_upper && (point[0] - 0.5).abs() < 1e-12 {
            [edge, point[1], point[2]]
        } else {
            point
        }
    });
    let pairs = [ContactPair {
        slave: model.upper_bottom.clone(),
        master: strip(&model.lower_top, |along_x| along_x <= edge + 1e-12),
    }];
    let (dofs, values) = model.symmetry_supports();
    let forces = model.top_traction(|along, _| if along >= 0.75 { -2.0 } else { 0.0 });
    let solver = FiniteContact::new(
        &model.mesh,
        &pairs,
        GmresSettings {
            relative_tolerance: 1e-6,
            ..GMRES
        },
        multigrid(),
        SHARE,
    )
    .expect("valid contact");
    let mut newton = NewtonRun::start(
        TotalLagrangian::new(&model.mesh),
        solver,
        &model.mesh,
        &dofs,
        &values,
        &forces,
        NewtonSettings {
            increments: 1,
            max_iterations: 30,
            tolerance: 1e-10,
        },
    )
    .expect("starts");
    while !matches!(
        newton.advance(usize::MAX).expect("solves"),
        NewtonStatus::Converged
    ) {}
    let state = newton.solver().state().expect("settled");
    let solution = newton.into_solution().expect("a solution");
    let areas = nodal_areas(
        &model.upper_bottom,
        &model.vertices,
        &solution.displacements,
    );
    let largest = state
        .pressure
        .iter()
        .zip(&state.area)
        .map(|(pressure, area)| (pressure * area).abs())
        .fold(0.0, f64::max);
    for (index, &node) in state.nodes.iter().enumerate() {
        assert!(
            (state.area[index] - areas[&node]).abs() <= 1e-9 * areas[&node],
            "node {node}: area {} against its share {} of the surface",
            state.area[index],
            areas[&node]
        );
        if state.closed[index] {
            assert!(
                state.pressure[index] * state.area[index] >= -1e-6 * largest,
                "closed node {node} pulls with {}",
                state.pressure[index] * state.area[index]
            );
        }
    }
}
