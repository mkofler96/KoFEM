// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A bracket that peels off the wall it touches: its leg lies flat on the
//! wall, held near the top, and a load on its arm pries it away. Every slave
//! node touches at the start and only a few still do under load, so the
//! active set has most of its nodes to change. Both bodies are held by
//! supports.
//!
//! The iterations must not grow with the number of nodes that change: the
//! set changes as many nodes per solve as it can.

#![allow(
    clippy::expect_used,
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    clippy::cast_sign_loss,
    reason = "test fixtures: small structured meshes whose indices fit any integer type, \
              and a fixture that fails to build should abort the test"
)]

use std::collections::BTreeMap;

use kofem_fem::contact::ContactCg;
use kofem_fem::nonlinear::{LinearElastic, NewtonRun, NewtonSettings, NewtonStatus};
use kofem_fem::{
    assemble_stiffness, AmgSettings, CgSettings, Isotropic, PreconditionerChoice, StoppingRule,
    TetMesh, VertexTies,
};

const WIDTH: f64 = 20.0;
/// The wall's and the leg's height.
const HEIGHT: f64 = 80.0;
/// How far the arm reaches from the wall.
const REACH: f64 = 60.0;
/// The leg's and the arm's thickness.
const THICKNESS: f64 = 5.0;
const WALL: f64 = 10.0;
/// The load on the arm's end, down.
const LOAD: f64 = 2000.0;
const TOLERANCE: f64 = 1e-6;
/// Rounding in a grid coordinate.
const EPS: f64 = 1e-6;

/// A cube as six tetrahedra around its 0–7 diagonal (corner bits x, y, z).
const KUHN: [[usize; 4]; 6] = [
    [0, 1, 3, 7],
    [0, 3, 2, 7],
    [0, 2, 6, 7],
    [0, 6, 4, 7],
    [0, 4, 5, 7],
    [0, 5, 1, 7],
];

#[derive(Default)]
struct Model {
    points: Vec<[f64; 3]>,
    tets: Vec<u32>,
}

impl Model {
    /// Add a body: the cubes of edge `step` in the box from `low` with
    /// `extent` whose centre `keep` takes, on nodes of its own.
    fn add(&mut self, step: f64, low: [f64; 3], extent: [f64; 3], keep: impl Fn([f64; 3]) -> bool) {
        let cells = extent.map(|length| (length / step).round() as usize);
        let mut vertices: BTreeMap<[usize; 3], u32> = BTreeMap::new();
        for index in 0..cells.iter().product() {
            let cell = [
                index % cells[0],
                index / cells[0] % cells[1],
                index / (cells[0] * cells[1]),
            ];
            let place = |axis: usize, offset: f64| low[axis] + step * (cell[axis] as f64 + offset);
            if !keep([place(0, 0.5), place(1, 0.5), place(2, 0.5)]) {
                continue;
            }
            let corners: Vec<u32> = (0..8)
                .map(|bits| {
                    let corner: [usize; 3] =
                        std::array::from_fn(|axis| cell[axis] + (bits >> axis & 1));
                    *vertices.entry(corner).or_insert_with(|| {
                        self.points.push(std::array::from_fn(|axis| {
                            low[axis] + step * corner[axis] as f64
                        }));
                        self.points.len() as u32 - 1
                    })
                })
                .collect();
            for tet in KUHN {
                self.tets.extend(tet.map(|corner| corners[corner]));
            }
        }
    }

    fn vertices(&self, keep: impl Fn(u32, [f64; 3]) -> bool) -> Vec<u32> {
        (0..)
            .zip(&self.points)
            .filter(|&(vertex, &point)| keep(vertex, point))
            .map(|(vertex, _)| vertex)
            .collect()
    }
}

/// What pries the bracket off, and how the model starts.
struct Case {
    name: &'static str,
    /// Moves the arm's end down by this, in place of the load.
    moved: Option<f64>,
    /// How far off the leg the wall starts, at its bottom and its top;
    /// below zero, how deep in it.
    gap: [f64; 2],
    /// A rib is tied to the wall's side, up to its contact face.
    rib: bool,
}

const LOADED: Case = Case {
    name: "loaded",
    moved: None,
    gap: [0.0; 2],
    rib: false,
};

#[test]
fn a_bracket_peels_off_its_wall_within_the_apps_iteration_limit() {
    peels(&LOADED);
}

/// The support still has its motion to make when the first nodes meet the
/// wall.
#[test]
fn a_bracket_a_support_pries_off_its_wall_converges_as_fast() {
    peels(&Case {
        name: "pried by a support",
        moved: Some(2.0),
        gap: [0.0001; 2],
        ..LOADED
    });
}

/// The overlap is still to be closed when the first nodes meet the wall.
#[test]
fn a_bracket_that_starts_in_its_wall_converges_as_fast() {
    peels(&Case {
        name: "overlapping",
        gap: [-0.0001, 0.0003],
        ..LOADED
    });
}

/// Nodes that slide along the wall have the rib's nodes tied to them.
#[test]
fn a_bracket_on_a_wall_with_a_tied_rib_converges_as_fast() {
    peels(&Case {
        name: "tied rib",
        rib: true,
        ..LOADED
    });
}

/// A case's mesh, contact faces, ties, supports and load.
struct Bracket {
    model: Model,
    leg: Vec<u32>,
    wall: Vec<u32>,
    ties: Option<VertexTies>,
    fixed: Vec<u32>,
    values: Vec<f64>,
    forces: Vec<f64>,
}

fn bracket(case: &Case) -> Bracket {
    let step = 2.5;
    let mut model = Model::default();
    let half = WIDTH / 2.0;
    model.add(
        step,
        [-half, -REACH, 0.0],
        [WIDTH, REACH, HEIGHT],
        |[_, depth, height]| depth > -THICKNESS || height < THICKNESS,
    );
    let first_of_wall = model.points.len() as u32;
    model.add(step, [-half, 0.0, 0.0], [WIDTH, WALL, HEIGHT], |_| true);
    let first_of_rib = model.points.len() as u32;
    if case.rib {
        model.add(step, [half, 0.0, 0.0], [THICKNESS, WALL, HEIGHT], |_| true);
    }
    for point in &mut model.points[first_of_wall as usize..] {
        point[1] += case.gap[0] + (case.gap[1] - case.gap[0]) * point[2] / HEIGHT;
    }

    let leg = model.vertices(|vertex, [_, depth, _]| vertex < first_of_wall && depth.abs() < EPS);
    let wall = model.vertices(|vertex, [_, depth, _]| {
        (first_of_wall..first_of_rib).contains(&vertex) && depth < step / 2.0
    });
    // The wall's back, and the leg clamped through its thickness on a patch
    // near the top, where a bolt would hold it.
    let mut fixed: Vec<u32> = model
        .vertices(|vertex, [across, depth, height]| {
            if vertex >= first_of_rib {
                false
            } else if vertex >= first_of_wall {
                depth > WALL - step / 2.0
            } else {
                depth > -THICKNESS - EPS
                    && across.abs() < 5.0 + EPS
                    && (height - 60.0).abs() < 5.0 + EPS
            }
        })
        .iter()
        .flat_map(|&vertex| [3 * vertex, 3 * vertex + 1, 3 * vertex + 2])
        .collect();
    let end = model.vertices(|_, [_, depth, _]| depth < -REACH + EPS);
    let mut forces = vec![0.0; 3 * model.points.len()];
    let mut values = vec![0.0; fixed.len()];
    for &vertex in &end {
        if let Some(moved) = case.moved {
            fixed.push(3 * vertex + 2);
            values.push(-moved);
        } else {
            forces[3 * vertex as usize + 2] = -LOAD / end.len() as f64;
        }
    }
    // Each node of the rib's face on the wall's side on the one under it.
    let ties = case.rib.then(|| {
        let on_side = |from: u32, to: u32| {
            model.vertices(|vertex, [across, ..]| {
                (from..to).contains(&vertex) && (across - half).abs() < EPS
            })
        };
        let side = on_side(first_of_wall, first_of_rib);
        let rib = on_side(first_of_rib, u32::MAX);
        assert_eq!(side.len(), rib.len(), "the rib shares the wall's grid");
        let offsets: Vec<u32> = (0..=rib.len() as u32).collect();
        VertexTies::new(
            model.points.len(),
            &rib,
            &offsets,
            &side,
            &vec![1.0; rib.len()],
        )
        .expect("the rib ties")
    });

    Bracket {
        model,
        leg,
        wall,
        ties,
        fixed,
        values,
        forces,
    }
}

fn peels(case: &Case) {
    let Bracket {
        model,
        leg,
        wall,
        ties,
        fixed,
        values,
        forces,
    } = bracket(case);
    let coordinates: Vec<f64> = model.points.iter().flatten().copied().collect();
    let mesh = TetMesh::new(
        &coordinates,
        &model.tets,
        &vec![0; model.tets.len() / 4],
        vec![Isotropic::new(0, 210_000.0, 0.3).expect("steel")],
    )
    .expect("a valid mesh");
    let solver = ContactCg::from_picked_surfaces(
        &mesh,
        &[(leg, wall)],
        ties,
        CgSettings {
            relative_tolerance: TOLERANCE,
            max_iterations: 5_000,
            stopping: StoppingRule::ResidualNorm,
        },
        PreconditionerChoice::SmoothedAggregation(AmgSettings::default()),
    )
    .expect("the leg and the wall make a contact");
    let mut run = NewtonRun::start(
        LinearElastic::new(assemble_stiffness(&mesh)),
        solver,
        &mesh,
        &fixed,
        &values,
        &forces,
        NewtonSettings {
            increments: 1,
            // The app's limit (ACTIVE_SET_LIMIT in web/src/lib/solve/contactRun.ts).
            max_iterations: 50,
            tolerance: TOLERANCE,
        },
    )
    .expect("starts");
    while run.advance(usize::MAX).expect("converges") != NewtonStatus::Converged {}
    let (solution, _, solver) = run.into_parts().expect("converged");
    let state = solver.state().expect("settled");
    let touching = state.closed.iter().filter(|&&closed| closed).count();
    let iterations = solution.increments[0].iterations;
    println!(
        "peeling bracket, {}: {iterations} active-set iterations, {touching} of {} slave nodes \
         touching, contact force {:.3}",
        case.name,
        state.nodes.len(),
        state.force()
    );

    assert!(
        touching > 0 && 4 * touching < state.nodes.len(),
        "the leg peels off most of the wall: {touching} of {} touch",
        state.nodes.len()
    );
    // The contact conditions, which make the solution the only one.
    let reach = solution
        .displacements
        .iter()
        .map(|value| value.abs())
        .fold(0.0, f64::max);
    let deepest = state.gap.iter().copied().fold(f64::INFINITY, f64::min);
    assert!(
        deepest >= -TOLERANCE * reach,
        "a node {deepest:e} mm through"
    );
    assert!(
        state.pressure.iter().all(|&pressure| pressure >= 0.0),
        "a closed node pulls"
    );
    // The set changes hundreds of nodes; an iteration may not cost a few.
    assert!(
        iterations <= 25,
        "{iterations} iterations: the set changes too few nodes per solve"
    );
}
