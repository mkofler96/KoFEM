// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A further load on a prepared system (KOF-685): its right-hand side is bit
//! for bit the one a set-up of its own makes, so a static solve under several
//! load cases assembles and preconditions once and changes no result. The
//! coupled and tied systems are in `coupling` and `tie`.

#![allow(
    clippy::expect_used,
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    reason = "test fixtures: small structured meshes whose indices fit any integer type, \
              and a fixture that fails to build should abort the test"
)]

mod support;

use kofem_fem::shell::SHELL_NODE_DOFS;
use kofem_fem::{
    assemble_shell_stiffness, assemble_stiffness, prepare_shell_static, prepare_static,
    solve_pcg_with, AmgSettings, CgSettings, FemError, Isotropic, PreconditionerChoice, ShellMesh,
    StoppingRule, TetMesh,
};
use support::box_mesh;

const SETTINGS: CgSettings = CgSettings {
    relative_tolerance: 1e-10,
    max_iterations: 10_000,
    stopping: StoppingRule::ResidualNorm,
};

fn steel() -> Isotropic {
    Isotropic::new(0, 210_000.0, 0.3).expect("valid material")
}

fn bits(values: &[f64]) -> Vec<u64> {
    values.iter().map(|value| value.to_bits()).collect()
}

/// A bar held at x = 0 and drawn out at y = 0 there, loaded at its far end
/// along `component`.
fn bar(component: usize) -> (TetMesh, Vec<u32>, Vec<f64>, Vec<f64>) {
    let built = box_mesh([12, 3, 3], [120.0, 30.0, 30.0], steel());
    let (mut fixed, mut values) = (Vec::new(), Vec::new());
    let mut forces = vec![0.0; 3 * built.vertices.len()];
    for (node, point) in built.vertices.iter().enumerate() {
        if point[0].abs() < 1e-12 {
            for held in 0..3 {
                fixed.push((3 * node + held) as u32);
                values.push(if point[1].abs() < 1e-12 { 0.003 } else { 0.0 });
            }
        } else if (point[0] - built.size[0]).abs() < 1e-12 {
            forces[3 * node + component] = -10.0 - node as f64;
        }
    }
    (built.mesh, fixed, values, forces)
}

#[test]
fn a_further_load_solves_as_if_it_were_alone() {
    let (mesh, fixed, values, first) = bar(2);
    let (.., second) = bar(0);
    let stiffness = assemble_stiffness(&mesh);
    for choice in [
        PreconditionerChoice::SymmetricGaussSeidel,
        PreconditionerChoice::SmoothedAggregation(AmgSettings::default()),
    ] {
        let prepare = |forces: &[f64]| {
            prepare_static(&mesh, stiffness.clone(), &fixed, &values, forces, choice)
                .expect("prepares")
        };
        let mut shared = prepare(&first);
        solve_pcg_with(shared.system.as_mut(), &shared.rhs, SETTINGS).expect("first solve");
        let mut alone = prepare(&second);
        let rhs = shared.further_load(&second, 3).expect("a further load");
        assert_eq!(bits(&rhs), bits(&alone.rhs), "{choice:?}");
        let (together, _) = solve_pcg_with(shared.system.as_mut(), &rhs, SETTINGS).expect("solves");
        let (apart, _) =
            solve_pcg_with(alone.system.as_mut(), &alone.rhs, SETTINGS).expect("solves");
        assert_eq!(bits(&together), bits(&apart), "{choice:?}");
    }
}

/// A strip of facets, and one vertex no facet uses.
fn strip() -> (ShellMesh, Vec<u32>) {
    let mut flat = Vec::new();
    for i in 0..=8 {
        for j in 0..=2 {
            flat.extend([10.0 * f64::from(i), 10.0 * f64::from(j), 0.0]);
        }
    }
    flat.extend([0.0, 0.0, 50.0]);
    let id = |i: u32, j: u32| 3 * i + j;
    let mut triangles = Vec::new();
    for i in 0..8 {
        for j in 0..2 {
            triangles.extend([id(i, j), id(i + 1, j), id(i + 1, j + 1)]);
            triangles.extend([id(i, j), id(i + 1, j + 1), id(i, j + 1)]);
        }
    }
    let count = triangles.len() / 3;
    let mesh = ShellMesh::new(
        &flat,
        &triangles,
        &vec![1.0; count],
        &vec![0; count],
        vec![steel()],
    )
    .expect("valid mesh");
    let clamped = (0..3 * SHELL_NODE_DOFS as u32).collect();
    (mesh, clamped)
}

#[test]
fn a_further_load_on_a_shell_has_the_right_hand_side_of_its_own_set_up() {
    let (mesh, fixed) = strip();
    let values: Vec<f64> = (0..fixed.len())
        .map(|dof| 1e-3 * (dof % 4) as f64)
        .collect();
    let load = |component: usize| {
        let mut forces = vec![0.0; SHELL_NODE_DOFS * mesh.vertex_count()];
        forces[SHELL_NODE_DOFS * 25 + component] = 3.0;
        // On a held DOF: the support takes it.
        forces[component] = 7.0;
        forces
    };
    let prepare = |forces: &[f64]| {
        prepare_shell_static(
            &mesh,
            assemble_shell_stiffness(&mesh),
            &fixed,
            &values,
            forces,
        )
        .expect("prepares")
        .prepared
    };
    let rhs = prepare(&load(2))
        .further_load(&load(4), SHELL_NODE_DOFS)
        .expect("a further load");
    assert_eq!(bits(&rhs), bits(&prepare(&load(4)).rhs));
}

#[test]
fn a_further_load_the_system_cannot_take_is_refused() {
    let (mesh, fixed) = strip();
    let forces = vec![0.0; SHELL_NODE_DOFS * mesh.vertex_count()];
    let prepared = prepare_shell_static(
        &mesh,
        assemble_shell_stiffness(&mesh),
        &fixed,
        &vec![0.0; fixed.len()],
        &forces,
    )
    .expect("prepares")
    .prepared;
    let further = |forces: &[f64]| prepared.further_load(forces, SHELL_NODE_DOFS);

    assert!(matches!(
        further(&forces[1..]),
        Err(FemError::ForceLength { .. })
    ));
    let mut infinite = forces.clone();
    infinite[100] = f64::INFINITY;
    assert!(matches!(
        further(&infinite),
        Err(FemError::NonFinite { .. })
    ));
    let unused = mesh.vertex_count() - 1;
    let mut lost = forces;
    lost[SHELL_NODE_DOFS * unused + 1] = 5.0;
    assert!(matches!(
        further(&lost),
        Err(FemError::LoadOnUnusedVertex { vertex }) if vertex == unused
    ));
}
