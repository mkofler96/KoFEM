// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! General contact between and within solid bodies, small sliding (KOF-502):
//! no contact is picked; the search finds where the exterior faces of every
//! body face each other within a limit before the solve, and where the
//! deformed surfaces pass through each other after it.
//!
//! * Two bars 0.5 mm apart, the far end of one pushed 1 mm, carry the same
//!   84 000 N and a uniform 5 250 N/mm² as with a picked contact.
//! * Three stacked blocks: both interfaces are found and carry the load.
//! * A gap wider than the limit that closes is caught after the solve.
//! * A C-frame's jaws close on each other without passing through.
//! * A V-groove and a filleted slot do not touch at their bottoms.
//! * A node in two patches is constrained once.
//! * A gap narrower than an element and an initial overlap are reported.
//! * Ties and picked contacts are not paired again.
//! * Too many rounds of adding contact are refused by name.

#![allow(
    clippy::expect_used,
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    reason = "test fixtures: small structured meshes whose indices fit any integer type, \
              and a fixture that fails to build should abort the test"
)]

use kofem_fem::contact::{ContactCg, ContactState};
use kofem_fem::general_contact::{GeneralContact, GeneralReport, DEFAULT_ROUNDS};
use kofem_fem::nonlinear::{LinearElastic, NewtonRun, NewtonSettings, NewtonStatus};
use kofem_fem::{
    assemble_stiffness, mortar_weights, AmgSettings, BoundaryFaces, CgSettings, FemError,
    Isotropic, MortarFace, PreconditionerChoice, StoppingRule, TetMesh, VertexTies,
};

const CG: CgSettings = CgSettings {
    relative_tolerance: 1e-12,
    max_iterations: 20_000,
    stopping: StoppingRule::ResidualNorm,
};
const STEEL: f64 = 210_000.0;
const POISSON: f64 = 0.3;

fn amg() -> PreconditionerChoice {
    PreconditionerChoice::SmoothedAggregation(AmgSettings::default())
}

fn newton() -> NewtonSettings {
    NewtonSettings {
        increments: 1,
        max_iterations: 40,
        tolerance: 1e-9,
    }
}

/// A cube as six tetrahedra around its 0–7 diagonal (cube-corner bits).
const KUHN: [[usize; 4]; 6] = [
    [0, 1, 3, 7],
    [0, 3, 2, 7],
    [0, 2, 6, 7],
    [0, 6, 4, 7],
    [0, 4, 5, 7],
    [0, 5, 1, 7],
];

/// A model: its mesh, its vertices, and the vertices of each body.
struct Model {
    mesh: TetMesh,
    vertices: Vec<[f64; 3]>,
    bodies: Vec<std::ops::Range<usize>>,
}

/// A box body from `origin` with `size`, meshed in `cells` cubes of six
/// tetrahedra each.
#[derive(Clone, Copy)]
struct Brick {
    origin: [f64; 3],
    size: [f64; 3],
    cells: [usize; 3],
}

/// The bricks as separate bodies of one steel mesh.
fn bricks(list: &[Brick]) -> Model {
    let mut vertices: Vec<[f64; 3]> = Vec::new();
    let mut tets: Vec<u32> = Vec::new();
    let mut materials: Vec<u32> = Vec::new();
    let mut bodies = Vec::new();
    for (body, brick) in list.iter().enumerate() {
        let first = vertices.len();
        let [nx, ny, nz] = brick.cells;
        for iz in 0..=nz {
            for iy in 0..=ny {
                for ix in 0..=nx {
                    let along = [
                        ix as f64 / nx as f64,
                        iy as f64 / ny as f64,
                        iz as f64 / nz as f64,
                    ];
                    vertices.push(std::array::from_fn(|axis| {
                        brick.origin[axis] + brick.size[axis] * along[axis]
                    }));
                }
            }
        }
        let index =
            |ix: usize, iy: usize, iz: usize| (first + ix + (nx + 1) * (iy + (ny + 1) * iz)) as u32;
        for iz in 0..nz {
            for iy in 0..ny {
                for ix in 0..nx {
                    let corner = |bits: usize| {
                        index(ix + (bits & 1), iy + ((bits >> 1) & 1), iz + (bits >> 2))
                    };
                    for tet in KUHN {
                        tets.extend(tet.map(corner));
                        materials.push(body as u32);
                    }
                }
            }
        }
        bodies.push(first..vertices.len());
    }
    model_of(vertices, &tets, &materials, bodies, list.len())
}

fn model_of(
    vertices: Vec<[f64; 3]>,
    tets: &[u32],
    materials: &[u32],
    bodies: Vec<std::ops::Range<usize>>,
    body_count: usize,
) -> Model {
    let flat: Vec<f64> = vertices.iter().flatten().copied().collect();
    let mesh = TetMesh::with_hexahedra(
        &flat,
        tets,
        &[],
        materials,
        (0..body_count)
            .map(|index| Isotropic::new(index, STEEL, POISSON).expect("valid material"))
            .collect(),
    )
    .expect("a valid mesh");
    Model {
        mesh,
        vertices,
        bodies,
    }
}

/// One body over `size`, meshed in `cells` cubes, cut along the grid plane
/// `axis` = `at` where the coordinate along `along` exceeds `tip`: the two
/// sides of the cut are separate surfaces from `tip` on. Each side is then
/// moved away from the cut by `opening(t) / 2` at the distance t past the
/// tip, tapering to nothing at the body's outer faces along `axis`.
fn cut_block(
    size: [f64; 3],
    cells: [usize; 3],
    (axis, at): (usize, f64),
    (along, tip): (usize, f64),
    opening: impl Fn(f64) -> f64,
) -> Model {
    let [nx, ny, nz] = cells;
    let grid = |ix: usize, iy: usize, iz: usize| ix + (nx + 1) * (iy + (ny + 1) * iz);
    let mut vertices: Vec<[f64; 3]> = Vec::new();
    for iz in 0..=nz {
        for iy in 0..=ny {
            for ix in 0..=nx {
                let at = [
                    ix as f64 / nx as f64,
                    iy as f64 / ny as f64,
                    iz as f64 / nz as f64,
                ];
                vertices.push(std::array::from_fn(|k| size[k] * at[k]));
            }
        }
    }
    let on_cut = |point: [f64; 3]| (point[axis] - at).abs() < 1e-12 && point[along] > tip + 1e-12;
    // The far side of the cut gets its own copy of each vertex on it.
    let mut twin = vec![usize::MAX; vertices.len()];
    for vertex in 0..twin.len() {
        if on_cut(vertices[vertex]) {
            twin[vertex] = vertices.len();
            vertices.push(vertices[vertex]);
        }
    }
    let mut tets = Vec::new();
    for iz in 0..nz {
        for iy in 0..ny {
            for ix in 0..nx {
                let cell_low = [ix, iy, iz];
                let far =
                    size[axis] * (cell_low[axis] as f64 + 0.5) / [nx, ny, nz][axis] as f64 > at;
                let corner = |bits: usize| {
                    let vertex = grid(ix + (bits & 1), iy + ((bits >> 1) & 1), iz + (bits >> 2));
                    if far && twin[vertex] != usize::MAX {
                        twin[vertex] as u32
                    } else {
                        vertex as u32
                    }
                };
                for tet in KUHN {
                    tets.extend(tet.map(corner));
                }
            }
        }
    }
    let original = (nx + 1) * (ny + 1) * (nz + 1);
    let far_copies: Vec<bool> = (0..vertices.len())
        .map(|vertex| vertex >= original)
        .collect();
    for (vertex, point) in vertices.iter_mut().enumerate() {
        let past = point[along] - tip;
        if past <= 0.0 {
            continue;
        }
        let half = opening(past) / 2.0;
        let coordinate = point[axis];
        let far = coordinate > at + 1e-12 || far_copies[vertex];
        point[axis] = if far {
            coordinate + half * (size[axis] - coordinate) / (size[axis] - at)
        } else {
            coordinate - half * coordinate / at
        };
    }
    let count = tets.len() / 4;
    let body = 0..vertices.len();
    model_of(
        vertices,
        &tets,
        &vec![0; count],
        std::iter::once(body).collect(),
        1,
    )
}

/// The outcome of a general contact solve.
struct Outcome {
    displacements: Vec<f64>,
    state: ContactState,
    report: GeneralReport,
}

fn try_solve(
    model: &Model,
    general: GeneralContact,
    picked: &[(Vec<u32>, Vec<u32>)],
    ties: Option<VertexTies>,
    (dofs, values): (&[u32], &[f64]),
    forces: &[f64],
) -> Result<Outcome, FemError> {
    let solver = ContactCg::general(&model.mesh, picked, ties, general, CG, amg())?;
    let mut run = NewtonRun::start(
        LinearElastic::new(assemble_stiffness(&model.mesh)),
        solver,
        &model.mesh,
        dofs,
        values,
        forces,
        newton(),
    )?;
    while run.advance(usize::MAX)? != NewtonStatus::Converged {}
    let state = run.solver().state().expect("settled");
    let report = run
        .solver()
        .general_report()
        .expect("a general contact")
        .clone();
    let solution = run.into_solution()?;
    Ok(Outcome {
        displacements: solution.displacements,
        state,
        report,
    })
}

fn solve(
    model: &Model,
    general: GeneralContact,
    supports: (&[u32], &[f64]),
    forces: &[f64],
) -> Outcome {
    try_solve(model, general, &[], None, supports, forces).expect("converges")
}

/// The picked-surface contact solve, for comparison.
fn solve_picked(
    model: &Model,
    picked: &[(Vec<u32>, Vec<u32>)],
    supports: (&[u32], &[f64]),
    forces: &[f64],
) -> (Vec<f64>, ContactState) {
    let solver =
        ContactCg::from_picked_surfaces(&model.mesh, picked, None, CG, amg()).expect("valid");
    let mut run = NewtonRun::start(
        LinearElastic::new(assemble_stiffness(&model.mesh)),
        solver,
        &model.mesh,
        supports.0,
        supports.1,
        forces,
        newton(),
    )
    .expect("starts");
    while run.advance(usize::MAX).expect("converges") != NewtonStatus::Converged {}
    let state = run.solver().state().expect("settled");
    (run.into_solution().expect("finished").displacements, state)
}

/// Supports as (3·node + axis, value) where `held(point)` gives the axes
/// held and their values.
fn supports(
    vertices: &[[f64; 3]],
    held: impl Fn(usize, [f64; 3]) -> Vec<(usize, f64)>,
) -> (Vec<u32>, Vec<f64>) {
    let mut dofs = Vec::new();
    let mut values = Vec::new();
    for (node, &point) in vertices.iter().enumerate() {
        for (axis, value) in held(node, point) {
            dofs.push((3 * node + axis) as u32);
            values.push(value);
        }
    }
    (dofs, values)
}

/// Three blocks over the unit square stacked from z = 0, each 0.5 tall,
/// meshed ever finer from the bottom.
fn three_blocks() -> Model {
    let block = |base: f64, cells: [usize; 3]| Brick {
        origin: [0.0, 0.0, base],
        size: [1.0, 1.0, 0.5],
        cells,
    };
    bricks(&[
        block(0.0, [2, 2, 1]),
        block(0.5, [3, 3, 1]),
        block(1.0, [4, 4, 2]),
    ])
}

/// The boundary faces of body `body` on the plane z = `height`.
fn faces_at(model: &Model, body: usize, height: f64) -> Vec<MortarFace> {
    let range = model.bodies[body].clone();
    BoundaryFaces::new(&model.mesh).mortar_faces(&model.mesh, |vertex| {
        let vertex = vertex as usize;
        range.contains(&vertex) && (model.vertices[vertex][2] - height).abs() < 1e-12
    })
}

/// Symmetry supports: x held on x = 0, y on y = 0, z on z = 0.
fn symmetry(model: &Model) -> (Vec<u32>, Vec<f64>) {
    supports(&model.vertices, |_, point| {
        (0..3)
            .filter(|&axis| point[axis] == 0.0)
            .map(|axis| (axis, 0.0))
            .collect()
    })
}

/// A uniform traction `traction` along z on the top of body `body` at
/// z = `height`, lumped to the corners by area: exact on linear faces.
fn traction_on_top(model: &Model, body: usize, height: f64, traction: f64) -> Vec<f64> {
    let mut forces = vec![0.0; 3 * model.vertices.len()];
    for face in faces_at(model, body, height) {
        let [first, second, third] = [face.points[0], face.points[1], face.points[2]];
        let edge =
            |to: [f64; 3]| -> [f64; 3] { std::array::from_fn(|axis| to[axis] - first[axis]) };
        let [along, across] = [edge(second), edge(third)];
        let area = (along[0] * across[1] - along[1] * across[0]).abs() / 2.0;
        for &node in &face.nodes {
            forces[3 * node + 2] += traction * area / face.nodes.len() as f64;
        }
    }
    forces
}

// ---------------------------------------------------------------------------

/// The two-bar case of `contact-connections.spec.ts`: 10 × 4 × 4 mm steel
/// bars 0.5 mm apart, the far end of B pushed 1 mm toward A. No contact is
/// picked: general contact finds the end faces (after the solve, as 0.5 mm
/// is wider than the default limit), and the bars carry 84 000 N at a
/// uniform 5 250 N/mm² — 0.5 mm of shortening over 20 mm at 210 000 N/mm².
#[test]
fn two_bars_without_a_picked_contact_carry_the_same_force() {
    let model = bricks(&[
        Brick {
            origin: [0.0, 0.0, 0.0],
            size: [10.0, 4.0, 4.0],
            cells: [10, 4, 4],
        },
        Brick {
            origin: [10.5, 0.0, 0.0],
            size: [10.0, 4.0, 4.0],
            cells: [7, 3, 3],
        },
    ]);
    let (dofs, values) = supports(&model.vertices, |_, point| {
        let mut held = Vec::new();
        if point[0] == 0.0 {
            held.push((0, 0.0));
        }
        if (point[0] - 20.5).abs() < 1e-12 {
            held.push((0, -1.0));
        }
        if point[1] == 0.0 {
            held.push((1, 0.0));
        }
        if point[2] == 0.0 {
            held.push((2, 0.0));
        }
        held
    });
    let limit = GeneralContact::default_limit(&model.mesh);
    assert!(limit < 0.5, "the bars' gap is wider than the default limit");
    let outcome = solve(
        &model,
        GeneralContact::new(limit, DEFAULT_ROUNDS).expect("valid"),
        (&dofs, &values),
        &vec![0.0; 3 * model.vertices.len()],
    );
    let force = outcome.state.force();
    assert!(
        (force - 84_000.0).abs() < 1e-6 * 84_000.0,
        "contact force {force}"
    );
    for (pressure, &closed) in outcome.state.pressure.iter().zip(&outcome.state.closed) {
        assert!(closed, "every end-face node touches");
        assert!(
            (pressure - 5_250.0).abs() < 1e-6 * 5_250.0,
            "pressure {pressure}"
        );
    }
    assert!(outcome.report.rounds >= 1, "found after the solve");
    assert_eq!(outcome.state.touching_interfaces(), 1);
}

/// Three blocks stacked on each other, pressed from the top: both
/// interfaces are found before the solve and each carries the whole load.
#[test]
fn three_stacked_blocks_carry_the_load_through_both_interfaces() {
    let model = three_blocks();
    let traction = -50.0;
    let (dofs, values) = symmetry(&model);
    let forces = traction_on_top(&model, 2, 1.5, traction);
    let outcome = solve(
        &model,
        GeneralContact::new(GeneralContact::default_limit(&model.mesh), DEFAULT_ROUNDS)
            .expect("valid"),
        (&dofs, &values),
        &forces,
    );
    assert_eq!(outcome.state.touching_interfaces(), 2, "both interfaces");
    for interface in outcome.state.interfaces_touching() {
        let carried = outcome.state.force_of(interface);
        assert!(
            (carried - 50.0).abs() < 1e-8 * 50.0,
            "interface {interface} carries {carried}, not the whole load"
        );
    }
    assert_eq!(outcome.report.rounds, 0, "found before the solve");
}

/// A C-frame: a block cut from one side, the cut opened to a gap. Pushing
/// the upper jaw's tip down by more than the gap closes it on the lower jaw.
fn c_frame(gap: f64) -> Model {
    cut_block(
        [3.0, 1.0, 2.0],
        [12, 2, 8],
        (2, 1.0),
        (0, 0.75),
        move |past| gap * (past / 0.25).min(1.0),
    )
}

fn c_frame_case(gap: f64, push: f64) -> (Model, Vec<u32>, Vec<f64>) {
    let model = c_frame(gap);
    let top = model
        .vertices
        .iter()
        .map(|point| point[2])
        .fold(0.0, f64::max);
    let (dofs, values) = supports(&model.vertices, |_, point| {
        let mut held = Vec::new();
        if point[2] == 0.0 {
            held.extend([(0, 0.0), (1, 0.0), (2, 0.0)]);
        }
        if (point[0] - 3.0).abs() < 1e-12 && (point[2] - top).abs() < 1e-12 {
            held.push((2, -push));
        }
        held
    });
    (model, dofs, values)
}

/// How deep the upper jaw's nodes go below the lower jaw's top surface
/// after the solve: the jaws' meshes match, so each node of the upper jaw's
/// bottom is compared with the lower jaw's node it started above.
fn jaw_crossing(model: &Model, outcome: &Outcome) -> f64 {
    let lifted = |node: usize| model.vertices[node][2] + outcome.displacements[3 * node + 2];
    let jaw = |above: bool| {
        (0..model.vertices.len()).filter(move |&node| {
            let point = model.vertices[node];
            point[0] > 1.0
                && if above {
                    point[2] > 1.0 && point[2] < 1.1
                } else {
                    point[2] < 1.0 - 1e-9 && point[2] > 0.9
                }
        })
    };
    jaw(true)
        .map(|upper| {
            let above = model.vertices[upper];
            let lower = jaw(false)
                .find(|&node| {
                    let point = model.vertices[node];
                    (point[0] - above[0]).abs() < 1e-9 && (point[1] - above[1]).abs() < 1e-9
                })
                .expect("a lower jaw node under every upper jaw node");
            lifted(lower) - lifted(upper)
        })
        .fold(0.0, f64::max)
}

#[test]
fn a_c_frame_closes_on_itself_and_carries_the_load() {
    let gap = 0.05;
    let (model, dofs, values) = c_frame_case(gap, 0.15);
    let outcome = solve(
        &model,
        GeneralContact::new(0.1, DEFAULT_ROUNDS).expect("valid"),
        (&dofs, &values),
        &vec![0.0; 3 * model.vertices.len()],
    );
    assert!(outcome.state.force() > 0.0, "the jaws carry load");
    assert!(
        outcome.state.closed.iter().any(|&closed| closed),
        "the jaws touch"
    );
    let depth = jaw_crossing(&model, &outcome);
    assert!(
        depth < 1e-3 * gap,
        "the jaws pass {depth:e} through each other"
    );
    assert_eq!(outcome.report.rounds, 0, "the gap was a candidate");
}

/// The same C-frame with a limit narrower than its gap: the jaws are no
/// candidates, the first solve passes them through each other, and the
/// check after it adds their faces and solves again.
#[test]
fn a_gap_wider_than_the_limit_is_caught_after_the_solve() {
    let gap = 0.05;
    let (model, dofs, values) = c_frame_case(gap, 0.15);
    let outcome = solve(
        &model,
        GeneralContact::new(0.01, DEFAULT_ROUNDS).expect("valid"),
        (&dofs, &values),
        &vec![0.0; 3 * model.vertices.len()],
    );
    assert!(outcome.report.rounds >= 1, "pairs added after the solve");
    assert!(outcome.state.force() > 0.0, "the jaws carry load");
    let depth = jaw_crossing(&model, &outcome);
    assert!(
        depth < 1e-3 * gap,
        "the jaws pass {depth:e} through each other"
    );
}

/// The same case with no round allowed: refused by name, not returned
/// passing through.
#[test]
fn too_many_rounds_are_refused_by_name() {
    let (model, dofs, values) = c_frame_case(0.05, 0.15);
    let error = try_solve(
        &model,
        GeneralContact::new(0.01, 0).expect("valid"),
        &[],
        None,
        (&dofs, &values),
        &vec![0.0; 3 * model.vertices.len()],
    )
    .err()
    .expect("refused");
    assert!(
        matches!(error, FemError::ContactPenetration { rounds: 0, .. }),
        "{error}"
    );
}

/// A V-groove (a cut opened linearly from its tip) and a filleted slot (a
/// cut opened in a half-round from its tip, then parallel), squeezed from
/// both sides by less than they are open: the walls meet at the bottom at
/// zero distance, but no node there touches, so nothing carries load.
fn groove_case(opening: impl Fn(f64) -> f64, squeeze: f64) -> (Model, Outcome) {
    let model = cut_block([2.0, 0.5, 1.0], [16, 2, 8], (0, 1.0), (2, 0.25), opening);
    let (dofs, values) = supports(&model.vertices, |_, point| {
        let mut held = Vec::new();
        if point[2] == 0.0 {
            held.push((2, 0.0));
        }
        if point[1] == 0.0 {
            held.push((1, 0.0));
        }
        if point[0] == 0.0 {
            held.push((0, squeeze));
        }
        if (point[0] - 2.0).abs() < 1e-12 {
            held.push((0, -squeeze));
        }
        held
    });
    let outcome = solve(
        &model,
        GeneralContact::new(0.1, DEFAULT_ROUNDS).expect("valid"),
        (&dofs, &values),
        &vec![0.0; 3 * model.vertices.len()],
    );
    (model, outcome)
}

/// No node closer to the groove's bottom (z = 0.25) than two elements
/// (0.125 tall) carries a contact condition, nor does any node touch.
fn assert_no_contact_at_the_bottom(model: &Model, outcome: &Outcome) {
    for &node in &outcome.state.nodes {
        let past = model.vertices[node][2] - 0.25;
        assert!(
            past > 2.0 * 0.125,
            "node {node}, {past} above the bottom, is a contact node"
        );
    }
    assert!(
        outcome.state.closed.iter().all(|&closed| !closed),
        "{} node(s) touch",
        outcome
            .state
            .closed
            .iter()
            .filter(|&&closed| closed)
            .count()
    );
    assert_eq!(outcome.state.force(), 0.0);
}

#[test]
fn a_v_groove_does_not_touch_at_its_bottom() {
    let (model, outcome) = groove_case(|past| 0.08 * past, 2e-4);
    assert!(
        !outcome.state.nodes.is_empty(),
        "the walls higher up are a patch"
    );
    assert_no_contact_at_the_bottom(&model, &outcome);
}

#[test]
fn a_filleted_slot_does_not_touch_at_its_bottom() {
    let width = 0.04;
    let radius = 0.125;
    let (model, outcome) = groove_case(
        move |past| {
            let along = (past / radius).min(1.0);
            width * (1.0 - (1.0 - along).powi(2)).sqrt()
        },
        1e-4,
    );
    assert!(
        !outcome.state.nodes.is_empty(),
        "the walls higher up are a patch"
    );
    assert_no_contact_at_the_bottom(&model, &outcome);
    assert!(
        !outcome.report.narrow_gaps.is_empty(),
        "a slot narrower than its elements is reported"
    );
}

/// A fine block in the corner of two coarse ones, pressed down and into the
/// wall: its corner edge is in both patches and holds a condition in each,
/// one per surface (KOF-591), and both interfaces carry load.
#[test]
fn a_node_in_two_patches_holds_a_condition_in_each() {
    let model = bricks(&[
        // The floor.
        Brick {
            origin: [0.0, 0.0, 0.0],
            size: [2.0, 1.0, 0.5],
            cells: [2, 1, 1],
        },
        // The wall.
        Brick {
            origin: [1.0, 0.0, 0.5],
            size: [0.5, 1.0, 1.0],
            cells: [1, 1, 2],
        },
        // The fine block in the corner.
        Brick {
            origin: [0.0, 0.0, 0.5],
            size: [1.0, 1.0, 0.5],
            cells: [4, 4, 2],
        },
    ]);
    let block = model.bodies[2].clone();
    let (dofs, values) = supports(&model.vertices, |node, point| {
        let mut held = vec![];
        if point[1] == 0.0 {
            held.push((1, 0.0));
        }
        if point[2] == 0.0 {
            held.extend([(0, 0.0), (2, 0.0)]);
        }
        if model.bodies[1].contains(&node) && (point[0] - 1.5).abs() < 1e-12 {
            held.extend([(0, 0.0), (2, 0.0)]);
        }
        if block.contains(&node) && point[0] == 0.0 {
            held.push((0, 0.01));
        }
        if block.contains(&node) && (point[2] - 1.0).abs() < 1e-12 {
            held.push((2, -0.01));
        }
        held
    });
    let outcome = solve(
        &model,
        GeneralContact::new(0.05, DEFAULT_ROUNDS).expect("valid"),
        (&dofs, &values),
        &vec![0.0; 3 * model.vertices.len()],
    );
    assert_eq!(outcome.state.touching_interfaces(), 2);
    let edge = block.clone().filter(|&node| {
        let point = model.vertices[node];
        (point[0] - 1.0).abs() < 1e-12 && (point[2] - 0.5).abs() < 1e-12
    });
    for node in edge {
        let mut pairs: Vec<usize> = outcome
            .state
            .nodes
            .iter()
            .zip(&outcome.state.pairs)
            .filter(|&(&own, _)| own == node)
            .map(|(_, &pair)| pair)
            .collect();
        pairs.dedup();
        assert_eq!(
            pairs.len(),
            2,
            "corner node {node} holds a condition in each patch: {pairs:?}"
        );
    }
    let mut conditions: Vec<(usize, usize)> = outcome
        .state
        .nodes
        .iter()
        .copied()
        .zip(outcome.state.pairs.iter().copied())
        .collect();
    let count = conditions.len();
    conditions.sort_unstable();
    conditions.dedup();
    assert_eq!(conditions.len(), count, "one condition per node and patch");
}

/// Two blocks 0.05 apart, meshed in 0.25 cells: the gap is narrower than
/// one element, and the report says where it is.
#[test]
fn a_gap_narrower_than_an_element_is_reported_with_its_location() {
    let model = bricks(&[
        Brick {
            origin: [0.0, 0.0, 0.0],
            size: [1.0, 1.0, 0.5],
            cells: [4, 4, 2],
        },
        Brick {
            origin: [0.0, 0.0, 0.55],
            size: [1.0, 1.0, 0.5],
            cells: [4, 4, 2],
        },
    ]);
    let solver = ContactCg::general(
        &model.mesh,
        &[],
        None,
        GeneralContact::new(0.1, DEFAULT_ROUNDS).expect("valid"),
        CG,
        amg(),
    )
    .expect("valid");
    let report = solver.general_report().expect("a general contact");
    assert_eq!(report.narrow_gaps.len(), 1, "{:?}", report.narrow_gaps);
    let narrow = &report.narrow_gaps[0];
    assert!((narrow.width - 0.05).abs() < 1e-9, "width {}", narrow.width);
    assert!(narrow.element_size > narrow.width);
    assert!(
        narrow.point[2] > 0.49 && narrow.point[2] < 0.56,
        "located at {:?}",
        narrow.point
    );
    assert_eq!(report.overlaps, Vec::new(), "no overlap");
}

/// Two blocks that overlap by 0.02 before loading: reported with both
/// bodies and the overlap.
#[test]
fn an_initial_overlap_is_reported_with_its_bodies_and_depth() {
    let model = bricks(&[
        Brick {
            origin: [0.0, 0.0, 0.0],
            size: [1.0, 1.0, 0.5],
            cells: [2, 2, 1],
        },
        Brick {
            origin: [0.0, 0.0, 0.48],
            size: [1.0, 1.0, 0.5],
            cells: [3, 3, 1],
        },
    ]);
    let solver = ContactCg::general(
        &model.mesh,
        &[],
        None,
        GeneralContact::new(0.05, DEFAULT_ROUNDS).expect("valid"),
        CG,
        amg(),
    )
    .expect("valid");
    let report = solver.general_report().expect("a general contact");
    assert_eq!(report.overlaps.len(), 1, "{:?}", report.overlaps);
    let overlap = &report.overlaps[0];
    assert!(
        (overlap.depth - 0.02).abs() < 1e-9,
        "depth {}",
        overlap.depth
    );
    let [first, second] = overlap.nodes;
    let body = |node: usize| model.bodies.iter().position(|range| range.contains(&node));
    let mut bodies = [body(first), body(second)];
    bodies.sort_unstable();
    assert_eq!(bodies, [Some(0), Some(1)]);
}

/// Two bars, their end faces picked as a contact: general contact on gives
/// the picked contact's result, with no second pair over the same faces.
#[test]
fn a_picked_contact_is_not_paired_again() {
    let model = bricks(&[
        Brick {
            origin: [0.0, 0.0, 0.0],
            size: [2.0, 1.0, 1.0],
            cells: [4, 2, 2],
        },
        Brick {
            origin: [2.0, 0.0, 0.0],
            size: [2.0, 1.0, 1.0],
            cells: [3, 3, 3],
        },
    ]);
    let end = |body: usize, at: f64| -> Vec<u32> {
        model.bodies[body]
            .clone()
            .filter(|&node| (model.vertices[node][0] - at).abs() < 1e-12)
            .map(|node| node as u32)
            .collect()
    };
    let picked = vec![(end(0, 2.0), end(1, 2.0))];
    let (dofs, values) = supports(&model.vertices, |_, point| {
        let mut held = Vec::new();
        if point[0] == 0.0 {
            held.push((0, 0.0));
        }
        if (point[0] - 4.0).abs() < 1e-12 {
            held.push((0, -0.01));
        }
        if point[1] == 0.0 {
            held.push((1, 0.0));
        }
        if point[2] == 0.0 {
            held.push((2, 0.0));
        }
        held
    });
    let zero = vec![0.0; 3 * model.vertices.len()];
    let (alone, picked_state) = solve_picked(&model, &picked, (&dofs, &values), &zero);
    let outcome = try_solve(
        &model,
        GeneralContact::new(0.05, DEFAULT_ROUNDS).expect("valid"),
        &picked,
        None,
        (&dofs, &values),
        &zero,
    )
    .expect("converges");
    assert_eq!(
        outcome.state.nodes, picked_state.nodes,
        "the same slave nodes"
    );
    let worst = alone
        .iter()
        .zip(&outcome.displacements)
        .map(|(first, second)| (first - second).abs())
        .fold(0.0, f64::max);
    assert!(worst < 1e-12, "displacements differ by {worst:e}");
    assert!((outcome.state.force() - picked_state.force()).abs() < 1e-9 * picked_state.force());
}

/// Two blocks tied at their touching faces and a third resting on them:
/// the tie is not paired again; only the resting interface is a contact.
#[test]
fn a_tied_interface_is_not_paired_again() {
    let model = three_blocks();
    let rows = mortar_weights(
        &faces_at(&model, 1, 0.5),
        &faces_at(&model, 0, 0.5),
        f64::INFINITY,
    )
    .expect("tie weights");
    let mut offsets = vec![0u32];
    let mut masters = Vec::new();
    let mut weights = Vec::new();
    for row in &rows {
        masters.extend(row.masters.iter().map(|&master| master as u32));
        weights.extend_from_slice(&row.weights);
        offsets.push(masters.len() as u32);
    }
    let slaves: Vec<u32> = rows.iter().map(|row| row.slave as u32).collect();
    let ties = VertexTies::new(model.vertices.len(), &slaves, &offsets, &masters, &weights)
        .expect("valid ties");
    let (dofs, values) = symmetry(&model);
    let forces = traction_on_top(&model, 2, 1.5, -50.0);
    let outcome = try_solve(
        &model,
        GeneralContact::new(0.05, DEFAULT_ROUNDS).expect("valid"),
        &[],
        Some(ties),
        (&dofs, &values),
        &forces,
    )
    .expect("converges");
    assert_eq!(
        outcome.state.touching_interfaces(),
        1,
        "only the resting one"
    );
    for &node in &outcome.state.nodes {
        assert!(
            !(model.bodies[0].contains(&node)
                || model.bodies[1].contains(&node)
                    && (model.vertices[node][2] - 0.5).abs() < 1e-12),
            "node {node} of the tie is a contact node"
        );
    }
    assert!((outcome.state.force() - 50.0).abs() < 1e-8 * 50.0);
}
