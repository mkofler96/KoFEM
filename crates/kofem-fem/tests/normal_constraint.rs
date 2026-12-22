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
//!
//! A node may follow a node under a constraint itself, round a cycle too,
//! and may carry two constraints with independent normals.

#![allow(
    clippy::expect_used,
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    reason = "test fixtures: small structured meshes whose indices fit any integer type, \
              and a fixture that fails to build should abort the test"
)]

mod stacked;

use kofem_fem::{
    assemble_stiffness, constrained_reduction, mortar_integrals, prepare_constrained_static,
    solve_pcg_with, AmgSettings, CgSettings, Coupling, CouplingKind, FemError, NormalConstraint,
    PreconditionerChoice, StoppingRule,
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
    let (worst, scale) = difference(&through_chain, &direct);
    assert!(
        worst <= 1e-10 * scale,
        "the chain differs by {worst:e} (scale {scale:e})"
    );
}

/// The largest difference between two solutions, and the larger's scale.
fn difference(first: &[f64], second: &[f64]) -> (f64, f64) {
    let scale = second
        .iter()
        .fold(0.0_f64, |most, value| most.max(value.abs()));
    let worst = first
        .iter()
        .zip(second)
        .fold(0.0_f64, |most, (one, other)| most.max((one - other).abs()));
    (worst, scale)
}

#[test]
fn normal_constraints_that_follow_each_other_in_a_cycle_are_solved_together() {
    // A contact node on two surfaces follows the other surface's slave
    // nodes, which follow it back (KOF-591). Nodes A and B along one normal,
    // each following half its own masters, half the other and half the
    // offset: together, yA = ⅔ FA + ⅓ FB + offset and yB = ⅓ FA + ⅔ FB +
    // offset (F the masters' sums), the substituted rows.
    let model = blocks(Shape::Hex, Shape::Tet);
    let plain = rows(&model, OFFSET);
    let [first, second] = [&plain[0], &plain[1]];
    assert_eq!(first.normal, second.normal);
    let scaled = |weights: &[f64], factor: f64| {
        weights
            .iter()
            .map(|weight| factor * weight)
            .collect::<Vec<_>>()
    };
    let mut cycle = plain.clone();
    for (index, other) in [(0, second.node), (1, first.node)] {
        let constraint = &mut cycle[index];
        constraint.weights = scaled(&constraint.weights, 0.5);
        constraint.masters.push(other);
        constraint.weights.push(0.5);
        constraint.offset = 0.5 * OFFSET;
    }
    let mut substituted = plain.clone();
    for (index, own, other) in [(0, first, second), (1, second, first)] {
        let constraint = &mut substituted[index];
        constraint.masters.clone_from(&own.masters);
        constraint.masters.extend(&other.masters);
        constraint.weights = scaled(&own.weights, 2.0 / 3.0);
        constraint.weights.extend(scaled(&other.weights, 1.0 / 3.0));
    }
    let together = solution(&model, &cycle).expect("a cycle of normal constraints solves");
    let direct = solution(&model, &substituted).expect("the substituted rows solve");
    let (worst, scale) = difference(&together, &direct);
    assert!(
        worst <= 1e-10 * scale,
        "the cycle differs by {worst:e} (scale {scale:e})"
    );
}

#[test]
fn normal_constraints_that_hold_one_motion_round_a_cycle_are_refused() {
    // A follows B and B follows A, fully: the two hold one motion and leave
    // the pair's common motion undetermined.
    let model = blocks(Shape::Hex, Shape::Hex);
    let mut constraints = rows(&model, OFFSET);
    let [first, second] = [constraints[0].node, constraints[1].node];
    constraints[0].masters = vec![second];
    constraints[0].weights = vec![1.0];
    constraints[1].masters = vec![first];
    constraints[1].weights = vec![1.0];
    let result = solution(&model, &constraints);
    assert!(
        matches!(&result, Err(FemError::CouplingInput { reason }) if reason.contains("cycle")),
        "got {result:?}"
    );
}

/// The displacement along `normal` (unit) of node `node`, from 6 per node.
fn along(solution: &[f64], node: usize, normal: [f64; 3]) -> f64 {
    (0..3)
        .map(|axis| normal[axis] * solution[6 * node + axis])
        .sum()
}

#[test]
fn a_node_may_follow_two_independent_normals() {
    // A contact node on two surfaces at an edge holds a condition on each
    // (KOF-591). A bottom node of the upper block inside the square follows
    // the lower block along z and, along a normal 45° from it, stays at a
    // fixed displacement: both hold, and it is free along the third
    // direction.
    let model = blocks(Shape::Hex, Shape::Tet);
    let mut constraints = rows(&model, OFFSET);
    let inner = constraints
        .iter()
        .position(|constraint| {
            let [along_x, along_y, _] = model.vertices[constraint.node];
            along_x > 0.1 && along_x < 0.9 && along_y > 0.1 && along_y < 0.9
        })
        .expect("a bottom node of the upper block inside the square");
    let first = constraints[inner].clone();
    let slanted = [
        std::f64::consts::FRAC_1_SQRT_2,
        0.0,
        std::f64::consts::FRAC_1_SQRT_2,
    ];
    let fixed = -3e-4;
    constraints.push(NormalConstraint {
        node: first.node,
        normal: slanted,
        masters: Vec::new(),
        weights: Vec::new(),
        offset: fixed,
    });
    let solved = solution(&model, &constraints).expect("two normals on one node solve");
    let length = first
        .normal
        .iter()
        .map(|value| value * value)
        .sum::<f64>()
        .sqrt();
    let normal = first.normal.map(|component| component / length);
    let followed: f64 = first
        .masters
        .iter()
        .zip(&first.weights)
        .map(|(&master, weight)| weight * along(&solved, master, normal))
        .sum();
    let scale = fixed.abs();
    let own = along(&solved, first.node, normal);
    assert!(
        (own - followed - OFFSET).abs() <= 1e-10 * scale,
        "along the first normal {own:e}, its masters {followed:e} + {OFFSET:e}"
    );
    let slant = along(&solved, first.node, slanted);
    assert!(
        (slant - fixed).abs() <= 1e-10 * scale,
        "along the second normal {slant:e}, held at {fixed:e}"
    );
}

#[test]
fn normal_constraints_along_one_direction_on_one_node_are_refused() {
    let model = blocks(Shape::Hex, Shape::Hex);
    let mut constraints = rows(&model, OFFSET);
    let mut twice = constraints[5].clone();
    twice.normal = twice.normal.map(|component| 2.0 * component);
    constraints.push(twice);
    let result = solution(&model, &constraints);
    assert!(
        matches!(&result, Err(FemError::CouplingInput { reason }) if reason.contains("not independent")),
        "got {result:?}"
    );
}

/// A node tied to one under a normal constraint moves with it in x, y and z,
/// offset included, although that node's unknowns are along its own frame;
/// and a constraint may follow the tied node.
#[test]
fn a_node_tied_to_one_under_a_normal_moves_with_it() {
    let model = blocks(Shape::Hex, Shape::Hex);
    let all = rows(&model, OFFSET);
    let mut held = all[0].clone();
    // Tilted, so that no axis of the frame is a coordinate axis.
    held.normal = [2.0 / 7.0, 3.0 / 7.0, -6.0 / 7.0];
    // The lower block's node at the same place is tied to it.
    let apart = |first: [f64; 3], second: [f64; 3]| -> f64 {
        first
            .iter()
            .zip(second)
            .map(|(one, other)| (one - other).abs())
            .sum()
    };
    let points = model.mesh.node_coordinates();
    let tied = (0..points.len())
        .find(|&node| node != held.node && apart(points[node], points[held.node]) < 1e-12)
        .expect("the blocks share their corners");
    held.masters = vec![all[1].node];
    held.weights = vec![1.0];
    let mut follower = all[2].clone();
    follower.masters = vec![tied];
    follower.weights = vec![1.0];
    let tie = Coupling {
        reference: tied,
        nodes: vec![held.node],
        weights: vec![1.0],
        kind: CouplingKind::Tie { dof_mask: 0b111 },
    };
    let constraints = [held.clone(), follower.clone()];
    let (reduction, _) = constrained_reduction(&model.mesh, &[tie], &constraints, &[], &[])
        .expect("a tie may follow a node under a normal");
    let count = points.len();
    let free: Vec<f64> = (0..3 * count)
        .map(|dof| 1e-3 * (dof as f64).sin())
        .collect();
    let moved = reduction.expand(
        &reduction
            .restrict(&widen(&free))
            .expect("one value per DOF"),
    );

    let close = |first: f64, second: f64| (first - second).abs() < 1e-15;
    for axis in 0..3 {
        assert!(
            close(moved[6 * tied + axis], moved[6 * held.node + axis]),
            "axis {axis}: the tied node moves with its master"
        );
    }
    for constraint in &constraints {
        let normal = constraint.normal;
        let expected: f64 = constraint
            .masters
            .iter()
            .zip(&constraint.weights)
            .map(|(&master, &weight)| weight * along(&moved, master, normal))
            .sum();
        assert!(
            close(
                along(&moved, constraint.node, normal),
                expected + constraint.offset
            ),
            "node {} is {OFFSET} off what it follows",
            constraint.node
        );
    }
    let constrained = [held.node, tied, follower.node];
    assert!(
        (0..3 * count)
            .filter(|dof| !constrained.contains(&(dof / 3)))
            .all(|dof| close(moved[6 * (dof / 3) + dof % 3], free[dof])),
        "every other node keeps its displacement"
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
