// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Frictionless dual mortar contact, small sliding, solved with the
//! primal–dual active set inside the Newton driver.
//!
//! * Patch test: two blocks with non-matching meshes pressed together by a
//!   uniform traction transmit it as a uniform contact pressure, exactly.
//! * Gap closing: with an initial gap g, no contact force until the imposed
//!   displacement closes g; then the force of the two blocks in series.
//! * Sign conditions: where a load pulls part of the interface apart, it
//!   opens; at convergence the pressure is ≥ 0 on every closed node and the
//!   gap ≥ 0 everywhere.
//! * Hertz: a cylinder on a flat block matches the analytic peak pressure
//!   and contact width.
//! * A missing or degenerate contact surface is refused by name.
//! * Bodies that overlap outside the picked surfaces are held there too: the
//!   contact grows over the faces where they meet.
//! * A body that only the contact holds, across an initial gap and free to
//!   slide along the contact, is pressed on all the same; a load the
//!   contact cannot take is refused with the motion nothing holds.
//! * A node the other surface covers in part reports its force over its
//!   whole area (KOF-664).

#![allow(
    clippy::expect_used,
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    reason = "test fixtures: small structured meshes whose indices fit any integer type, \
              and a fixture that fails to build should abort the test"
)]

mod stacked;

use kofem_fem::contact::{
    ContactCg, ContactInterface, ContactPair, ContactState, Sliding, UnheldMotion,
};
use kofem_fem::nonlinear::{LinearElastic, NewtonRun, NewtonSettings, NewtonStatus};
use kofem_fem::{
    assemble_stiffness, mortar_weights, AmgSettings, BoundaryFaces, CgSettings, ElementOrder,
    FemError, Isotropic, MortarFace, PreconditionerChoice, StoppingRule, SurfaceLoadKind, TetMesh,
    VertexTies,
};
use stacked::{stacked, symmetry_supports, tower, traction_on, Block, Shape, Stacked, POISSON};

const CG: CgSettings = CgSettings {
    relative_tolerance: 1e-12,
    max_iterations: 20_000,
    stopping: StoppingRule::ResidualNorm,
};
const TRACTION: f64 = -50.0;

fn preconditioners() -> [PreconditionerChoice; 2] {
    [
        PreconditionerChoice::SymmetricGaussSeidel,
        PreconditionerChoice::SmoothedAggregation(AmgSettings::default()),
    ]
}

fn settings(increments: u32) -> NewtonSettings {
    NewtonSettings {
        increments,
        max_iterations: 30,
        tolerance: 1e-9,
    }
}

/// What a contact solve ended with.
struct Outcome {
    displacements: Vec<f64>,
    state: ContactState,
    /// Newton (= active-set) iterations per increment.
    iterations: Vec<usize>,
}

/// The upper block's bottom (slave) against the lower block's top (master).
fn interface(model: &Stacked) -> ContactInterface {
    ContactInterface::new(
        &model.mesh,
        &[ContactPair {
            slave: model.upper_bottom.clone(),
            master: model.lower_top.clone(),
        }],
    )
    .expect("a valid contact interface")
}

#[allow(
    clippy::too_many_arguments,
    reason = "a load case's parts, as the Newton driver takes them"
)]
fn solve(
    mesh: &TetMesh,
    interface: ContactInterface,
    fixed_dofs: &[u32],
    fixed_values: &[f64],
    forces: &[f64],
    increments: u32,
    preconditioner: PreconditionerChoice,
) -> Outcome {
    try_solve(
        mesh,
        interface,
        fixed_dofs,
        fixed_values,
        forces,
        increments,
        preconditioner,
    )
    .expect("converges")
}

/// [`solve`], returning the error a solve that does not converge ends in.
#[allow(
    clippy::too_many_arguments,
    reason = "a load case's parts, as the Newton driver takes them"
)]
fn try_solve(
    mesh: &TetMesh,
    interface: ContactInterface,
    fixed_dofs: &[u32],
    fixed_values: &[f64],
    forces: &[f64],
    increments: u32,
    preconditioner: PreconditionerChoice,
) -> Result<Outcome, FemError> {
    try_solve_sliding(
        mesh,
        interface,
        fixed_dofs,
        fixed_values,
        forces,
        (increments, preconditioner),
        Sliding::Small,
    )
}

/// [`try_solve`] with `sliding`.
fn try_solve_sliding(
    mesh: &TetMesh,
    interface: ContactInterface,
    fixed_dofs: &[u32],
    fixed_values: &[f64],
    forces: &[f64],
    (increments, preconditioner): (u32, PreconditionerChoice),
    sliding: Sliding,
) -> Result<Outcome, FemError> {
    let stiffness = assemble_stiffness(mesh);
    let contacts = interface.pair_count();
    let solver = ContactCg::new(mesh, interface, None, CG, preconditioner)
        .with_sliding(&vec![sliding; contacts])
        .expect("a sliding per contact");
    let mut run = NewtonRun::start(
        LinearElastic::new(stiffness),
        solver,
        mesh,
        fixed_dofs,
        fixed_values,
        forces,
        settings(increments),
    )
    .expect("starts");
    while run.advance(usize::MAX)? != NewtonStatus::Converged {}
    let state = run.solver().state().expect("settled");
    let solution = run.into_solution().expect("finished");
    Ok(Outcome {
        displacements: solution.displacements,
        state,
        iterations: solution
            .increments
            .iter()
            .map(|increment| increment.iterations)
            .collect(),
    })
}

fn pressed(lower: Shape, upper: Shape) -> Stacked {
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

#[test]
fn contact_patch_test_transmits_a_uniform_pressure_exactly() {
    patch_test(Sliding::Small);
}

/// The blocks spread sideways by different amounts, so under finite sliding
/// the rim of the upper block's bottom is paired with only part of the lower
/// block's top; the dual basis built over the covered part still transmits
/// the uniform pressure exactly.
#[test]
fn contact_patch_test_under_finite_sliding_transmits_a_uniform_pressure_exactly() {
    patch_test(Sliding::Finite);
}

fn patch_test(sliding: Sliding) {
    for (lower, upper) in [
        (Shape::Hex, Shape::Hex),
        (Shape::Tet, Shape::Hex),
        (Shape::Hex, Shape::Tet),
        (Shape::Tet, Shape::Tet),
    ] {
        let model = pressed(lower, upper);
        let (dofs, values) = model.symmetry_supports();
        let forces = model.top_traction(|_, _| TRACTION);
        for preconditioner in preconditioners() {
            let outcome = try_solve_sliding(
                &model.mesh,
                interface(&model),
                &dofs,
                &values,
                &forces,
                (1, preconditioner),
                sliding,
            )
            .expect("converges");
            let state = &outcome.state;
            assert_eq!(
                state.nodes.len(),
                16,
                "every bottom node of the upper block"
            );
            let worst = state
                .pressure
                .iter()
                .map(|pressure| (pressure - (-TRACTION)).abs())
                .fold(0.0, f64::max);
            assert!(
                state.closed.iter().all(|&closed| closed),
                "{lower:?} below {upper:?}: every node closed"
            );
            assert!(
                worst <= 1e-8 * TRACTION.abs(),
                "{lower:?} below {upper:?}: pressure error {worst:e} (pressures {:?})",
                state.pressure
            );
            println!(
                "patch {lower:?} below {upper:?} {preconditioner:?} {sliding:?}: max |p − σ|/σ = \
                 {:.2e}, active-set iterations {:?}",
                worst / TRACTION.abs(),
                outcome.iterations
            );
        }
    }
}

const GAP: f64 = 1e-3;

/// The upper block's top pushed down by `push`; returns the total contact
/// force and how many nodes closed.
fn gap_case(push: f64, increments: u32) -> (f64, usize, Stacked, Outcome) {
    let model = stacked(
        Block {
            cells: [2, 2, 2],
            height: 1.0,
            shape: Shape::Hex,
            young: 70_000.0,
        },
        Block {
            cells: [3, 3, 2],
            height: 0.5,
            shape: Shape::Tet,
            young: 210_000.0,
        },
        GAP,
    );
    let (mut dofs, mut values) = model.symmetry_supports();
    let top = model.lower_height + GAP + model.upper.height;
    for (node, point) in model.vertices.iter().enumerate() {
        if (point[2] - top).abs() < 1e-12 {
            dofs.push(3 * node as u32 + 2);
            values.push(-push);
        }
    }
    let forces = vec![0.0; 3 * model.vertices.len()];
    let outcome = solve(
        &model.mesh,
        interface(&model),
        &dofs,
        &values,
        &forces,
        increments,
        PreconditionerChoice::SmoothedAggregation(AmgSettings::default()),
    );
    let closed = outcome
        .state
        .closed
        .iter()
        .filter(|&&closed| closed)
        .count();
    (outcome.state.force(), closed, model, outcome)
}

#[test]
fn an_initial_gap_carries_no_force_until_it_closes() {
    // Uniaxial stress in both blocks in series: F = (push − g) / Σ H/E over
    // the unit area.
    let compliance = |model: &Stacked| {
        model.lower.height / model.lower.young + model.upper.height / model.upper.young
    };
    for push in [0.5 * GAP, 0.9 * GAP, 1.5 * GAP, 3.0 * GAP] {
        let (force, closed, model, outcome) = gap_case(push, 1);
        let compliance = compliance(&model);
        if push < GAP {
            assert_eq!(closed, 0, "push {push:e}: the gap is still open");
            assert_eq!(force, 0.0, "push {push:e}: no contact force");
            let lower_moved = (0..model.first_upper)
                .map(|node| outcome.displacements[3 * node + 2].abs())
                .fold(0.0, f64::max);
            assert_eq!(
                lower_moved, 0.0,
                "push {push:e}: the lower block is unloaded"
            );
        } else {
            let expected = (push - GAP) / compliance;
            assert_eq!(closed, 16, "push {push:e}: the whole interface closes");
            assert!(
                (force - expected).abs() <= 1e-8 * expected,
                "push {push:e}: force {force}, expected {expected}"
            );
        }
        println!(
            "gap {GAP:e}, push {push:e}: contact force {force:.6e}, closed nodes {closed}, \
             active-set iterations {:?}",
            outcome.iterations
        );
    }
    // Through load increments: closed half-way, then pressed.
    let (force, _, model, outcome) = gap_case(3.0 * GAP, 4);
    let expected = 2.0 * GAP / compliance(&model);
    assert!(
        (force - expected).abs() <= 1e-8 * expected,
        "in 4 increments: force {force}, expected {expected}"
    );
    println!(
        "push 3g in 4 increments: contact force {force:.6e} (expected {expected:.6e}), \
         active-set iterations per increment {:?}",
        outcome.iterations
    );
}

#[test]
fn a_pulled_edge_opens_and_the_sign_conditions_hold() {
    // Pushed at x = 0, pulled at x = 1, compressive overall: the contact
    // opens towards x = 1.
    let model = stacked(
        Block {
            cells: [6, 6, 3],
            height: 1.0,
            shape: Shape::Hex,
            young: 70_000.0,
        },
        Block {
            cells: [7, 7, 3],
            height: 0.5,
            shape: Shape::Tet,
            young: 210_000.0,
        },
        0.0,
    );
    let (dofs, values) = model.symmetry_supports();
    let forces = model.top_traction(|along_x, _| -50.0 * (1.5 - 2.0 * along_x));
    let outcome = solve(
        &model.mesh,
        interface(&model),
        &dofs,
        &values,
        &forces,
        1,
        PreconditionerChoice::SmoothedAggregation(AmgSettings::default()),
    );
    let state = &outcome.state;
    let closed = state.closed.iter().filter(|&&closed| closed).count();
    assert!(
        closed > 0 && closed < state.nodes.len(),
        "part of the interface opens: {closed} of {} closed",
        state.nodes.len()
    );
    let scale = state.pressure.iter().copied().fold(0.0, f64::max);
    let gap_scale = outcome
        .displacements
        .iter()
        .map(|value| value.abs())
        .fold(0.0, f64::max);
    let mut worst_pressure: f64 = 0.0;
    let mut worst_gap: f64 = 0.0;
    for (index, &closed) in state.closed.iter().enumerate() {
        if closed {
            worst_pressure = worst_pressure.min(state.pressure[index]);
            assert!(
                state.gap[index].abs() <= 1e-9 * gap_scale,
                "closed node {} has gap {}",
                state.nodes[index],
                state.gap[index]
            );
        } else {
            assert_eq!(state.pressure[index], 0.0);
        }
        worst_gap = worst_gap.min(state.gap[index]);
    }
    assert!(
        worst_pressure >= -1e-9 * scale,
        "pressure {worst_pressure:e} on a closed node"
    );
    assert!(
        worst_gap >= -1e-9 * gap_scale,
        "gap {worst_gap:e} somewhere"
    );
    // Equilibrium: the contact force carries the whole load.
    let load: f64 = forces.iter().sum();
    assert!(
        (state.force() + load).abs() <= 1e-8 * load.abs(),
        "contact force {} for a load of {load}",
        state.force()
    );
    println!(
        "lift-off: {closed} of {} nodes closed, min pressure {worst_pressure:.2e} (max {scale:.3e}), \
         min gap {worst_gap:.2e}, active-set iterations {:?}",
        state.nodes.len(),
        outcome.iterations
    );
}

/// A sliding setting per picked contact (KOF-613): another count is
/// refused, and so is a setting for general contact in a solve without it.
#[test]
fn sliding_settings_that_name_no_contact_are_refused() {
    let model = pressed(Shape::Hex, Shape::Hex);
    let solver = || {
        ContactCg::new(
            &model.mesh,
            interface(&model),
            None,
            CG,
            preconditioners()[0],
        )
    };
    for count in [0, 2] {
        let result = solver().with_sliding(&vec![Sliding::Finite; count]);
        assert!(
            matches!(result, Err(FemError::Contact { .. })),
            "{count} settings for one contact are refused"
        );
    }
    assert!(solver().with_sliding(&[Sliding::Finite]).is_ok());
    assert!(
        matches!(
            solver().with_found_sliding(Sliding::Finite),
            Err(FemError::Contact { .. })
        ),
        "a setting for general contact needs general contact"
    );
}

#[test]
fn surfaces_that_do_not_face_each_other_are_refused() {
    let model = pressed(Shape::Hex, Shape::Hex);
    // The upper block's top faces the same way as the lower block's top.
    let result = ContactInterface::new(
        &model.mesh,
        &[ContactPair {
            slave: model.upper_top.clone(),
            master: model.lower_top.clone(),
        }],
    );
    assert!(
        matches!(&result, Err(FemError::ContactPair { pairs, added, .. }) if pairs == &[0] && added == &[false]),
        "got {:?}",
        result.err()
    );
    let empty = ContactInterface::new(
        &model.mesh,
        &[ContactPair {
            slave: Vec::new(),
            master: model.lower_top.clone(),
        }],
    );
    assert!(
        matches!(&empty, Err(FemError::ContactPair { pairs, .. }) if pairs == &[0]),
        "got {:?}",
        empty.err()
    );
}

#[test]
fn a_degenerate_contact_face_is_refused() {
    let model = pressed(Shape::Hex, Shape::Hex);
    let mut slave: Vec<MortarFace> = model.upper_bottom.clone();
    let point = slave[0].points[0];
    slave[0].points = vec![point; 4];
    let result = ContactInterface::new(
        &model.mesh,
        &[ContactPair {
            slave,
            master: model.lower_top.clone(),
        }],
    );
    assert!(result.is_err(), "a zero-area face is refused");
}

/// A stacked model at element order 2: its quadratic mesh, the facing
/// surfaces as second-order faces (6-node triangles, 9-node
/// quadrilaterals), symmetry supports on every node and the consistent
/// nodal forces of a uniform traction along z on the upper block's top.
struct Quadratic {
    mesh: TetMesh,
    upper_bottom: Vec<MortarFace>,
    lower_top: Vec<MortarFace>,
    dofs: Vec<u32>,
    values: Vec<f64>,
}

fn quadratic(model: &Stacked) -> Quadratic {
    let mesh = model
        .mesh
        .clone()
        .with_order(ElementOrder::Quadratic)
        .expect("fits");
    let boundary = BoundaryFaces::new(&mesh);
    let on = |height: f64, upper: bool| {
        let vertices = &model.vertices;
        let first_upper = model.first_upper;
        move |vertex: u32| {
            let index = vertex as usize;
            (vertices[index][2] - height).abs() < 1e-12 && (index >= first_upper) == upper
        }
    };
    let base = model.vertices[model.first_upper][2];
    let (dofs, values) = symmetry_supports(mesh.node_coordinates());
    Quadratic {
        upper_bottom: boundary.mortar_faces(&mesh, on(base, true)),
        lower_top: boundary.mortar_faces(&mesh, on(model.lower_height, false)),
        mesh,
        dofs,
        values,
    }
}

impl Quadratic {
    fn interface(&self) -> ContactInterface {
        ContactInterface::new(
            &self.mesh,
            &[ContactPair {
                slave: self.upper_bottom.clone(),
                master: self.lower_top.clone(),
            }],
        )
        .expect("a valid contact interface")
    }

    /// The consistent nodal forces of a uniform traction `traction` along z
    /// on the plane z = `height` of `model`'s upper block.
    fn traction(&self, model: &Stacked, height: f64, traction: f64) -> Vec<f64> {
        let boundary = BoundaryFaces::new(&self.mesh);
        let top = boundary.mortar_faces(&self.mesh, |vertex| {
            let index = vertex as usize;
            index >= model.first_upper && (model.vertices[index][2] - height).abs() < 1e-12
        });
        let corners = |face: &MortarFace| -> Vec<u32> {
            face.nodes.iter().map(|&node| node as u32).collect()
        };
        let triangles: Vec<[u32; 3]> = top
            .iter()
            .filter(|face| face.nodes.len() == 3)
            .map(|face| corners(face).try_into().expect("three corners"))
            .collect();
        let quads: Vec<[u32; 4]> = top
            .iter()
            .filter(|face| face.nodes.len() == 4)
            .map(|face| corners(face).try_into().expect("four corners"))
            .collect();
        let mut forces = vec![0.0; self.mesh.dof_count()];
        boundary
            .apply(
                &self.mesh,
                0,
                &triangles,
                &quads,
                SurfaceLoadKind::Traction([0.0, 0.0, traction]),
                &mut forces,
            )
            .expect("a load on the top");
        forces
    }
}

#[test]
fn contact_patch_test_on_second_order_elements_transmits_a_uniform_pressure() {
    for (lower, upper) in [
        (Shape::Tet, Shape::Tet),
        (Shape::Hex, Shape::Tet),
        (Shape::Tet, Shape::Hex),
        (Shape::Hex, Shape::Hex),
    ] {
        let model = pressed(lower, upper);
        let order2 = quadratic(&model);
        let top = model.lower_height + model.upper.height;
        let forces = order2.traction(&model, top, TRACTION);
        for preconditioner in preconditioners() {
            let outcome = solve(
                &order2.mesh,
                order2.interface(),
                &order2.dofs,
                &order2.values,
                &forces,
                1,
                preconditioner,
            );
            let state = &outcome.state;
            // A 3 × 3 grid of quadratic faces has 7 × 7 nodes.
            assert_eq!(
                state.nodes.len(),
                49,
                "every bottom node of the upper block"
            );
            assert!(
                state.closed.iter().all(|&closed| closed),
                "{lower:?} below {upper:?}: every node closed"
            );
            assert!(
                state.area.iter().all(|&area| area > 0.0),
                "{lower:?} below {upper:?}: a positive area at every node"
            );
            let worst = state
                .pressure
                .iter()
                .map(|pressure| (pressure - (-TRACTION)).abs())
                .fold(0.0, f64::max);
            assert!(
                worst <= 1e-8 * TRACTION.abs(),
                "{lower:?} below {upper:?}: pressure error {worst:e} (pressures {:?})",
                state.pressure
            );
            assert!(
                (state.force() + TRACTION).abs() <= 1e-9 * TRACTION.abs(),
                "{lower:?} below {upper:?}: contact force {} on the unit square",
                state.force()
            );
            println!(
                "order-2 patch {lower:?} below {upper:?} {preconditioner:?}: max |p − σ|/σ = \
                 {:.2e}, active-set iterations {:?}",
                worst / TRACTION.abs(),
                outcome.iterations
            );
        }
    }
}

#[test]
fn a_contact_from_picked_vertices_solves_on_second_order_elements() {
    // The app's path: the two sides as picked vertices; the solve finds the
    // second-order faces, the bodies and the slave side on its own.
    let model = pressed(Shape::Hex, Shape::Tet);
    let order2 = quadratic(&model);
    let on_interface = |upper: bool| -> Vec<u32> {
        model
            .vertices
            .iter()
            .enumerate()
            .filter(|&(node, point)| {
                (point[2] - model.lower_height).abs() < 1e-12
                    && (node >= model.first_upper) == upper
            })
            .map(|(node, _)| node as u32)
            .collect()
    };
    let solver = ContactCg::from_picked_surfaces(
        &order2.mesh,
        &[(on_interface(false), on_interface(true))],
        None,
        CG,
        PreconditionerChoice::SmoothedAggregation(AmgSettings::default()),
    )
    .expect("the picked surfaces make a contact");
    let top = model.lower_height + model.upper.height;
    let forces = order2.traction(&model, top, TRACTION);
    let mut run = NewtonRun::start(
        LinearElastic::new(assemble_stiffness(&order2.mesh)),
        solver,
        &order2.mesh,
        &order2.dofs,
        &order2.values,
        &forces,
        settings(1),
    )
    .expect("starts");
    while run.advance(usize::MAX).expect("converges") != NewtonStatus::Converged {}
    let state = run.solver().state().expect("settled");
    assert_eq!(
        state.nodes.len(),
        49,
        "every bottom node of the upper block"
    );
    let worst = state
        .pressure
        .iter()
        .map(|pressure| (pressure + TRACTION).abs())
        .fold(0.0, f64::max);
    assert!(worst <= 1e-8 * TRACTION.abs(), "pressure error {worst:e}");
}

#[test]
fn an_initial_gap_on_second_order_elements_carries_no_force_until_it_closes() {
    let model = stacked(
        Block {
            cells: [2, 2, 2],
            height: 1.0,
            shape: Shape::Hex,
            young: 70_000.0,
        },
        Block {
            cells: [3, 3, 2],
            height: 0.5,
            shape: Shape::Tet,
            young: 210_000.0,
        },
        GAP,
    );
    let order2 = quadratic(&model);
    let compliance =
        model.lower.height / model.lower.young + model.upper.height / model.upper.young;
    let top = model.lower_height + GAP + model.upper.height;
    for push in [0.5 * GAP, 3.0 * GAP] {
        let (mut dofs, mut values) = (order2.dofs.clone(), order2.values.clone());
        for (node, point) in order2.mesh.node_coordinates().iter().enumerate() {
            if (point[2] - top).abs() < 1e-12 {
                dofs.push(3 * node as u32 + 2);
                values.push(-push);
            }
        }
        let outcome = solve(
            &order2.mesh,
            order2.interface(),
            &dofs,
            &values,
            &vec![0.0; order2.mesh.dof_count()],
            1,
            PreconditionerChoice::SmoothedAggregation(AmgSettings::default()),
        );
        let force = outcome.state.force();
        let expected = (push - GAP).max(0.0) / compliance;
        assert!(
            (force - expected).abs() <= 1e-8 * expected.max(1.0),
            "push {push:e}: force {force}, expected {expected}"
        );
        println!("order 2, gap {GAP:e}, push {push:e}: contact force {force:.6e} (expected {expected:.6e})");
    }
}

#[test]
fn a_face_in_two_contacts_is_refused() {
    // Its area would count twice. Which side is the slave depends on the
    // supports, so the solve refuses it when it starts.
    let model = pressed(Shape::Hex, Shape::Hex);
    let pair = ContactPair {
        slave: model.upper_bottom.clone(),
        master: model.lower_top.clone(),
    };
    let interface =
        ContactInterface::new(&model.mesh, &[pair.clone(), pair]).expect("a valid interface");
    let (dofs, values) = model.symmetry_supports();
    let result = NewtonRun::start(
        LinearElastic::new(assemble_stiffness(&model.mesh)),
        ContactCg::new(
            &model.mesh,
            interface,
            None,
            CG,
            PreconditionerChoice::SymmetricGaussSeidel,
        ),
        &model.mesh,
        &dofs,
        &values,
        &model.top_traction(|_, _| TRACTION),
        settings(1),
    );
    // The pairs come as data, for the app to name them as the user does.
    let Err(FemError::ContactPair {
        pairs,
        added,
        reason,
    }) = result
    else {
        panic!("expected a refusal, got {:?}", result.err());
    };
    assert_eq!((pairs, added), (vec![0, 1], vec![false, false]));
    assert!(reason.contains("two contacts"), "{reason}");
}

/// The upper block finer than the lower one, both with a grid line at
/// x = 0.5, and the faces of each facing surface on either side of it.
struct Split {
    model: Stacked,
    upper_left: Vec<MortarFace>,
    upper_right: Vec<MortarFace>,
    lower_left: Vec<MortarFace>,
    lower_right: Vec<MortarFace>,
}

fn split() -> Split {
    split_over(Shape::Hex)
}

/// [`split`] over a lower block of `lower` elements.
fn split_over(lower: Shape) -> Split {
    let model = stacked(
        Block {
            cells: [2, 2, 2],
            height: 1.0,
            shape: lower,
            young: 70_000.0,
        },
        Block {
            cells: [4, 4, 2],
            height: 0.5,
            shape: Shape::Tet,
            young: 210_000.0,
        },
        0.0,
    );
    let halves = |faces: &[MortarFace]| -> (Vec<MortarFace>, Vec<MortarFace>) {
        faces.iter().cloned().partition(|face| {
            face.points.iter().map(|point| point[0]).sum::<f64>() / (face.points.len() as f64) < 0.5
        })
    };
    let (upper_left, upper_right) = halves(&model.upper_bottom);
    let (lower_left, lower_right) = halves(&model.lower_top);
    Split {
        model,
        upper_left,
        upper_right,
        lower_left,
        lower_right,
    }
}

fn solve_pairs(model: &Stacked, pairs: &[ContactPair]) -> Outcome {
    let (dofs, values) = model.symmetry_supports();
    solve(
        &model.mesh,
        ContactInterface::new(&model.mesh, pairs).expect("a valid interface"),
        &dofs,
        &values,
        &model.top_traction(|_, _| TRACTION),
        1,
        PreconditionerChoice::SmoothedAggregation(AmgSettings::default()),
    )
}

/// One surface picked as two contacts, split along a grid line: the nodes
/// on the line take both contacts' shares as one condition, so the two
/// contacts pass the patch test as one would.
#[test]
fn two_contacts_over_one_surface_split_in_two_act_as_one() {
    let split = split();
    let outcome = solve_pairs(
        &split.model,
        &[
            ContactPair {
                slave: split.upper_left.clone(),
                master: split.lower_left.clone(),
            },
            ContactPair {
                slave: split.upper_right.clone(),
                master: split.lower_right.clone(),
            },
        ],
    );
    let state = &outcome.state;
    assert_eq!(
        state.nodes.len(),
        25,
        "every bottom node of the upper block, once"
    );
    assert!(
        state.shared.is_empty(),
        "no condition dropped: {:?}",
        state.shared
    );
    assert!(
        state.closed.iter().all(|&closed| closed),
        "every node closed"
    );
    let worst = state
        .pressure
        .iter()
        .map(|pressure| (pressure - (-TRACTION)).abs())
        .fold(0.0, f64::max);
    assert!(
        worst <= 1e-8 * TRACTION.abs(),
        "pressure error {worst:e} (pressures {:?})",
        state.pressure
    );
}

/// Two contacts whose slave sides cross at a shared grid line: each node on
/// the line is a slave of one contact and a master of the other. It keeps
/// one role, and the interface still carries the whole load.
#[test]
fn crossed_contacts_at_a_shared_edge_carry_the_load() {
    let split = split();
    let outcome = solve_pairs(
        &split.model,
        &[
            ContactPair {
                slave: split.upper_left.clone(),
                master: split.lower_left.clone(),
            },
            ContactPair {
                slave: split.lower_right.clone(),
                master: split.upper_right.clone(),
            },
        ],
    );
    let state = &outcome.state;
    assert!(!state.shared.is_empty(), "the line's nodes are shared");
    for &node in &state.shared {
        assert!(
            (split.model.vertices[node][0] - 0.5).abs() < 1e-12,
            "node {node} at {:?} off the shared line",
            split.model.vertices[node]
        );
    }
    assert!(
        (state.force() + TRACTION).abs() <= 1e-8 * TRACTION.abs(),
        "contact force {} carries the load",
        state.force()
    );
    let pressure_tolerance = 1e-9 * TRACTION.abs();
    for (pressure, gap) in state.pressure.iter().zip(&state.gap) {
        assert!(*pressure >= -pressure_tolerance, "pressure {pressure:e}");
        assert!(*gap >= -1e-9, "gap {gap:e}");
    }
    println!(
        "crossed contacts: {} shared node(s), pressures {:.4}..{:.4}",
        state.shared.len(),
        state.pressure.iter().copied().fold(f64::INFINITY, f64::min),
        state.pressure.iter().copied().fold(0.0, f64::max)
    );
}

/// Each condition's normal is its own node's outward normal: across crossed
/// contacts, the upper block's slave nodes are pushed up along their
/// downward normals and the lower block's down along their upward ones, so
/// the forces −pⱼ Dⱼⱼ nⱼ on the upper block's nodes, less those on the lower
/// block's, are the load the interface carries.
#[test]
fn crossed_contacts_give_each_condition_its_own_nodes_normal() {
    let split = split();
    let outcome = solve_pairs(
        &split.model,
        &[
            ContactPair {
                slave: split.upper_left.clone(),
                master: split.lower_left.clone(),
            },
            ContactPair {
                slave: split.lower_right.clone(),
                master: split.upper_right.clone(),
            },
        ],
    );
    let state = &outcome.state;
    let mut on_upper = [0.0; 3];
    for (index, (&node, normal)) in state.nodes.iter().zip(&state.normal).enumerate() {
        let upper = node >= split.model.first_upper;
        let outward = if upper { -1.0 } else { 1.0 };
        assert_eq!(*normal, [0.0, 0.0, outward], "node {node}");
        let sign = if upper { -1.0 } else { 1.0 };
        for axis in 0..3 {
            on_upper[axis] += sign * state.pressure[index] * state.area[index] * normal[axis];
        }
    }
    assert!(
        on_upper[0].abs() + on_upper[1].abs() <= 1e-12
            && (on_upper[2] + TRACTION).abs() <= 1e-8 * TRACTION.abs(),
        "force on the upper block {on_upper:?} against the load {}",
        -TRACTION
    );
}

/// The force each pair carries, Σ pⱼ Dⱼⱼ over the nodes whose condition it
/// holds.
fn force_by_pair(state: &ContactState, pairs: usize) -> Vec<f64> {
    let mut forces = vec![0.0; pairs];
    for (index, &pair) in state.pairs.iter().enumerate() {
        forces[pair] += state.pressure[index] * state.area[index];
    }
    forces
}

/// Where two crossed contacts share a line (KOF-592), each node's condition
/// belongs to one contact: the line's nodes to the contact they stay slave
/// nodes of, every other node to the contact whose slave side it is on. Each
/// node is counted once, so the contacts' forces add up to the total.
#[test]
fn crossed_contacts_name_the_contact_of_each_node() {
    let split = split();
    let outcome = solve_pairs(
        &split.model,
        &[
            ContactPair {
                slave: split.upper_left.clone(),
                master: split.lower_left.clone(),
            },
            ContactPair {
                slave: split.lower_right.clone(),
                master: split.upper_right.clone(),
            },
        ],
    );
    let state = &outcome.state;
    assert_eq!(state.pairs.len(), state.nodes.len(), "one pair per node");
    let on =
        |faces: &[MortarFace], node: usize| faces.iter().any(|face| face.nodes.contains(&node));
    for (&node, &pair) in state.nodes.iter().zip(&state.pairs) {
        let expected = [&split.upper_left, &split.lower_right]
            .iter()
            .position(|side| on(side, node));
        assert_eq!(
            Some(pair),
            expected,
            "node {node} at {:?}",
            split.model.vertices[node]
        );
    }
    let forces = force_by_pair(state, 2);
    assert!(
        (forces.iter().sum::<f64>() - state.force()).abs() <= 1e-12 * state.force().abs(),
        "pair forces {forces:?} add up to the total {}",
        state.force()
    );
    assert!(
        forces.iter().all(|&force| force > 0.0),
        "both contacts carry load: {forces:?}"
    );
}

/// One surface picked as two contacts: a node on the line between them takes
/// both shares as one condition, which belongs to the contact of the larger
/// share. Every node is named once, so the forces add up to the total.
#[test]
fn a_merged_node_belongs_to_one_contact() {
    let split = split();
    let outcome = solve_pairs(
        &split.model,
        &[
            ContactPair {
                slave: split.upper_left.clone(),
                master: split.lower_left.clone(),
            },
            ContactPair {
                slave: split.upper_right.clone(),
                master: split.lower_right.clone(),
            },
        ],
    );
    let state = &outcome.state;
    assert_eq!(state.pairs.len(), state.nodes.len(), "one pair per node");
    let on =
        |faces: &[MortarFace], node: usize| faces.iter().any(|face| face.nodes.contains(&node));
    for (&node, &pair) in state.nodes.iter().zip(&state.pairs) {
        let sides = [&split.upper_left, &split.upper_right];
        assert!(
            on(sides[pair], node),
            "node {node} at {:?} named for pair {pair}, whose slave side it is not on",
            split.model.vertices[node]
        );
    }
    let forces = force_by_pair(state, 2);
    assert!(
        (forces.iter().sum::<f64>() + TRACTION).abs() <= 1e-8 * TRACTION.abs(),
        "pair forces {forces:?} add up to the load"
    );
}

/// Three contacts over one surface meeting at its centre node, with one,
/// one and two of the four faces around it: the node's merged condition
/// belongs to the contact of the largest single share, the third, not to the
/// first whose share was summed with the second's.
#[test]
fn a_node_three_contacts_share_belongs_to_the_largest_single_share() {
    let split = split();
    let model = &split.model;
    // The quadrant of a face's centroid about (0.5, 0.5): the first two
    // contacts take one quadrant each, the third the other two.
    let group = |face: &MortarFace| -> usize {
        let count = face.points.len() as f64;
        let mean = |axis: usize| face.points.iter().map(|point| point[axis]).sum::<f64>() / count;
        match (mean(0) < 0.5, mean(1) < 0.5) {
            (true, true) => 0,
            (false, true) => 1,
            _ => 2,
        }
    };
    let of = |faces: &[MortarFace], index: usize| -> Vec<MortarFace> {
        faces
            .iter()
            .filter(|face| group(face) == index)
            .cloned()
            .collect()
    };
    let pairs: Vec<ContactPair> = (0..3)
        .map(|index| ContactPair {
            slave: of(&model.upper_bottom, index),
            master: of(&model.lower_top, index),
        })
        .collect();
    let outcome = solve_pairs(model, &pairs);
    let state = &outcome.state;
    let centre = state
        .nodes
        .iter()
        .position(|&node| {
            let [along_x, along_y, _] = model.vertices[node];
            (along_x - 0.5).abs() < 1e-12 && (along_y - 0.5).abs() < 1e-12
        })
        .expect("the centre node is a slave node");
    assert_eq!(state.pairs[centre], 2, "the centre node's contact");
    let forces = force_by_pair(state, 3);
    assert!(
        (forces.iter().sum::<f64>() + TRACTION).abs() <= 1e-8 * TRACTION.abs(),
        "pair forces {forces:?} add up to the load"
    );
}

/// Grid lines over [0, `extent`]: uniform steps of `fine` up to `uniform`,
/// then each step `growth` times the last.
fn graded(fine: f64, uniform: f64, extent: f64, growth: f64) -> Vec<f64> {
    let mut lines = vec![0.0];
    let mut step = fine;
    while lines.last().copied().unwrap_or(0.0) < extent - 1e-12 {
        let last = lines.last().copied().unwrap_or(0.0);
        if last >= uniform - 1e-12 {
            step *= growth;
        }
        let next = last + step;
        // Absorb a sliver at the end into the last step.
        lines.push(if next > extent - 0.5 * step {
            extent
        } else {
            next
        });
    }
    lines
}

/// Grid lines over [−`extent`, `extent`], symmetric about 0.
fn symmetric(fine: f64, uniform: f64, extent: f64, growth: f64) -> Vec<f64> {
    let half = graded(fine, uniform, extent, growth);
    let mut lines: Vec<f64> = half.iter().rev().map(|value| -value).collect();
    lines.extend(half.iter().skip(1));
    lines
}

/// A plane-strain cylinder of radius `RADIUS` on a flat block, both of
/// width 2·`EXTENT` and height `EXTENT`, one hexahedron layer of
/// `THICKNESS`. The cylinder is its Hertz profile, y = x² / 2R, on top of
/// the block's surface y = 0.
struct Hertz {
    mesh: TetMesh,
    vertices: Vec<[f64; 3]>,
    /// The block's top (slave) and the cylinder's bottom (master).
    flat: Vec<MortarFace>,
    curved: Vec<MortarFace>,
    /// The element size of the flat surface under the contact.
    flat_step: f64,
    first_upper: usize,
}

const RADIUS: f64 = 50.0;
const EXTENT: f64 = 15.0;
const THICKNESS: f64 = 0.1;
const YOUNG: f64 = 1_000.0;

fn hertz() -> Hertz {
    let flat_step = 1.0 / 16.0;
    let mut vertices: Vec<[f64; 3]> = Vec::new();
    let mut hexes: Vec<u32> = Vec::new();
    let mut flat = Vec::new();
    let mut curved = Vec::new();
    let mut first_upper = 0;
    for upper in [false, true] {
        let first = vertices.len();
        if upper {
            first_upper = first;
        }
        let step = if upper { 1.0 / 12.0 } else { flat_step };
        let xs = symmetric(step, 2.0, EXTENT, 1.2);
        let depths = graded(step, step, EXTENT, 1.2);
        let surface = |along: f64| {
            if upper {
                along * along / (2.0 * RADIUS)
            } else {
                0.0
            }
        };
        let (nx, ny) = (xs.len(), depths.len());
        let index = |i: usize, j: usize, k: usize| (first + i + nx * (j + ny * k)) as u32;
        for k in 0..2 {
            for &depth in &depths {
                for &along in &xs {
                    let height = if upper {
                        let base = surface(along);
                        base + (EXTENT - base) * depth / EXTENT
                    } else {
                        -depth
                    };
                    vertices.push([along, height, THICKNESS * f64::from(k)]);
                }
            }
        }
        for j in 0..ny - 1 {
            for i in 0..nx - 1 {
                // Corners wound so the first face points along −z, as CHEXA.
                let (near, far) = if upper { (j, j + 1) } else { (j + 1, j) };
                let corners = [
                    index(i, near, 0),
                    index(i + 1, near, 0),
                    index(i + 1, far, 0),
                    index(i, far, 0),
                    index(i, near, 1),
                    index(i + 1, near, 1),
                    index(i + 1, far, 1),
                    index(i, far, 1),
                ];
                hexes.extend(corners);
                if j == 0 {
                    let face = [
                        index(i, 0, 0),
                        index(i + 1, 0, 0),
                        index(i + 1, 0, 1),
                        index(i, 0, 1),
                    ];
                    let points: Vec<[f64; 3]> =
                        face.iter().map(|&id| vertices[id as usize]).collect();
                    let mut centroid = [0.0; 3];
                    for &corner in &corners {
                        for axis in 0..3 {
                            centroid[axis] += vertices[corner as usize][axis] / 8.0;
                        }
                    }
                    let mortar = MortarFace {
                        nodes: face.iter().map(|&id| id as usize).collect(),
                        points,
                        element_centroid: centroid,
                        second_order: Vec::new(),
                        second_order_points: Vec::new(),
                    };
                    if upper {
                        curved.push(mortar);
                    } else {
                        flat.push(mortar);
                    }
                }
            }
        }
    }
    let flat_points: Vec<f64> = vertices.iter().flatten().copied().collect();
    let mesh = TetMesh::with_hexahedra(
        &flat_points,
        &[],
        &hexes,
        &vec![0; hexes.len() / 8],
        vec![Isotropic::new(0, YOUNG, POISSON).expect("valid material")],
    )
    .expect("valid hexahedra");
    Hertz {
        mesh,
        vertices,
        flat,
        curved,
        flat_step,
        first_upper,
    }
}

#[test]
fn hertz_line_contact_matches_the_analytic_pressure_and_width() {
    let model = hertz();
    let push = 0.07;
    let mut dofs = Vec::new();
    let mut values = Vec::new();
    for (node, point) in model.vertices.iter().enumerate() {
        let dof = 3 * node as u32;
        // Plane strain; symmetry about x = 0; the block's base held; the
        // cylinder's top pushed down.
        dofs.push(dof + 2);
        values.push(0.0);
        if point[0] == 0.0 {
            dofs.push(dof);
            values.push(0.0);
        }
        if point[1] == -EXTENT {
            dofs.push(dof + 1);
            values.push(0.0);
        } else if node >= model.first_upper && point[1] == EXTENT {
            dofs.push(dof + 1);
            values.push(-push);
        }
    }
    let interface = ContactInterface::new(
        &model.mesh,
        &[ContactPair {
            slave: model.flat.clone(),
            master: model.curved.clone(),
        }],
    )
    .expect("a valid contact interface");
    let outcome = solve(
        &model.mesh,
        interface,
        &dofs,
        &values,
        &vec![0.0; 3 * model.vertices.len()],
        1,
        PreconditionerChoice::SmoothedAggregation(AmgSettings::default()),
    );
    let state = &outcome.state;
    // Plane strain, both bodies alike: 1/E* = 2(1 − ν²)/E.
    let modulus = YOUNG / (2.0 * (1.0 - POISSON * POISSON));
    let load = state.force() / THICKNESS;
    let half_width = (4.0 * load * RADIUS / (std::f64::consts::PI * modulus)).sqrt();
    let peak = 2.0 * load / (std::f64::consts::PI * half_width);
    let x_of = |index: usize| model.vertices[state.nodes[index]][0];
    let numeric_peak = state.pressure.iter().copied().fold(0.0, f64::max);
    let last_closed = (0..state.nodes.len())
        .filter(|&index| state.closed[index])
        .map(|index| x_of(index).abs())
        .fold(0.0, f64::max);
    let first_open = (0..state.nodes.len())
        .filter(|&index| !state.closed[index])
        .map(|index| x_of(index).abs())
        .fold(f64::INFINITY, f64::min);
    println!(
        "Hertz: load {load:.4} per length; peak pressure {numeric_peak:.4} vs analytic {peak:.4} \
         ({:+.2} %); contact half-width between {last_closed:.4} and {first_open:.4} vs \
         analytic {half_width:.4}; element size {:.4}; active-set iterations {:?}",
        100.0 * (numeric_peak / peak - 1.0),
        model.flat_step,
        outcome.iterations
    );
    // The half-width lies between the last closed and the first open node,
    // each a node spacing of the flat surface: within one element of it.
    assert!(
        last_closed <= half_width + model.flat_step && first_open >= half_width - model.flat_step,
        "contact half-width: closed to {last_closed}, open from {first_open}, analytic \
         {half_width}"
    );
    assert!(
        first_open - last_closed <= model.flat_step + 1e-9,
        "the contact edge is one element wide"
    );
    // The peak pressure within 3 %: the blocks are 15 half-widths across, not
    // half-spaces, and the pressure is resolved by 16 elements per half-width.
    assert!(
        (numeric_peak / peak - 1.0).abs() < 0.03,
        "peak pressure {numeric_peak} vs analytic {peak}"
    );
    // Sign conditions hold here too.
    for (index, &closed) in state.closed.iter().enumerate() {
        if closed {
            assert!(state.pressure[index] >= -1e-9 * numeric_peak);
        }
        assert!(state.gap[index] >= -1e-9 * push);
    }
}

#[test]
fn a_pair_from_picked_vertices_finds_the_faces_and_makes_the_finer_side_the_slave() {
    let model = pressed(Shape::Hex, Shape::Tet);
    let on_interface = |upper: bool| -> Vec<u32> {
        model
            .vertices
            .iter()
            .enumerate()
            .filter(|&(node, point)| {
                (point[2] - model.lower_height).abs() < 1e-12
                    && (node >= model.first_upper) == upper
            })
            .map(|(node, _)| node as u32)
            .collect()
    };
    // Picked lower side first: the upper side (3×3 cells, split in tets) is
    // finer, so it becomes the slave whichever order the sides come in.
    let boundary = BoundaryFaces::new(&model.mesh);
    for (first, second) in [(false, true), (true, false)] {
        let pair = ContactPair::between(
            &model.mesh,
            &boundary,
            &on_interface(first),
            &on_interface(second),
        )
        .expect("both sides name boundary faces");
        assert_eq!(pair.slave.len(), 18, "the upper block's 18 triangles");
        assert_eq!(pair.master.len(), 4, "the lower block's 4 quadrilaterals");
        assert!(pair
            .slave
            .iter()
            .all(|face| face.nodes.iter().all(|&node| node >= model.first_upper)));
    }
    let interior: Vec<u32> = vec![0, 1];
    assert!(matches!(
        ContactPair::between(&model.mesh, &boundary, &interior, &on_interface(true)),
        Err(FemError::Contact { .. })
    ));
}

/// Three blocks: the bottom two meshed apart and joined by a dual mortar tie,
/// the top one pressed on the middle one through contact. A uniform traction
/// crosses both interfaces exactly. The tied blocks share a material: a tie
/// bonds them, so different Poisson expansions would shear the joint; the
/// contact lets the top block expand on its own.
#[test]
fn contact_and_a_tie_in_one_model_pass_the_patch_test() {
    let block = |cells, shape, young| Block {
        cells,
        height: 0.5,
        shape,
        young,
    };
    let model = tower(&[
        (block([2, 2, 1], Shape::Hex, 70_000.0), 0.0),
        (block([3, 3, 1], Shape::Tet, 70_000.0), 0.0),
        (block([4, 4, 2], Shape::Hex, 210_000.0), 0.0),
    ]);
    let rows = mortar_weights(&model.faces(1, 0.5), &model.faces(0, 0.5), f64::INFINITY)
        .expect("tie weights");
    let mut offsets = vec![0u32];
    let mut masters = Vec::new();
    let mut weights = Vec::new();
    for row in &rows {
        masters.extend(row.masters.iter().map(|&master| master as u32));
        weights.extend_from_slice(&row.weights);
        offsets.push(masters.len() as u32);
    }
    let slaves: Vec<u32> = rows.iter().map(|row| row.slave as u32).collect();
    let ties = VertexTies::new(model.vertices.len(), &slaves, &offsets, &masters, &weights)
        .expect("valid ties");
    let interface = ContactInterface::new(
        &model.mesh,
        &[ContactPair {
            slave: model.faces(2, 1.0),
            master: model.faces(1, 1.0),
        }],
    )
    .expect("a valid contact interface");
    let (dofs, values) = symmetry_supports(&model.vertices);
    let forces = traction_on(&model.faces(2, 1.5), model.vertices.len(), |_, _| TRACTION);
    let stiffness = assemble_stiffness(&model.mesh);
    let solver = ContactCg::new(
        &model.mesh,
        interface,
        Some(ties),
        CG,
        PreconditionerChoice::SmoothedAggregation(AmgSettings::default()),
    );
    let mut run = NewtonRun::start(
        LinearElastic::new(stiffness),
        solver,
        &model.mesh,
        &dofs,
        &values,
        &forces,
        settings(1),
    )
    .expect("starts");
    while run.advance(usize::MAX).expect("converges") != NewtonStatus::Converged {}
    let state = run.solver().state().expect("settled");
    let solution = run.into_solution().expect("finished");
    assert_eq!(
        state.ties.tied_nodes, 16,
        "the middle block's bottom is tied"
    );
    assert!(state.closed.iter().all(|&closed| closed));
    let worst = state
        .pressure
        .iter()
        .map(|pressure| (pressure + TRACTION).abs())
        .fold(0.0, f64::max);
    assert!(worst <= 1e-8 * TRACTION.abs(), "pressure error {worst:e}");
    // Uniaxial compression in each block: z-displacement linear in z with
    // the block's own strain, continuous across the tie and the contact.
    let youngs = [70_000.0, 70_000.0, 210_000.0];
    let mut worst_displacement: f64 = 0.0;
    for (block, young) in youngs.iter().enumerate() {
        let below: f64 = youngs[..block]
            .iter()
            .map(|young| TRACTION / young * 0.5)
            .sum();
        for node in model.block_vertices(block) {
            let height = model.vertices[node][2] - model.bases[block];
            let expected = below + TRACTION / young * height;
            worst_displacement =
                worst_displacement.max((solution.displacements[3 * node + 2] - expected).abs());
        }
    }
    assert!(
        worst_displacement < 1e-9 * (TRACTION / 70_000.0).abs(),
        "worst z-displacement error {worst_displacement:e}"
    );
    println!(
        "tie + contact: max |p − σ|/σ = {:.2e}, worst z-displacement error {worst_displacement:.2e}",
        worst / TRACTION.abs()
    );
}

/// Surfaces that overlap at the start, with no load: the closed nodes' gap
/// equations still have to be solved, pushing the upper block out of the
/// lower one, before the run may converge.
#[test]
fn an_initial_overlap_is_pushed_apart_before_convergence() {
    let overlap = 1e-3;
    let model = stacked(
        Block {
            cells: [2, 2, 2],
            height: 1.0,
            shape: Shape::Hex,
            young: 70_000.0,
        },
        Block {
            cells: [3, 3, 2],
            height: 0.5,
            shape: Shape::Hex,
            young: 210_000.0,
        },
        -overlap,
    );
    let (dofs, values) = model.symmetry_supports();
    let outcome = solve(
        &model.mesh,
        interface(&model),
        &dofs,
        &values,
        &vec![0.0; 3 * model.vertices.len()],
        1,
        PreconditionerChoice::SymmetricGaussSeidel,
    );
    // Pushed apart without load, the surfaces just touch: zero gap and zero
    // pressure, which a node satisfies closed or open.
    let state = &outcome.state;
    let pressure_scale = model.upper.young * overlap / model.upper.height;
    for pressure in &state.pressure {
        assert!(
            pressure.abs() < 1e-9 * pressure_scale,
            "pressure {pressure:e} without load"
        );
    }
    for gap in &state.gap {
        assert!(
            gap.abs() < 1e-9 * overlap,
            "gap {gap:e} left open or overlapping"
        );
    }
    for node in model.first_upper..model.vertices.len() {
        let lift = outcome.displacements[3 * node + 2];
        assert!(
            (lift - overlap).abs() < 1e-9 * overlap,
            "upper block lifted by {lift:e}"
        );
    }
    assert!(outcome.iterations[0] >= 1, "the gap equations were solved");
}

/// The finer surface on a body its supports hold: it cannot follow the other
/// surface, so the other surface takes the contact condition, and the pushed
/// block stops on the held one instead of passing through it.
#[test]
fn a_held_finer_surface_makes_the_other_side_the_slave() {
    let push = 1e-3;
    let model = stacked(
        Block {
            cells: [4, 4, 2],
            height: 1.0,
            shape: Shape::Hex,
            young: 70_000.0,
        },
        Block {
            cells: [2, 2, 2],
            height: 0.5,
            shape: Shape::Hex,
            young: 210_000.0,
        },
        0.0,
    );
    let mut dofs = Vec::new();
    let mut values = Vec::new();
    let top = model.lower_height + model.upper.height;
    for (node, point) in model.vertices.iter().enumerate() {
        let dof = 3 * node as u32;
        if node < model.first_upper {
            dofs.extend([dof, dof + 1, dof + 2]);
            values.extend([0.0; 3]);
            continue;
        }
        if point[0] == 0.0 {
            dofs.push(dof);
            values.push(0.0);
        }
        if point[1] == 0.0 {
            dofs.push(dof + 1);
            values.push(0.0);
        }
        if (point[2] - top).abs() < 1e-12 {
            dofs.push(dof + 2);
            values.push(-push);
        }
    }
    let boundary = BoundaryFaces::new(&model.mesh);
    let side = |upper: bool| -> Vec<u32> {
        model
            .vertices
            .iter()
            .enumerate()
            .filter(|&(node, point)| {
                (point[2] - model.lower_height).abs() < 1e-12
                    && (node >= model.first_upper) == upper
            })
            .map(|(node, _)| node as u32)
            .collect()
    };
    let pair = ContactPair::between(&model.mesh, &boundary, &side(false), &side(true))
        .expect("both sides name faces");
    let interface = ContactInterface::new(&model.mesh, &[pair]).expect("a valid interface");
    let outcome = solve(
        &model.mesh,
        interface,
        &dofs,
        &values,
        &vec![0.0; 3 * model.vertices.len()],
        1,
        PreconditionerChoice::SymmetricGaussSeidel,
    );
    let state = &outcome.state;
    assert!(
        state.held.is_empty(),
        "no slave node is held: {:?}",
        state.held
    );
    assert!(
        state.nodes.iter().all(|&node| node >= model.first_upper),
        "the upper (free) surface is the slave"
    );
    // The upper block is squeezed between its pushed top and the held block.
    let expected = model.upper.young * push / model.upper.height;
    assert!(
        (state.force() - expected).abs() <= 1e-8 * expected,
        "force {}, expected {expected}",
        state.force()
    );
}

/// The upper block resting `GAP` above the lower one with no support of its
/// own: only the contact can hold it, and only along z. The lower block is
/// held by symmetry supports.
fn resting(lower: Shape, upper: Shape) -> (Stacked, Vec<u32>, Vec<f64>) {
    resting_at(lower, upper, GAP)
}

/// [`resting`], `gap` above the lower block.
fn resting_at(lower: Shape, upper: Shape, gap: f64) -> (Stacked, Vec<u32>, Vec<f64>) {
    let model = stacked(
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
        gap,
    );
    let (dofs, values) = symmetry_supports(&model.vertices[..model.first_upper]);
    (model, dofs, values)
}

/// The upper block's top loaded by a uniform traction per area, `lateral`
/// along x and `vertical` along z.
fn top_load(model: &Stacked, lateral: f64, vertical: f64) -> Vec<f64> {
    let mut forces = model.top_traction(|_, _| vertical);
    let along_x = model.top_traction(|_, _| lateral);
    for node in 0..model.vertices.len() {
        forces[3 * node] = along_x[3 * node + 2];
    }
    forces
}

#[test]
fn a_body_only_the_contact_holds_is_pressed_on_across_a_gap() {
    pressed_across_a_gap(Sliding::Small);
}

/// Under finite sliding the pairing follows the blocks as they move, and the
/// block still does not drift: the contact pushes along the undeformed
/// normals, so it pushes the block no way it can slide. The pressure stays
/// uniform, as in the patch test.
#[test]
fn under_finite_sliding_a_body_only_the_contact_holds_is_pressed_on_without_drifting() {
    pressed_across_a_gap(Sliding::Finite);
}

fn pressed_across_a_gap(sliding: Sliding) {
    for (lower, upper) in [(Shape::Hex, Shape::Tet), (Shape::Tet, Shape::Hex)] {
        let (model, dofs, values) = resting(lower, upper);
        let forces = top_load(&model, 0.0, TRACTION);
        for preconditioner in preconditioners() {
            let outcome = try_solve_sliding(
                &model.mesh,
                interface(&model),
                &dofs,
                &values,
                &forces,
                (1, preconditioner),
                sliding,
            )
            .expect("converges");
            let state = &outcome.state;
            assert!(
                state.closed.iter().all(|&closed| closed),
                "{lower:?} below {upper:?}: every node closed"
            );
            let worst = state
                .pressure
                .iter()
                .map(|pressure| (pressure - (-TRACTION)).abs())
                .fold(0.0, f64::max);
            assert!(
                worst <= 1e-8 * TRACTION.abs(),
                "{lower:?} below {upper:?} {preconditioner:?}: pressure error {worst:e}"
            );
            assert!(
                (state.force() + TRACTION).abs() <= 1e-8 * TRACTION.abs(),
                "{lower:?} below {upper:?}: contact force {} carries the load",
                state.force()
            );
            // Free to slide, the block does not drift: it moves no further
            // than its own lateral expansion.
            let slide = (model.first_upper..model.vertices.len())
                .flat_map(|node| [0, 1].map(|axis| outcome.displacements[3 * node + axis]))
                .map(f64::abs)
                .fold(0.0, f64::max);
            let expansion = POISSON * TRACTION.abs() / model.upper.young;
            assert!(
                slide <= expansion,
                "{lower:?} below {upper:?}: slid {slide:e}, expansion {expansion:e}"
            );
            println!(
                "resting {lower:?} below {upper:?} {preconditioner:?} {sliding:?}: max |p − σ|/σ \
                 = {:.2e}, active-set iterations {:?}",
                worst / TRACTION.abs(),
                outcome.iterations
            );
        }
    }
}

/// The error a load on the resting block ends in (tractions as for
/// [`top_load`]), and the upper block's first vertex.
fn unheld(lateral: f64, vertical: f64) -> (FemError, usize) {
    unheld_at(GAP, lateral, vertical)
}

/// [`unheld`], the block `gap` above the lower one.
fn unheld_at(gap: f64, lateral: f64, vertical: f64) -> (FemError, usize) {
    unheld_sliding(gap, (lateral, vertical), Sliding::Small)
}

/// [`unheld_at`] with `sliding`.
fn unheld_sliding(
    gap: f64,
    (lateral, vertical): (f64, f64),
    sliding: Sliding,
) -> (FemError, usize) {
    let (model, dofs, values) = resting_at(Shape::Hex, Shape::Tet, gap);
    let forces = top_load(&model, lateral, vertical);
    let error = try_solve_sliding(
        &model.mesh,
        interface(&model),
        &dofs,
        &values,
        &forces,
        (
            1,
            PreconditionerChoice::SmoothedAggregation(AmgSettings::default()),
        ),
        sliding,
    )
    .err()
    .expect("the load on the resting block is refused");
    (error, model.first_upper)
}

/// Finite sliding refuses the same load the same way: what holds the block is
/// still its contact's normals, the undeformed ones.
#[test]
fn under_finite_sliding_a_load_along_the_contact_that_nothing_holds_is_refused() {
    let (error, first_upper) = unheld_sliding(GAP, (1.0, TRACTION), Sliding::Finite);
    assert!(
        matches!(
            error,
            FemError::ContactUnheld {
                node,
                motion: UnheldMotion::Along([1.0, 0.0, 0.0]),
            } if node >= first_upper
        ),
        "refused along x at a node of the upper block, got {error:?}"
    );
}

#[test]
fn a_load_along_the_contact_that_nothing_holds_is_refused() {
    let (error, first_upper) = unheld(1.0, TRACTION);
    assert!(
        matches!(
            error,
            FemError::ContactUnheld {
                node,
                motion: UnheldMotion::Along([1.0, 0.0, 0.0]),
            } if node >= first_upper
        ),
        "refused along x at a node of the upper block, got {error:?}"
    );
}

/// The motion names a line, the way the rigid-body check reports one: a
/// load the negative way along x is the same motion along x.
#[test]
fn a_load_the_negative_way_is_refused_along_the_same_line() {
    let (error, _) = unheld(-1.0, TRACTION);
    assert!(
        matches!(
            error,
            FemError::ContactUnheld {
                motion: UnheldMotion::Along([1.0, 0.0, 0.0]),
                ..
            }
        ),
        "refused along x, got {error:?}"
    );
}

/// A load across the contact at an angle: what the contact holds (the
/// normal, and turning about the in-plane axes) is no part of the motion, so
/// it lies in the contact plane along the load.
#[test]
fn a_slanted_load_along_the_contact_is_refused_along_its_own_direction() {
    let (model, dofs, values) = resting_at(Shape::Hex, Shape::Tet, GAP);
    let mut forces = top_load(&model, 0.6, TRACTION);
    let along_y = model.top_traction(|_, _| 0.8);
    for node in 0..model.vertices.len() {
        forces[3 * node + 1] = along_y[3 * node + 2];
    }
    let error = try_solve(
        &model.mesh,
        interface(&model),
        &dofs,
        &values,
        &forces,
        1,
        PreconditionerChoice::SmoothedAggregation(AmgSettings::default()),
    )
    .err()
    .expect("the slanted load is refused");
    let FemError::ContactUnheld {
        motion: UnheldMotion::Along(direction),
        ..
    } = error
    else {
        panic!("refused as a motion along a direction, got {error:?}");
    };
    assert_eq!(direction[2], 0.0, "in the contact plane, got {direction:?}");
    assert!(
        (direction[0] - 0.6).abs() <= 1e-6 && (direction[1] - 0.8).abs() <= 1e-6,
        "along the load (0.6, 0.8, 0), got {direction:?}"
    );
}

#[test]
fn a_body_pulled_off_the_contact_is_refused() {
    let (error, _) = unheld(0.0, -TRACTION);
    assert!(
        matches!(
            error,
            FemError::ContactUnheld {
                motion: UnheldMotion::Along([0.0, 0.0, 1.0]),
                ..
            }
        ),
        "refused along z, got {error:?}"
    );
}

/// Surfaces that touch at the start leave the first active set as it is:
/// the springs must still be checked on a balanced correction, not on the
/// undisplaced start where they carry nothing.
#[test]
fn a_load_along_the_contact_is_refused_where_the_surfaces_already_touch() {
    let cube = |height| Block {
        cells: [1, 1, 1],
        height,
        shape: Shape::Hex,
        young: 70_000.0,
    };
    let model = stacked(cube(1.0), cube(0.5), 0.0);
    let (dofs, values) = symmetry_supports(&model.vertices[..model.first_upper]);
    let error = try_solve(
        &model.mesh,
        interface(&model),
        &dofs,
        &values,
        &top_load(&model, 1.0, TRACTION),
        1,
        PreconditionerChoice::SymmetricGaussSeidel,
    )
    .err()
    .expect("the load along the contact is refused");
    assert!(
        matches!(
            error,
            FemError::ContactUnheld {
                motion: UnheldMotion::Along([1.0, 0.0, 0.0]),
                ..
            }
        ),
        "refused along x, got {error:?}"
    );
}

/// A load far below what the springs resist in closing the gap: the contact
/// holds the block, so the springs' share of the gap closing is no verdict.
#[test]
fn a_light_load_across_a_gap_is_held_by_the_contact() {
    let light = -1e-3;
    let (model, dofs, values) = resting(Shape::Hex, Shape::Tet);
    let outcome = solve(
        &model.mesh,
        interface(&model),
        &dofs,
        &values,
        &top_load(&model, 0.0, light),
        1,
        PreconditionerChoice::SmoothedAggregation(AmgSettings::default()),
    );
    let state = &outcome.state;
    assert!(
        state.closed.iter().all(|&closed| closed),
        "every node closed"
    );
    assert!(
        (state.force() + light).abs() <= 1e-8 * light.abs(),
        "contact force {} carries the load",
        state.force()
    );
}

/// The force the contact puts on each node (KOF-627) is what balances the
/// solution: K·u − f less it vanishes on every free DOF, it pushes the two
/// blocks equally and oppositely, and on the block only the contact holds
/// it carries the whole load. The support reactions are K·u − f less it, so
/// a support that holds a node the contact pushes on gets that push too.
#[test]
fn the_contact_force_on_each_node_balances_the_solution() {
    let (model, dofs, values) = resting(Shape::Hex, Shape::Tet);
    let forces = top_load(&model, 0.0, TRACTION);
    let outcome = solve(
        &model.mesh,
        interface(&model),
        &dofs,
        &values,
        &forces,
        1,
        PreconditionerChoice::SmoothedAggregation(AmgSettings::default()),
    );
    let force = &outcome.state.nodal_force;
    assert_eq!(force.len(), outcome.displacements.len());
    let mut residual = vec![0.0; force.len()];
    assemble_stiffness(&model.mesh).mul_vec(&outcome.displacements, &mut residual);
    let applied: f64 = forces.iter().skip(2).step_by(3).sum();
    let held: std::collections::BTreeSet<usize> = dofs.iter().map(|&dof| dof as usize).collect();
    let worst = (0..force.len())
        .filter(|dof| !held.contains(dof))
        .map(|dof| (residual[dof] - forces[dof] - force[dof]).abs())
        .fold(0.0, f64::max);
    assert!(worst <= 1e-8 * applied.abs(), "out of balance by {worst:e}");
    let upper: f64 = (model.first_upper..model.vertices.len())
        .map(|node| force[3 * node + 2])
        .sum();
    let lower: f64 = (0..model.first_upper).map(|node| force[3 * node + 2]).sum();
    assert!(
        (upper + applied).abs() <= 1e-8 * applied.abs(),
        "upper {upper:e}"
    );
    assert!(
        (lower - applied).abs() <= 1e-8 * applied.abs(),
        "lower {lower:e}"
    );
}

/// A gap wider than the body that must cross it (KOF-627): the solve would
/// carry the block further than its own size, which a small-deformation
/// solve does not follow, as a large-deformation correction does not. The
/// block is refused with how far it would go and its size; across a gap
/// smaller than its size it is pressed on as before.
#[test]
fn a_gap_wider_than_the_body_crossing_it_is_refused() {
    let gap = 2.0;
    let (error, first_upper) = unheld_at(gap, 0.0, TRACTION);
    let FemError::ContactTravel { node, travel, size } = error else {
        panic!("refused for its travel, got {error:?}");
    };
    assert!(
        node >= first_upper,
        "names the upper block, got node {node}"
    );
    assert!((travel - gap).abs() <= 1e-3 * gap, "travel {travel}");
    let diagonal = (1.0_f64 + 1.0 + 0.25).sqrt();
    assert!((size - diagonal).abs() <= 1e-12, "size {size}");

    let (model, dofs, values) = resting_at(Shape::Hex, Shape::Tet, 0.5 * diagonal);
    let outcome = solve(
        &model.mesh,
        interface(&model),
        &dofs,
        &values,
        &top_load(&model, 0.0, TRACTION),
        1,
        PreconditionerChoice::SmoothedAggregation(AmgSettings::default()),
    );
    assert!(
        (outcome.state.force() + TRACTION).abs() <= 1e-8 * TRACTION.abs(),
        "pressed on across half its size"
    );
}

/// Surfaces that touch from the start (KOF-627): the gap the mortar weights
/// give a touching node is round-off of the coordinates, either sign, and a
/// node at such a gap touches. The first correction closes them all, rather
/// than stopping at each one in turn, one active-set iteration per node.
#[test]
fn surfaces_that_touch_from_the_start_close_together() {
    let model = stacked(
        Block {
            cells: [4, 4, 2],
            height: 10.0,
            shape: Shape::Hex,
            young: 70_000.0,
        },
        Block {
            cells: [9, 9, 2],
            height: 5.0,
            shape: Shape::Tet,
            young: 210_000.0,
        },
        0.0,
    );
    let (dofs, values) = symmetry_supports(&model.vertices[..model.first_upper]);
    let outcome = solve(
        &model.mesh,
        interface(&model),
        &dofs,
        &values,
        &top_load(&model, 0.0, TRACTION),
        1,
        PreconditionerChoice::SmoothedAggregation(AmgSettings::default()),
    );
    assert!(
        (outcome.state.force() + TRACTION).abs() <= 1e-8 * TRACTION.abs(),
        "contact force {}",
        outcome.state.force()
    );
    let slaves = outcome.state.nodes.len();
    assert!(
        outcome.iterations[0] <= 5,
        "{} active-set iterations for {slaves} conditions",
        outcome.iterations[0]
    );
}

/// The vertices of `faces`, as a contact side picks them.
fn vertices_of(faces: &[MortarFace]) -> Vec<u32> {
    let mut vertices: Vec<u32> = faces
        .iter()
        .flat_map(|face| face.nodes.iter().map(|&node| node as u32))
        .collect();
    vertices.sort_unstable();
    vertices.dedup();
    vertices
}

/// A contact solve over picked surfaces, run to convergence.
fn solve_picked(model: &Stacked, sides: &[(Vec<u32>, Vec<u32>)]) -> ContactState {
    let (dofs, values) = model.symmetry_supports();
    let solver = ContactCg::from_picked_surfaces(
        &model.mesh,
        sides,
        None,
        CG,
        PreconditionerChoice::SmoothedAggregation(AmgSettings::default()),
    )
    .expect("the picked surfaces name faces");
    let mut run = NewtonRun::start(
        LinearElastic::new(assemble_stiffness(&model.mesh)),
        solver,
        &model.mesh,
        &dofs,
        &values,
        &model.top_traction(|_, _| TRACTION),
        settings(1),
    )
    .expect("starts");
    while run.advance(usize::MAX).expect("converges") != NewtonStatus::Converged {}
    run.solver().state().expect("settled")
}

/// Only half of the touching faces picked: the other half would pass through
/// the lower block, so the contact grows over it, and the two blocks pass
/// the patch test as if the whole face had been picked.
#[test]
fn a_contact_grows_over_faces_where_the_bodies_overlap() {
    let split = split();
    let state = solve_picked(
        &split.model,
        &[(
            vertices_of(&split.upper_left),
            vertices_of(&split.lower_left),
        )],
    );
    assert!(state.grown_faces > 0, "the contact grew");
    assert_eq!(
        state.nodes.len(),
        25,
        "every bottom node of the upper block"
    );
    assert!(
        state.closed.iter().all(|&closed| closed),
        "every node closed"
    );
    let worst = state
        .pressure
        .iter()
        .map(|pressure| (pressure - (-TRACTION)).abs())
        .fold(0.0, f64::max);
    assert!(
        worst <= 1e-8 * TRACTION.abs(),
        "pressure error {worst:e} (pressures {:?})",
        state.pressure
    );
}

/// [`a_contact_grows_over_faces_where_the_bodies_overlap`] over a lower
/// block of tetrahedra, whose outer faces come wound both ways round. A
/// regression guard for growth on tetrahedra: the overlap is also reached
/// through outward-wound faces, so it does not tell the winding apart (the
/// unit test in `contact.rs` does).
#[test]
fn a_contact_grows_over_tetrahedral_faces_wound_either_way() {
    let split = split_over(Shape::Tet);
    let state = solve_picked(
        &split.model,
        &[(
            vertices_of(&split.upper_left),
            vertices_of(&split.lower_left),
        )],
    );
    assert!(state.grown_faces > 0, "the contact grew");
    assert_eq!(
        state.nodes.len(),
        25,
        "every bottom node of the upper block"
    );
    assert!(
        state.closed.iter().all(|&closed| closed),
        "every node closed"
    );
    let worst = state
        .pressure
        .iter()
        .map(|pressure| (pressure - (-TRACTION)).abs())
        .fold(0.0, f64::max);
    assert!(
        worst <= 1e-8 * TRACTION.abs(),
        "pressure error {worst:e} (pressures {:?})",
        state.pressure
    );
}

/// Bodies that do not overlap outside the picked faces keep them as they
/// are.
#[test]
fn a_contact_without_overlap_elsewhere_does_not_grow() {
    let model = pressed(Shape::Hex, Shape::Tet);
    let state = solve_picked(
        &model,
        &[(
            vertices_of(&model.upper_bottom),
            vertices_of(&model.lower_top),
        )],
    );
    assert_eq!(state.grown_faces, 0, "nothing overlaps outside the contact");
}

/// [`two_contacts_over_one_surface_split_in_two_act_as_one`], picked as the
/// app picks them: the two contacts share their edge, which is no overlap
/// to grow over.
#[test]
fn two_picked_contacts_split_in_two_act_as_one_and_do_not_grow() {
    let split = split();
    let state = solve_picked(
        &split.model,
        &[
            (
                vertices_of(&split.upper_left),
                vertices_of(&split.lower_left),
            ),
            (
                vertices_of(&split.upper_right),
                vertices_of(&split.lower_right),
            ),
        ],
    );
    let worst = state
        .pressure
        .iter()
        .map(|pressure| (pressure - (-TRACTION)).abs())
        .fold(0.0, f64::max);
    assert!(
        worst <= 1e-8 * TRACTION.abs(),
        "pressure error {worst:e}, grown {} (pressures {:?})",
        state.grown_faces,
        state.pressure
    );
    assert_eq!(state.grown_faces, 0, "the shared edge is no overlap");
}

/// Two bars pushed together across a gap by a support, their facing
/// surfaces one contact on y ≤ ½ and another on y ≥ ½, only the second
/// paired anew on the displaced surfaces: the nodes on the line between them
/// carry one condition, and the bars are two springs in series.
#[test]
fn two_contacts_meeting_at_a_line_one_sliding_finitely_act_as_one() {
    let height = 2.5;
    let young = 210_000.0;
    let bar = |across| Block {
        cells: [across, across, 4],
        height,
        shape: Shape::Hex,
        young,
    };
    let gap = 0.125;
    let push = 2.0 * gap;
    let model = stacked(bar(2), bar(4), gap);
    let (mut dofs, mut values) = model.symmetry_supports();
    let top = height + gap + height;
    let on = |level: f64, keep: &dyn Fn(f64) -> bool| -> Vec<u32> {
        (0u32..)
            .zip(&model.vertices)
            .filter(|(_, point)| (point[2] - level).abs() < 1e-9 && keep(point[1]))
            .map(|(vertex, _)| vertex)
            .collect()
    };
    for vertex in on(top, &|_| true) {
        dofs.push(3 * vertex + 2);
        values.push(-push);
    }
    let half = |keep: &dyn Fn(f64) -> bool| (on(height, keep), on(height + gap, keep));
    // The app's settings for a small model.
    let cg = CgSettings {
        relative_tolerance: 1e-6,
        ..CG
    };
    let solver = ContactCg::from_picked_surfaces(
        &model.mesh,
        &[half(&|across| across <= 0.5), half(&|across| across >= 0.5)],
        None,
        cg,
        PreconditionerChoice::SmoothedAggregation(AmgSettings::default()),
    )
    .expect("two contacts")
    .with_sliding(&[Sliding::Small, Sliding::Finite])
    .expect("a sliding per contact");
    let mut run = NewtonRun::start(
        LinearElastic::new(assemble_stiffness(&model.mesh)),
        solver,
        &model.mesh,
        &dofs,
        &values,
        &vec![0.0; 3 * model.vertices.len()],
        NewtonSettings {
            increments: 1,
            max_iterations: 50,
            tolerance: 1e-6,
        },
    )
    .expect("starts");
    while run.advance(usize::MAX).expect("converges") != NewtonStatus::Converged {}
    let state = run.solver().state().expect("settled");
    let pressure = young * (push - gap) / (2.0 * height);
    let iterations = run.into_solution().expect("finished").increments[0].iterations;
    println!("two contacts at a line, one finite: {iterations} active-set iterations");
    assert!(state.closed.iter().all(|&closed| closed), "all touch");
    for found in &state.pressure {
        assert!(
            (found - pressure).abs() < 1e-5 * pressure,
            "{found} instead of {pressure}"
        );
    }
}

/// The undeformed area of each node's faces on `faces`: a third of each
/// triangle it is a corner of.
fn nodal_areas(faces: &[MortarFace]) -> std::collections::BTreeMap<usize, f64> {
    let mut areas = std::collections::BTreeMap::new();
    for face in faces {
        let corner = face.points[0];
        let edge = |to: usize| -> [f64; 3] {
            std::array::from_fn(|axis| face.points[to][axis] - corner[axis])
        };
        let (first, second) = (edge(1), edge(2));
        let cross = [
            first[1] * second[2] - first[2] * second[1],
            first[2] * second[0] - first[0] * second[2],
            first[0] * second[1] - first[1] * second[0],
        ];
        let area = cross.iter().map(|value| value * value).sum::<f64>().sqrt() / 2.0;
        for &node in &face.nodes {
            *areas.entry(node).or_default() += area / 3.0;
        }
    }
    areas
}

/// The lower block's top only up to x = 0.5 under the upper block's bottom,
/// whose nodes at x = 1/3 it covers in part: each node's pressure is still
/// its force over its whole area, as under large deformation (KOF-664).
#[test]
fn a_block_on_the_edge_of_a_strip_reports_its_force_over_the_nodes_area() {
    let model = pressed(Shape::Tet, Shape::Tet);
    let pairs = [ContactPair {
        slave: model.upper_bottom.clone(),
        master: model
            .lower_top
            .iter()
            .filter(|face| face.points.iter().all(|point| point[0] <= 0.5 + 1e-12))
            .cloned()
            .collect(),
    }];
    let (dofs, values) = model.symmetry_supports();
    let forces = model.top_traction(|along, _| if along <= 0.25 { TRACTION } else { 0.0 });
    let outcome = solve(
        &model.mesh,
        ContactInterface::new(&model.mesh, &pairs).expect("a valid contact interface"),
        &dofs,
        &values,
        &forces,
        1,
        PreconditionerChoice::SymmetricGaussSeidel,
    );
    let areas = nodal_areas(&model.upper_bottom);
    let partly = outcome
        .state
        .nodes
        .iter()
        .filter(|&&node| (model.vertices[node][0] - 1.0 / 3.0).abs() < 1e-12)
        .count();
    assert!(partly > 0, "no node at the strip's edge holds a condition");
    for (index, &node) in outcome.state.nodes.iter().enumerate() {
        assert!(
            (outcome.state.area[index] - areas[&node]).abs() <= 1e-9 * areas[&node],
            "node {node}: area {} against its share {} of the surface",
            outcome.state.area[index],
            areas[&node]
        );
    }
}
