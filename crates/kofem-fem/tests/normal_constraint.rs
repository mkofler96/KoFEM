// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Constraint rows with an offset in the coupled solve's reduction: a node's
//! displacement along a normal follows other nodes plus an offset,
//!
//! ```text
//! n · u_node = Σ wₖ n · u_k + offset,
//! ```
//!
//! while it stays free in the tangent plane (Wohlmuth's rotated basis). This
//! is how an active contact node is eliminated.
//!
//! The model is two non-matching blocks, the upper one's bottom nodes
//! following the lower one's top by dual mortar weights, pressed together by
//! a uniform traction on symmetry supports. The exact solution is linear in
//! each block: uniaxial compression, with the upper block shifted down by
//! the offset and the blocks sliding freely against each other as their
//! Poisson expansions differ.

#![allow(
    clippy::expect_used,
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    reason = "test fixtures: small structured meshes whose indices fit any integer type, \
              and a fixture that fails to build should abort the test"
)]

mod stacked;

use kofem_fem::{
    assemble_stiffness, mortar_integrals, prepare_constrained_static, solve_pcg_with, AmgSettings,
    CgSettings, Coupling, CouplingKind, FemError, NormalConstraint, PreconditionerChoice,
    StoppingRule,
};
use stacked::{stacked, Block, Shape, Stacked, POISSON};

const CG: CgSettings = CgSettings {
    relative_tolerance: 1e-12,
    max_iterations: 20_000,
    stopping: StoppingRule::ResidualNorm,
};
const TRACTION: f64 = -50.0;
const OFFSET: f64 = 2e-4;

fn preconditioners() -> [PreconditionerChoice; 2] {
    [
        PreconditionerChoice::SymmetricGaussSeidel,
        PreconditionerChoice::SmoothedAggregation(AmgSettings::default()),
    ]
}

fn blocks(lower: Shape, upper: Shape) -> Stacked {
    stacked(
        Block {
            cells: [2, 2, 2],
            height: 1.0,
            shape: lower,
            young: 70_000.0,
        },
        Block {
            cells: [3, 3, 2],
            height: 0.5,
            shape: upper,
            young: 210_000.0,
        },
        0.0,
    )
}

/// The upper block's bottom nodes follow the lower block's top along their
/// outward normal (−z), `offset` closer.
fn rows(model: &Stacked, offset: f64) -> Vec<NormalConstraint> {
    mortar_integrals(&model.upper_bottom, &model.lower_top, f64::INFINITY)
        .expect("mortar integrals")
        .into_iter()
        .map(|node| NormalConstraint {
            node: node.slave,
            normal: node.normal,
            weights: node
                .coupling
                .iter()
                .map(|value| value / node.diagonal)
                .collect(),
            masters: node.masters,
            offset,
        })
        .collect()
}

/// The exact displacement at `point` of the upper or lower block.
fn exact(model: &Stacked, upper: bool, point: [f64; 3]) -> [f64; 3] {
    let lower_young = model.lower.young;
    let young = if upper {
        model.upper.young
    } else {
        lower_young
    };
    let strain = TRACTION / young;
    let lateral = -POISSON * strain;
    let vertical = if upper {
        TRACTION / lower_young * model.lower_height - OFFSET
            + strain * (point[2] - model.lower_height)
    } else {
        strain * point[2]
    };
    [lateral * point[0], lateral * point[1], vertical]
}

#[test]
fn an_offset_normal_constraint_passes_the_patch_test() {
    for (lower, upper) in [
        (Shape::Hex, Shape::Hex),
        (Shape::Tet, Shape::Hex),
        (Shape::Hex, Shape::Tet),
        (Shape::Tet, Shape::Tet),
    ] {
        let model = blocks(lower, upper);
        let constraints = rows(&model, OFFSET);
        assert_eq!(
            constraints.len(),
            16,
            "every bottom node of the upper block"
        );
        let stiffness = assemble_stiffness(&model.mesh);
        let (dofs, values) = model.symmetry_supports();
        let wide_dofs: Vec<u32> = dofs.iter().map(|&dof| widen_dof(dof)).collect();
        let forces = widen(&model.top_traction(|_, _| TRACTION));
        for preconditioner in preconditioners() {
            let mut prepared = prepare_constrained_static(
                &model.mesh,
                &stiffness,
                &[],
                &constraints,
                &wide_dofs,
                &values,
                &forces,
                preconditioner,
            )
            .expect("prepares");
            let (reduced, _) = solve_pcg_with(
                prepared.prepared.system.as_mut(),
                &prepared.prepared.rhs,
                CG,
            )
            .expect("converges");
            let solution = prepared.reduction.expand(&reduced);
            let scale = (TRACTION / model.lower.young).abs();
            let mut worst: f64 = 0.0;
            for (node, &point) in model.vertices.iter().enumerate() {
                let expected = exact(&model, node >= model.first_upper, point);
                for axis in 0..3 {
                    worst = worst.max((solution[6 * node + axis] - expected[axis]).abs());
                }
            }
            assert!(
                worst < 1e-9 * scale.max(OFFSET),
                "{lower:?} below {upper:?}: worst displacement error {worst:e}"
            );
        }
    }
}

#[test]
fn a_support_across_the_normal_is_refused() {
    let model = blocks(Shape::Hex, Shape::Hex);
    let constraints = rows(&model, OFFSET);
    let stiffness = assemble_stiffness(&model.mesh);
    let node = constraints[0].node;
    // z of a constrained node is its normal direction: a support cannot hold it.
    let result = prepare_constrained_static(
        &model.mesh,
        &stiffness,
        &[],
        &constraints,
        &[widen_dof(3 * node as u32 + 2)],
        &[0.0],
        &vec![0.0; 6 * model.vertices.len()],
        PreconditionerChoice::SymmetricGaussSeidel,
    );
    assert!(
        matches!(result, Err(FemError::ConstraintOnCoupledDof { node: refused, component: 2, .. }) if refused == node),
        "got {:?}",
        result.err()
    );
}

#[test]
fn a_tied_node_cannot_also_follow_a_normal() {
    let model = blocks(Shape::Hex, Shape::Hex);
    let constraints = rows(&model, OFFSET);
    let stiffness = assemble_stiffness(&model.mesh);
    let first = &constraints[0];
    let tie = Coupling {
        reference: first.node,
        nodes: first.masters.clone(),
        weights: first.weights.clone(),
        kind: CouplingKind::Tie { dof_mask: 0b111 },
    };
    let result = prepare_constrained_static(
        &model.mesh,
        &stiffness,
        &[tie],
        &constraints,
        &[],
        &[],
        &vec![0.0; 6 * model.vertices.len()],
        PreconditionerChoice::SymmetricGaussSeidel,
    );
    assert!(
        matches!(result, Err(FemError::CouplingInput { .. })),
        "got {:?}",
        result.err()
    );
}

/// The displacements (6 per node) of `model` under `constraints`, with the
/// patch test's supports and traction.
fn solution(model: &Stacked, constraints: &[NormalConstraint]) -> Result<Vec<f64>, FemError> {
    let stiffness = assemble_stiffness(&model.mesh);
    let (dofs, values) = model.symmetry_supports();
    let wide_dofs: Vec<u32> = dofs.iter().map(|&dof| widen_dof(dof)).collect();
    let forces = widen(&model.top_traction(|_, _| TRACTION));
    let mut prepared = prepare_constrained_static(
        &model.mesh,
        &stiffness,
        &[],
        constraints,
        &wide_dofs,
        &values,
        &forces,
        PreconditionerChoice::SmoothedAggregation(AmgSettings::default()),
    )?;
    let (reduced, _) = solve_pcg_with(
        prepared.prepared.system.as_mut(),
        &prepared.prepared.rhs,
        CG,
    )?;
    Ok(prepared.reduction.expand(&reduced))
}

#[test]
fn a_normal_constraint_may_follow_a_node_under_one() {
    // A second-order contact node follows the corners of its slave edge
    // besides its masters (KOF-505). Node B half follows node A, itself
    // under a constraint with the same normal; that is the same condition
    // as B following half its masters and half of A's, with half of each
    // offset, so both give one solution.
    let model = blocks(Shape::Hex, Shape::Tet);
    let plain = rows(&model, OFFSET);
    let [first, second] = [&plain[0], &plain[1]];
    assert_eq!(first.normal, second.normal);
    let mut chained = plain.clone();
    let mut substituted = plain.clone();
    let halve = |weights: &[f64]| {
        weights
            .iter()
            .map(|weight| 0.5 * weight)
            .collect::<Vec<_>>()
    };
    chained[1].weights = halve(&second.weights);
    chained[1].weights.push(0.5);
    chained[1].masters.push(first.node);
    substituted[1].masters.extend(&first.masters);
    substituted[1].weights = halve(&second.weights);
    substituted[1].weights.extend(halve(&first.weights));
    for constraint in [&mut chained[1], &mut substituted[1]] {
        constraint.offset = 0.5 * second.offset + 0.5 * first.offset;
    }
    // The chain's offset of B is its own half: A's enters through A's row.
    chained[1].offset = 0.5 * second.offset;
    let through_chain = solution(&model, &chained).expect("a chain of normal constraints solves");
    let direct = solution(&model, &substituted).expect("the substituted rows solve");
    let scale = direct
        .iter()
        .fold(0.0_f64, |most, value| most.max(value.abs()));
    let worst = through_chain
        .iter()
        .zip(&direct)
        .fold(0.0_f64, |most, (chain, plain)| {
            most.max((chain - plain).abs())
        });
    assert!(
        worst <= 1e-10 * scale,
        "the chain differs by {worst:e} (scale {scale:e})"
    );
}

#[test]
fn normal_constraints_that_follow_each_other_in_a_cycle_are_refused() {
    let model = blocks(Shape::Hex, Shape::Hex);
    let mut constraints = rows(&model, OFFSET);
    let [first, second] = [constraints[0].node, constraints[1].node];
    constraints[0].masters.push(second);
    constraints[0].weights.push(0.0);
    constraints[1].masters.push(first);
    constraints[1].weights.push(0.0);
    let result = solution(&model, &constraints);
    assert!(
        matches!(&result, Err(FemError::CouplingInput { reason }) if reason.contains("cycle")),
        "got {result:?}"
    );
}

/// Three DOFs per node to six (translations, then three zero rotations).
fn widen(values: &[f64]) -> Vec<f64> {
    values
        .chunks(3)
        .flat_map(|node| [node[0], node[1], node[2], 0.0, 0.0, 0.0])
        .collect()
}

/// A 3-per-node DOF index in the 6-per-node numbering.
fn widen_dof(dof: u32) -> u32 {
    6 * (dof / 3) + dof % 3
}
