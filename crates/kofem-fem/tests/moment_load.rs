// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A moment on a face (KOF-626): the nodal forces are the work-equivalent
//! loads of the linear traction t = ω × r over the face's area, so the stress
//! at the loaded face is the hand calculation σ = M·y / I, and the forces
//! hold the total moment and zero net force exactly, on a face with corner,
//! edge and inner nodes.

#![allow(
    clippy::expect_used,
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    reason = "test fixtures: small structured meshes whose indices fit any integer type, \
              and a fixture that fails to build should abort the test"
)]

mod support;

use kofem_fem::mesh::FACES_OF_HEX;
use kofem_fem::moment_load::{moment_on_linear_faces, MomentDistribution};
use kofem_fem::{
    assemble_stiffness, solve_static, stress::corner_stress_tensors, BoundaryFaces, CgSettings,
    ElementOrder, FemError, Isotropic, PreconditionerChoice, StoppingRule, SurfaceLoadKind,
    TetMesh,
};
use support::box_mesh;

const SETTINGS: CgSettings = CgSettings {
    relative_tolerance: 1e-12,
    max_iterations: 50_000,
    stopping: StoppingRule::ResidualNorm,
};
const GS: PreconditionerChoice = PreconditionerChoice::SymmetricGaussSeidel;

fn steel() -> Isotropic {
    Isotropic::new(0, 210_000.0, 0.3).expect("valid material")
}

/// The boundary triangles of the box side `axis` = `value`.
fn triangle_side(mesh: &TetMesh, axis: usize, value: f64) -> Vec<[u32; 3]> {
    let on = |vertex: u32| (mesh.vertices()[vertex as usize][axis] - value).abs() < 1e-9;
    let mut faces = Vec::new();
    for tet in mesh.tets() {
        for skip in 0..4 {
            let mut corners = [0; 3];
            let mut next = 0;
            for (corner, &vertex) in tet.iter().enumerate() {
                if corner != skip {
                    corners[next] = vertex;
                    next += 1;
                }
            }
            if corners.iter().all(|&vertex| on(vertex)) {
                faces.push(corners);
            }
        }
    }
    faces
}

/// Net force and net moment (about the origin) of nodal forces, 3 per node.
fn resultants(points: &[[f64; 3]], forces: &[f64]) -> ([f64; 3], [f64; 3]) {
    let mut force = [0.0; 3];
    let mut moment = [0.0; 3];
    for (node, point) in points.iter().enumerate() {
        let nodal = [forces[3 * node], forces[3 * node + 1], forces[3 * node + 2]];
        for axis in 0..3 {
            force[axis] += nodal[axis];
        }
        moment[0] += point[1] * nodal[2] - point[2] * nodal[1];
        moment[1] += point[2] * nodal[0] - point[0] * nodal[2];
        moment[2] += point[0] * nodal[1] - point[1] * nodal[0];
    }
    (force, moment)
}

/// Exactly, to round-off: the forces sum to the moment and to no force within
/// 1e-10 of the moment's size (summed about the origin, up to 200 mm away).
fn assert_resultants(points: &[[f64; 3]], forces: &[f64], applied: [f64; 3]) {
    let size = applied.iter().map(|value| value.abs()).fold(0.0, f64::max);
    let (force, moment) = resultants(points, forces);
    for axis in 0..3 {
        assert!(
            force[axis].abs() < 1e-10 * size,
            "net force {force:?} is not zero"
        );
        assert!(
            (moment[axis] - applied[axis]).abs() < 1e-10 * size,
            "net moment {moment:?} is not the applied {applied:?}"
        );
    }
}

/// The issue's block: 200 × 20 × 20 mm of steel, 4 × 4 cells across, so the
/// loaded end x = 200 has 4 corner, 12 edge and 9 inner vertices.
const SIZE: [f64; 3] = [200.0, 20.0, 20.0];
const CELLS: [usize; 3] = [20, 4, 4];
const MOMENT_Z: f64 = 1e5;

fn apply_end_moment(mesh: &TetMesh, moment: [f64; 3]) -> Vec<f64> {
    let mut forces = vec![0.0; mesh.dof_count()];
    BoundaryFaces::new(mesh)
        .apply(
            mesh,
            0,
            &triangle_side(mesh, 0, SIZE[0]),
            &[],
            SurfaceLoadKind::Moment(moment),
            &mut forces,
        )
        .expect("applies");
    forces
}

#[test]
fn end_moment_holds_the_total_moment_and_zero_net_force_exactly() {
    for order in [ElementOrder::Linear, ElementOrder::Quadratic] {
        let built = box_mesh(CELLS, SIZE, steel());
        assert_eq!((built.size, built.vertices.len()), (SIZE, 21 * 5 * 5));
        let mesh = built.mesh.with_order(order).expect("orders");
        let applied = [2.5e4, -4e4, MOMENT_Z];
        let forces = apply_end_moment(&mesh, applied);
        assert_resultants(mesh.node_coordinates(), &forces, applied);
    }
}

/// Bending stress at the loaded end, against σ = M·y / I with I = b·h³/12:
/// the outer fibres of the 20 × 20 section carry 75 N/mm² under `Mz` = 1e5 N·mm.
/// Quadratic tetrahedra hold pure bending exactly, so what is left is the
/// load's distribution over the face's corner, edge and inner nodes.
#[test]
fn end_moment_stress_matches_the_hand_calculation() {
    let mesh = box_mesh(CELLS, SIZE, steel())
        .mesh
        .with_order(ElementOrder::Quadratic)
        .expect("orders");
    let forces = apply_end_moment(&mesh, [0.0, 0.0, MOMENT_Z]);
    let fixed: Vec<u32> = mesh
        .node_coordinates()
        .iter()
        .enumerate()
        .filter(|(_, point)| point[0].abs() < 1e-9)
        .flat_map(|(node, _)| (0..3).map(move |axis| (3 * node + axis) as u32))
        .collect();
    let values = vec![0.0; fixed.len()];
    let stiffness = assemble_stiffness(&mesh);
    let solution =
        solve_static(&mesh, &stiffness, &fixed, &values, &forces, SETTINGS, GS).expect("solves");
    let tensors = corner_stress_tensors(&mesh, &solution.displacements).expect("fits");

    let inertia = SIZE[2] * SIZE[1].powi(3) / 12.0;
    let outer_fibre = MOMENT_Z * (SIZE[1] / 2.0) / inertia;
    assert!(
        (outer_fibre - 75.0).abs() < 1e-12,
        "hand calculation: {outer_fibre}"
    );

    // Every corner of every element on the loaded face, σxx against −M·y/I.
    let mut corner = 0;
    let mut worst: f64 = 0.0;
    let mut peak: f64 = 0.0;
    for tet in mesh.tets() {
        for &vertex in tet {
            let point = mesh.vertices()[vertex as usize];
            if (point[0] - SIZE[0]).abs() < 1e-9 {
                let expected = -MOMENT_Z * (point[1] - SIZE[1] / 2.0) / inertia;
                let sigma_xx = tensors[corner][0];
                worst = worst.max((sigma_xx - expected).abs());
                peak = peak.max(sigma_xx.abs());
            }
            corner += 1;
        }
    }
    assert!(
        worst < 0.02 * outer_fibre,
        "σxx at the loaded face is off the hand calculation by up to {worst} MPa \
         (peak {peak} MPa, expected {outer_fibre} MPa)"
    );
}

/// Hexahedra: the quadrilaterals of a hex end face carry the moment as
/// exactly as the triangles of a tet one.
#[test]
fn moment_on_quadrilaterals_holds_the_total_moment() {
    let [nx, ny, nz] = [2, 3, 3];
    let index = |ix: usize, iy: usize, iz: usize| (ix + (nx + 1) * (iy + (ny + 1) * iz)) as u32;
    let mut points = Vec::new();
    for iz in 0..=nz {
        for iy in 0..=ny {
            for ix in 0..=nx {
                points.extend([
                    10.0 * ix as f64 / nx as f64,
                    3.0 * iy as f64 / ny as f64 - 7.0,
                    4.0 * iz as f64 / nz as f64 + 2.0,
                ]);
            }
        }
    }
    let mut hexes = Vec::new();
    for iz in 0..nz {
        for iy in 0..ny {
            for ix in 0..nx {
                hexes.extend([
                    index(ix, iy, iz),
                    index(ix + 1, iy, iz),
                    index(ix + 1, iy + 1, iz),
                    index(ix, iy + 1, iz),
                    index(ix, iy, iz + 1),
                    index(ix + 1, iy, iz + 1),
                    index(ix + 1, iy + 1, iz + 1),
                    index(ix, iy + 1, iz + 1),
                ]);
            }
        }
    }
    let count = hexes.len() / 8;
    for order in [ElementOrder::Linear, ElementOrder::Quadratic] {
        let mesh = TetMesh::with_hexahedra(&points, &[], &hexes, &vec![0; count], vec![steel()])
            .and_then(|mesh| mesh.with_order(order))
            .expect("valid hex mesh");
        let on = |vertex: u32| (mesh.vertices()[vertex as usize][0] - 10.0).abs() < 1e-9;
        let quads: Vec<[u32; 4]> = mesh
            .hexes()
            .iter()
            .flat_map(|hex| FACES_OF_HEX.map(|face| face.map(|corner| hex[corner])))
            .filter(|quad| quad.iter().all(|&vertex| on(vertex)))
            .collect();
        let applied = [-300.0, 700.0, 1100.0];
        let mut forces = vec![0.0; mesh.dof_count()];
        BoundaryFaces::new(&mesh)
            .apply(
                &mesh,
                0,
                &[],
                &quads,
                SurfaceLoadKind::Moment(applied),
                &mut forces,
            )
            .expect("applies");
        assert_resultants(mesh.node_coordinates(), &forces, applied);
    }
}

/// On a square split into triangles, the force at a node follows the area it
/// carries: with the traction t = ω × r linear over the face, a corner node
/// carries a quarter of what an inner node at the same lever arm would, as
/// its shape function covers a quarter of the area.
#[test]
fn nodal_forces_follow_the_area_each_node_carries() {
    // A 2 × 2 grid of unit squares in the plane z = 0, each split along its
    // diagonal, under a twist Mz about its centre (1, 1).
    let points: Vec<[f64; 3]> = (0..9_u32)
        .map(|node| [f64::from(node % 3), f64::from(node / 3), 0.0])
        .collect();
    let mut triangles: Vec<Vec<u32>> = Vec::new();
    for row in 0..2 {
        for column in 0..2 {
            let base = 3 * row + column;
            triangles.push(vec![base, base + 1, base + 4]);
            triangles.push(vec![base, base + 4, base + 3]);
        }
    }
    let faces: Vec<&[u32]> = triangles.iter().map(Vec::as_slice).collect();
    let MomentDistribution { forces, moments } =
        moment_on_linear_faces([0.0, 0.0, 6.0], &faces, &points).expect("distributes");
    assert!(
        moments.is_empty(),
        "a face with area takes no nodal moments"
    );
    let force_at = |node: u32| -> [f64; 3] {
        forces
            .iter()
            .find(|(at, _)| *at == node)
            .map_or([0.0; 3], |(_, force)| *force)
    };
    // The centre has no lever arm and takes no force. Corner 8 lies in two
    // triangles and carries a third of a unit area, edge node 5 lies in three
    // and carries half of one, so per unit of lever arm the corner takes less.
    // Weighting by distance alone gives every node the same force per unit of
    // arm, which overloads the corners.
    let centre = force_at(4);
    assert!(centre.iter().all(|value| value.abs() < 1e-12));
    let edge = force_at(5);
    let corner = force_at(8);
    let edge_per_arm = edge[1].hypot(edge[0]) / 1.0;
    let corner_per_arm = corner[1].hypot(corner[0]) / std::f64::consts::SQRT_2;
    assert!(
        corner_per_arm < edge_per_arm,
        "a corner ({corner_per_arm} per mm of arm) carries less area than an edge node \
         ({edge_per_arm})"
    );
    let all: Vec<f64> = (0..9).flat_map(force_at).collect();
    assert_resultants(&points, &all, [0.0, 0.0, 6.0]);
}

/// A line along the moment axis (a shell edge) has no lever arm for the
/// twist about it: that part goes onto the nodes' rotations, by the length
/// each carries; the rest bends the line as forces. Together they are the
/// moment.
#[test]
fn moment_along_a_line_goes_to_the_rotations_by_length() {
    let points = [[0.0, 0.0, 0.0], [4.0, 0.0, 0.0], [10.0, 0.0, 0.0]];
    let faces: [&[u32]; 2] = [&[0, 1], &[1, 2]];
    let applied = [10.0, 0.0, 5.0];
    let MomentDistribution { forces, moments } =
        moment_on_linear_faces(applied, &faces, &points).expect("distributes");
    let twist: Vec<(u32, f64)> = moments
        .iter()
        .map(|(node, nodal)| (*node, nodal[0]))
        .collect();
    assert_eq!(twist.len(), 3);
    for (node, share) in [(0, 2.0), (1, 5.0), (2, 3.0)] {
        let got = twist
            .iter()
            .find(|(at, _)| *at == node)
            .expect("each node takes a share")
            .1;
        assert!((got - share).abs() < 1e-12, "node {node}: {got} vs {share}");
    }
    let mut flat = vec![0.0; 9];
    for (node, force) in &forces {
        flat[3 * *node as usize..3 * *node as usize + 3].copy_from_slice(force);
    }
    assert_resultants(&points, &flat, [0.0, 0.0, 5.0]);
}

/// A lone node takes the whole moment on its rotations.
#[test]
fn moment_on_one_node_goes_to_its_rotations() {
    let points = [[1.0, 2.0, 3.0]];
    let faces: [&[u32]; 1] = [&[0]];
    let MomentDistribution { forces, moments } =
        moment_on_linear_faces([1.0, 2.0, 3.0], &faces, &points).expect("distributes");
    assert_eq!(forces, Vec::new());
    assert_eq!(moments, vec![(0, [1.0, 2.0, 3.0])]);
}

/// Faces whose nodes all coincide have nothing to spread the moment over.
#[test]
fn coincident_nodes_are_refused() {
    let points = [[1.0, 1.0, 1.0], [1.0, 1.0, 1.0], [1.0, 1.0, 1.0]];
    let faces: [&[u32]; 1] = [&[0, 1, 2]];
    assert!(matches!(
        moment_on_linear_faces([0.0, 0.0, 1.0], &faces, &points),
        Err(FemError::MomentLoad { .. })
    ));
}
