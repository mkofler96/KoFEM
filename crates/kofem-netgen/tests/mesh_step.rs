// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Meshing a STEP part with netgen-rs (KOF-612): the mesh the app stores, its
//! faces numbered as OCCT numbers them, and the parts it refuses.

#![allow(clippy::expect_used, reason = "test assertions")]

use std::f64::consts::PI;

use kofem_netgen::{mesh_step, MeshError, MeshOptions, VolumeMesh};

// A tube along z, outer radius 20, inner radius 14, from z = 0 to 60. Its
// faces are the STEP entities #17 (outer cylinder), #105 (top, z = 60), #140
// (bottom, z = 0) and #170 (inner cylinder).
const TUBE: &str = include_str!("../../../test_files/tube.stp");
const TUBE_VOLUME: f64 = PI * (20.0 * 20.0 - 14.0 * 14.0) * 60.0;

// Two separate boxes: two solids.
const TWO_BOXES: &str = include_str!("../../../test_files/two_boxes.stp");

// What the app meshes with (web/src/lib/engineOptions.ts NETGEN_OPTIONS).
fn options(max_size: f64) -> MeshOptions {
    MeshOptions {
        max_size,
        min_size: max_size / 10.0,
        grading: 0.3,
        elements_per_edge: 2.0,
        elements_per_curve: 2.0,
        optsteps_2d: 3,
        optsteps_3d: 3,
    }
}

fn point(mesh: &VolumeMesh, node: i32) -> [f64; 3] {
    let start = 3 * usize::try_from(node).expect("node index");
    [
        mesh.vertices[start],
        mesh.vertices[start + 1],
        mesh.vertices[start + 2],
    ]
}

fn sub(lhs: [f64; 3], rhs: [f64; 3]) -> [f64; 3] {
    [0, 1, 2].map(|axis| lhs[axis] - rhs[axis])
}

fn tet_volume(mesh: &VolumeMesh, tet: &[i32]) -> f64 {
    let [origin, first, second, third] = [0, 1, 2, 3].map(|corner| point(mesh, tet[corner]));
    let (along, across, up) = (sub(first, origin), sub(second, origin), sub(third, origin));
    let cross = [
        across[1] * up[2] - across[2] * up[1],
        across[2] * up[0] - across[0] * up[2],
        across[0] * up[1] - across[1] * up[0],
    ];
    (along[0] * cross[0] + along[1] * cross[1] + along[2] * cross[2]) / 6.0
}

fn centroid(mesh: &VolumeMesh, triangle: &[i32]) -> [f64; 3] {
    let corners = [0, 1, 2].map(|corner| point(mesh, triangle[corner]));
    [0, 1, 2].map(|axis| corners.iter().map(|corner| corner[axis]).sum::<f64>() / 3.0)
}

#[test]
fn a_tube_meshes_into_tetrahedra_of_its_volume() {
    let mesh = mesh_step(TUBE, &[17, 105, 140, 170], &options(6.0)).expect("mesh");
    assert!(
        mesh.tetrahedra.len() >= 4 * 100,
        "{} tets",
        mesh.tetrahedra.len() / 4
    );
    assert_eq!(mesh.tetrahedra.len() % 4, 0);
    assert_eq!(mesh.body_ids.len(), mesh.tetrahedra.len() / 4);
    assert!(mesh.body_ids.iter().all(|&body| body == 1), "one body");
    let volume: f64 = mesh
        .tetrahedra
        .chunks(4)
        .map(|tet| tet_volume(&mesh, tet).abs())
        .sum();
    // Straight-sided tets inscribe the cylinders: a little under the exact volume.
    assert!(
        (volume - TUBE_VOLUME).abs() < 0.02 * TUBE_VOLUME,
        "volume {volume}, exact {TUBE_VOLUME}"
    );
}

#[test]
fn tetrahedra_keep_netgens_orientation() {
    // The C++ engine hands Netgen's node order through unchanged; the solver
    // reads it as such, so every tet has the same sign of volume.
    let mesh = mesh_step(TUBE, &[17, 105, 140, 170], &options(8.0)).expect("mesh");
    let signs: Vec<bool> = mesh
        .tetrahedra
        .chunks(4)
        .map(|tet| tet_volume(&mesh, tet) > 0.0)
        .collect();
    assert!(
        signs.iter().all(|&sign| sign == signs[0]),
        "mixed orientations"
    );
}

#[test]
fn surface_triangles_carry_occt_face_numbers() {
    // OCCT numbers the faces in another order than the file: face 1
    // is the bottom (#140), 2 the outer cylinder (#17), 3 the inner (#170),
    // 4 the top (#105).
    let mesh = mesh_step(TUBE, &[140, 17, 170, 105], &options(6.0)).expect("mesh");
    assert_eq!(
        mesh.surface_triangles.len(),
        3 * mesh.surface_face_ids.len()
    );
    let mut seen = [false; 4];
    for (triangle, &face) in mesh.surface_triangles.chunks(3).zip(&mesh.surface_face_ids) {
        let [x_coord, y_coord, height] = centroid(&mesh, triangle);
        let radius = x_coord.hypot(y_coord);
        let on = match face {
            1 => height.abs() < 1e-9,
            2 => (radius - 20.0).abs() < 0.6,
            3 => (radius - 14.0).abs() < 0.6,
            4 => (height - 60.0).abs() < 1e-9,
            _ => false,
        };
        assert!(on, "face {face} triangle at r = {radius}, z = {height}");
        seen[usize::try_from(face - 1).expect("face")] = true;
    }
    assert_eq!(seen, [true; 4], "every face meshed");
}

#[test]
fn two_solids_are_refused() {
    let error = mesh_step(TWO_BOXES, &[], &options(10.0)).expect_err("refused");
    assert!(matches!(error, MeshError::NotOneSolid(2)), "{error}");
    assert!(error.to_string().contains("one solid"), "{error}");
}

#[test]
fn a_face_occt_repaired_is_refused() {
    // OCCT rebuilt its face 3 while healing: no STEP face to match.
    let error = mesh_step(TUBE, &[17, 105, 0, 170], &options(10.0)).expect_err("refused");
    assert!(matches!(error, MeshError::FaceWithoutEntity(3)), "{error}");
}

#[test]
fn a_face_table_of_another_part_is_refused() {
    let error = mesh_step(TUBE, &[17, 105, 140], &options(10.0)).expect_err("refused");
    assert!(
        matches!(error, MeshError::FaceCount { occt: 3, netgen: 4 }),
        "{error}"
    );
    let error = mesh_step(TUBE, &[17, 105, 140, 999], &options(10.0)).expect_err("refused");
    assert!(
        matches!(
            error,
            MeshError::FaceNotMatched {
                face: 4,
                entity: 999
            }
        ),
        "{error}"
    );
    let error = mesh_step(TUBE, &[17, 105, 140, 140], &options(10.0)).expect_err("refused");
    assert!(
        matches!(
            error,
            MeshError::FaceNotMatched {
                face: 4,
                entity: 140
            }
        ),
        "{error}"
    );
}

#[test]
fn sizes_that_are_not_positive_are_refused() {
    for (max, min) in [
        (0.0, 0.0),
        (-1.0, 0.0),
        (f64::NAN, 0.0),
        (5.0, 6.0),
        (5.0, -1.0),
    ] {
        let options = MeshOptions {
            max_size: max,
            min_size: min,
            ..options(5.0)
        };
        let error = mesh_step(TUBE, &[17, 105, 140, 170], &options).expect_err("refused");
        assert!(
            matches!(error, MeshError::Options(_)),
            "max {max}, min {min}: {error}"
        );
    }
}
