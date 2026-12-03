// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Straight beams along x for the beam result tests: a section computed from
//! a triangle mesh of the cross-section, a cantilever clamped at x = 0 and
//! loaded at its tip, solved with the beam-only static solve.

#![allow(
    dead_code,
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    clippy::expect_used,
    reason = "shared by several test crates, each using part of it; small models whose indices \
              fit any integer type, and a fixture that fails to build should abort the test"
)]

use kofem_fem::beam::{
    assemble_beam_stiffness, solve_beam_static, BeamMesh, BeamSection, CrossSectionMesh,
    SectionStress, BEAM_NODE_DOFS,
};
use kofem_fem::{CgSettings, ElementOrder, Isotropic, StoppingRule};

pub const SETTINGS: CgSettings = CgSettings {
    relative_tolerance: 1e-13,
    max_iterations: 100_000,
    stopping: StoppingRule::ResidualNorm,
};

pub const YOUNG: f64 = 210_000.0;
pub const POISSON: f64 = 0.3;

pub fn steel() -> Isotropic {
    Isotropic::new(0, YOUNG, POISSON).expect("valid material")
}

/// The stress model of a section meshed by quadratic triangles (y, z per
/// vertex, three vertices per triangle).
pub fn section_stress(points: &[f64], triangles: &[u32], poisson: f64) -> SectionStress {
    let mesh = CrossSectionMesh::new(points, triangles, ElementOrder::Quadratic)
        .expect("the test section is a valid mesh");
    SectionStress::new(mesh, poisson, SETTINGS).expect("the test section solves")
}

/// A solved cantilever along x from 0 to `length` in `count` equal elements,
/// clamped at x = 0, with the section's y axis along model y, and the tip
/// loaded by `tip` (six values: forces then moments, model axes).
pub struct Cantilever {
    pub mesh: BeamMesh,
    pub dofs: Vec<f64>,
    pub forces: Vec<f64>,
    pub fixed: Vec<u32>,
    pub length: f64,
}

impl Cantilever {
    pub fn solve(section: &SectionStress, length: f64, count: usize, tip: [f64; 6]) -> Self {
        Self::solve_with(section, length, count, tip, [0.0, 1.0, 0.0])
    }

    pub fn solve_with(
        section: &SectionStress,
        length: f64,
        count: usize,
        tip: [f64; 6],
        section_y: [f64; 3],
    ) -> Self {
        let vertices: Vec<f64> = (0..=count)
            .flat_map(|node| [length * node as f64 / count as f64, 0.0, 0.0])
            .collect();
        let elements: Vec<u32> = (0..count as u32)
            .flat_map(|element| [element, element + 1])
            .collect();
        let directions: Vec<f64> = (0..count).flat_map(|_| section_y).collect();
        let zeros = vec![0; count];
        let beam_section =
            BeamSection::from_properties(0, section.properties()).expect("valid section");
        let mesh = BeamMesh::new(
            &vertices,
            &elements,
            &directions,
            &zeros,
            vec![beam_section],
            &zeros,
            vec![steel()],
        )
        .expect("valid beam mesh");
        let mut forces = vec![0.0; BEAM_NODE_DOFS * (count + 1)];
        forces[BEAM_NODE_DOFS * count..].copy_from_slice(&tip);
        let fixed: Vec<u32> = (0..BEAM_NODE_DOFS as u32).collect();
        let stiffness = assemble_beam_stiffness(&mesh);
        let solution = solve_beam_static(
            &mesh,
            &stiffness,
            &fixed,
            &[0.0; BEAM_NODE_DOFS],
            &forces,
            SETTINGS,
        )
        .expect("the cantilever solves");
        Self {
            mesh,
            dofs: solution.dofs,
            forces,
            fixed,
            length,
        }
    }

    /// Every element of the beam, in order from the clamp.
    pub fn elements(&self) -> Vec<u32> {
        (0..self.mesh.elements().len() as u32).collect()
    }
}

/// |actual − expected| ≤ tolerance·|scale|, with a message.
pub fn assert_close(actual: f64, expected: f64, tolerance: f64, scale: f64, what: &str) {
    let error = (actual - expected).abs();
    assert!(
        error <= tolerance * scale.abs(),
        "{what}: got {actual}, expected {expected} (error {error:e}, allowed {:e})",
        tolerance * scale.abs()
    );
}
