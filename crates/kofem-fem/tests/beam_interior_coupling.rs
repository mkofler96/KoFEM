// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A coupling whose reference point is a node inside a beam (KOF-658): a
//! pin, modelled as beam elements, passes through an open slot in a plate
//! and rests on the slot's bottom face. An RBE3 (or RBE2) ties the pin's
//! node at mid-plate to that face, and a force acts at each free end of the
//! pin — the crane hook's bolt in its eye (TU Wien FE-Lab 317.051, Aufgabe
//! 7).
//!
//! The pin is a 6 mm round bar. Its section is the one the app gives a beam
//! (`BeamSection::from_properties`), computed by
//! `cross_section_properties` on a 128-gon mesh of the disc, the method of
//! R. van Leeuwen's *sectionproperties* (MIT licence,
//! <https://sectionproperties.readthedocs.io/en/stable/user_guide/theory.html>).
//! The hand calculation reads the same area, second moment and shear area
//! the element does, so it checks the coupling and the element, not the
//! section.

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

use cross_section_support::annulus;
use kofem_fem::beam::{assemble_beam_stiffness, BeamMesh, BeamSection, CrossSectionProperties};
use kofem_fem::{
    assemble_stiffness, mixed_residual, prepare_mixed_static, solve_mixed_static, AmgSettings,
    BeamPart, CgSettings, Coupling, CouplingKind, CsrMatrix, Isotropic, MixedParts,
    MixedPreconditioner, PreconditionerChoice, StoppingRule, TetMesh, DOFS_PER_NODE,
};
use support::KUHN;

const YOUNG: f64 = 210_000.0;
const POISSON: f64 = 0.3;
/// The plate's cubes, mm.
const CELL: f64 = 2.0;
/// The plate: 8 mm thick along the pin (x), 24 mm wide (y), 20 mm tall (z).
const CELLS: [usize; 3] = [4, 12, 10];
/// The slot: open to the top, y from 8 to 16 mm, z from 10 mm up.
const SLOT_Y: [usize; 2] = [4, 8];
const SLOT_BOTTOM: usize = 5;
/// The pin: radius 3 mm, resting on the slot's bottom, from x = −12 mm in
/// 16 elements of `CELL` to x = 20 mm.
const PIN_RADIUS: f64 = 3.0;
const PIN_START: f64 = -12.0;
const PIN_ELEMENTS: usize = 16;
/// Its node at mid-plate, x = 4 mm, is the coupling's reference point.
const PIN_REFERENCE: usize = 8;
/// The force at each end of the pin, N, along −z.
const END_FORCE: f64 = 1000.0;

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

fn shear_modulus() -> f64 {
    YOUNG / (2.0 * (1.0 + POISSON))
}

/// The pin's section: a 128-gon disc in 16 rings, whose quarter-turn
/// symmetry makes both bending planes alike.
fn pin_properties() -> CrossSectionProperties {
    annulus(0.0, PIN_RADIUS, 16, 128).properties(POISSON)
}

fn pin_section() -> BeamSection {
    BeamSection::from_properties(0, &pin_properties()).expect("valid section")
}

/// The plate with its slot, clamped on its bottom face, and the pin through
/// the slot, over one node pool.
struct PinInSlot {
    mesh: TetMesh,
    stiffness: CsrMatrix,
    beam: BeamMesh,
    beam_stiffness: CsrMatrix,
    /// The pin's nodes from x = −12 to x = 20 mm.
    pin: Vec<usize>,
    /// The pin's node at x = 4 mm.
    reference: usize,
    /// The plate's nodes at z = 0.
    clamp: Vec<usize>,
    /// The plate's nodes on the slot's bottom face.
    slot_bottom: Vec<usize>,
}

impl PinInSlot {
    fn new() -> Self {
        let [nx, ny, nz] = CELLS;
        let grid = |ix: usize, iy: usize, iz: usize| ix + (nx + 1) * (iy + (ny + 1) * iz);
        let in_slot =
            |iy: usize, iz: usize| (SLOT_Y[0]..SLOT_Y[1]).contains(&iy) && iz >= SLOT_BOTTOM;
        let mut corners = Vec::new();
        for iz in 0..nz {
            for iy in 0..ny {
                if in_slot(iy, iz) {
                    continue;
                }
                for ix in 0..nx {
                    let corner = |bits: usize| {
                        grid(
                            ix + (bits & 1),
                            iy + ((bits >> 1) & 1),
                            iz + ((bits >> 2) & 1),
                        )
                    };
                    for tet in KUHN {
                        corners.extend(tet.map(corner));
                    }
                }
            }
        }
        // Only the grid points a tetrahedron uses: the slot's own interior
        // points are no nodes of the plate.
        let mut node_of = vec![usize::MAX; (nx + 1) * (ny + 1) * (nz + 1)];
        let mut vertices: Vec<[f64; 3]> = Vec::new();
        let mut grid_index = Vec::new();
        for iz in 0..=nz {
            for iy in 0..=ny {
                for ix in 0..=nx {
                    let point = grid(ix, iy, iz);
                    if corners.contains(&point) {
                        node_of[point] = vertices.len();
                        vertices.push([CELL * ix as f64, CELL * iy as f64, CELL * iz as f64]);
                        grid_index.push([ix, iy, iz]);
                    }
                }
            }
        }
        let tets: Vec<u32> = corners.iter().map(|&point| node_of[point] as u32).collect();
        let clamp: Vec<usize> = (0..vertices.len())
            .filter(|&node| grid_index[node][2] == 0)
            .collect();
        let slot_bottom: Vec<usize> = (0..vertices.len())
            .filter(|&node| {
                let [_, iy, iz] = grid_index[node];
                iz == SLOT_BOTTOM && (SLOT_Y[0]..=SLOT_Y[1]).contains(&iy)
            })
            .collect();

        let axis = [
            CELL * (SLOT_Y[0] + SLOT_Y[1]) as f64 / 2.0,
            CELL * SLOT_BOTTOM as f64 + PIN_RADIUS,
        ];
        let first = vertices.len();
        for step in 0..=PIN_ELEMENTS {
            vertices.push([PIN_START + CELL * step as f64, axis[0], axis[1]]);
        }
        let pin: Vec<usize> = (first..vertices.len()).collect();
        let reference = pin[PIN_REFERENCE];

        let flat: Vec<f64> = vertices.iter().flatten().copied().collect();
        let mesh = TetMesh::new(&flat, &tets, &vec![0; tets.len() / 4], vec![steel()])
            .expect("valid plate mesh");
        let stiffness = assemble_stiffness(&mesh);
        let elements: Vec<u32> = pin
            .windows(2)
            .flat_map(|pair| [pair[0] as u32, pair[1] as u32])
            .collect();
        let beam = BeamMesh::new(
            &flat,
            &elements,
            &[0.0, 1.0, 0.0].repeat(PIN_ELEMENTS),
            &[0; PIN_ELEMENTS],
            vec![pin_section()],
            &[0; PIN_ELEMENTS],
            vec![steel()],
        )
        .expect("valid pin mesh");
        let beam_stiffness = assemble_beam_stiffness(&beam);
        Self {
            mesh,
            stiffness,
            beam,
            beam_stiffness,
            pin,
            reference,
            clamp,
            slot_bottom,
        }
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

    fn point(&self, node: usize) -> [f64; 3] {
        self.mesh.node_coordinates()[node]
    }

    fn ends(&self) -> [usize; 2] {
        [self.pin[0], self.pin[self.pin.len() - 1]]
    }

    fn coupling(&self, kind: CouplingKind) -> Coupling {
        Coupling {
            reference: self.reference,
            nodes: self.slot_bottom.clone(),
            weights: Vec::new(),
            kind,
        }
    }

    /// The three translations of every node on the plate's bottom face.
    fn clamp_dofs(&self) -> (Vec<u32>, Vec<f64>) {
        let fixed: Vec<u32> = self
            .clamp
            .iter()
            .flat_map(|&node| (0..3).map(move |axis| (DOFS_PER_NODE * node + axis) as u32))
            .collect();
        let values = vec![0.0; fixed.len()];
        (fixed, values)
    }

    /// Forces with `loads[k]` (Fx, Fy, Fz, Mx, My, Mz) at pin end k.
    fn end_forces(&self, loads: [[f64; 6]; 2]) -> Vec<f64> {
        let mut forces = vec![0.0; DOFS_PER_NODE * self.mesh.node_count()];
        for (end, load) in self.ends().into_iter().zip(loads) {
            forces[DOFS_PER_NODE * end..DOFS_PER_NODE * (end + 1)].copy_from_slice(&load);
        }
        forces
    }

    /// Solve with `coupling`; the six DOFs per node and the reactions.
    fn solve(&self, coupling: &Coupling, forces: &[f64]) -> (Vec<f64>, Vec<f64>) {
        let (fixed, values) = self.clamp_dofs();
        let couplings = std::slice::from_ref(coupling);
        let prepared = prepare_mixed_static(
            &self.mesh,
            &self.stiffness,
            self.part(),
            couplings,
            &fixed,
            &values,
            forces,
            amg(),
        )
        .expect("a coupling at a node inside the pin is a valid load case");
        let dofs = solve_mixed_static(
            &self.mesh,
            &self.stiffness,
            self.part(),
            couplings,
            &fixed,
            &values,
            forces,
            SETTINGS,
            amg(),
        )
        .expect("the pin in its slot solves")
        .dofs;
        let reactions = prepared
            .reduction
            .mixed_reactions(&self.stiffness, &[&self.beam_stiffness], &dofs, forces)
            .expect("reactions");
        (dofs, reactions)
    }

    /// Σ R + Σ F = 0 and Σ x × R + Σ (x × F + M) = 0, the reactions at the
    /// clamp and the loads at the pin's ends.
    fn assert_balanced(&self, reactions: &[f64], loads: [[f64; 6]; 2]) {
        let mut force = [0.0; 3];
        let mut moment = [0.0; 3];
        let mut add = |at: [f64; 3], wrench: &[f64]| {
            for axis in 0..3 {
                force[axis] += wrench[axis];
                moment[axis] += wrench[3 + axis];
            }
            moment[0] += at[1] * wrench[2] - at[2] * wrench[1];
            moment[1] += at[2] * wrench[0] - at[0] * wrench[2];
            moment[2] += at[0] * wrench[1] - at[1] * wrench[0];
        };
        for &node in &self.clamp {
            add(
                self.point(node),
                &reactions[DOFS_PER_NODE * node..DOFS_PER_NODE * (node + 1)],
            );
        }
        for (end, load) in self.ends().into_iter().zip(loads) {
            add(self.point(end), &load);
        }
        println!("out of balance: force {force:?} N, moment {moment:?} N·mm");
        let force_scale: f64 = loads
            .iter()
            .flat_map(|load| &load[..3])
            .map(|value| value.abs())
            .sum();
        let lever = CELL * (PIN_ELEMENTS + CELLS[2]) as f64;
        let moment_scale = lever * force_scale
            + loads
                .iter()
                .flat_map(|load| &load[3..])
                .map(|value| value.abs())
                .sum::<f64>();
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
}

const DOWN: [[f64; 6]; 2] = [
    [0.0, 0.0, -END_FORCE, 0.0, 0.0, 0.0],
    [0.0, 0.0, -END_FORCE, 0.0, 0.0, 0.0],
];

/// Forces and moments in every direction, different at the two ends.
const GENERAL: [[f64; 6]; 2] = [
    [120.0, -300.0, -800.0, 2_000.0, -1_500.0, 900.0],
    [-60.0, 250.0, -1_100.0, -700.0, 3_000.0, -1_200.0],
];

#[test]
fn an_rbe3_at_a_node_inside_a_beam_carries_the_end_loads_into_the_slot() {
    let model = PinInSlot::new();
    for kind in [
        CouplingKind::Distributing,
        CouplingKind::DistributingSurface,
    ] {
        for loads in [DOWN, GENERAL] {
            let (_, reactions) = model.solve(&model.coupling(kind), &model.end_forces(loads));
            model.assert_balanced(&reactions, loads);
        }
    }
}

#[test]
fn an_rbe2_at_a_node_inside_a_beam_carries_the_end_loads_into_the_slot() {
    let model = PinInSlot::new();
    let coupling = model.coupling(CouplingKind::Kinematic { dof_mask: 0x3f });
    for loads in [DOWN, GENERAL] {
        let (dofs, reactions) = model.solve(&coupling, &model.end_forces(loads));
        model.assert_balanced(&reactions, loads);
        // The slot's bottom face follows the pin's node rigidly.
        let at = DOFS_PER_NODE * model.reference;
        let (moved, turned) = (&dofs[at..at + 3], &dofs[at + 3..at + 6]);
        let reference = model.point(model.reference);
        for &node in &model.slot_bottom {
            let arm =
                std::array::from_fn::<f64, 3, _>(|axis| model.point(node)[axis] - reference[axis]);
            let rigid = [
                moved[0] + turned[1] * arm[2] - turned[2] * arm[1],
                moved[1] + turned[2] * arm[0] - turned[0] * arm[2],
                moved[2] + turned[0] * arm[1] - turned[1] * arm[0],
            ];
            for axis in 0..3 {
                let actual = dofs[DOFS_PER_NODE * node + axis];
                assert!(
                    (actual - rigid[axis]).abs() <= 1e-12 * moved[2].abs(),
                    "slot node {node} moves {actual} along {axis}, the rigid motion {}",
                    rigid[axis]
                );
            }
        }
    }
}

/// The hand calculation. With equal forces at the two ends the pin's node
/// at mid-plate passes 2F straight down to the coupling and no moment, and
/// the line of that force runs through the centroid of the slot's bottom
/// face. So the RBE3 presses each of the face's n nodes down by 2F/n — a
/// uniform bearing load — and each half of the pin is a Timoshenko
/// cantilever of length a from that node, its end sinking relative to the
/// node's own rigid motion by bending plus shear:
///
/// * bending: EI·w'' = F·(a − s) along the half, with w(0) = w'(0) = 0,
///   integrates twice to w(a) = F·a³/(3EI);
/// * shear: the shear force F is the same all along, so the half shears by
///   the angle F/(G·Aₛ) and its end sinks by F·a/(G·Aₛ).
#[test]
fn a_pin_in_an_open_slot_matches_the_hand_calculation() {
    let model = PinInSlot::new();
    let coupling = model.coupling(CouplingKind::Distributing);
    let forces = model.end_forces(DOWN);
    let (dofs, _) = model.solve(&coupling, &forces);

    let residual = mixed_residual(&model.stiffness, &[&model.beam_stiffness], &dofs, &forces)
        .expect("residual");
    let share = 2.0 * END_FORCE / model.slot_bottom.len() as f64;
    for &node in &model.slot_bottom {
        let pressed = &residual[DOFS_PER_NODE * node..DOFS_PER_NODE * node + 3];
        println!("slot node {node}: {pressed:?} N");
        for (axis, expected) in [0.0, 0.0, -share].into_iter().enumerate() {
            assert!(
                (pressed[axis] - expected).abs() < 1e-6 * share,
                "the pin presses slot node {node} with {pressed:?} N, the hand calculation \
                 {share} N down"
            );
        }
    }

    // A force along −z bends the section about its y axis.
    let section = pin_properties();
    let (second, shear) = (section.second_moments.iy, section.shear_areas.along_z);
    let at = DOFS_PER_NODE * model.reference;
    let (moved, turned) = (&dofs[at..at + 3], &dofs[at + 3..at + 6]);
    let reference = model.point(model.reference);
    for end in model.ends() {
        let arm = model.point(end)[0] - reference[0];
        let length = arm.abs();
        // u_z of the node's rigid motion at the end: u_z + θ_x·Δy − θ_y·Δx.
        let rigid = moved[2] - turned[1] * arm;
        let bending = END_FORCE * length.powi(3) / (3.0 * YOUNG * second)
            + END_FORCE * length / (shear_modulus() * shear);
        let sinks = rigid - dofs[DOFS_PER_NODE * end + 2];
        println!("pin end {end}: sinks {sinks:.6e} mm, hand calculation {bending:.6e} mm");
        assert!(
            (sinks - bending).abs() < 1e-6 * bending,
            "pin end {end} sinks {sinks} mm against its node's rigid motion, the hand \
             calculation {bending} mm"
        );
    }
}
