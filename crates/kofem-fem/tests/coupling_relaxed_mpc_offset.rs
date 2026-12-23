// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The relaxed shell-to-solid MPC with the shell node off the weighted
//! centroid of its solid patch (KOF-396), as at the seam where a wall's
//! mid-surface meets a solid face: the shell node's equations must
//! reproduce a rigid motion of the patch, measured at the shell node, or the
//! seam carries a moment no load applied.

#![allow(
    clippy::expect_used,
    reason = "a fixture that fails to build should abort the test"
)]

use kofem_fem::{Coupling, CouplingConstraints, CouplingKind, DOFS_PER_NODE};

/// Solid face nodes around a wall's edge, and the shell node on the
/// mid-surface, 2 mm off the face and off the patch's centroid.
const PATCH: [[f64; 3]; 5] = [
    [0.0, 0.0, 0.0],
    [3.0, 0.0, 0.5],
    [-1.0, 0.0, 2.5],
    [2.0, 0.0, -2.0],
    [-2.5, 0.0, -1.0],
];
const SHELL_NODE: [f64; 3] = [0.8, 2.0, 0.3];

fn cross(lhs: [f64; 3], rhs: [f64; 3]) -> [f64; 3] {
    [
        lhs[1] * rhs[2] - lhs[2] * rhs[1],
        lhs[2] * rhs[0] - lhs[0] * rhs[2],
        lhs[0] * rhs[1] - lhs[1] * rhs[0],
    ]
}

/// The patch nodes, then the shell node, and the seam coupling between them.
fn seam(relaxation: f64) -> (Vec<[f64; 3]>, CouplingConstraints, usize) {
    let mut points = PATCH.to_vec();
    points.push(SHELL_NODE);
    let reference = PATCH.len();
    let mut has_rotation = vec![false; points.len()];
    has_rotation[reference] = true;
    let coupling = Coupling {
        reference,
        nodes: (0..PATCH.len()).collect(),
        weights: Vec::new(),
        kind: CouplingKind::RelaxedMpc { relaxation },
    };
    let constraints = CouplingConstraints::build(&points, &[coupling], &has_rotation)
        .expect("the coupling builds");
    (points, constraints, reference)
}

#[test]
fn a_shell_node_off_its_patch_follows_a_rigid_motion_of_the_patch() {
    let (points, constraints, reference) = seam(1.0);
    let translation = [0.3, -1.2, 0.7];
    let rotation = [0.02, -0.05, 0.03];
    // u = U + θ × (x − S): the rigid motion whose value at the shell node S is U.
    let mut values = vec![0.0; DOFS_PER_NODE * points.len()];
    for (node, point) in PATCH.iter().enumerate() {
        let arm = [0, 1, 2].map(|axis| point[axis] - SHELL_NODE[axis]);
        let turn = cross(rotation, arm);
        for axis in 0..3 {
            values[DOFS_PER_NODE * node + axis] = translation[axis] + turn[axis];
        }
    }
    let motion: Vec<f64> = (0..6)
        .map(|component| {
            constraints
                .row(DOFS_PER_NODE * reference + component)
                .expect("the shell node's DOF is dependent")
                .iter()
                .map(|&(dof, coefficient)| coefficient * values[dof])
                .sum()
        })
        .collect();
    for axis in 0..3 {
        assert!(
            (motion[axis] - translation[axis]).abs() < 1e-10,
            "translation {axis}: got {:?}, expected {translation:?}",
            &motion[..3]
        );
        assert!(
            (motion[3 + axis] - rotation[axis]).abs() < 1e-10,
            "rotation {axis}: got {:?}, expected {rotation:?}",
            &motion[3..]
        );
    }
}

#[test]
fn a_force_at_the_shell_node_reaches_the_patch_with_its_lever_arm() {
    // The transpose of the shell node's translation rows spreads a force F
    // at the node to the patch: statically equivalent to F at the node, so
    // no moment about it, whatever the relaxation of the rotation rows.
    for relaxation in [1.0, 0.7] {
        let (_, constraints, reference) = seam(relaxation);
        let force = [120.0, -80.0, -300.0];
        let mut nodal = vec![[0.0; 3]; PATCH.len()];
        for (component, value) in force.iter().enumerate() {
            for &(dof, coefficient) in constraints
                .row(DOFS_PER_NODE * reference + component)
                .expect("the shell node's DOF is dependent")
            {
                nodal[dof / DOFS_PER_NODE][dof % DOFS_PER_NODE] += coefficient * value;
            }
        }
        let mut total = [0.0; 3];
        let mut moment = [0.0; 3];
        for (point, load) in PATCH.iter().zip(&nodal) {
            let arm = [0, 1, 2].map(|axis| point[axis] - SHELL_NODE[axis]);
            let turn = cross(arm, *load);
            for axis in 0..3 {
                total[axis] += load[axis];
                moment[axis] += turn[axis];
            }
        }
        for axis in 0..3 {
            assert!(
                (total[axis] - force[axis]).abs() < 1e-9,
                "ψ = {relaxation}: force {total:?}, expected {force:?}"
            );
            assert!(
                moment[axis].abs() < 1e-9,
                "ψ = {relaxation}: moment about the shell node {moment:?}, expected zero"
            );
        }
    }
}
