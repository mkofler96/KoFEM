// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A beam cut into a thin-walled tube: the joint must pass the beam's shear
//! force and torque into the solid as they run inside a beam, not spread
//! evenly over the face, which folds the tube's walls and makes the joint
//! far too soft.
//!
//! The model is a 50 × 50 × 3 mm steel tube, 450 mm long and clamped at one
//! end: solid, beam, solid, 150 mm each, against the same tube meshed as a
//! solid throughout. Clamp and loaded face are the same in both and three
//! widths from the nearest joint, so what differs is the beam and its two
//! joints. Quadratic tetrahedra, one across the wall.

#![allow(
    clippy::expect_used,
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    reason = "test fixtures: small structured meshes whose indices fit any integer type, \
              and a fixture that fails to build should abort the test"
)]

mod cross_section_support;
#[path = "support/kuhn.rs"]
mod kuhn;

use kofem_fem::beam::{assemble_beam_stiffness, BeamMesh, BeamSection};
use kofem_fem::{
    assemble_stiffness, prepare_mixed_static, solve_mixed_static, AmgSettings, BeamPart,
    CgSettings, Coupling, CouplingKind, CsrMatrix, ElementOrder, FemError, Isotropic, MixedParts,
    MixedPreconditioner, PreconditionerChoice, StoppingRule, TetMesh, DOFS_PER_NODE,
};
use kuhn::KUHN;

const YOUNG: f64 = 210_000.0;
const POISSON: f64 = 0.3;
const PART: f64 = 150.0;
/// Slices along each 150 mm solid part.
const SLICES: usize = 12;
const BEAM_ELEMENTS: usize = 10;

const SETTINGS: CgSettings = CgSettings {
    relative_tolerance: 1e-9,
    max_iterations: 20_000,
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

/// A section on a grid of lines along y and z, of which only the cells
/// `kept` says are filled.
struct Grid {
    lines: Vec<f64>,
    kept: fn(usize, usize, usize) -> bool,
}

/// The 50 × 50 × 3 mm tube: four cells along each side between its corners.
fn tube() -> Grid {
    let mut lines = vec![-25.0];
    lines.extend((0..=4).map(|step| -22.0 + 11.0 * f64::from(step)));
    lines.push(25.0);
    Grid {
        lines,
        kept: |row, column, last| row == 0 || column == 0 || row == last || column == last,
    }
}

/// A solid 50 × 50 mm bar, four cells each way.
fn bar() -> Grid {
    Grid {
        lines: (0..=4).map(|step| -25.0 + 12.5 * f64::from(step)).collect(),
        kept: |_, _, _| true,
    }
}

impl Grid {
    fn is_kept(&self, along_y: usize, along_z: usize) -> bool {
        (self.kept)(along_y, along_z, self.lines.len() - 2)
    }

    /// The beam's section, computed on the same grid with each cell split
    /// into two triangles.
    fn section(&self) -> BeamSection {
        let count = self.lines.len();
        let mut vertex = vec![u32::MAX; count * count];
        let mut points = Vec::new();
        let mut triangles = Vec::new();
        for row in 0..count - 1 {
            for column in 0..count - 1 {
                if !self.is_kept(row, column) {
                    continue;
                }
                let corners = [
                    [row, column],
                    [row + 1, column],
                    [row + 1, column + 1],
                    [row, column + 1],
                ]
                .map(|[row, column]| {
                    let slot = &mut vertex[row * count + column];
                    if *slot == u32::MAX {
                        *slot = (points.len() / 2) as u32;
                        points.extend([self.lines[row], self.lines[column]]);
                    }
                    *slot
                });
                let [first, second, third, fourth] = corners;
                triangles.extend([first, second, third, first, third, fourth]);
            }
        }
        let section = cross_section_support::Section { points, triangles };
        BeamSection::from_properties(0, &section.properties(POISSON)).expect("valid section")
    }

    /// Append the solid from x = `start` over `slices` slices of `step`.
    fn extrude(
        &self,
        start: f64,
        slices: usize,
        step: f64,
        vertices: &mut Vec<[f64; 3]>,
        tets: &mut Vec<u32>,
    ) {
        let count = self.lines.len();
        let mut index = vec![u32::MAX; (slices + 1) * count * count];
        for slice in 0..slices {
            for row in 0..count - 1 {
                for column in 0..count - 1 {
                    if !self.is_kept(row, column) {
                        continue;
                    }
                    let corners: [u32; 8] = std::array::from_fn(|bits| {
                        let at = [
                            slice + (bits & 1),
                            row + ((bits >> 1) & 1),
                            column + ((bits >> 2) & 1),
                        ];
                        let slot = &mut index[(at[0] * count + at[1]) * count + at[2]];
                        if *slot == u32::MAX {
                            *slot = vertices.len() as u32;
                            vertices.push([
                                start + step * at[0] as f64,
                                self.lines[at[1]],
                                self.lines[at[2]],
                            ]);
                        }
                        *slot
                    });
                    for tet in KUHN {
                        tets.extend(tet.map(|corner| corners[corner]));
                    }
                }
            }
        }
    }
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

/// The corners of the solid's triangles on the plane x = `plane`, three for
/// each, where the solid ends there.
fn face_on_plane(vertices: &[[f64; 3]], tets: &[u32], plane: f64) -> Vec<usize> {
    let on = on_plane(vertices, plane);
    tets.as_chunks::<4>()
        .0
        .iter()
        .filter_map(|tet| {
            let corners: Vec<usize> = tet
                .iter()
                .map(|&corner| corner as usize)
                .filter(|corner| on.contains(corner))
                .collect();
            (corners.len() == 3).then_some(corners)
        })
        .flatten()
        .collect()
}

struct Model {
    mesh: TetMesh,
    stiffness: CsrMatrix,
    beam: Option<(BeamMesh, CsrMatrix)>,
    couplings: Vec<Coupling>,
    clamp: Vec<usize>,
    tip: usize,
}

impl Model {
    /// The tube or bar, 450 mm long, its middle third a beam joined by
    /// `joint`, or solid throughout.
    fn new(grid: &Grid, joint: Option<CouplingKind>, order: ElementOrder) -> Self {
        Self::turned(grid, joint, order, std::convert::identity)
    }

    /// [`Self::new`], each point moved by the rotation `turn`.
    fn turned(
        grid: &Grid,
        joint: Option<CouplingKind>,
        order: ElementOrder,
        turn: fn([f64; 3]) -> [f64; 3],
    ) -> Self {
        let step = PART / SLICES as f64;
        let mut vertices = Vec::new();
        let mut tets = Vec::new();
        let mut axis = Vec::new();
        if joint.is_some() {
            grid.extrude(0.0, SLICES, step, &mut vertices, &mut tets);
            grid.extrude(2.0 * PART, SLICES, step, &mut vertices, &mut tets);
        } else {
            grid.extrude(0.0, 3 * SLICES, step, &mut vertices, &mut tets);
        }
        let [clamp, end] = [0.0, 3.0].map(|part| on_plane(&vertices, part * PART));
        let [near, far] = [1.0, 2.0].map(|part| face_on_plane(&vertices, &tets, part * PART));
        let tip = vertices.len();
        vertices.push([3.0 * PART, 0.0, 0.0]);
        if joint.is_some() {
            for element in 0..=BEAM_ELEMENTS {
                axis.push(vertices.len() as u32);
                vertices.push([
                    PART + PART * element as f64 / BEAM_ELEMENTS as f64,
                    0.0,
                    0.0,
                ]);
            }
        }
        let flat: Vec<f64> = vertices.iter().copied().flat_map(turn).collect();
        let mesh = TetMesh::new(&flat, &tets, &vec![0; tets.len() / 4], vec![steel()])
            .and_then(|mesh| mesh.with_order(order))
            .expect("valid solid mesh");
        let mut couplings = vec![Coupling {
            reference: tip,
            nodes: end,
            weights: Vec::new(),
            kind: CouplingKind::DistributingSurface,
        }];
        let beam = joint.map(|kind| {
            for (reference, nodes) in [(axis[0], near), (axis[BEAM_ELEMENTS], far)] {
                couplings.push(Coupling {
                    reference: reference as usize,
                    nodes,
                    weights: Vec::new(),
                    kind,
                });
            }
            let nodes: Vec<f64> = mesh.node_coordinates().iter().flatten().copied().collect();
            let elements: Vec<u32> = axis.windows(2).flatten().copied().collect();
            let beam = BeamMesh::new(
                &nodes,
                &elements,
                &turn([0.0, 1.0, 0.0]).repeat(BEAM_ELEMENTS),
                &[0; BEAM_ELEMENTS],
                vec![grid.section()],
                &[0; BEAM_ELEMENTS],
                vec![steel()],
            )
            .expect("valid beam mesh");
            let stiffness = assemble_beam_stiffness(&beam);
            (beam, stiffness)
        });
        let stiffness = assemble_stiffness(&mesh);
        Self {
            mesh,
            stiffness,
            beam,
            couplings,
            clamp,
            tip,
        }
    }

    fn parts(&self) -> MixedParts<'_> {
        MixedParts {
            shell: None,
            beam: self
                .beam
                .as_ref()
                .map(|(mesh, stiffness)| BeamPart { mesh, stiffness }),
        }
    }

    fn fixed(&self) -> Vec<u32> {
        self.clamp
            .iter()
            .flat_map(|&vertex| (0..3).map(move |axis| (DOFS_PER_NODE * vertex + axis) as u32))
            .collect()
    }

    /// How far the tip moves along `component` under a unit load along it.
    fn give(&self, component: usize) -> f64 {
        let fixed = self.fixed();
        let mut forces = vec![0.0; DOFS_PER_NODE * self.mesh.node_count()];
        let dof = DOFS_PER_NODE * self.tip + component;
        forces[dof] = 1.0;
        solve_mixed_static(
            &self.mesh,
            &self.stiffness,
            self.parts(),
            &self.couplings,
            &fixed,
            &vec![0.0; fixed.len()],
            &forces,
            SETTINGS,
            amg(),
        )
        .expect("the model solves")
        .dofs[dof]
    }

    fn refusal(&self) -> String {
        let fixed = self.fixed();
        let error = prepare_mixed_static(
            &self.mesh,
            &self.stiffness,
            self.parts(),
            &self.couplings,
            &fixed,
            &vec![0.0; fixed.len()],
            &vec![0.0; DOFS_PER_NODE * self.mesh.node_count()],
            amg(),
        )
        .err()
        .expect("the joint is refused");
        let FemError::Coupling { reason, .. } = error else {
            unreachable!("refused for another reason: {error}");
        };
        reason
    }
}

const LOADS: [(&str, usize); 4] = [("pull", 0), ("shear", 1), ("twist", 3), ("bending", 5)];

/// The largest error of the solid–beam–solid model against the solid one.
fn worst_error(grid: &Grid, joint: CouplingKind) -> f64 {
    let whole = Model::new(grid, None, ElementOrder::Quadratic);
    let joined = Model::new(grid, Some(joint), ElementOrder::Quadratic);
    LOADS
        .into_iter()
        .map(|(name, component)| {
            let [solid, mixed] = [&whole, &joined].map(|model| model.give(component));
            let error = mixed / solid - 1.0;
            println!(
                "{name}: solid {solid:.5e}, with a beam {mixed:.5e}, {:+.2} %",
                100.0 * error
            );
            error.abs()
        })
        .fold(0.0, f64::max)
}

#[test]
fn a_beam_in_a_thin_walled_tube_is_as_stiff_as_the_tube() {
    let error = worst_error(&tube(), CouplingKind::BeamSection);
    assert!(error < 0.01, "{:.2} % off the solid tube", 100.0 * error);
}

#[test]
fn a_beam_in_a_solid_bar_is_as_stiff_as_the_bar() {
    let error = worst_error(&bar(), CouplingKind::BeamSection);
    assert!(error < 0.01, "{:.2} % off the solid bar", 100.0 * error);
}

/// A turn that leaves no axis of the model along a world axis.
fn tilted([along, across, up]: [f64; 3]) -> [f64; 3] {
    let [(sin_yaw, cos_yaw), (sin_pitch, cos_pitch)] = [0.5_f64, 0.3].map(f64::sin_cos);
    let [ahead, across] = [
        cos_yaw * along - sin_yaw * across,
        sin_yaw * along + cos_yaw * across,
    ];
    [
        cos_pitch * ahead + sin_pitch * up,
        across,
        cos_pitch * up - sin_pitch * ahead,
    ]
}

/// The six loads at the tip arrive at the clamp whole: the joints pass every
/// section force and its lever arm on. On both element orders, and for a
/// beam that lies along no world axis.
#[test]
fn the_section_joint_carries_all_six_section_forces_to_the_clamp() {
    for turn in [std::convert::identity, tilted] {
        for order in [ElementOrder::Linear, ElementOrder::Quadratic] {
            let model = Model::turned(&tube(), Some(CouplingKind::BeamSection), order, turn);
            expect_balance(&model);
        }
    }
}

fn expect_balance(model: &Model) {
    let fixed = model.fixed();
    let values = vec![0.0; fixed.len()];
    let load = [300.0, -200.0, 500.0, 7e3, -4e3, 9e3];
    let mut forces = vec![0.0; DOFS_PER_NODE * model.mesh.node_count()];
    let tip = DOFS_PER_NODE * model.tip;
    forces[tip..tip + DOFS_PER_NODE].copy_from_slice(&load);
    let prepared = prepare_mixed_static(
        &model.mesh,
        &model.stiffness,
        model.parts(),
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
        model.parts(),
        &model.couplings,
        &fixed,
        &values,
        &forces,
        CgSettings {
            relative_tolerance: 1e-12,
            ..SETTINGS
        },
        amg(),
    )
    .expect("the model solves")
    .dofs;
    let (_, beam_stiffness) = model.beam.as_ref().expect("the model has a beam");
    let reactions = prepared
        .reduction
        .mixed_reactions(&model.stiffness, &[beam_stiffness], &dofs, &forces)
        .expect("reactions");
    // Forces and their moments about the origin, over every node: only the
    // clamp's react.
    let mut sums = [0.0; DOFS_PER_NODE];
    let points = model.mesh.node_coordinates();
    let loads = [(points[model.tip], load)];
    let held = points.iter().copied();
    for (point, at) in held
        .zip(reactions.as_chunks::<DOFS_PER_NODE>().0.iter().copied())
        .chain(loads)
    {
        for axis in 0..3 {
            let [next, last] = [(axis + 1) % 3, (axis + 2) % 3];
            sums[axis] += at[axis];
            sums[3 + axis] += at[3 + axis] + point[next] * at[last] - point[last] * at[next];
        }
    }
    for (component, out_of_balance) in sums.into_iter().enumerate() {
        let scale = if component < 3 { 500.0 } else { 1500.0 * PART };
        assert!(
            out_of_balance.abs() < 1e-8 * scale,
            "{:?}: component {component} is out of balance by {out_of_balance}",
            model.mesh.order()
        );
    }
}

#[test]
fn a_section_joint_that_is_no_beam_end_on_a_flat_face_across_it_is_refused() {
    let kind = CouplingKind::BeamSection;
    let mut model = Model::new(&tube(), Some(kind), ElementOrder::Linear);
    // The tip's reference point is no beam end.
    let at_tip = model.couplings[0].clone();
    model.couplings[0].kind = kind;
    model.couplings[0].nodes = model.couplings[2].nodes.clone();
    assert!(model.refusal().contains("no beam ends"));
    model.couplings[0] = at_tip;
    // The wrong solid's face: 150 mm away.
    let far = model.couplings[2].nodes.clone();
    let near = std::mem::replace(&mut model.couplings[1].nodes, far);
    assert!(model.refusal().contains("from the face"));
    // A face along the beam, not across it: the tube's side at y = 25.
    let points = model.mesh.node_coordinates();
    let top: Vec<usize> = model
        .mesh
        .tets()
        .iter()
        .flat_map(|tet| {
            [[0, 1, 2], [0, 1, 3], [0, 2, 3], [1, 2, 3]].map(|face| face.map(|k| tet[k]))
        })
        .map(|face| face.map(|corner| corner as usize))
        .filter(|face| {
            face.iter().all(|&corner| {
                let [along, across, _] = points[corner];
                across > 24.9 && along < PART + 1.0
            })
        })
        .flatten()
        .collect();
    model.couplings[1].nodes = top;
    assert!(model.refusal().contains("across the beam axis"));
    // Half the face: its centroid is off the beam's axis.
    let half: Vec<usize> = near
        .as_chunks::<3>()
        .0
        .iter()
        .filter(|face| {
            let points = model.mesh.node_coordinates();
            face.iter().all(|&corner| points[corner][1] >= 0.0)
        })
        .flatten()
        .copied()
        .collect();
    model.couplings[1].nodes = half;
    assert!(model.refusal().contains("off the beam axis"));
    // No triangle of the boundary, corners left over, and no face at all.
    model.couplings[1].nodes = vec![usize::MAX; 3];
    assert!(model.refusal().contains("out of range"));
    model.couplings[1].nodes = vec![near[0], near[1], model.tip];
    assert!(model.refusal().contains("not on the solid's boundary"));
    model.couplings[1].nodes = near[..4].to_vec();
    assert!(model.refusal().contains("three corners"));
    model.couplings[1].nodes = Vec::new();
    assert!(model.refusal().contains("no triangles"));
}
