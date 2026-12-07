// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A 2 mm sheet-metal tab-and-slot joint in bending, loaded through contact
//! (KOF-505): the thin-wall case contact used to force onto linear
//! tetrahedra.
//!
//! Plate A, 2 mm thick, is a cantilever: x ∈ [0, 40], y ∈ [0, 10],
//! z ∈ [0, 2], clamped at x = 0, with a tab x ∈ [40, 46], y ∈ [2, 8] at its
//! free end. The tab passes through a slot y ∈ [2, 8], z ∈ [0, 2] in plate B,
//! a 2 mm sheet x ∈ [42, 44], y ∈ [−2, 12], z ∈ [−6, 8] that nothing but the
//! contact holds. A force pushes B down; it reaches A only through the
//! contact between the slot's faces and the tab's (top and bottom, no gap),
//! and bends A as a cantilever. The plates are meshed on their own, each
//! cube of side h as six tetrahedra.
//!
//! This is a stand-in for the tab-and-slot plate of GitHub #654, which is
//! not in the repository or the example dataset: same thickness, same load
//! path. Its reference tip deflection is the converged order-2 value of
//! [`converged_reference`] (run with `--ignored`): order-2 solves at h = 1
//! and h = 0.5 (2 and 4 cubes through the thickness), extrapolated in h
//! (Richardson, the observed order taken from h = 2, 1 and 0.5).
//!
//! Through the thickness the coarse mesh (h = 2, one cube) is the
//! sheet-metal case the thin-wall warning flags: linear tetrahedra are far
//! too stiff there, quadratic ones must be within 5 % of the reference.

#![allow(
    clippy::expect_used,
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    clippy::cast_sign_loss,
    reason = "test fixtures: small structured meshes whose indices fit any integer type, \
              and a fixture that fails to build should abort the test"
)]

use kofem_fem::contact::{ContactCg, ContactInterface, ContactPair};
use kofem_fem::nonlinear::{LinearElastic, NewtonRun, NewtonSettings, NewtonStatus};
use kofem_fem::{
    assemble_stiffness, AmgSettings, BoundaryFaces, CgSettings, ElementOrder, Isotropic,
    MortarFace, PreconditionerChoice, StoppingRule, TetMesh,
};

const YOUNG: f64 = 210_000.0;
const POISSON: f64 = 0.3;
/// The force on plate B, N, along −z.
const FORCE: f64 = 100.0;

/// The tip deflection of plate A (mean downward displacement over the tab's end face), mm,
/// converged at order 2: see the module notes and [`converged_reference`],
/// which gave 2.046547, 2.057815 and 2.060480 mm at h = 2, 1 and 0.5, the
/// observed order 2.08 and 2.061305 mm extrapolated.
const REFERENCE_TIP: f64 = 2.0613;

/// A cube as six tetrahedra around its 0–7 diagonal (corner bits x, y, z).
const KUHN: [[usize; 4]; 6] = [
    [0, 1, 3, 7],
    [0, 3, 2, 7],
    [0, 2, 6, 7],
    [0, 6, 4, 7],
    [0, 4, 5, 7],
    [0, 5, 1, 7],
];

fn in_box(point: [f64; 3], low: [f64; 3], high: [f64; 3]) -> bool {
    (0..3).all(|axis| point[axis] > low[axis] && point[axis] < high[axis])
}

/// Plate A: the cell centred at `centre` belongs to it.
fn plate_a(centre: [f64; 3]) -> bool {
    in_box(centre, [0.0, 0.0, 0.0], [40.0, 10.0, 2.0])
        || in_box(centre, [40.0, 2.0, 0.0], [46.0, 8.0, 2.0])
}

/// Plate B with its slot.
fn plate_b(centre: [f64; 3]) -> bool {
    in_box(centre, [42.0, -2.0, -6.0], [44.0, 12.0, 8.0])
        && !in_box(centre, [41.0, 2.0, 0.0], [45.0, 8.0, 2.0])
}

/// Cubes of side `size` over `low`..`high` that `inside` keeps, as tets on
/// vertices of their own (numbered from `vertices.len()`).
fn voxels(
    size: f64,
    low: [f64; 3],
    high: [f64; 3],
    inside: impl Fn([f64; 3]) -> bool,
    vertices: &mut Vec<[f64; 3]>,
    tets: &mut Vec<u32>,
) {
    let counts: [usize; 3] =
        std::array::from_fn(|axis| ((high[axis] - low[axis]) / size).round() as usize);
    let mut index_of = std::collections::HashMap::new();
    let mut vertex = |lattice: [usize; 3], vertices: &mut Vec<[f64; 3]>| -> u32 {
        *index_of.entry(lattice).or_insert_with(|| {
            let point: [f64; 3] =
                std::array::from_fn(|axis| low[axis] + size * lattice[axis] as f64);
            vertices.push(point);
            (vertices.len() - 1) as u32
        })
    };
    for ix in 0..counts[0] {
        for iy in 0..counts[1] {
            for iz in 0..counts[2] {
                let cell = [ix, iy, iz];
                let centre: [f64; 3] =
                    std::array::from_fn(|axis| low[axis] + size * (cell[axis] as f64 + 0.5));
                if !inside(centre) {
                    continue;
                }
                let corner: Vec<u32> = (0..8)
                    .map(|bits: usize| {
                        vertex(
                            [
                                ix + (bits & 1),
                                iy + ((bits >> 1) & 1),
                                iz + ((bits >> 2) & 1),
                            ],
                            vertices,
                        )
                    })
                    .collect();
                for tet in KUHN {
                    tets.extend(tet.map(|local| corner[local]));
                }
            }
        }
    }
}

struct Joint {
    mesh: TetMesh,
    /// The first vertex of plate B.
    first_b: usize,
}

fn joint(size: f64, order: ElementOrder) -> Joint {
    let mut vertices = Vec::new();
    let mut tets = Vec::new();
    voxels(
        size,
        [0.0, 0.0, 0.0],
        [46.0, 10.0, 2.0],
        plate_a,
        &mut vertices,
        &mut tets,
    );
    let first_b = vertices.len();
    voxels(
        size,
        [42.0, -2.0, -6.0],
        [44.0, 12.0, 8.0],
        plate_b,
        &mut vertices,
        &mut tets,
    );
    let flat: Vec<f64> = vertices.iter().flatten().copied().collect();
    let materials = vec![0; tets.len() / 4];
    let mesh = TetMesh::new(
        &flat,
        &tets,
        &materials,
        vec![Isotropic::new(0, YOUNG, POISSON).expect("steel")],
    )
    .expect("a valid mesh")
    .with_order(order)
    .expect("fits");
    Joint { mesh, first_b }
}

/// The tip deflection of plate A, mean downward displacement over the vertices of the tab's
/// end face x = 46, the contact force, and how many nodes of the tab's
/// bottom touch the slot.
fn tip_deflection(size: f64, order: ElementOrder) -> (f64, f64, usize) {
    let Joint { mesh, first_b } = joint(size, order);
    let points = mesh.node_coordinates().to_vec();
    let vertices = mesh.vertex_count();
    let boundary = BoundaryFaces::new(&mesh);
    // The slot's faces and the tab's at z = `height`, inside B's thickness.
    let faces = |height: f64, on_b: bool| -> Vec<MortarFace> {
        boundary.mortar_faces(&mesh, |vertex| {
            let point = points[vertex as usize];
            (point[2] - height).abs() < 1e-9
                && point[0] > 42.0 - 1e-9
                && point[0] < 44.0 + 1e-9
                && point[1] > 2.0 - 1e-9
                && point[1] < 8.0 + 1e-9
                && ((vertex as usize) >= first_b) == on_b
        })
    };
    let pairs = [0.0, 2.0].map(|height| ContactPair {
        slave: faces(height, false),
        master: faces(height, true),
    });
    let interface = ContactInterface::new(&mesh, &pairs).expect("a valid interface");
    let mut fixed = Vec::new();
    for (node, point) in points.iter().enumerate() {
        if point[0].abs() < 1e-9 {
            fixed.extend((0..3).map(|axis| (3 * node + axis) as u32));
        }
    }
    let values = vec![0.0; fixed.len()];
    // The force on B's top face, consistent for the element order.
    let top: Vec<MortarFace> = boundary.mortar_faces(&mesh, |vertex| {
        (vertex as usize) >= first_b && (points[vertex as usize][2] - 8.0).abs() < 1e-9
    });
    let triangles: Vec<[u32; 3]> = top
        .iter()
        .map(|face| std::array::from_fn(|corner| face.nodes[corner] as u32))
        .collect();
    let mut forces = vec![0.0; mesh.dof_count()];
    boundary
        .apply(
            &mesh,
            0,
            &triangles,
            &[],
            kofem_fem::SurfaceLoadKind::Force([0.0, 0.0, -FORCE]),
            &mut forces,
        )
        .expect("the force on B's top");
    let solver = ContactCg::new(
        &mesh,
        interface,
        None,
        CgSettings {
            relative_tolerance: 1e-10,
            max_iterations: 50_000,
            stopping: StoppingRule::ResidualNorm,
        },
        PreconditionerChoice::SmoothedAggregation(AmgSettings::default()),
    );
    let mut run = NewtonRun::start(
        LinearElastic::new(assemble_stiffness(&mesh)),
        solver,
        &mesh,
        &fixed,
        &values,
        &forces,
        NewtonSettings {
            increments: 1,
            max_iterations: 30,
            tolerance: 1e-9,
        },
    )
    .expect("starts");
    while run.advance(usize::MAX).expect("converges") != NewtonStatus::Converged {}
    let state = run.solver().state().expect("settled");
    let force = state.force();
    let bottom_closed = state
        .nodes
        .iter()
        .zip(&state.closed)
        .filter(|&(&node, &closed)| closed && points[node][2].abs() < 1e-9)
        .count();
    let displacements = run.into_solution().expect("finished").displacements;
    let tip: Vec<f64> = (0..first_b.min(vertices))
        .filter(|&node| (points[node][0] - 46.0).abs() < 1e-9)
        .map(|node| -displacements[3 * node + 2])
        .collect();
    (
        tip.iter().sum::<f64>() / tip.len() as f64,
        force,
        bottom_closed,
    )
}

#[test]
fn a_thin_tab_and_slot_joint_bends_within_five_percent_at_order_two() {
    let (quadratic, force, bottom_closed) = tip_deflection(2.0, ElementOrder::Quadratic);
    let (linear, ..) = tip_deflection(2.0, ElementOrder::Linear);
    println!(
        "tab and slot, one cube through 2 mm: order 2 tip {quadratic:.4} mm ({:+.2} %), \
         order 1 tip {linear:.4} mm ({:+.2} %), reference {REFERENCE_TIP} mm; contact force \
         {force:.3} N, {bottom_closed} nodes of the tab's bottom touching",
        100.0 * (quadratic / REFERENCE_TIP - 1.0),
        100.0 * (linear / REFERENCE_TIP - 1.0),
    );
    // The tab turns in the slot, so it touches the slot's bottom near one
    // end as well as its top: the pressures sum to more than the load.
    assert!(bottom_closed > 0, "the tab turns onto the slot's bottom");
    assert!(
        force >= FORCE * (1.0 - 1e-9),
        "the contact carries at least the whole force: {force}"
    );
    assert!(
        (quadratic / REFERENCE_TIP - 1.0).abs() < 0.05,
        "order-2 tip deflection {quadratic} mm against the converged {REFERENCE_TIP} mm"
    );
}

/// The reference of [`REFERENCE_TIP`]: order-2 solves at h = 2, 1 and 0.5,
/// extrapolated in h from the two finest with the observed order.
#[test]
#[ignore = "a convergence study of a few minutes; its result is REFERENCE_TIP"]
fn converged_reference() {
    let tips: Vec<(f64, f64)> = [2.0, 1.0, 0.5]
        .into_iter()
        .map(|size| (size, tip_deflection(size, ElementOrder::Quadratic).0))
        .collect();
    for (size, tip) in &tips {
        println!("order 2, h = {size}: tip {tip:.6} mm");
    }
    let [(_, coarse), (_, medium), (_, fine)] = [tips[0], tips[1], tips[2]];
    let observed = ((coarse - medium) / (medium - fine)).log2();
    let extrapolated = fine + (fine - medium) / (2.0_f64.powf(observed) - 1.0);
    println!("observed order {observed:.3}, extrapolated tip {extrapolated:.6} mm");
}
