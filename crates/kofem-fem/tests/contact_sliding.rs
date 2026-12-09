// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A surface that turns and slides under the body pressed on it (KOF-597).
//!
//! A block is clamped at its top, `GAP` above a wider base. The base's
//! bottom is moved rigidly: turned by `TURN` about the y axis, slid by
//! `SLIDE` along x and lifted by more than the gap, so its top tilts, slides
//! under the block and presses into it.
//!
//! Were the mortar integrals taken only on the undeformed geometry, each
//! block node would stay paired with the points of the base it faced
//! before loading. Those points slide `SLIDE` along the tilted top, so they
//! end up about `SLIDE · TURN` = 0.025 away from the surface across the
//! node, a quarter of the gap; the base's corner nodes, which slide under
//! the block, end up 42 % of the gap inside it. Here no node may lie behind
//! the displaced surface it faces by more than 1 % of the gap.
//!
//! The slide is one cell of the base, so the two meshes meet as they did
//! before loading. A slide that leaves them offset adds the mortar
//! discretisation's own error where the block's edge presses on the base
//! between two of its nodes (1 % of the gap for a slide alone), which this
//! test is not about.

#![allow(
    clippy::expect_used,
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    reason = "test fixtures: small structured meshes whose indices fit any integer type, \
              and a fixture that fails to build should abort the test"
)]

use kofem_fem::contact::{ContactCg, ContactInterface, ContactPair};
use kofem_fem::nonlinear::{LinearElastic, NewtonRun, NewtonSettings, NewtonStatus};
use kofem_fem::{
    assemble_stiffness, AmgSettings, BoundaryFaces, CgSettings, Isotropic, MortarFace,
    PreconditionerChoice, StoppingRule, TetMesh,
};

const CG: CgSettings = CgSettings {
    relative_tolerance: 1e-12,
    max_iterations: 20_000,
    stopping: StoppingRule::ResidualNorm,
};

/// The gap between the block's bottom and the base's top.
const GAP: f64 = 0.1;
/// The base's turn about the y axis, its slide along x and its lift.
const TURN: f64 = 0.1;
const SLIDE: f64 = 0.25;
const LIFT: f64 = GAP + 0.01;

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

/// A box of cubes of side `step` from `origin`, `cells` per axis.
struct Grid {
    origin: [f64; 3],
    step: f64,
    cells: [usize; 3],
}

struct Model {
    mesh: TetMesh,
    vertices: Vec<[f64; 3]>,
    base: std::ops::Range<usize>,
    block: std::ops::Range<usize>,
}

/// The base x ∈ [0, 2], y ∈ [0, 1], z ∈ [0, 1] in cubes of 0.25, and the
/// block x ∈ [0.5, 1.5], y ∈ [0, 1], z ∈ [1 + GAP, 1.4 + GAP] in cubes of
/// 0.2, the finer side.
fn base_and_block() -> Model {
    let grids = [
        Grid {
            origin: [0.0, 0.0, 0.0],
            step: 0.25,
            cells: [8, 4, 4],
        },
        Grid {
            origin: [0.5, 0.0, 1.0 + GAP],
            step: 0.2,
            cells: [5, 5, 2],
        },
    ];
    let mut vertices: Vec<[f64; 3]> = Vec::new();
    let mut tets: Vec<u32> = Vec::new();
    let mut materials: Vec<u32> = Vec::new();
    let mut ranges = Vec::new();
    for grid in &grids {
        let first = vertices.len();
        let [nx, ny, nz] = grid.cells;
        let index =
            |ix: usize, iy: usize, iz: usize| (first + ix + (nx + 1) * (iy + (ny + 1) * iz)) as u32;
        for iz in 0..=nz {
            for iy in 0..=ny {
                for ix in 0..=nx {
                    vertices.push([
                        grid.origin[0] + grid.step * ix as f64,
                        grid.origin[1] + grid.step * iy as f64,
                        grid.origin[2] + grid.step * iz as f64,
                    ]);
                }
            }
        }
        for iz in 0..nz {
            for iy in 0..ny {
                for ix in 0..nx {
                    let corners: [u32; 8] = std::array::from_fn(|bits| {
                        index(
                            ix + (bits & 1),
                            iy + ((bits >> 1) & 1),
                            iz + ((bits >> 2) & 1),
                        )
                    });
                    for tet in KUHN {
                        tets.extend(tet.map(|bits| corners[bits]));
                        materials.push(0);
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
        vec![Isotropic::new(0, 70_000.0, 0.3).expect("valid material")],
    )
    .expect("a valid mesh");
    Model {
        mesh,
        vertices,
        base: ranges[0].clone(),
        block: ranges[1].clone(),
    }
}

/// The boundary faces of the vertices in `body` on the plane z = `height`.
fn faces_at(
    model: &Model,
    boundary: &BoundaryFaces,
    body: &std::ops::Range<usize>,
    height: f64,
) -> Vec<MortarFace> {
    let faces = boundary.mortar_faces(&model.mesh, |vertex| {
        let vertex = vertex as usize;
        body.contains(&vertex) && (model.vertices[vertex][2] - height).abs() < 1e-12
    });
    assert!(!faces.is_empty(), "faces at z = {height}");
    faces
}

/// The base's bottom moved rigidly (to first order): turned by `TURN` about
/// the y axis through the centre of its top, slid by `SLIDE` and lifted by
/// `LIFT`.
fn base_motion(point: [f64; 3]) -> [f64; 3] {
    let [along_x, _, along_z] = point;
    [
        SLIDE + TURN * (along_z - 1.0),
        0.0,
        LIFT - TURN * (along_x - 1.0),
    ]
}

/// The displacements of the solved model.
fn solve(model: &Model, pair: &ContactPair) -> Vec<f64> {
    let mut dofs = Vec::new();
    let mut values = Vec::new();
    for (node, &point) in model.vertices.iter().enumerate() {
        let held = if model.base.contains(&node) && point[2] == 0.0 {
            Some(base_motion(point))
        } else if model.block.contains(&node) && (point[2] - (1.4 + GAP)).abs() < 1e-12 {
            Some([0.0; 3])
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
    let interface = ContactInterface::new(&model.mesh, std::slice::from_ref(pair))
        .expect("a valid contact interface");
    let solver = ContactCg::new(
        &model.mesh,
        interface,
        None,
        CG,
        PreconditionerChoice::SmoothedAggregation(AmgSettings::default()),
    );
    let mut run = NewtonRun::start(
        LinearElastic::new(assemble_stiffness(&model.mesh)),
        solver,
        &model.mesh,
        &dofs,
        &values,
        &forces,
        NewtonSettings {
            increments: 1,
            max_iterations: 60,
            tolerance: 1e-9,
        },
    )
    .expect("starts");
    while run.advance(usize::MAX).expect("converges") != NewtonStatus::Converged {}
    let force = run.solver().state().expect("settled").force();
    assert!(force > 0.0, "the contact carries load: {force}");
    run.into_solution().expect("finished").displacements
}

/// How far behind the displaced `faces` the displaced `node` lies, along
/// the normal of the face it lies over, positive into the faces' body;
/// `None` where it lies over none.
fn depth_behind(
    model: &Model,
    displacements: &[f64],
    faces: &[MortarFace],
    node: usize,
) -> Option<f64> {
    let at = |vertex: usize| -> [f64; 3] {
        std::array::from_fn(|axis| model.vertices[vertex][axis] + displacements[3 * vertex + axis])
    };
    let point = at(node);
    for face in faces {
        let [first, second, third] = [0, 1, 2].map(|corner| at(face.nodes[corner]));
        let normal = cross(sub(second, first), sub(third, first));
        let doubled = dot(normal, normal);
        let offset = sub(point, first);
        // Barycentric coordinates of the node's projection on the face.
        let along_b = dot(cross(offset, sub(third, first)), normal) / doubled;
        let along_c = dot(cross(sub(second, first), offset), normal) / doubled;
        if along_b.min(along_c).min(1.0 - along_b - along_c) < -1e-9 {
            continue;
        }
        let unit = normal.map(|component| component / doubled.sqrt());
        // Towards the face's element, the inside of its body.
        let inward = dot(unit, sub(face.element_centroid, face.points[0])).signum();
        return Some(inward * dot(unit, offset));
    }
    None
}

fn sub(lhs: [f64; 3], rhs: [f64; 3]) -> [f64; 3] {
    std::array::from_fn(|axis| lhs[axis] - rhs[axis])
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

#[test]
fn a_turned_sliding_surface_holds_each_node_against_the_point_it_now_faces() {
    let model = base_and_block();
    let boundary = BoundaryFaces::new(&model.mesh);
    let pair = ContactPair {
        slave: faces_at(&model, &boundary, &model.block, 1.0 + GAP),
        master: faces_at(&model, &boundary, &model.base, 1.0),
    };
    let displacements = solve(&model, &pair);
    let mut deepest = (f64::NEG_INFINITY, usize::MAX);
    for (own, other) in [(&pair.slave, &pair.master), (&pair.master, &pair.slave)] {
        let nodes: std::collections::BTreeSet<usize> = own
            .iter()
            .flat_map(|face| face.nodes.iter().copied())
            .collect();
        for node in nodes {
            if let Some(depth) = depth_behind(&model, &displacements, other, node) {
                if depth > deepest.0 {
                    deepest = (depth, node);
                }
            }
        }
    }
    let (depth, node) = deepest;
    println!(
        "deepest: node {node} at {:?}, {depth:e} behind ({:.2} % of the gap)",
        model.vertices[node],
        100.0 * depth / GAP
    );
    assert!(
        depth <= PENETRATION_OF_GAP * GAP,
        "node {node} at {:?} lies {depth:e} behind the surface it faces",
        model.vertices[node]
    );
}
