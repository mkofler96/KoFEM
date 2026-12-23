// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Two contacts that share an edge (KOF-591), and the other body pressed onto
//! the block exactly there.
//!
//! The block stands clamped at z = 0. A hook 100 times stiffer hangs over
//! it: its arm over the block's top, its tip down the block's back, each 0.1
//! from the block. The arm's end is moved towards the block and down, so the
//! arm presses on the top and the tip on the back. The block's top edge at
//! the back, x = 0 and z = 2, is a convex corner between the two contacts.
//!
//! * The block's top is the slave side of the top contact and the tip the
//!   slave side of the tip contact: the edge is a slave node of one and a
//!   master node of the other, between two of the tip's slave nodes.
//! * Both of the block's faces are slave sides: the edge is a slave node of
//!   both contacts.
//!
//! Either way no node may end up behind the surface it faces by more than
//! 1 % of the gap. Before each edge node held a condition in both contacts,
//! the edge entered the tip by 2.1 % of the gap in the first case and the
//! arm by 11.8 % in the second.
//!
//! Small sliding holds each node against the point of the other surface it
//! faced at the start, so that is the point its depth is measured from. The
//! hook slides down the block's back while the block bends under it, so
//! measured against the displaced surface it lies over, the tip's lower end
//! is 22.6 % of the gap inside the block (36.1 % on the matching meshes).
//! Under finite sliding (KOF-597) each node is measured that way, and held
//! within the same 1 %, and so it is under large deformation, where the
//! contact is taken on the deformed surfaces at every iterate.

#![allow(
    clippy::expect_used,
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    reason = "test fixtures: small structured meshes whose indices fit any integer type, \
              and a fixture that fails to build should abort the test"
)]

use std::collections::BTreeSet;

use kofem_fem::constraints::Dirichlet;
use kofem_fem::contact::{ContactCg, ContactInterface, ContactPair, ContactState, Sliding};
use kofem_fem::finite_contact::FiniteContact;
use kofem_fem::gmres::GmresSettings;
use kofem_fem::hyperelastic::TotalLagrangian;
use kofem_fem::nonlinear::{
    LinearElastic, NewtonRun, NewtonSettings, NewtonSolution, NewtonStatus, NonlinearProblem,
    TangentSolver,
};
use kofem_fem::{
    assemble_stiffness, AmgSettings, BoundaryFaces, CgSettings, Isotropic, MortarFace,
    PreconditionerChoice, StoppingRule, TetMesh,
};

const CG: CgSettings = CgSettings {
    relative_tolerance: 1e-12,
    max_iterations: 20_000,
    stopping: StoppingRule::ResidualNorm,
};

/// The most of a loose body's load its springs may hold, as the app sets
/// it.
const SHARE: f64 = 1e-3;

const GMRES: GmresSettings = GmresSettings {
    relative_tolerance: 1e-12,
    restart: 30,
    deflation: 10,
    max_iterations: 5_000,
};

/// How the solve treats the motion: small deformation with small or finite
/// sliding on each contact, or large deformation, whose contact always
/// slides finitely.
#[derive(Debug, Clone, Copy)]
enum Kinematics {
    Small([Sliding; 2]),
    Large,
}

impl Kinematics {
    /// The point each contact's nodes' depth is measured from (see
    /// [`depth_behind`]).
    fn sliding(self) -> [Sliding; 2] {
        match self {
            Self::Small(sliding) => sliding,
            Self::Large => [Sliding::Finite; 2],
        }
    }
}

/// The deepest a node may lie behind the surface it faces, as a fraction of
/// the gap.
const PENETRATION_OF_GAP: f64 = 0.01;

/// A cube as six tetrahedra around its 0–7 diagonal (cube-corner bits: bit0
/// x, bit1 y, bit2 z).
const KUHN: [[usize; 4]; 6] = [
    [0, 1, 3, 7],
    [0, 3, 2, 7],
    [0, 2, 6, 7],
    [0, 6, 4, 7],
    [0, 4, 5, 7],
    [0, 5, 1, 7],
];

/// One body on a grid of cubes of side `step` from `origin`, `cells` per
/// axis, keeping the cells `keep` accepts (by cell index).
struct Grid {
    origin: [f64; 3],
    step: [f64; 3],
    cells: [usize; 3],
    keep: fn([usize; 3]) -> bool,
}

/// The block and the hook as one mesh, and the vertices of each body.
struct Model {
    mesh: TetMesh,
    vertices: Vec<[f64; 3]>,
    block: std::ops::Range<usize>,
    hook: std::ops::Range<usize>,
    /// The gap of both contacts: the tip's front at x = −gap, the arm's
    /// underside at z = 2 + gap.
    gap: f64,
    /// Where the arm ends, its end face moved.
    arm_end: f64,
}

/// The block x, y ∈ [0, 1], z ∈ [0, 2] in cubes of 0.25, and the hook, 100
/// times stiffer, in cubes of 0.2: its tip x ∈ [−0.5, −0.1], z ∈ [0.5, 2.1],
/// its arm x ∈ [−0.5, 1.1], z ∈ [2.1, 2.5], both y ∈ [0, 1]. The edge lies
/// between two of the tip's nodes.
fn block_and_hook() -> Model {
    model(
        Grid {
            origin: [-0.5, 0.0, 0.5],
            step: [0.2; 3],
            cells: [8, 5, 10],
            keep: |[ix, _, iz]| ix < 2 || iz >= 8,
        },
        0.1,
    )
}

/// As [`block_and_hook`], the hook in cubes of 0.25 on the block's grid
/// lines and 0.25 away: tip x ∈ [−0.75, −0.25], z ∈ [0.5, 2.25], arm x ∈
/// [−0.75, 1.25], z ∈ [2.25, 2.75]. Each edge node lies opposite a tip node
/// and an arm node.
fn matching_block_and_hook() -> Model {
    model(
        Grid {
            origin: [-0.75, 0.0, 0.5],
            step: [0.25; 3],
            cells: [8, 4, 9],
            keep: |[ix, _, iz]| ix < 2 || iz >= 7,
        },
        0.25,
    )
}

/// The block in cubes of 0.25 and `hook`, `gap` from it.
fn model(hook: Grid, gap: f64) -> Model {
    let arm_end = hook.origin[0] + hook.step[0] * hook.cells[0] as f64;
    let grids = [
        Grid {
            origin: [0.0, 0.0, 0.0],
            step: [0.25; 3],
            cells: [4, 4, 8],
            keep: |_| true,
        },
        hook,
    ];
    let mut vertices: Vec<[f64; 3]> = Vec::new();
    let mut tets: Vec<u32> = Vec::new();
    let mut materials: Vec<u32> = Vec::new();
    let mut ranges = Vec::new();
    for (material, grid) in grids.iter().enumerate() {
        let first = vertices.len();
        let [nx, ny, nz] = grid.cells;
        let mut index_of = vec![u32::MAX; (nx + 1) * (ny + 1) * (nz + 1)];
        let at = |ix: usize, iy: usize, iz: usize| ix + (nx + 1) * (iy + (ny + 1) * iz);
        for iz in 0..nz {
            for iy in 0..ny {
                for ix in 0..nx {
                    if !(grid.keep)([ix, iy, iz]) {
                        continue;
                    }
                    let mut corners = [0_u32; 8];
                    for (bits, corner) in corners.iter_mut().enumerate() {
                        let [cx, cy, cz] = [
                            ix + (bits & 1),
                            iy + ((bits >> 1) & 1),
                            iz + ((bits >> 2) & 1),
                        ];
                        let slot = &mut index_of[at(cx, cy, cz)];
                        if *slot == u32::MAX {
                            *slot = vertices.len() as u32;
                            vertices.push([
                                grid.origin[0] + grid.step[0] * cx as f64,
                                grid.origin[1] + grid.step[1] * cy as f64,
                                grid.origin[2] + grid.step[2] * cz as f64,
                            ]);
                        }
                        *corner = *slot;
                    }
                    for tet in KUHN {
                        tets.extend(tet.map(|bits| corners[bits]));
                        materials.push(material as u32);
                    }
                }
            }
        }
        ranges.push(first..vertices.len());
    }
    let flat: Vec<f64> = vertices.iter().flatten().copied().collect();
    let mesh = TetMesh::new(
        &flat,
        &tets,
        &materials,
        vec![
            Isotropic::new(0, 70_000.0, 0.3).expect("valid material"),
            Isotropic::new(1, 7_000_000.0, 0.3).expect("valid material"),
        ],
    )
    .expect("a valid mesh");
    Model {
        mesh,
        vertices,
        block: ranges[0].clone(),
        hook: ranges[1].clone(),
        gap,
        arm_end,
    }
}

/// The boundary faces of the vertices in `body` on the plane where
/// coordinate `axis` is `value`.
fn faces_on(
    model: &Model,
    boundary: &BoundaryFaces,
    body: &std::ops::Range<usize>,
    axis: usize,
    value: f64,
) -> Vec<MortarFace> {
    let faces = boundary.mortar_faces(&model.mesh, |vertex| {
        let vertex = vertex as usize;
        body.contains(&vertex) && (model.vertices[vertex][axis] - value).abs() < 1e-12
    });
    assert!(!faces.is_empty(), "faces on axis {axis} = {value}");
    faces
}

/// The two contacts and the axis each one's surfaces lie across.
struct Contacts {
    pairs: Vec<ContactPair>,
    axes: Vec<usize>,
}

/// The block's top (slave) on the arm's underside, and the tip on the
/// block's back: the tip's front the slave side where `tip_slave`, else the
/// block's back.
fn contacts(model: &Model, tip_slave: bool) -> Contacts {
    let boundary = BoundaryFaces::new(&model.mesh);
    let tip = faces_on(model, &boundary, &model.hook, 0, -model.gap);
    let back = faces_on(model, &boundary, &model.block, 0, 0.0);
    let (slave, master) = if tip_slave { (tip, back) } else { (back, tip) };
    Contacts {
        pairs: vec![
            ContactPair {
                slave: faces_on(model, &boundary, &model.block, 2, 2.0),
                master: faces_on(model, &boundary, &model.hook, 2, 2.0 + model.gap),
            },
            ContactPair { slave, master },
        ],
        axes: vec![2, 0],
    }
}

struct Outcome {
    displacements: Vec<f64>,
    state: ContactState,
}

/// The block clamped at its bottom, the arm's end moved by `moved`.
fn solve(model: &Model, contacts: &Contacts, moved: [f64; 3], kinematics: Kinematics) -> Outcome {
    let mut dofs = Vec::new();
    let mut values = Vec::new();
    for (node, point) in model.vertices.iter().enumerate() {
        let held = if model.block.contains(&node) && point[2] == 0.0 {
            Some([0.0; 3])
        } else if model.hook.contains(&node) && (point[0] - model.arm_end).abs() < 1e-12 {
            Some(moved)
        } else {
            None
        };
        if let Some(value) = held {
            for (axis, component) in value.into_iter().enumerate() {
                dofs.push((3 * node + axis) as u32);
                values.push(component);
            }
        }
    }
    let forces = vec![0.0; 3 * model.vertices.len()];
    let multigrid = PreconditionerChoice::SmoothedAggregation(AmgSettings::default());
    let (solution, state) = match kinematics {
        Kinematics::Small(sliding) => {
            let interface = ContactInterface::new(&model.mesh, &contacts.pairs)
                .expect("a valid contact interface");
            let solver = ContactCg::new(&model.mesh, interface, None, CG, multigrid)
                .with_sliding(&sliding)
                .expect("a sliding per contact");
            run_to_end(
                NewtonRun::start(
                    LinearElastic::new(assemble_stiffness(&model.mesh)),
                    solver,
                    &model.mesh,
                    &dofs,
                    &values,
                    &forces,
                    NewtonSettings {
                        increments: 1,
                        max_iterations: 40,
                        tolerance: 1e-9,
                    },
                )
                .expect("starts"),
                |solver: &ContactCg| solver.state(),
            )
        }
        Kinematics::Large => {
            let solver = FiniteContact::new(&model.mesh, &contacts.pairs, GMRES, multigrid, SHARE)
                .expect("valid contacts");
            run_to_end(
                NewtonRun::start(
                    TotalLagrangian::new(&model.mesh),
                    solver,
                    &model.mesh,
                    &dofs,
                    &values,
                    &forces,
                    NewtonSettings {
                        increments: 3,
                        max_iterations: 40,
                        tolerance: 1e-9,
                    },
                )
                .expect("starts"),
                FiniteContact::state,
            )
        }
    };
    Outcome {
        displacements: solution.displacements,
        state,
    }
}

/// `run` to its end, and the contact state its solver reports.
fn run_to_end<P, S: TangentSolver>(
    mut run: NewtonRun<P, S>,
    state: impl Fn(&S) -> Option<ContactState>,
) -> (NewtonSolution, ContactState)
where
    P: NonlinearProblem,
{
    while run.advance(usize::MAX).expect("converges") != NewtonStatus::Converged {}
    let state = state(run.solver()).expect("settled");
    (run.into_solution().expect("finished"), state)
}

/// How far behind `faces` (flat, across `axis`) `node` lies once both are
/// displaced, measured along `axis` into the faces' body; `None` where the
/// node is not over any face. Under small sliding each node holds against
/// the point of the other surface it faced at the start, carried with that
/// point's displacement, and that is the point compared: the tilt of the
/// bent block times the hook's sliding is not counted as depth. Under finite
/// sliding the point compared is the one of the displaced surface the
/// displaced node lies over.
fn depth_behind(
    model: &Model,
    displacements: &[f64],
    (faces, axis): (&[MortarFace], usize),
    node: usize,
    sliding: Sliding,
) -> Option<f64> {
    let [first, second] = match axis {
        0 => [1, 2],
        1 => [2, 0],
        _ => [0, 1],
    };
    let moved = |vertex: usize| -> [f64; 3] {
        std::array::from_fn(|along| {
            model.vertices[vertex][along] + displacements[3 * vertex + along]
        })
    };
    let point = match sliding {
        Sliding::Small => model.vertices[node],
        Sliding::Finite => moved(node),
    };
    for face in faces {
        // The node's barycentric coordinates in the face, across `axis`.
        let in_plane = |at: [f64; 3]| [at[first], at[second]];
        let corner_at = |corner: usize| match sliding {
            Sliding::Small => face.points[corner],
            Sliding::Finite => moved(face.nodes[corner]),
        };
        let [origin, to_b, to_c] = [0, 1, 2].map(|corner| in_plane(corner_at(corner)));
        let [edge_b, edge_c, offset] =
            [to_b, to_c, in_plane(point)].map(|at| [at[0] - origin[0], at[1] - origin[1]]);
        let det = edge_b[0] * edge_c[1] - edge_c[0] * edge_b[1];
        let along_b = (offset[0] * edge_c[1] - edge_c[0] * offset[1]) / det;
        let along_c = (edge_b[0] * offset[1] - offset[0] * edge_b[1]) / det;
        let weights = [1.0 - along_b - along_c, along_b, along_c];
        if weights.iter().copied().fold(f64::INFINITY, f64::min) < -1e-9 {
            continue;
        }
        let surface: f64 = weights
            .iter()
            .zip(&face.nodes)
            .map(|(weight, &corner)| weight * moved(corner)[axis])
            .sum();
        // Into the faces' body: towards their elements.
        let inward = (face.element_centroid[axis] - face.points[0][axis]).signum();
        return Some(inward * (moved(node)[axis] - surface));
    }
    None
}

/// The deepest of the nodes `measured` accepts, on either side of each pair,
/// behind the other side as that pair slides, as (depth, node, pair).
fn deepest(
    model: &Model,
    contacts: &Contacts,
    outcome: &Outcome,
    measured: impl Fn(usize) -> bool,
    sliding: [Sliding; 2],
) -> (f64, usize, usize) {
    let mut worst = (f64::NEG_INFINITY, usize::MAX, usize::MAX);
    for (index, ((pair, &axis), &sliding)) in contacts
        .pairs
        .iter()
        .zip(&contacts.axes)
        .zip(&sliding)
        .enumerate()
    {
        for (own, other) in [(&pair.slave, &pair.master), (&pair.master, &pair.slave)] {
            let nodes: std::collections::BTreeSet<usize> = own
                .iter()
                .flat_map(|face| face.nodes.iter().copied())
                .collect();
            for node in nodes.into_iter().filter(|&node| measured(node)) {
                if let Some(depth) =
                    depth_behind(model, &outcome.displacements, (other, axis), node, sliding)
                {
                    if depth > worst.0 {
                        worst = (depth, node, index);
                    }
                }
            }
        }
    }
    worst
}

/// The arm's end moved 0.3 towards the block and 0.15 down: three times
/// the gap across the back, so the tip presses hard on the block's edge.
const MOVED: [f64; 3] = [0.3, 0.0, -0.15];

/// Solve the block and hook with `contacts`, the arm's end `moved`, check
/// that both contacts carry load, and refuse a node `measured` accepts more
/// than [`PENETRATION_OF_GAP`] behind the surface it faces.
fn assert_no_node_behind(
    model: &Model,
    contacts: &Contacts,
    (moved, kinematics): ([f64; 3], Kinematics),
    measured: impl Fn(usize) -> bool,
) -> Outcome {
    let outcome = solve(model, contacts, moved, kinematics);
    let sliding = kinematics.sliding();
    let state = &outcome.state;
    for pair in 0..2 {
        assert!(
            state.force_of(pair) > 0.0,
            "contact {pair} carries load: forces {} and {}",
            state.force_of(0),
            state.force_of(1)
        );
    }
    let (depth, node, pair) = deepest(model, contacts, &outcome, measured, sliding);
    println!(
        "deepest: node {node} at {:?} of contact {pair}, {depth:e} behind ({:.2} % of the gap)",
        model.vertices[node],
        100.0 * depth / model.gap
    );
    assert!(
        depth <= PENETRATION_OF_GAP * model.gap,
        "node {node} at {:?} lies {depth:e} behind the surface it faces in contact {pair}",
        model.vertices[node]
    );
    outcome
}

/// The nodes of the block's edge x = 0, z = 2.
fn edge(model: &Model) -> Vec<usize> {
    model
        .block
        .clone()
        .filter(|&node| {
            let [along_x, _, along_z] = model.vertices[node];
            along_x == 0.0 && (along_z - 2.0).abs() < 1e-12
        })
        .collect()
}

/// The contacts holding a condition on `node`, in the state's order.
fn conditions_of(state: &ContactState, node: usize) -> Vec<usize> {
    state
        .nodes
        .iter()
        .zip(&state.pairs)
        .filter(|&(&own, _)| own == node)
        .map(|(_, &pair)| pair)
        .collect()
}

/// The block's convex edge, a slave node of the top contact and a master
/// node of the tip contact, holds a condition against the tip as well, from
/// the tip contact's integrals the other way round, and stays in front of
/// the tip it is pushed into.
#[test]
fn a_master_corner_on_a_shared_edge_stays_out_of_the_other_contacts_slave_face() {
    let model = block_and_hook();
    let contacts = contacts(&model, true);
    let outcome = assert_no_node_behind(
        &model,
        &contacts,
        (MOVED, Kinematics::Small([Sliding::Small; 2])),
        |_| true,
    );
    for node in edge(&model) {
        assert_eq!(
            conditions_of(&outcome.state, node),
            vec![0, 1],
            "node {node} at {:?} holds a condition in each contact",
            model.vertices[node]
        );
    }
}

/// A node on the slave sides of both contacts, at their corner, holds a
/// condition in each rather than only the larger share's, and stays out of
/// both. Only the edge is measured: the block's back is the coarser side
/// here, so the tip's lower end, a master corner of one contact alone,
/// passes between its slave nodes (the slave side should be the finer one).
#[test]
fn a_node_on_two_slave_surfaces_at_a_corner_holds_a_condition_on_each() {
    let model = block_and_hook();
    let contacts = contacts(&model, false);
    let edge_nodes = edge(&model);
    let outcome = assert_no_node_behind(
        &model,
        &contacts,
        (MOVED, Kinematics::Small([Sliding::Small; 2])),
        |node| edge_nodes.contains(&node),
    );
    for node in edge(&model) {
        assert_eq!(
            conditions_of(&outcome.state, node),
            vec![0, 1],
            "node {node} at {:?} holds a condition in each contact",
            model.vertices[node]
        );
    }
}

/// Where the meshes match, each edge node lies opposite a tip node, which
/// already holds the gap between the two: the edge's condition the other way
/// round would hold the same motion. The solve still converges, and no node
/// enters the other body.
#[test]
fn a_shared_edge_opposite_the_other_contacts_slave_nodes_still_solves() {
    let model = matching_block_and_hook();
    let contacts = contacts(&model, true);
    assert_no_node_behind(
        &model,
        &contacts,
        ([0.4, 0.0, -0.3], Kinematics::Small([Sliding::Small; 2])),
        |_| true,
    );
}

/// Under finite sliding no node, the tip's lower end included, ends up
/// behind the displaced surface it lies over (KOF-597): each is held against
/// the points it faces once the hook has slid down the bent block. Pressed
/// into the hook's inner corner, the block's edge ends up under the corner,
/// where the arm covers less than half of each edge node's share of the
/// top, so the edge holds the tip's condition alone.
#[test]
fn under_finite_sliding_no_node_ends_up_behind_the_displaced_surface() {
    let model = block_and_hook();
    let contacts = contacts(&model, true);
    let outcome = assert_no_node_behind(
        &model,
        &contacts,
        (MOVED, Kinematics::Small([Sliding::Finite; 2])),
        |_| true,
    );
    for node in edge(&model) {
        assert_eq!(
            conditions_of(&outcome.state, node),
            vec![1],
            "node {node} at {:?} holds a condition against the tip",
            model.vertices[node]
        );
    }
}

/// The same with both of the block's faces as slave sides; only the edge is
/// measured, as under small sliding (the block's back is the coarser side).
#[test]
fn under_finite_sliding_a_node_on_two_slave_surfaces_stays_out_of_both() {
    let model = block_and_hook();
    let edge_nodes = edge(&model);
    assert_no_node_behind(
        &model,
        &contacts(&model, false),
        (MOVED, Kinematics::Small([Sliding::Finite; 2])),
        |node| edge_nodes.contains(&node),
    );
}

/// On matching meshes, where the tip's lower end entered the block by
/// 36.1 % of the gap under small sliding.
#[test]
fn under_finite_sliding_matching_meshes_stay_apart() {
    let model = matching_block_and_hook();
    assert_no_node_behind(
        &model,
        &contacts(&model, true),
        ([0.4, 0.0, -0.3], Kinematics::Small([Sliding::Finite; 2])),
        |_| true,
    );
}

/// Each contact slides as it is set (KOF-613): the tip contact finitely, so
/// no node of it ends up behind the displaced surface it lies over, and the
/// top contact small, so each of its nodes stays held against the point of
/// the other surface it faced at the start. The solve is neither the one
/// with both contacts small nor the one with both finite.
#[test]
fn each_contact_slides_as_it_is_set() {
    let model = block_and_hook();
    let contacts = contacts(&model, true);
    let each = assert_no_node_behind(
        &model,
        &contacts,
        (MOVED, Kinematics::Small([Sliding::Small, Sliding::Finite])),
        |_| true,
    );
    let largest = each
        .displacements
        .iter()
        .fold(0.0_f64, |largest, value| largest.max(value.abs()));
    for sliding in [Sliding::Small, Sliding::Finite] {
        let both = solve(&model, &contacts, MOVED, Kinematics::Small([sliding; 2]));
        let apart = each
            .displacements
            .iter()
            .zip(&both.displacements)
            .fold(0.0_f64, |apart, (one, other)| {
                apart.max((one - other).abs())
            });
        println!(
            "both {sliding:?}: apart by {:e} of the largest",
            apart / largest
        );
        assert!(
            apart > 1e-6 * largest,
            "the solve with each contact set apart is the one with both {sliding:?}: \
             {apart:e} apart"
        );
    }
}

/// Under large deformation the block's convex edge, a slave node of the top
/// contact and a master node of the tip contact, stays in front of the tip
/// it is pushed into, and no other node ends up behind the deformed surface
/// it lies over.
#[test]
fn under_large_deformation_a_master_corner_on_a_shared_edge_stays_out() {
    let model = block_and_hook();
    assert_no_node_behind(
        &model,
        &contacts(&model, true),
        (MOVED, Kinematics::Large),
        |_| true,
    );
}

/// Under large deformation a node on the slave sides of both contacts, at
/// their corner, stays out of both; only the edge is measured, as under
/// small deformation (the block's back is the coarser side).
#[test]
fn under_large_deformation_a_node_on_two_slave_surfaces_stays_out_of_both() {
    let model = block_and_hook();
    let edge_nodes = edge(&model);
    assert_no_node_behind(
        &model,
        &contacts(&model, false),
        (MOVED, Kinematics::Large),
        |node| edge_nodes.contains(&node),
    );
}

/// Under large deformation the condensed equations' derivative matches
/// central differences where the block's edge and the hook's inner corner
/// each hold a condition the other way round, whose pushes reach the other
/// contact's slave nodes: the pressures so linked are solved together, and
/// so is their derivative. The hook is moved into both of the block's faces
/// and both bodies warped; the columns checked are the DOFs near the edge.
#[test]
fn under_large_deformation_linked_pressures_have_their_exact_derivative() {
    let model = block_and_hook();
    let contacts = contacts(&model, true);
    let mesh = &model.mesh;
    let mut dofs = Vec::new();
    let mut values = Vec::new();
    let mut state = vec![0.0; mesh.dof_count()];
    for (node, point) in model.vertices.iter().enumerate() {
        let [across, along, up] = *point;
        let warp = [
            0.01 * (3.0 * along + up).sin(),
            0.008 * (2.0 * across - up).cos(),
            0.006 * (4.0 * across * along).sin(),
        ];
        let slide = if model.hook.contains(&node) {
            [0.115, 0.013, -0.108]
        } else {
            [0.0; 3]
        };
        for axis in 0..3 {
            state[3 * node + axis] = warp[axis] + slide[axis];
        }
        let held = (model.block.contains(&node) && up == 0.0)
            || (model.hook.contains(&node) && (across - model.arm_end).abs() < 1e-12);
        if held {
            for axis in 0..3 {
                dofs.push((3 * node + axis) as u32);
                values.push(state[3 * node + axis]);
            }
        }
    }
    let supports = Dirichlet::new(mesh.dof_count(), &dofs, &values).expect("supports");
    let multigrid = PreconditionerChoice::SmoothedAggregation(AmgSettings::default());
    let mut contact =
        FiniteContact::new(mesh, &contacts.pairs, GMRES, multigrid, SHARE).expect("valid contacts");
    let residual_at = |state: &[f64]| {
        let mut problem = TotalLagrangian::new(mesh);
        let mut tangent = problem.tangent_pattern();
        let force = problem
            .internal_force_and_tangent(state, &mut tangent)
            .expect("a valid state");
        let mut residual: Vec<f64> = force.iter().map(|value| -value).collect();
        for (dof, _) in supports.prescribed() {
            residual[dof] = 0.0;
        }
        (residual, tangent)
    };
    let closed: BTreeSet<usize> = contacts
        .pairs
        .iter()
        .flat_map(|pair| pair.slave.iter().flat_map(|face| face.nodes.clone()))
        .chain(edge(&model))
        .collect();
    let (residual, tangent) = residual_at(&state);
    let (_, matrix) = contact
        .condensed_system(&state, &residual, &tangent, &supports, &closed)
        .expect("valid integrals");
    let near_edge = |node: usize| {
        let [across, _, up] = model.vertices[node];
        across.abs() <= 0.25 && (up - 2.05).abs() <= 0.3
    };
    let step = 1e-7;
    let mut checked = 0;
    for column in 0..mesh.dof_count() {
        if supports.value(column).is_some() || !near_edge(column / 3) {
            continue;
        }
        let mut shifted = |sign: f64| {
            let mut moved = state.clone();
            moved[column] += sign * step;
            let (residual, tangent) = residual_at(&moved);
            contact
                .condensed_system(&moved, &residual, &tangent, &supports, &closed)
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
            assert!(
                (analytic - difference).abs() <= 1e-5 * scale,
                "A[{row}, {column}] = {analytic}, central difference {difference}"
            );
        }
        checked += 1;
    }
    assert!(checked > 0, "DOFs near the edge");
}
