// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The load of a body's own weight and inertia: over a box its force and
//! moment are the exact integrals of ρ·b and ρ·x × b, on every element kind,
//! and the supports of a hanging bar carry its weight.

#![allow(
    clippy::expect_used,
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    reason = "test fixtures: small structured meshes whose indices fit any integer type, \
              and a fixture that fails to build should abort the test"
)]

#[allow(
    dead_code,
    reason = "only the mesh of the shared box fixture is used here"
)]
mod support;

use kofem_fem::{
    assemble_stiffness, body_load, solve_static, CgSettings, ElementOrder, FemError, Isotropic,
    PreconditionerChoice, RigidAcceleration, StoppingRule, TetMesh,
};
use support::box_mesh;

const SIZE: [f64; 3] = [2.0, 1.0, 1.5];
const DENSITY: f64 = 7.85e-9;
const YOUNG: f64 = 210_000.0;

fn steel() -> Isotropic {
    Isotropic::new(0, YOUNG, 0.0).expect("valid material")
}

fn tets() -> TetMesh {
    box_mesh([2, 1, 3], SIZE, steel()).mesh
}

fn hexes() -> TetMesh {
    let mut vertices = Vec::new();
    for layer in 0..3 {
        for (right, back) in [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)] {
            vertices.extend([
                SIZE[0] * right,
                SIZE[1] * back,
                SIZE[2] * f64::from(layer) / 2.0,
            ]);
        }
    }
    let hexes: Vec<u32> = (0..2_u32)
        .flat_map(|layer| (4 * layer)..(4 * layer + 8))
        .collect();
    TetMesh::with_hexahedra(&vertices, &[], &hexes, &[0, 0], vec![steel()]).expect("valid box")
}

fn quadratic(mesh: TetMesh) -> TetMesh {
    mesh.with_order(ElementOrder::Quadratic)
        .expect("quadratic mesh")
}

/// Gravity in an odd direction and a field that varies over the body, as a
/// turning body's does.
const FIELD: RigidAcceleration = RigidAcceleration {
    at_origin: [1200.0, -300.0, -9810.0],
    gradient: [40.0, -7.0, 3.0, 7.5, 25.0, -11.0, -2.0, 12.0, 65.0],
};

fn cross(arm: [f64; 3], force: [f64; 3]) -> [f64; 3] {
    [
        arm[1] * force[2] - arm[2] * force[1],
        arm[2] * force[0] - arm[0] * force[2],
        arm[0] * force[1] - arm[1] * force[0],
    ]
}

#[test]
fn force_and_moment_are_the_exact_integrals() {
    let volume = SIZE[0] * SIZE[1] * SIZE[2];
    let centre = SIZE.map(|side| side / 2.0);
    // ∫ x_i·x_j dV of a box with a corner at the origin.
    let second = |i: usize, j: usize| {
        volume
            * (centre[i] * centre[j]
                + if i == j {
                    SIZE[i] * SIZE[i] / 12.0
                } else {
                    0.0
                })
    };
    let mut force = [0.0; 3];
    // ∫ x_i·b_j dV
    let mut lever = [[0.0; 3]; 3];
    for axis in 0..3 {
        force[axis] = volume * FIELD.at_origin[axis];
        for from in 0..3 {
            force[axis] += FIELD.gradient[3 * axis + from] * volume * centre[from];
        }
        for (i, row) in lever.iter_mut().enumerate() {
            row[axis] = volume * centre[i] * FIELD.at_origin[axis]
                + (0..3)
                    .map(|from| FIELD.gradient[3 * axis + from] * second(i, from))
                    .sum::<f64>();
        }
    }
    let moment = [
        lever[1][2] - lever[2][1],
        lever[2][0] - lever[0][2],
        lever[0][1] - lever[1][0],
    ];

    for (name, mesh) in [
        ("linear tetrahedra", tets()),
        ("quadratic tetrahedra", quadratic(tets())),
        ("linear hexahedra", hexes()),
        ("quadratic hexahedra", quadratic(hexes())),
    ] {
        let density = vec![DENSITY; mesh.element_count()];
        let forces = body_load(&mesh, &density, &FIELD).expect("valid input");
        let mut total = [0.0; 3];
        let mut turning = [0.0; 3];
        for (point, nodal) in mesh
            .node_coordinates()
            .iter()
            .zip(forces.as_chunks::<3>().0)
        {
            let about = cross(*point, *nodal);
            for axis in 0..3 {
                total[axis] += nodal[axis];
                turning[axis] += about[axis];
            }
        }
        for axis in 0..3 {
            let scale = DENSITY * volume * 9810.0;
            assert!(
                (total[axis] - DENSITY * force[axis]).abs() < 1e-10 * scale,
                "{name}: force {total:?}"
            );
            assert!(
                (turning[axis] - DENSITY * moment[axis]).abs() < 1e-10 * scale,
                "{name}: moment {turning:?}"
            );
        }
    }
}

/// A bar with ν = 0 hung from its top stretches by ρ·g·L²/(2E) at its end.
#[test]
fn a_hanging_bar_stretches_under_its_own_weight() {
    let mesh = quadratic(tets());
    let gravity = RigidAcceleration {
        at_origin: [0.0, 0.0, -9810.0],
        gradient: [0.0; 9],
    };
    let forces =
        body_load(&mesh, &vec![DENSITY; mesh.element_count()], &gravity).expect("valid input");
    let fixed: Vec<u32> = mesh
        .node_coordinates()
        .iter()
        .enumerate()
        .filter(|(_, point)| (point[2] - SIZE[2]).abs() < 1e-12)
        .flat_map(|(node, _)| (0..3).map(move |axis| (3 * node + axis) as u32))
        .collect();
    let stiffness = assemble_stiffness(&mesh);
    let settings = CgSettings {
        relative_tolerance: 1e-12,
        max_iterations: 20_000,
        stopping: StoppingRule::ResidualNorm,
    };
    let solution = solve_static(
        &mesh,
        &stiffness,
        &fixed,
        &vec![0.0; fixed.len()],
        &forces,
        settings,
        PreconditionerChoice::SymmetricGaussSeidel,
    )
    .expect("solves");
    let expected = -DENSITY * 9810.0 * SIZE[2] * SIZE[2] / (2.0 * YOUNG);
    for (node, point) in mesh.node_coordinates().iter().enumerate() {
        if point[2].abs() < 1e-12 {
            let down = solution.displacements[3 * node + 2];
            assert!((down - expected).abs() < 1e-6 * expected.abs(), "{down}");
        }
    }
}

#[test]
fn input_that_does_not_fit_is_refused() {
    let mesh = tets();
    assert!(matches!(
        body_load(&mesh, &[DENSITY], &FIELD),
        Err(FemError::DensityCount { count: 1, .. })
    ));
    let density = vec![DENSITY; mesh.element_count()];
    let mut field = FIELD;
    field.gradient[4] = f64::NAN;
    assert!(matches!(
        body_load(&mesh, &density, &field),
        Err(FemError::NonFinite { .. })
    ));
    let mut unknown = density;
    unknown[2] = f64::INFINITY;
    assert!(matches!(
        body_load(&mesh, &unknown, &FIELD),
        Err(FemError::NonFinite { .. })
    ));
}
