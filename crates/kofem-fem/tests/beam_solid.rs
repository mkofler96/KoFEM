// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A beam region joined to a solid region (KOF-550): the beam's end node is
//! the reference node of a distributing coupling (RBE3) over the solid's
//! face, so the face stays flexible and the beam carries all six section
//! forces into it.
//!
//! The reference model is the same 10 × 10 × 100 mm cantilever meshed as a
//! solid throughout, on the same solid mesh size, loaded through a
//! distributing coupling over its tip face: the beam/solid model must give
//! the same tip deflection under a tip shear, a tip axial force and a tip
//! torque. Both use quadratic tetrahedra, so the solid is not the stiff
//! linear tetrahedron the beam would otherwise be compared against.

#![allow(
    clippy::expect_used,
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    reason = "test fixtures: small structured meshes whose indices fit any integer type, \
              and a fixture that fails to build should abort the test"
)]

mod cross_section_support;
#[allow(
    dead_code,
    reason = "this suite takes only the Kuhn split from the shared fixtures"
)]
mod support;

use kofem_fem::beam::{assemble_beam_stiffness, beam_ends, BeamEnd, BeamMesh, BeamSection};
use kofem_fem::{
    assemble_stiffness, prepare_mixed_static, solve_coupled_static, solve_mixed_static,
    AmgSettings, BeamPart, CgSettings, Coupling, CouplingKind, CsrMatrix, ElementOrder, FemError,
    Isotropic, MixedParts, MixedPreconditioner, PreconditionerChoice, StoppingRule, TetMesh,
    DOFS_PER_NODE,
};
use support::KUHN;

const YOUNG: f64 = 210_000.0;
const POISSON: f64 = 0.3;
const SIDE: f64 = 10.0;
const LENGTH: f64 = 100.0;
/// The solid part of the beam/solid cantilever: 15 mm, at the clamp.
const SOLID_CELLS: usize = 6;
const SOLID: f64 = 15.0;
/// The all-solid cantilever: 100 mm.
const LENGTH_CELLS: usize = 40;
/// The solid mesh size: cubes of 2.5 mm, six tetrahedra each, four across
/// the section.
const CELL: f64 = 2.5;
const CELLS_ACROSS: usize = 4;
const BEAM_ELEMENTS: usize = 17;

const SETTINGS: CgSettings = CgSettings {
    relative_tolerance: 1e-12,
    max_iterations: 50_000,
    stopping: StoppingRule::ResidualNorm,
};

fn steel() -> Isotropic {
    Isotropic::new(0, YOUNG, POISSON).expect("valid material")
}

fn amg() -> MixedPreconditioner {
    MixedPreconditioner::Choice(PreconditionerChoice::SmoothedAggregation(
        AmgSettings::default(),
    ))
}

/// The 10 × 10 section from a quadratic triangle mesh of it, as the app
/// computes it from the CAD section.
fn square_section() -> BeamSection {
    let properties =
        cross_section_support::rectangle([-SIDE / 2.0, -SIDE / 2.0], SIDE, SIDE, 16, 16)
            .properties(POISSON);
    BeamSection::from_properties(0, &properties).expect("valid section")
}

/// Vertices and Kuhn tetrahedra of a bar of square section, x from `start`
/// in `cells` cubes of `CELL`, y and z from 0 to `SIDE`.
fn bar(start: f64, cells: usize) -> (Vec<[f64; 3]>, Vec<u32>) {
    let nx = cells;
    let ny = CELLS_ACROSS;
    let index = |ix: usize, iy: usize, iz: usize| ix + (nx + 1) * (iy + (ny + 1) * iz);
    let mut vertices = Vec::new();
    for iz in 0..=ny {
        for iy in 0..=ny {
            for ix in 0..=nx {
                vertices.push([
                    start + CELL * ix as f64,
                    SIDE * iy as f64 / ny as f64,
                    SIDE * iz as f64 / ny as f64,
                ]);
            }
        }
    }
    let mut tets = Vec::new();
    for iz in 0..ny {
        for iy in 0..ny {
            for ix in 0..nx {
                let corner = |bits: usize| {
                    index(
                        ix + (bits & 1),
                        iy + ((bits >> 1) & 1),
                        iz + ((bits >> 2) & 1),
                    ) as u32
                };
                for tet in KUHN {
                    tets.extend(tet.map(corner));
                }
            }
        }
    }
    (vertices, tets)
}

#[allow(
    clippy::float_cmp,
    reason = "the structured grid puts these vertices exactly on the plane"
)]
fn on_plane(vertices: &[[f64; 3]], plane: f64) -> Vec<usize> {
    (0..vertices.len())
        .filter(|&vertex| vertices[vertex][0] == plane)
        .collect()
}

/// A solid bar of length `SOLID` from x = `solid_start` and a beam over
/// `beam` (x from, to) on the line y = z = `SIDE`/2 shifted by `offset`,
/// joined where they meet.
struct BeamSolid {
    mesh: TetMesh,
    stiffness: CsrMatrix,
    beam: BeamMesh,
    beam_stiffness: CsrMatrix,
    couplings: Vec<Coupling>,
    /// The beam's vertices, from `beam.0` to `beam.1`.
    beam_nodes: Vec<usize>,
    /// The solid's vertices at x = `solid.0` and at x = `solid.1`.
    solid_ends: [Vec<usize>; 2],
}

impl BeamSolid {
    fn new(solid_start: f64, beam: [f64; 2], offset: [f64; 2], order: ElementOrder) -> Self {
        let solid = [solid_start, solid_start + SOLID];
        let (mut vertices, tets) = bar(solid_start, SOLID_CELLS);
        let solid_ends = [on_plane(&vertices, solid[0]), on_plane(&vertices, solid[1])];
        let first_beam_node = vertices.len();
        for step in 0..=BEAM_ELEMENTS {
            let along = step as f64 / BEAM_ELEMENTS as f64;
            vertices.push([
                beam[0] + (beam[1] - beam[0]) * along,
                SIDE / 2.0 + offset[0],
                SIDE / 2.0 + offset[1],
            ]);
        }
        let beam_nodes: Vec<usize> = (first_beam_node..vertices.len()).collect();
        let flat: Vec<f64> = vertices.iter().flatten().copied().collect();
        let mesh = TetMesh::new(&flat, &tets, &vec![0; tets.len() / 4], vec![steel()])
            .and_then(|mesh| mesh.with_order(order))
            .expect("valid solid mesh");
        let stiffness = assemble_stiffness(&mesh);
        let elements: Vec<u32> = beam_nodes
            .windows(2)
            .flat_map(|pair| [pair[0] as u32, pair[1] as u32])
            .collect();
        let nodes: Vec<f64> = mesh.node_coordinates().iter().flatten().copied().collect();
        let beam_mesh = BeamMesh::new(
            &nodes,
            &elements,
            &[0.0, 1.0, 0.0].repeat(BEAM_ELEMENTS),
            &[0; BEAM_ELEMENTS],
            vec![square_section()],
            &[0; BEAM_ELEMENTS],
            vec![steel()],
        )
        .expect("valid beam mesh");
        let beam_stiffness = assemble_beam_stiffness(&beam_mesh);
        // The beam end that meets the solid: whichever lies on a solid end.
        let (joint, face) = if (beam[0] - solid[1]).abs() < (beam[1] - solid[0]).abs() {
            (beam_nodes[0], solid_ends[1].clone())
        } else {
            (beam_nodes[BEAM_ELEMENTS], solid_ends[0].clone())
        };
        let couplings = vec![Coupling {
            reference: joint,
            nodes: face,
            weights: Vec::new(),
            kind: CouplingKind::DistributingSurface,
        }];
        Self {
            mesh,
            stiffness,
            beam: beam_mesh,
            beam_stiffness,
            couplings,
            beam_nodes,
            solid_ends,
        }
    }

    /// Solid 0..15 mm, clamped at x = 0, and a beam 15..100 mm.
    fn cantilever(order: ElementOrder) -> Self {
        Self::new(0.0, [SOLID, LENGTH], [0.0, 0.0], order)
    }

    fn part(&self) -> MixedParts<'_> {
        MixedParts {
            shell: None,
            beam: Some(BeamPart {
                mesh: &self.beam,
                stiffness: &self.beam_stiffness,
            }),
        }
    }

    fn dofs(&self) -> usize {
        DOFS_PER_NODE * self.mesh.node_count()
    }

    fn tip(&self) -> usize {
        self.beam_nodes[BEAM_ELEMENTS]
    }

    /// The three translations of every vertex at x = 0.
    fn clamp(&self) -> (Vec<u32>, Vec<f64>) {
        let fixed: Vec<u32> = self.solid_ends[0]
            .iter()
            .flat_map(|&vertex| (0..3).map(move |axis| (DOFS_PER_NODE * vertex + axis) as u32))
            .collect();
        let values = vec![0.0; fixed.len()];
        (fixed, values)
    }

    /// Solve with `load` (Fx, Fy, Fz, Mx, My, Mz) at the beam tip; returns
    /// the six DOFs per node.
    fn solve_tip_load(&self, load: [f64; 6]) -> Vec<f64> {
        let (fixed, values) = self.clamp();
        let mut forces = vec![0.0; self.dofs()];
        forces[DOFS_PER_NODE * self.tip()..DOFS_PER_NODE * (self.tip() + 1)].copy_from_slice(&load);
        solve_mixed_static(
            &self.mesh,
            &self.stiffness,
            self.part(),
            &self.couplings,
            &fixed,
            &values,
            &forces,
            SETTINGS,
            amg(),
        )
        .expect("the beam/solid cantilever solves")
        .dofs
    }
}

/// The cantilever meshed as a solid throughout, on the same mesh size,
/// loaded through a distributing coupling over its tip face from a point at
/// the tip face's centre.
struct AllSolid {
    mesh: TetMesh,
    stiffness: CsrMatrix,
    clamp: Vec<usize>,
    tip_face: Vec<usize>,
    reference: usize,
}

impl AllSolid {
    fn new() -> Self {
        let (mut vertices, tets) = bar(0.0, LENGTH_CELLS);
        let clamp = on_plane(&vertices, 0.0);
        let tip_face = on_plane(&vertices, LENGTH);
        let reference = vertices.len();
        vertices.push([LENGTH, SIDE / 2.0, SIDE / 2.0]);
        let flat: Vec<f64> = vertices.iter().flatten().copied().collect();
        let mesh = TetMesh::new(&flat, &tets, &vec![0; tets.len() / 4], vec![steel()])
            .and_then(|mesh| mesh.with_order(ElementOrder::Quadratic))
            .expect("valid solid mesh");
        let stiffness = assemble_stiffness(&mesh);
        Self {
            mesh,
            stiffness,
            clamp,
            tip_face,
            reference,
        }
    }

    fn solve_tip_load(&self, load: [f64; 6]) -> Vec<f64> {
        let fixed: Vec<u32> = self
            .clamp
            .iter()
            .flat_map(|&vertex| (0..3).map(move |axis| (DOFS_PER_NODE * vertex + axis) as u32))
            .collect();
        let values = vec![0.0; fixed.len()];
        let mut forces = vec![0.0; DOFS_PER_NODE * self.mesh.node_count()];
        let at = DOFS_PER_NODE * self.reference;
        forces[at..at + DOFS_PER_NODE].copy_from_slice(&load);
        let couplings = [Coupling {
            reference: self.reference,
            nodes: self.tip_face.clone(),
            weights: Vec::new(),
            kind: CouplingKind::DistributingSurface,
        }];
        solve_coupled_static(
            &self.mesh,
            &self.stiffness,
            &couplings,
            &fixed,
            &values,
            &forces,
            SETTINGS,
            PreconditionerChoice::SmoothedAggregation(AmgSettings::default()),
        )
        .expect("the all-solid cantilever solves")
        .dofs
    }
}

fn relative(actual: f64, expected: f64) -> f64 {
    (actual - expected).abs() / expected.abs()
}

#[test]
fn beam_solid_cantilever_matches_the_all_solid_one_within_one_percent() {
    let hybrid = BeamSolid::cantilever(ElementOrder::Quadratic);
    let solid = AllSolid::new();
    // (load, DOF it moves): a tip shear along y, an axial force, a torque.
    let cases: [(&str, [f64; 6], usize); 3] = [
        ("tip shear", [0.0, 100.0, 0.0, 0.0, 0.0, 0.0], 1),
        ("tip axial force", [1000.0, 0.0, 0.0, 0.0, 0.0, 0.0], 0),
        ("tip torque", [0.0, 0.0, 0.0, 10_000.0, 0.0, 0.0], 3),
    ];
    for (name, load, dof) in cases {
        let beam_tip = hybrid.solve_tip_load(load)[DOFS_PER_NODE * hybrid.tip() + dof];
        let solid_tip = solid.solve_tip_load(load)[DOFS_PER_NODE * solid.reference + dof];
        let error = relative(beam_tip, solid_tip);
        println!("{name}: beam/solid {beam_tip:.6e}, all solid {solid_tip:.6e}, {error:.3e}");
        assert!(
            error < 0.01,
            "{name}: the beam/solid tip moves {beam_tip}, the all-solid tip {solid_tip} \
             ({:.2} % apart)",
            100.0 * error
        );
    }
}

/// The clamp's reactions, from the solve's reduction, against the applied
/// load: Σ R + F = 0 and Σ x × R + `x_tip` × F + M = 0.
fn assert_balanced(
    reactions: &[f64],
    held: &[usize],
    points: &[[f64; 3]],
    load_point: [f64; 3],
    load: [f64; 6],
) {
    let mut force = [load[0], load[1], load[2]];
    let mut moment = [
        load[3] + load_point[1] * load[2] - load_point[2] * load[1],
        load[4] + load_point[2] * load[0] - load_point[0] * load[2],
        load[5] + load_point[0] * load[1] - load_point[1] * load[0],
    ];
    for &node in held {
        let reaction = &reactions[DOFS_PER_NODE * node..DOFS_PER_NODE * (node + 1)];
        let [along_x, along_y, along_z] = points[node];
        for axis in 0..3 {
            force[axis] += reaction[axis];
            moment[axis] += reaction[3 + axis];
        }
        moment[0] += along_y * reaction[2] - along_z * reaction[1];
        moment[1] += along_z * reaction[0] - along_x * reaction[2];
        moment[2] += along_x * reaction[1] - along_y * reaction[0];
    }
    println!("out of balance: force {force:?} N, moment {moment:?} N·mm");
    let force_scale = load[..3].iter().map(|value| value.abs()).sum::<f64>();
    let moment_scale =
        LENGTH * force_scale + load[3..].iter().map(|value| value.abs()).sum::<f64>();
    for axis in 0..3 {
        assert!(
            force[axis].abs() < 1e-8 * force_scale,
            "force {axis} is out of balance by {}",
            force[axis]
        );
        assert!(
            moment[axis].abs() < 1e-8 * moment_scale,
            "moment {axis} is out of balance by {}",
            moment[axis]
        );
    }
}

#[test]
fn the_joint_carries_all_six_section_forces_to_the_clamp() {
    for order in [ElementOrder::Linear, ElementOrder::Quadratic] {
        let hybrid = BeamSolid::cantilever(order);
        let load = [30.0, -20.0, 50.0, 700.0, -400.0, 900.0];
        let (fixed, values) = hybrid.clamp();
        let mut forces = vec![0.0; hybrid.dofs()];
        let tip = DOFS_PER_NODE * hybrid.tip();
        forces[tip..tip + DOFS_PER_NODE].copy_from_slice(&load);
        let prepared = prepare_mixed_static(
            &hybrid.mesh,
            &hybrid.stiffness,
            hybrid.part(),
            &hybrid.couplings,
            &fixed,
            &values,
            &forces,
            amg(),
        )
        .expect("the load case is valid");
        let dofs = hybrid.solve_tip_load(load);
        let reactions = prepared
            .reduction
            .mixed_reactions(&hybrid.stiffness, &[&hybrid.beam_stiffness], &dofs, &forces)
            .expect("reactions");
        // On a quadratic mesh the clamp holds the face's edge nodes too.
        let held = on_plane(hybrid.mesh.node_coordinates(), 0.0);
        assert_balanced(
            &reactions,
            &held,
            hybrid.mesh.node_coordinates(),
            [LENGTH, SIDE / 2.0, SIDE / 2.0],
            load,
        );
    }
}

#[test]
fn a_clamp_on_a_beam_end_fixes_all_six_dofs_of_its_end_node() {
    // The beam at the clamp, 0..85 mm, and the solid at the tip.
    let model = BeamSolid::new(
        LENGTH - SOLID,
        [0.0, LENGTH - SOLID],
        [0.0, 0.0],
        ElementOrder::Linear,
    );
    let end = model.beam_nodes[0];
    let fixed: Vec<u32> = (0..DOFS_PER_NODE)
        .map(|component| (DOFS_PER_NODE * end + component) as u32)
        .collect();
    let values = vec![0.0; DOFS_PER_NODE];
    // A tip shear and an axial force spread over the solid's tip face.
    let tip = &model.solid_ends[1];
    let total = [200.0, 0.0, -100.0];
    let mut forces = vec![0.0; model.dofs()];
    for &vertex in tip {
        for axis in 0..3 {
            forces[DOFS_PER_NODE * vertex + axis] = total[axis] / tip.len() as f64;
        }
    }
    let prepared = prepare_mixed_static(
        &model.mesh,
        &model.stiffness,
        model.part(),
        &model.couplings,
        &fixed,
        &values,
        &forces,
        amg(),
    )
    .expect("the load case is valid");
    let dofs = solve_mixed_static(
        &model.mesh,
        &model.stiffness,
        model.part(),
        &model.couplings,
        &fixed,
        &values,
        &forces,
        SETTINGS,
        amg(),
    )
    .expect("the cantilever solves")
    .dofs;
    assert!(
        dofs[DOFS_PER_NODE * end..DOFS_PER_NODE * (end + 1)]
            .iter()
            .all(|&value| value == 0.0),
        "the clamped end node moves: {:?}",
        &dofs[DOFS_PER_NODE * end..DOFS_PER_NODE * (end + 1)]
    );
    // The tip moves, so the clamp is all that holds the model.
    assert!(dofs[DOFS_PER_NODE * tip[0]].abs() > 0.0);
    let reactions = prepared
        .reduction
        .mixed_reactions(&model.stiffness, &[&model.beam_stiffness], &dofs, &forces)
        .expect("reactions");
    // The whole load acts at the tip face's centroid, x = 100.
    assert_balanced(
        &reactions,
        &[end],
        model.mesh.node_coordinates(),
        [LENGTH, SIDE / 2.0, SIDE / 2.0],
        [total[0], total[1], total[2], 0.0, 0.0, 0.0],
    );
}

fn refusal(model: &BeamSolid) -> String {
    let (fixed, values) = model.clamp();
    let forces = vec![0.0; model.dofs()];
    let error = prepare_mixed_static(
        &model.mesh,
        &model.stiffness,
        model.part(),
        &model.couplings,
        &fixed,
        &values,
        &forces,
        amg(),
    )
    .err()
    .expect("a joint off the face's centroid or inside the beam is refused");
    let FemError::Coupling { coupling, reason } = error else {
        unreachable!("refused for another reason: {error}");
    };
    assert_eq!(coupling, 0);
    reason
}

#[test]
fn a_beam_end_off_the_face_centroid_is_refused() {
    // The beam axis 0.5 mm off the centroid of the 10 × 10 face.
    let off_axis = BeamSolid::new(0.0, [SOLID, LENGTH], [0.5, 0.0], ElementOrder::Linear);
    let reason = refusal(&off_axis);
    assert!(reason.contains("off the beam axis"), "{reason}");
    // On the axis, but 1 mm short of the face: a gap.
    let gap = BeamSolid::new(0.0, [SOLID + 1.0, LENGTH], [0.0, 0.0], ElementOrder::Linear);
    let reason = refusal(&gap);
    assert!(reason.contains("from the face"), "{reason}");
}

#[test]
fn a_shell_coupling_without_shell_facets_is_refused() {
    let mut model = BeamSolid::cantilever(ElementOrder::Linear);
    model.couplings[0].kind = CouplingKind::RelaxedMpc { relaxation: 1.0 };
    let reason = refusal(&model);
    assert!(reason.contains("no shell elements"), "{reason}");
}

#[test]
fn a_joint_at_a_node_inside_the_beam_is_refused() {
    let mut model = BeamSolid::cantilever(ElementOrder::Linear);
    // Move the joint to the beam's second node, which two elements share.
    model.couplings[0].reference = model.beam_nodes[1];
    let reason = refusal(&model);
    assert!(reason.contains("end"), "{reason}");
}

#[test]
fn a_malformed_beam_joint_is_refused_not_a_panic() {
    let mut model = BeamSolid::cantilever(ElementOrder::Linear);
    let nodes = model.mesh.node_count();
    // A coupled node out of range, then weights that do not match the nodes.
    model.couplings[0].nodes.push(nodes);
    assert!(refusal(&model).contains("out of range"));
    model.couplings[0].nodes.pop();
    model.couplings[0].kind = CouplingKind::Distributing;
    model.couplings[0].weights = vec![1.0];
    assert!(refusal(&model).contains("weights"));
}

#[test]
fn a_beams_ends_are_the_nodes_one_element_uses_with_the_outward_axis() {
    let vertices = [
        [0.0, 0.0, 0.0],
        [10.0, 0.0, 0.0],
        [20.0, 0.0, 0.0],
        [5.0, 5.0, 5.0],
    ];
    let ends = beam_ends(&vertices, &[[0, 1], [1, 2]]).expect("valid beams");
    assert_eq!(
        ends,
        vec![
            BeamEnd {
                vertex: 0,
                element: 0,
                outward: [-1.0, 0.0, 0.0]
            },
            BeamEnd {
                vertex: 2,
                element: 1,
                outward: [1.0, 0.0, 0.0]
            },
        ]
    );
    assert!(beam_ends(&vertices, &[[0, 4]]).is_err());
    assert!(beam_ends(&vertices, &[[1, 1]]).is_err());
}
