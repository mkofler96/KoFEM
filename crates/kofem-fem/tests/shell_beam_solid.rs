// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Shells, beams and solids in one model: a solid bar clamped at x = 0, a
//! beam from its free face to a shell end plate, each beam end joined by a
//! distributing coupling (RBE3) over the face it meets — the solid's end
//! face, and the plate's facets. It is how a screw joins a sheet-metal part
//! to a solid one.
//!
//! The plate is held only by its coupling, so statics fixes what the beam
//! carries: the whole load on the plate. A Timoshenko element is exact in
//! tension and torsion, so the stretch and the twist between the beam's ends
//! are F·L/(E·A) and T·L/(G·J) whatever the solid and the plate do.

#![allow(
    clippy::expect_used,
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    reason = "test fixtures: small structured meshes whose indices fit any integer type, \
              and a fixture that fails to build should abort the test"
)]

#[allow(
    dead_code,
    reason = "this suite takes only the Kuhn split from the shared fixtures"
)]
mod support;

use kofem_fem::beam::{assemble_beam_stiffness, BeamMesh, BeamSection, SecondMoments};
use kofem_fem::{
    assemble_shell_stiffness, assemble_stiffness, solve_mixed_static, AmgSettings, BeamPart,
    CgSettings, CoupledSolution, Coupling, CouplingKind, ElementOrder, FemError, Isotropic,
    MixedParts, MixedPreconditioner, PreconditionerChoice, ShellMesh, ShellPart, StoppingRule,
    TetMesh, DOFS_PER_NODE,
};
use support::KUHN;

const YOUNG: f64 = 210_000.0;
const POISSON: f64 = 0.3;
/// The bar's square section, its cells and their size.
const SIDE: f64 = 10.0;
const CELLS_ACROSS: usize = 4;
const BAR_CELLS: usize = 6;
const CELL: f64 = 2.5;
/// The beam: from the bar's end face to the plate, on the bar's axis.
const BEAM_START: f64 = BAR_CELLS as f64 * CELL;
const BEAM_END: f64 = 60.0;
const BEAM_ELEMENTS: usize = 9;
/// A round section of diameter 8 mm.
const DIAMETER: f64 = 8.0;
/// The plate: 20 × 20 mm about the axis, in five cells each way, so no
/// plate node lies on the axis where the beam ends.
const PLATE: f64 = 20.0;
const PLATE_CELLS: usize = 5;
const PLATE_THICKNESS: f64 = 4.0;

const SETTINGS: CgSettings = CgSettings {
    relative_tolerance: 1e-12,
    max_iterations: 50_000,
    stopping: StoppingRule::ResidualNorm,
};

fn steel() -> Isotropic {
    Isotropic::new(0, YOUNG, POISSON).expect("valid material")
}

fn round_section() -> BeamSection {
    let radius = DIAMETER / 2.0;
    let area = std::f64::consts::PI * radius * radius;
    let inertia = area * radius * radius / 4.0;
    BeamSection::new(
        0,
        area,
        SecondMoments {
            iy: inertia,
            iz: inertia,
            iyz: 0.0,
        },
        2.0 * inertia,
        Some([0.9 * area, 0.9 * area]),
    )
    .expect("valid section")
}

/// The bar, the beam and the plate over one node pool, with the couplings
/// of both beam ends.
struct Model {
    mesh: TetMesh,
    shell: ShellMesh,
    beam: BeamMesh,
    couplings: Vec<Coupling>,
    clamped: Vec<usize>,
    plate: Vec<usize>,
    beam_ends: [usize; 2],
}

const AXIS: [f64; 2] = [SIDE / 2.0, SIDE / 2.0];

/// The bar's vertices and Kuhn tetrahedra, and its vertices at x = 0 and
/// at its free end.
fn bar(points: &mut Vec<[f64; 3]>) -> (Vec<u32>, [Vec<usize>; 2]) {
    let first = points.len();
    let across = CELLS_ACROSS + 1;
    let node = |ix: usize, iy: usize, iz: usize| first + ix + (BAR_CELLS + 1) * (iy + across * iz);
    let spacing = SIDE / CELLS_ACROSS as f64;
    for iz in 0..across {
        for iy in 0..across {
            for ix in 0..=BAR_CELLS {
                points.push([CELL * ix as f64, spacing * iy as f64, spacing * iz as f64]);
            }
        }
    }
    let mut tets = Vec::new();
    for iz in 0..CELLS_ACROSS {
        for iy in 0..CELLS_ACROSS {
            for ix in 0..BAR_CELLS {
                let corner = |bits: usize| {
                    node(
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
    let face = |ix: usize| -> Vec<usize> {
        (0..across)
            .flat_map(|iz| (0..across).map(move |iy| node(ix, iy, iz)))
            .collect()
    };
    (tets, [face(0), face(BAR_CELLS)])
}

/// The plate's nodes, square about the axis at x = `BEAM_END`, and its
/// facets, two per cell.
fn plate(points: &mut Vec<[f64; 3]>) -> (Vec<usize>, Vec<u32>) {
    let first = points.len();
    let step = PLATE / PLATE_CELLS as f64;
    for i in 0..=PLATE_CELLS {
        for j in 0..=PLATE_CELLS {
            points.push([
                BEAM_END,
                AXIS[0] - PLATE / 2.0 + step * i as f64,
                AXIS[1] - PLATE / 2.0 + step * j as f64,
            ]);
        }
    }
    let node = |i: usize, j: usize| first + i * (PLATE_CELLS + 1) + j;
    let mut triangles = Vec::new();
    for i in 0..PLATE_CELLS {
        for j in 0..PLATE_CELLS {
            let corners = [
                node(i, j),
                node(i + 1, j),
                node(i + 1, j + 1),
                node(i, j + 1),
            ];
            for facet in [[0, 1, 2], [0, 2, 3]] {
                triangles.extend(facet.map(|corner| corners[corner] as u32));
            }
        }
    }
    ((first..points.len()).collect(), triangles)
}

impl Model {
    fn new(order: ElementOrder) -> Self {
        let mut points: Vec<[f64; 3]> = Vec::new();
        let (tets, [clamped, bar_end]) = bar(&mut points);

        let first_beam = points.len();
        for step in 0..=BEAM_ELEMENTS {
            let along = step as f64 / BEAM_ELEMENTS as f64;
            points.push([
                BEAM_START + (BEAM_END - BEAM_START) * along,
                AXIS[0],
                AXIS[1],
            ]);
        }
        let beam_nodes: Vec<usize> = (first_beam..points.len()).collect();

        let (plate, triangles) = plate(&mut points);

        let flat: Vec<f64> = points.iter().flatten().copied().collect();
        let mesh = TetMesh::new(&flat, &tets, &vec![0; tets.len() / 4], vec![steel()])
            .and_then(|mesh| mesh.with_order(order))
            .expect("valid solid mesh");
        // Shells and beams are built over the solid mesh's nodes: on a
        // quadratic mesh its edge nodes follow the vertices.
        let nodes: Vec<f64> = mesh.node_coordinates().iter().flatten().copied().collect();
        let facets = triangles.len() / 3;
        let shell = ShellMesh::new(
            &nodes,
            &triangles,
            &vec![PLATE_THICKNESS; facets],
            &vec![0; facets],
            vec![steel()],
        )
        .expect("valid shell mesh");
        let elements: Vec<u32> = beam_nodes
            .windows(2)
            .flat_map(|pair| [pair[0] as u32, pair[1] as u32])
            .collect();
        let beam = BeamMesh::new(
            &nodes,
            &elements,
            &[0.0, 1.0, 0.0].repeat(BEAM_ELEMENTS),
            &[0; BEAM_ELEMENTS],
            vec![round_section()],
            &[0; BEAM_ELEMENTS],
            vec![steel()],
        )
        .expect("valid beam mesh");
        let beam_ends = [beam_nodes[0], beam_nodes[BEAM_ELEMENTS]];
        let couplings = vec![
            Coupling {
                reference: beam_ends[0],
                nodes: bar_end,
                weights: Vec::new(),
                kind: CouplingKind::DistributingSurface,
            },
            Coupling {
                reference: beam_ends[1],
                nodes: plate.clone(),
                weights: Vec::new(),
                kind: CouplingKind::DistributingSurface,
            },
        ];
        Self {
            mesh,
            shell,
            beam,
            couplings,
            clamped,
            plate,
            beam_ends,
        }
    }

    /// Solve with `load(point)` the force on each plate node.
    fn solve(
        &self,
        load: impl Fn([f64; 3]) -> [f64; 3],
        preconditioner: MixedPreconditioner,
    ) -> Result<CoupledSolution, FemError> {
        let stiffness = assemble_stiffness(&self.mesh);
        let shell_stiffness = assemble_shell_stiffness(&self.shell);
        let beam_stiffness = assemble_beam_stiffness(&self.beam);
        let mut fixed = Vec::new();
        for &node in &self.clamped {
            for component in 0..3 {
                fixed.push((DOFS_PER_NODE * node + component) as u32);
            }
        }
        let values = vec![0.0; fixed.len()];
        let mut forces = vec![0.0; DOFS_PER_NODE * self.mesh.node_count()];
        let points = self.mesh.node_coordinates();
        for &node in &self.plate {
            for (component, value) in load(points[node]).into_iter().enumerate() {
                forces[DOFS_PER_NODE * node + component] = value;
            }
        }
        solve_mixed_static(
            &self.mesh,
            &stiffness,
            MixedParts {
                shell: Some(ShellPart {
                    mesh: &self.shell,
                    stiffness: &shell_stiffness,
                }),
                beam: Some(BeamPart {
                    mesh: &self.beam,
                    stiffness: &beam_stiffness,
                }),
            },
            &self.couplings,
            &fixed,
            &values,
            &forces,
            SETTINGS,
            preconditioner,
        )
    }

    /// DOF `component` of the beam's plate end minus that of its solid end.
    fn across_beam(&self, solution: &CoupledSolution, component: usize) -> f64 {
        let [start, end] = self.beam_ends;
        solution.dofs[DOFS_PER_NODE * end + component]
            - solution.dofs[DOFS_PER_NODE * start + component]
    }
}

fn preconditioners() -> [MixedPreconditioner; 2] {
    [
        MixedPreconditioner::IncompleteCholesky,
        MixedPreconditioner::Choice(PreconditionerChoice::SmoothedAggregation(
            AmgSettings::default(),
        )),
    ]
}

fn relative(actual: f64, expected: f64) -> f64 {
    (actual - expected).abs() / expected.abs()
}

const FORCE: f64 = 1000.0;
const TORQUE: f64 = 20_000.0;
const LENGTH: f64 = BEAM_END - BEAM_START;

#[test]
fn a_beam_carries_a_shell_plates_pull_into_a_solid() {
    let plate_nodes = ((PLATE_CELLS + 1) * (PLATE_CELLS + 1)) as f64;
    let expected = FORCE * LENGTH / (YOUNG * round_section().area());
    for order in [ElementOrder::Linear, ElementOrder::Quadratic] {
        let model = Model::new(order);
        for preconditioner in preconditioners() {
            let solution = model
                .solve(|_| [FORCE / plate_nodes, 0.0, 0.0], preconditioner)
                .expect("the model solves");
            let stretch = model.across_beam(&solution, 0);
            assert!(
                relative(stretch, expected) < 1e-6,
                "{order:?}, {preconditioner:?}: stretch {stretch}, expected {expected}"
            );
        }
    }
}

#[test]
fn a_beam_carries_a_shell_plates_twist_into_a_solid() {
    // Tangential forces T·(eₓ × r)/Σ|r|² about the axis: a pure torque T.
    let model = Model::new(ElementOrder::Quadratic);
    let points = model.mesh.node_coordinates();
    let radial = |point: [f64; 3]| [point[1] - AXIS[0], point[2] - AXIS[1]];
    let polar: f64 = model
        .plate
        .iter()
        .map(|&node| {
            let [along_y, along_z] = radial(points[node]);
            along_y * along_y + along_z * along_z
        })
        .sum();
    let shear = YOUNG / (2.0 * (1.0 + POISSON));
    let expected = TORQUE * LENGTH / (shear * round_section().torsion_constant());
    for preconditioner in preconditioners() {
        let solution = model
            .solve(
                |point| {
                    let [along_y, along_z] = radial(point);
                    [0.0, -TORQUE * along_z / polar, TORQUE * along_y / polar]
                },
                preconditioner,
            )
            .expect("the model solves");
        let twist = model.across_beam(&solution, 3);
        assert!(
            relative(twist, expected) < 1e-6,
            "{preconditioner:?}: twist {twist}, expected {expected}"
        );
    }
}

#[test]
fn a_node_of_a_beam_and_a_shell_facet_is_refused() {
    // The beam ends on a plate node instead of joining the plate through
    // its coupling: a beam joins a shell through a coupling, not a node.
    let mut model = Model::new(ElementOrder::Linear);
    let corner = model.plate[0];
    let nodes: Vec<f64> = model
        .mesh
        .node_coordinates()
        .iter()
        .flatten()
        .copied()
        .collect();
    let [start, end] = model.beam_ends;
    let elements: Vec<u32> = (start..end)
        .map(|node| node as u32)
        .chain([corner as u32])
        .collect::<Vec<_>>()
        .windows(2)
        .flatten()
        .copied()
        .collect();
    model.beam = BeamMesh::new(
        &nodes,
        &elements,
        &[0.0, 1.0, 0.0].repeat(BEAM_ELEMENTS),
        &[0; BEAM_ELEMENTS],
        vec![round_section()],
        &[0; BEAM_ELEMENTS],
        vec![steel()],
    )
    .expect("valid beam mesh");
    model.couplings.truncate(1);
    let result = model.solve(|_| [0.0; 3], MixedPreconditioner::IncompleteCholesky);
    assert!(
        matches!(&result, Err(FemError::CouplingInput { reason }) if reason.contains(&format!("node {corner}")) && reason.contains("shell")),
        "{result:?}"
    );
}
