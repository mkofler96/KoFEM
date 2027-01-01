// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The results of a Shell body on the nodes and elements of its solid
//! (KOF-637).

#![allow(
    clippy::expect_used,
    clippy::cast_possible_truncation,
    reason = "test fixtures: small meshes, and one that fails to build should abort the test"
)]

mod support;

use kofem_fem::{
    assemble_shell_stiffness, solve_shell_static, CgSettings, Isotropic, ShellMesh, StoppingRule,
};
use kofem_shellize::geometry::{add, cross, Vec3};
use kofem_shellize::{
    extract_thin_wall_shells, ExtractOptions, ResultMapInput, ShellExtraction, ShellResultMap,
    ShellizeError, ShellizeMesh, MAX_WALL,
};
use support::{boxes, BoxSpec};

const LENGTH: f64 = 200.0;
const WIDTH: f64 = 40.0;
const THICKNESS: f64 = 4.0;
const FORCE: f64 = 100.0;
const YOUNG: f64 = 210_000.0;

fn flat(points: &[Vec3]) -> Vec<f64> {
    points.iter().flatten().copied().collect()
}

fn narrow<const N: usize>(groups: &[[usize; N]]) -> Vec<u32> {
    groups.iter().flatten().map(|&index| index as u32).collect()
}

/// A plate z ∈ [−t/2, t/2] of tets and its mid-surface z = 0.
fn plate() -> (ShellizeMesh, ShellExtraction) {
    let mesh = boxes(&[BoxSpec {
        min: [0.0, 0.0, -THICKNESS / 2.0],
        max: [LENGTH, WIDTH, THICKNESS / 2.0],
        cells: [20, 2, 1],
        body: 1,
        face_base: 1,
    }]);
    let shells = extract_thin_wall_shells(
        &mesh,
        &ExtractOptions {
            max_wall: MAX_WALL,
            shell_body_ids: Some(vec![1]),
        },
    )
    .expect("the plate is one thin wall");
    (mesh, shells)
}

/// The map of a body solved as shells alone.
fn pure_map(mesh: &ShellizeMesh, shells: &ShellExtraction) -> ShellResultMap {
    let every_tet: Vec<u32> = (0..mesh.tets().len() as u32).collect();
    let every_node: Vec<u32> = (0..shells.vertices.len() as u32).collect();
    ShellResultMap::new(&ResultMapInput {
        vertices: &flat(mesh.vertices()),
        tets: &narrow(mesh.tets()),
        wall_tets: &every_tet,
        solved_vertices: &flat(&shells.vertices),
        kept: &[],
        shell_nodes: &every_node,
        facets: &narrow(&shells.triangles),
    })
    .expect("a mapped plate")
}

fn assert_near(what: &str, got: f64, reference: f64, tolerance: f64) {
    assert!(
        (got - reference).abs() <= tolerance * reference.abs(),
        "{what}: got {got:.6e}, expected {reference:.6e}"
    );
}

/// The acceptance test of KOF-637. At ν = 0 a tip force bends the plate as
/// Euler–Bernoulli beam theory has it: w = −F·L³/(3·E·I) and a tip slope
/// θ = F·L²/(2·E·I), so the top face moves out by θ·t/2 and the bottom face in.
#[test]
fn the_faces_of_a_cantilever_plate_show_the_rotation_times_half_the_thickness() {
    let (mesh, shells) = plate();
    let shell = ShellMesh::new(
        &flat(&shells.vertices),
        &narrow(&shells.triangles),
        &shells.thicknesses,
        &vec![0; shells.triangles.len()],
        vec![Isotropic::new(0, YOUNG, 0.0).expect("steel without a Poisson effect")],
    )
    .expect("a shell mesh");
    let mut fixed = Vec::new();
    let mut forces = vec![0.0; 6 * shells.vertices.len()];
    for (node, &[along, across, _]) in shells.vertices.iter().enumerate() {
        if along < 1e-9 {
            fixed.extend((0..6).map(|dof| (6 * node + dof) as u32));
        }
        if along > LENGTH - 1e-9 {
            let middle = (across - WIDTH / 2.0).abs() < 1e-9;
            forces[6 * node + 2] = -FORCE * if middle { 0.5 } else { 0.25 };
        }
    }
    let solution = solve_shell_static(
        &shell,
        &assemble_shell_stiffness(&shell),
        &fixed,
        &vec![0.0; fixed.len()],
        &forces,
        CgSettings {
            relative_tolerance: 1e-10,
            max_iterations: 100_000,
            stopping: StoppingRule::ResidualNorm,
        },
    )
    .expect("a clamped plate solves");
    let part = |from: usize| -> Vec<f64> {
        solution
            .dofs
            .chunks(6)
            .flat_map(|node| node[from..from + 3].to_vec())
            .collect()
    };
    let shown = pure_map(&mesh, &shells)
        .displacements(&part(0), &part(3))
        .expect("one displacement per node");

    let inertia = WIDTH * THICKNESS.powi(3) / 12.0;
    let deflection = FORCE * LENGTH.powi(3) / (3.0 * YOUNG * inertia);
    let slope = FORCE * LENGTH.powi(2) / (2.0 * YOUNG * inertia);
    let mut checked = 0;
    for (node, moved) in mesh.vertices().iter().zip(shown.chunks(3)) {
        if node[0] > LENGTH - 1e-9 {
            assert_near("tip deflection", moved[2], -deflection, 0.005);
            assert_near("face slide", moved[0], slope * node[2], 0.005);
            checked += 1;
        }
    }
    assert_eq!(checked, 6, "three tip nodes on each face");
}

/// A rigid motion strains nothing, so the solid must show exactly it, at the
/// face nodes that lie beside a mid-surface node too.
#[test]
fn a_rigid_motion_shows_as_itself() {
    let mid: Vec<Vec3> = vec![[0.0; 3], [10.0, 0.0, 0.0], [0.0, 10.0, 0.0]];
    let solid: Vec<Vec3> = vec![
        [1.0, 2.0, -1.0],
        [12.0, 1.0, -1.0],
        [2.0, 9.0, -1.0],
        [3.0, 3.0, 1.0],
    ];
    let (shift, turn) = ([0.1, -0.2, 0.3], [1e-3, 2e-3, -3e-3]);
    let moved = |point: Vec3| add(shift, cross(turn, point));
    let map = ShellResultMap::new(&ResultMapInput {
        vertices: &flat(&solid),
        tets: &[0, 1, 2, 3],
        wall_tets: &[0],
        solved_vertices: &flat(&mid),
        kept: &[],
        shell_nodes: &[0, 1, 2],
        facets: &[0, 1, 2],
    })
    .expect("a map");
    let translations: Vec<Vec3> = mid.iter().copied().map(moved).collect();
    let shown = map
        .displacements(&flat(&translations), &flat(&[turn; 3]))
        .expect("displacements");
    for (got, want) in shown.iter().zip(solid.iter().copied().flat_map(moved)) {
        assert!((got - want).abs() < 1e-15, "got {got}, expected {want}");
    }
}

// Two tets on a shared face: the first kept as solid, the second replaced by
// the two facets of a mid-surface at z = 5. Solved nodes 0–3 are the solid
// tet's, 4–7 the mid-surface's, 8 a mid-surface node no facet uses.
const VERTICES: [Vec3; 5] = [
    [0.0, 0.0, 0.0],
    [10.0, 0.0, 0.0],
    [0.0, 10.0, 0.0],
    [0.0, 0.0, -10.0],
    [0.0, 0.0, 6.0],
];
const SOLVED: [Vec3; 9] = [
    [0.0, 0.0, 0.0],
    [10.0, 0.0, 0.0],
    [0.0, 10.0, 0.0],
    [0.0, 0.0, -10.0],
    [0.0, 0.0, 5.0],
    [10.0, 0.0, 5.0],
    [0.0, 10.0, 5.0],
    [10.0, 10.0, 5.0],
    [0.0, 0.0, 50.0],
];

fn mixed_map(facets: &[u32], kept: &[u32]) -> Result<ShellResultMap, ShellizeError> {
    ShellResultMap::new(&ResultMapInput {
        vertices: &flat(&VERTICES),
        tets: &[0, 1, 2, 3, 0, 1, 2, 4],
        wall_tets: &[1],
        solved_vertices: &flat(&SOLVED),
        kept,
        shell_nodes: &[4, 5, 6, 7, 8],
        facets,
    })
}

/// The corners of the solid tet, each solved as itself.
const KEPT: [u32; 8] = [0, 0, 1, 1, 2, 2, 3, 3];
const FACETS: [u32; 6] = [0, 1, 2, 1, 3, 2];

#[test]
fn nodes_the_solve_kept_keep_their_own_displacement() {
    let map = mixed_map(&FACETS, &KEPT).expect("a map");
    assert_eq!(map.solved_nodes().collect::<Vec<_>>(), [0, 1, 2, 3, 4]);
    let translations: Vec<f64> = (0..27).map(f64::from).collect();
    // A rotation at a kept node turns nothing: the node is at its own place.
    let shown = map
        .displacements(&translations, &[0.5; 27])
        .expect("displacements");
    assert_eq!(shown[..12], translations[..12]);
}

#[test]
fn a_node_kept_as_two_solved_nodes_is_refused() {
    let conflicting = [KEPT.as_slice(), &[3, 8]].concat();
    assert_eq!(
        mixed_map(&FACETS, &conflicting).err(),
        Some(ShellizeError::NodeKeptTwice {
            node: 3,
            solved: [3, 8],
        })
    );
}

#[test]
fn a_shelled_element_shows_the_worst_facet_around_its_nearest_node() {
    let map = mixed_map(&FACETS, &KEPT).expect("a map");
    // The centroid (2.5, 2.5, 1.5) lies nearest mid-surface node 0, which
    // only the first facet uses.
    assert_eq!(map.von_mises(&[7.0], &[42.0, 99.0]), Ok(vec![7.0, 42.0]));
    // Around one that both use, the worse counts, and a NaN is kept.
    let both = mixed_map(&[1, 0, 2, 0, 3, 2], &KEPT).expect("a map");
    assert_eq!(both.von_mises(&[7.0], &[42.0, 99.0]), Ok(vec![7.0, 99.0]));
    let broken = both.von_mises(&[7.0], &[f64::NAN, 99.0]).expect("stresses");
    assert!(broken[1].is_nan());
}

#[test]
fn a_shelled_element_shows_the_mean_tensor_at_each_corner() {
    let map = mixed_map(&FACETS, &KEPT).expect("a map");
    let solid: Vec<f64> = (0..24).map(f64::from).collect();
    // Facet corners in order: nodes 0, 1, 2 and 1, 3, 2, each a constant.
    let corner_values = [1.0, 2.0, 3.0, 4.0, 5.0, 7.0];
    let facets: Vec<f64> = corner_values.iter().flat_map(|&value| [value; 6]).collect();
    let shown = map.corner_tensors(&solid, &facets).expect("tensors");
    assert_eq!(shown[..24], solid);
    let corners: Vec<f64> = shown[24..].chunks(6).map(|tensor| tensor[0]).collect();
    assert_eq!(corners, [1.0, 3.0, 5.0, 1.0]);
}

/// A node no facet uses has no result, and a zero would read as a real,
/// unloaded one (KOF-463).
#[test]
fn a_nearest_node_without_a_facet_is_refused() {
    assert_eq!(
        mixed_map(&[1, 3, 2], &KEPT).expect_err("node 0 has no facet"),
        ShellizeError::NodeWithoutFacet {
            what: "node",
            index: 4,
            node: 0
        }
    );
}

#[test]
fn results_of_another_model_are_refused() {
    let map = mixed_map(&FACETS, &KEPT).expect("a map");
    for refused in [
        map.displacements(&[0.0; 24], &[0.0; 27]),
        map.displacements(&[0.0; 27], &[0.0; 24]),
        map.von_mises(&[], &[0.0; 2]),
        map.von_mises(&[0.0], &[0.0; 3]),
        map.corner_tensors(&[0.0; 48], &[0.0; 36]),
        map.corner_tensors(&[0.0; 24], &[0.0; 30]),
    ] {
        assert!(matches!(refused, Err(ShellizeError::ArrayCount { .. })));
    }
}
