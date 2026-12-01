// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Patch tests of the 2D triangles (KOF-520): on a distorted mesh, edge loads
//! and supports that admit a constant-strain solution must reproduce it to
//! round-off, for linear and quadratic triangles under plane stress and plane
//! strain. Also the out-of-plane results, the role of the thickness, and
//! per-body materials.

#![allow(
    clippy::expect_used,
    reason = "a fixture or a recovery that fails should abort the test"
)]

mod plane_support;

use kofem_fem::plane::{
    assemble_plane_stiffness, plane_corner_stresses, plane_reactions, plane_stresses, Idealisation,
    PlaneLoadCase, PlaneStress,
};
use kofem_fem::ElementOrder;
use plane_support::{force, group, pressure, rectangle, support, Model, Solved};

const YOUNG: f64 = 210_000.0;
const POISSON: f64 = 0.3;
const WIDTH: f64 = 40.0;
const HEIGHT: f64 = 25.0;
const THICKNESS: f64 = 5.0;
/// Round-off on a few hundred unknowns with CG to 1e-12.
const EXACT: f64 = 1e-8;

const CASES: [(Idealisation, ElementOrder); 4] = [
    (Idealisation::PlaneStress, ElementOrder::Linear),
    (Idealisation::PlaneStress, ElementOrder::Quadratic),
    (Idealisation::PlaneStrain, ElementOrder::Linear),
    (Idealisation::PlaneStrain, ElementOrder::Quadratic),
];

/// In-plane strains (εxx, εyy, γxy) of a stress (σxx, σyy, τxy) under the
/// idealisation, from 3D Hooke's law with σzz = 0 or εzz = 0.
fn strains(idealisation: Idealisation, [sxx, syy, txy]: [f64; 3]) -> [f64; 3] {
    let shear = 2.0 * (1.0 + POISSON) / YOUNG * txy;
    match idealisation {
        Idealisation::PlaneStress => [
            (sxx - POISSON * syy) / YOUNG,
            (syy - POISSON * sxx) / YOUNG,
            shear,
        ],
        Idealisation::PlaneStrain => {
            let scale = (1.0 + POISSON) / YOUNG;
            [
                scale * ((1.0 - POISSON) * sxx - POISSON * syy),
                scale * ((1.0 - POISSON) * syy - POISSON * sxx),
                shear,
            ]
        }
    }
}

fn assert_close(measured: f64, expected: f64, scale: f64, what: &str) {
    assert!(
        (measured - expected).abs() <= EXACT * scale,
        "{what}: {measured} against the exact {expected}"
    );
}

fn assert_stress(state: &PlaneStress, expected: [f64; 3], what: &str) {
    let scale = expected
        .iter()
        .fold(1.0_f64, |max, value| max.max(value.abs()));
    assert_close(state.sxx, expected[0], scale, &format!("{what} σxx"));
    assert_close(state.syy, expected[1], scale, &format!("{what} σyy"));
    assert_close(state.txy, expected[2], scale, &format!("{what} τxy"));
}

/// Every corner and centre stress equals `expected`, and every node moves
/// as the displacement `exact(u, v)`.
fn assert_patch(solved: &Solved, expected: [f64; 3], exact: impl Fn([f64; 2]) -> [f64; 2]) {
    let displacements = &solved.solution.displacements;
    let corners = plane_corner_stresses(&solved.mesh, displacements).expect("stress recovery");
    let centres = plane_stresses(&solved.mesh, displacements).expect("stress recovery");
    assert_eq!(corners.len(), 3 * solved.mesh.triangle_count());
    assert_eq!(centres.len(), solved.mesh.triangle_count());
    for (index, state) in corners.iter().enumerate() {
        assert_stress(state, expected, &format!("corner {index}"));
    }
    for (index, state) in centres.iter().enumerate() {
        assert_stress(state, expected, &format!("centre {index}"));
    }
    let nodes = solved.mesh.node_coordinates();
    assert_eq!(displacements.len(), 2 * nodes.len());
    let largest = nodes
        .iter()
        .flat_map(|&point| exact(point))
        .fold(0.0_f64, |max, value| max.max(value.abs()));
    for (node, &point) in nodes.iter().enumerate() {
        let [along_u, along_v] = exact(point);
        assert_close(
            displacements[2 * node],
            along_u,
            largest,
            &format!("node {node} ux"),
        );
        assert_close(
            displacements[2 * node + 1],
            along_v,
            largest,
            &format!("node {node} uy"),
        );
    }
}

/// Biaxial tension σxx, σyy on a distorted patch held by rollers on the left
/// (ux = 0) and bottom (uy = 0) edges; the loads are total edge forces.
#[test]
fn biaxial_stress_is_reproduced_exactly() {
    let grid = rectangle(6, 5, WIDTH, HEIGHT, true);
    let stress = [120.0, -45.0, 0.0];
    for (idealisation, order) in CASES {
        let model = Model::new(&grid, idealisation, order);
        let case = PlaneLoadCase {
            groups: vec![
                group(&grid.sides.left),
                group(&grid.sides.bottom),
                group(&grid.sides.right),
                group(&grid.sides.top),
            ],
            supports: vec![support(0, Some(0.0), None), support(1, None, Some(0.0))],
            loads: vec![
                force(2, [stress[0] * HEIGHT * THICKNESS, 0.0]),
                force(3, [0.0, stress[1] * WIDTH * THICKNESS]),
            ],
        };
        let solved = model.solve(case);
        let [exx, eyy, _] = strains(idealisation, stress);
        assert_patch(&solved, stress, |[along_u, along_v]| {
            [exx * along_u, eyy * along_v]
        });
    }
}

/// Pure shear τxy: the bottom edge clamped, the shear traction on the other
/// three edges. The exact field is simple shear u = γ·v.
#[test]
fn pure_shear_is_reproduced_exactly() {
    let grid = rectangle(5, 6, WIDTH, HEIGHT, true);
    let tau = 70.0;
    for (idealisation, order) in CASES {
        let model = Model::new(&grid, idealisation, order);
        let case = PlaneLoadCase {
            groups: vec![
                group(&grid.sides.bottom),
                group(&grid.sides.left),
                group(&grid.sides.right),
                group(&grid.sides.top),
            ],
            supports: vec![support(0, Some(0.0), Some(0.0))],
            loads: vec![
                force(1, [0.0, -tau * HEIGHT * THICKNESS]),
                force(2, [0.0, tau * HEIGHT * THICKNESS]),
                force(3, [tau * WIDTH * THICKNESS, 0.0]),
            ],
        };
        let solved = model.solve(case);
        let [_, _, gamma] = strains(idealisation, [0.0, 0.0, tau]);
        assert_patch(&solved, [0.0, 0.0, tau], |[_, along_v]| {
            [gamma * along_v, 0.0]
        });
    }
}

/// A prescribed edge displacement δ on the right edge, rollers on the left
/// and bottom: uniaxial stress σxx (plane stress) or uniaxial σxx with
/// σzz = ν·σxx (plane strain), the top edge free.
#[test]
fn prescribed_displacement_gives_uniaxial_stress() {
    let grid = rectangle(6, 4, WIDTH, HEIGHT, true);
    let delta = 0.02;
    for (idealisation, order) in CASES {
        let model = Model::new(&grid, idealisation, order);
        let case = PlaneLoadCase {
            groups: vec![
                group(&grid.sides.left),
                group(&grid.sides.bottom),
                group(&grid.sides.right),
            ],
            supports: vec![
                support(0, Some(0.0), None),
                support(1, None, Some(0.0)),
                support(2, Some(delta), None),
            ],
            loads: vec![],
        };
        let solved = model.solve(case);
        let exx = delta / WIDTH;
        // σyy = 0: E' = E (plane stress) or E/(1 − ν²) (plane strain).
        let modulus = match idealisation {
            Idealisation::PlaneStress => YOUNG,
            Idealisation::PlaneStrain => YOUNG / (1.0 - POISSON * POISSON),
        };
        let sxx = modulus * exx;
        let [_, eyy, _] = strains(idealisation, [sxx, 0.0, 0.0]);
        assert_patch(&solved, [sxx, 0.0, 0.0], |[along_u, along_v]| {
            [exx * along_u, eyy * along_v]
        });
    }
}

/// σzz (plane strain), εzz (plane stress), von Mises with the out-of-plane
/// component, and the three principal stresses, on a biaxial state.
#[test]
fn out_of_plane_components_follow_the_idealisation() {
    let grid = rectangle(4, 4, WIDTH, HEIGHT, true);
    let (sxx, syy) = (100.0, 40.0);
    for (idealisation, order) in CASES {
        let model = Model::new(&grid, idealisation, order);
        let case = PlaneLoadCase {
            groups: vec![
                group(&grid.sides.left),
                group(&grid.sides.bottom),
                group(&grid.sides.right),
                group(&grid.sides.top),
            ],
            supports: vec![support(0, Some(0.0), None), support(1, None, Some(0.0))],
            loads: vec![
                force(2, [sxx * HEIGHT * THICKNESS, 0.0]),
                force(3, [0.0, syy * WIDTH * THICKNESS]),
            ],
        };
        let solved = model.solve(case);
        let centres = plane_stresses(&solved.mesh, &solved.solution.displacements).unwrap();
        let (szz, ezz) = match idealisation {
            Idealisation::PlaneStress => (0.0, -POISSON / YOUNG * (sxx + syy)),
            Idealisation::PlaneStrain => (POISSON * (sxx + syy), 0.0),
        };
        let mises =
            (0.5 * ((sxx - syy).powi(2) + (syy - szz).powi(2) + (szz - sxx).powi(2))).sqrt();
        let mut principal = [sxx, syy, szz];
        principal.sort_by(|left, right| right.total_cmp(left));
        for state in &centres {
            assert_close(state.szz, szz, sxx, "σzz");
            assert_close(state.ezz, ezz, sxx / YOUNG, "εzz");
            assert_close(state.von_mises(), mises, sxx, "von Mises");
            for (measured, expected) in state.principal().iter().zip(principal) {
                assert_close(*measured, expected, sxx, "principal stress");
            }
        }
    }
}

/// The principal stresses of a state with shear: the in-plane pair from
/// Mohr's circle, with the out-of-plane one sorted among them.
#[test]
fn principal_stresses_include_shear() {
    let state = PlaneStress {
        sxx: 50.0,
        syy: -10.0,
        txy: 40.0,
        szz: 12.0,
        ezz: 0.0,
    };
    // Centre 20, radius √(30² + 40²) = 50.
    assert_eq!(state.principal(), [70.0, 12.0, -30.0]);
}

/// Under a pressure (a traction) the stresses do not depend on the thickness,
/// whichever the idealisation; under a total edge force they scale with 1/t.
#[test]
fn thickness_scales_forces_not_tractions() {
    let grid = rectangle(4, 3, WIDTH, HEIGHT, true);
    for (idealisation, order) in CASES {
        let solve = |thickness: f64, by_pressure: bool| {
            let mut model = Model::new(&grid, idealisation, order);
            model.thickness = thickness;
            let load = if by_pressure {
                // Negative pressure pulls: tension of 80 MPa.
                pressure(2, -80.0)
            } else {
                force(2, [80.0 * HEIGHT * THICKNESS, 0.0])
            };
            let solved = model.solve(PlaneLoadCase {
                groups: vec![
                    group(&grid.sides.left),
                    group(&grid.sides.bottom),
                    group(&grid.sides.right),
                ],
                supports: vec![support(0, Some(0.0), None), support(1, None, Some(0.0))],
                loads: vec![load],
            });
            plane_stresses(&solved.mesh, &solved.solution.displacements).unwrap()[0].sxx
        };
        assert_close(solve(THICKNESS, true), 80.0, 80.0, "σxx under pressure, t");
        assert_close(
            solve(2.0 * THICKNESS, true),
            80.0,
            80.0,
            "σxx under pressure, 2t",
        );
        assert_close(solve(THICKNESS, false), 80.0, 80.0, "σxx under force, t");
        assert_close(
            solve(2.0 * THICKNESS, false),
            40.0,
            80.0,
            "σxx under force, 2t",
        );
    }
}

/// Two bodies in series along u, of different stiffness: the stress is the
/// same in both, the elongations add. ν = 0 in both, so their lateral
/// strains match at the interface and the stress stays uniform.
#[test]
fn per_body_materials_act_in_series() {
    let grid = rectangle(8, 3, WIDTH, HEIGHT, false);
    let stiff = 210_000.0;
    let soft = 70_000.0;
    let sxx = 60.0;
    for order in [ElementOrder::Linear, ElementOrder::Quadratic] {
        let mut model = Model::new(&grid, Idealisation::PlaneStress, order);
        model.materials = vec![[stiff, 0.0], [soft, 0.0]];
        model.material_of_triangle = grid
            .triangles
            .chunks(3)
            .map(|triangle| {
                let centre = triangle
                    .iter()
                    .map(|&vertex| grid.points[vertex as usize][0])
                    .sum::<f64>()
                    / 3.0;
                u32::from(centre > WIDTH / 2.0)
            })
            .collect();
        let solved = model.solve(PlaneLoadCase {
            groups: vec![
                group(&grid.sides.left),
                group(&grid.sides.bottom),
                group(&grid.sides.right),
            ],
            supports: vec![support(0, Some(0.0), None), support(1, None, Some(0.0))],
            loads: vec![force(2, [sxx * HEIGHT * THICKNESS, 0.0])],
        });
        let tip = sxx / stiff * WIDTH / 2.0 + sxx / soft * WIDTH / 2.0;
        let nodes = solved.mesh.node_coordinates();
        for (node, point) in nodes.iter().enumerate() {
            if (point[0] - WIDTH).abs() < 1e-9 {
                assert_close(solved.solution.displacements[2 * node], tip, tip, "tip ux");
            }
        }
        for state in plane_stresses(&solved.mesh, &solved.solution.displacements).unwrap() {
            assert_close(state.sxx, sxx, sxx, "σxx in either body");
        }
    }
}

fn assert_vector(measured: [f64; 3], expected: [f64; 3], scale: f64, what: &str) {
    for axis in 0..3 {
        assert_close(measured[axis], expected[axis], scale, what);
    }
}

fn sum(vectors: impl Iterator<Item = [f64; 3]>) -> [f64; 3] {
    vectors.fold([0.0; 3], |total, vector| {
        [
            total[0] + vector[0],
            total[1] + vector[1],
            total[2] + vector[2],
        ]
    })
}

fn moment_about(centre: [f64; 3], at: [f64; 3], force: [f64; 3]) -> [f64; 3] {
    let arm = [at[0] - centre[0], at[1] - centre[1], at[2] - centre[2]];
    [
        arm[1] * force[2] - arm[2] * force[1],
        arm[2] * force[0] - arm[0] * force[2],
        arm[0] * force[1] - arm[1] * force[0],
    ]
}

/// The reactions as the app shows a 3D solve's (KOF-534): in the model's x,
/// y, z, totalled over the thickness. The support's force and its moment
/// about the centroid of the vertices it holds balance the applied edge
/// forces, and the reaction at each held vertex (a quadratic edge's
/// midpoint folded onto its ends) adds up to both.
#[test]
fn reactions_balance_the_loads_in_global_axes() {
    let grid = rectangle(5, 4, WIDTH, HEIGHT, true);
    let frame = plane_support::frame();
    let bottom: Vec<[f64; 3]> = (0..=5)
        .map(|i| frame.point([WIDTH * f64::from(i) / 5.0, 0.0]))
        .collect();
    let centroid = frame.point([WIDTH / 2.0, 0.0]);
    // About the centroid: the top load acts at (W/2, H), the right one at
    // (W, H/2); u × v is the normal.
    let applied_moment = -300.0 * HEIGHT - 500.0 * HEIGHT / 2.0;
    for (idealisation, order) in CASES {
        let model = Model::new(&grid, idealisation, order);
        let solved = model.solve(PlaneLoadCase {
            groups: vec![
                group(&grid.sides.bottom),
                group(&grid.sides.top),
                group(&grid.sides.right),
            ],
            supports: vec![support(0, Some(0.0), Some(0.0))],
            loads: vec![force(1, [300.0, -1200.0]), force(2, [500.0, 0.0])],
        });
        let stiffness = assemble_plane_stiffness(&solved.mesh);
        let summary = plane_reactions(
            &solved.mesh,
            &stiffness,
            &solved.case,
            &solved.solution.displacements,
        )
        .unwrap();
        let scale = 1200.0 * WIDTH;
        assert_vector(
            summary.applied,
            frame.vector([800.0, -1200.0]),
            1200.0,
            "applied",
        );
        // The right edge's bottom corner is held: its share of the 500 N on
        // the right edge's four edges goes straight into the support.
        let corner_share = match order {
            ElementOrder::Linear => 0.5,
            ElementOrder::Quadratic => 1.0 / 6.0,
        };
        assert_vector(
            summary.applied_on_supports,
            frame.vector([corner_share * 500.0 / 4.0, 0.0]),
            1200.0,
            "load on the support",
        );
        assert_eq!(summary.supports.len(), 1);
        let [reaction] = &summary.supports[..] else {
            unreachable!("one support")
        };
        assert_eq!(reaction.vertices, bottom.len());
        assert_vector(reaction.centroid, centroid, WIDTH, "centroid");
        assert_vector(
            reaction.force,
            frame.vector([-800.0, 1200.0]),
            1200.0,
            "reaction",
        );
        let normal = plane_support::NORMAL;
        assert_vector(
            reaction.moment,
            normal.map(|n| -applied_moment * n),
            scale,
            "reaction moment",
        );
        assert_eq!(summary.nodal.len(), bottom.len());
        for nodal in &summary.nodal {
            assert_eq!(nodal.support, 0);
            assert!(
                bottom
                    .iter()
                    .any(|vertex| (0..3)
                        .all(|axis| (vertex[axis] - nodal.position[axis]).abs() < 1e-9)),
                "a nodal reaction at {:?}, off the held edge",
                nodal.position
            );
        }
        assert_vector(
            sum(summary.nodal.iter().map(|nodal| nodal.force)),
            reaction.force,
            1200.0,
            "Σ nodal reactions",
        );
        assert_vector(
            sum(summary
                .nodal
                .iter()
                .map(|nodal| moment_about(centroid, nodal.position, nodal.force))),
            reaction.moment,
            scale,
            "moment of the nodal reactions",
        );
    }
}

/// A corner held in u by one support and in v by another: on a tilted plane
/// neither in-plane direction is a global axis, so each component's
/// reaction still belongs to the support that holds it.
#[test]
fn shared_corner_splits_its_reaction_by_support() {
    let (nx, ny) = (5, 4);
    let grid = rectangle(nx, ny, WIDTH, HEIGHT, true);
    let frame = plane_support::frame();
    for (idealisation, order) in CASES {
        let model = Model::new(&grid, idealisation, order);
        let solved = model.solve(PlaneLoadCase {
            groups: vec![
                group(&grid.sides.left),
                group(&grid.sides.bottom),
                group(&grid.sides.right),
                group(&grid.sides.top),
            ],
            supports: vec![support(0, Some(0.0), None), support(1, None, Some(0.0))],
            loads: vec![force(2, [500.0, 0.0]), force(3, [0.0, -200.0])],
        });
        let stiffness = assemble_plane_stiffness(&solved.mesh);
        let summary = plane_reactions(
            &solved.mesh,
            &stiffness,
            &solved.case,
            &solved.solution.displacements,
        )
        .unwrap();
        let [left, bottom] = &summary.supports[..] else {
            unreachable!("two supports")
        };
        assert_vector(left.force, frame.vector([-500.0, 0.0]), 500.0, "left");
        assert_vector(bottom.force, frame.vector([0.0, 200.0]), 500.0, "bottom");
        assert_eq!(left.vertices, ny + 1);
        assert_eq!(bottom.vertices, nx + 1);
        for (index, reaction) in [left, bottom].into_iter().enumerate() {
            assert_vector(
                sum(summary
                    .nodal
                    .iter()
                    .filter(|nodal| nodal.support == index)
                    .map(|nodal| nodal.force)),
                reaction.force,
                500.0,
                "Σ nodal reactions of a support",
            );
        }
    }
}

/// A load on a held edge goes straight into the support; the summary names
/// it, a quadratic edge's midpoint share included.
#[test]
fn load_on_a_held_edge_is_reported() {
    let grid = rectangle(4, 3, WIDTH, HEIGHT, false);
    let frame = plane_support::frame();
    for (idealisation, order) in CASES {
        let model = Model::new(&grid, idealisation, order);
        let solved = model.solve(PlaneLoadCase {
            groups: vec![group(&grid.sides.bottom), group(&grid.sides.top)],
            supports: vec![support(0, Some(0.0), Some(0.0))],
            loads: vec![force(0, [0.0, -100.0]), force(1, [0.0, 50.0])],
        });
        let stiffness = assemble_plane_stiffness(&solved.mesh);
        let summary = plane_reactions(
            &solved.mesh,
            &stiffness,
            &solved.case,
            &solved.solution.displacements,
        )
        .unwrap();
        assert_vector(
            summary.applied,
            frame.vector([0.0, -50.0]),
            100.0,
            "applied",
        );
        assert_vector(
            summary.applied_on_supports,
            frame.vector([0.0, -100.0]),
            100.0,
            "load on the support",
        );
        assert_vector(
            summary.supports[0].force,
            frame.vector([0.0, 50.0]),
            100.0,
            "reaction",
        );
    }
}

/// The displacements in 3D: each node moves by ux·û + uy·v̂.
#[test]
fn translations_map_back_to_global_axes() {
    let grid = rectangle(3, 3, WIDTH, HEIGHT, false);
    let model = Model::new(&grid, Idealisation::PlaneStress, ElementOrder::Linear);
    let solved = model.solve(PlaneLoadCase {
        groups: vec![group(&grid.sides.left), group(&grid.sides.right)],
        supports: vec![support(0, Some(0.0), Some(0.0))],
        loads: vec![force(1, [1000.0, 200.0])],
    });
    let displacements = &solved.solution.displacements;
    let global = solved.mesh.translations(displacements).unwrap();
    assert_eq!(global.len(), 3 * solved.mesh.node_count());
    for node in 0..solved.mesh.node_count() {
        let (ux, uy) = (displacements[2 * node], displacements[2 * node + 1]);
        for axis in 0..3 {
            let expected = ux * plane_support::U_AXIS[axis] + uy * plane_support::V_AXIS[axis];
            assert!((global[3 * node + axis] - expected).abs() < 1e-15);
        }
    }
}

/// The stress tensor in x, y, z: σ = σxx·û⊗û + σyy·v̂⊗v̂ + σzz·n̂⊗n̂ +
/// τxy·(û⊗v̂ + v̂⊗û), as the solid path's `[σxx, σyy, σzz, τxy, τyz, τzx]`.
#[test]
fn stress_tensors_map_to_global_axes() {
    let state = PlaneStress {
        sxx: 50.0,
        syy: -10.0,
        txy: 40.0,
        szz: 12.0,
        ezz: 0.0,
    };
    let global = state.global_tensor(&plane_support::frame());
    let (along_u, along_v, normal) = (
        plane_support::U_AXIS,
        plane_support::V_AXIS,
        plane_support::NORMAL,
    );
    let entry = |row: usize, col: usize| {
        state.sxx * along_u[row] * along_u[col]
            + state.syy * along_v[row] * along_v[col]
            + state.szz * normal[row] * normal[col]
            + state.txy * (along_u[row] * along_v[col] + along_v[row] * along_u[col])
    };
    let expected = [
        entry(0, 0),
        entry(1, 1),
        entry(2, 2),
        entry(0, 1),
        entry(1, 2),
        entry(2, 0),
    ];
    for (measured, expected) in global.iter().zip(expected) {
        assert!(
            (measured - expected).abs() < 1e-12,
            "{global:?} against {expected}"
        );
    }
}
