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
//!   uniform contact pressure (Cauchy, on the deformed area) exactly.
//! * A block slid across another while pressed into it converges
//!   quadratically once the active set has settled.
//! * A deep overlap left by a correction that moved a body across its gap
//!   is pushed apart, also where the two blocks' outer edges lie flush.
//! * A body only contact holds is pressed on across a gap without drifting
//!   (weak springs, as under small deformation), and a load along the
//!   contact that nothing holds is refused with its motion.
//! * Surfaces of hexahedra are refused.
//! * The state names the pair each node's condition belongs to.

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
use kofem_fem::finite_contact::FiniteContact;
use kofem_fem::gmres::GmresSettings;
use kofem_fem::hyperelastic::TotalLagrangian;
use kofem_fem::nonlinear::{NewtonRun, NewtonSettings, NewtonStatus, NonlinearProblem};
use kofem_fem::{
    AmgSettings, CsrMatrix, FemError, MaterialLaw, MortarFace, PreconditionerChoice, TetMesh,
};
use stacked::{stacked, symmetry_supports, Block, Shape, Stacked};

const GMRES: GmresSettings = GmresSettings {
    relative_tolerance: 1e-12,
    restart: 30,
    max_iterations: 2_000,
};

const YOUNG: f64 = 100.0;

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
        FiniteContact::new(mesh, &[pair(&model)], GMRES, multigrid()).expect("a valid pair");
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
    let solver = FiniteContact::new(mesh, pairs, GMRES, multigrid())?;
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
            NewtonStatus::Solving { .. } | NewtonStatus::Checking { .. } => {}
        }
    }
    let state = newton.solver().state().expect("settled");
    let solution = newton.into_solution()?;
    Ok(Run {
        displacements: solution.displacements,
        internal_force: solution.internal_force,
        state,
        history,
        gmres_iterations,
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
    let refused = FiniteContact::new(&model.mesh, &[pair(&model)], GMRES, multigrid());
    assert!(
        matches!(&refused, Err(FemError::Contact { reason }) if reason.contains("tetrahedra")),
        "{:?}",
        refused.err()
    );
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

/// A load along the contact that nothing holds is refused, and named: the
/// block slides off the other, pivoting on the corner it last touched, so
/// its motion is mostly along the load.
#[test]
fn a_load_along_the_contact_that_nothing_holds_is_refused() {
    let (model, dofs, values) = resting(0.05);
    let forces = top_load(&model, 0.5, -2.0);
    let error = run_loaded(&model.mesh, &[pair(&model)], (&dofs, &values), &forces, 1)
        .err()
        .expect("refused");
    assert!(
        matches!(
            error,
            FemError::ContactUnheld {
                node,
                motion: UnheldMotion::Along(direction),
            } if node >= model.first_upper && direction[0].abs() >= 0.95
        ),
        "refused along x at a node of the upper block, got {error:?}"
    );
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
