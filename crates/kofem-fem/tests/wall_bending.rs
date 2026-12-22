// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! How much too stiff a linear-tetrahedron wall is (KOF-665): the locking law
//! measured on a cantilever plate, and the estimate the thin-wall check makes
//! from a solved wall's surface strains.

#![allow(
    clippy::expect_used,
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    reason = "test fixtures: small structured meshes whose indices fit any integer type, \
              and a fixture that fails to build should abort the test"
)]

mod support;

use kofem_fem::{
    assemble_stiffness, linear_tet_bending_ratio, solid_strain_energy, solve_static, wall_bending,
    AmgSettings, CgSettings, ElementOrder, Isotropic, PreconditionerChoice, StoppingRule,
    TetMaterial, WallFaces,
};
use std::collections::HashSet;

const YOUNG: f64 = 210_000.0;
const POISSON: f64 = 0.3;

fn settings() -> CgSettings {
    CgSettings {
        relative_tolerance: 1e-10,
        max_iterations: 20_000,
        stopping: StoppingRule::ResidualNorm,
    }
}

/// A 60×12×3 mm cantilever plate, `n` cubes through its thickness, clamped
/// at x = 0 and loaded at x = 60 by a unit force `direction`, solved.
struct Cantilever {
    vertices: Vec<[f64; 3]>,
    tets: Vec<[u32; 4]>,
    /// The faces z = 0 and z = 3.
    bottom: Vec<[u32; 3]>,
    top: Vec<[u32; 3]>,
    /// At the corner vertices.
    displacements: Vec<f64>,
    /// The mean tip displacement along `direction`.
    tip: f64,
}

fn cantilever(n: usize, order: ElementOrder, direction: usize) -> Cantilever {
    let (length, width, thickness) = (60.0, 12.0, 3.0);
    let cells = [20 * n, 4 * n, n];
    let material = Isotropic::new(0, YOUNG, POISSON).expect("valid material");
    let plate = support::box_mesh(cells, [length, width, thickness], material);
    let tets = plate.mesh.tets().to_vec();
    let mesh = plate.mesh.with_order(order).expect("valid order");
    let stiffness = assemble_stiffness(&mesh);
    let corners = mesh.vertex_count();
    let held: HashSet<u32> = (0..corners as u32)
        .filter(|&vertex| plate.vertices[vertex as usize][0].abs() < 1e-9)
        .collect();
    let tip: Vec<u32> = (0..corners as u32)
        .filter(|&vertex| (plate.vertices[vertex as usize][0] - plate.size[0]).abs() < 1e-9)
        .collect();
    let mut fixed: Vec<u32> = held
        .iter()
        .flat_map(|&vertex| (0..3).map(move |component| 3 * vertex + component))
        .collect();
    for (edge, [from, to]) in mesh.edges().iter().enumerate() {
        if held.contains(from) && held.contains(to) {
            fixed.extend((0..3).map(|component| 3 * (corners + edge) as u32 + component));
        }
    }
    let mut forces = vec![0.0; mesh.dof_count()];
    for &vertex in &tip {
        forces[3 * vertex as usize + direction] = 1.0 / tip.len() as f64;
    }
    let solution = solve_static(
        &mesh,
        &stiffness,
        &fixed,
        &vec![0.0; fixed.len()],
        &forces,
        settings(),
        PreconditionerChoice::SmoothedAggregation(AmgSettings::default()),
    )
    .expect("the cantilever solves");
    let index =
        |ix: usize, iy: usize, iz: usize| (ix + (cells[0] + 1) * (iy + (cells[1] + 1) * iz)) as u32;
    let face = |iz: usize| {
        let mut triangles = Vec::new();
        for iy in 0..cells[1] {
            for ix in 0..cells[0] {
                let (first, second, third, fourth) = (
                    index(ix, iy, iz),
                    index(ix + 1, iy, iz),
                    index(ix + 1, iy + 1, iz),
                    index(ix, iy + 1, iz),
                );
                triangles.push([first, second, third]);
                triangles.push([first, third, fourth]);
            }
        }
        triangles
    };
    let displacements = solution.displacements[..3 * corners].to_vec();
    let tip = tip
        .iter()
        .map(|&vertex| displacements[3 * vertex as usize + direction])
        .sum::<f64>()
        / tip.len() as f64;
    Cantilever {
        vertices: plate.vertices,
        tets,
        bottom: face(0),
        top: face(cells[2]),
        displacements,
        tip,
    }
}

/// The compliance a linear solve lacks, by the estimate: the missing energy
/// of the plate's one wall against the solve's strain energy plus it.
fn estimate(plate: &Cantilever) -> f64 {
    let wall = wall_bending(
        &plate.vertices,
        &plate.displacements,
        &WallFaces {
            face: &plate.bottom,
            partner: &plate.top,
            thickness: 3.0,
            young: YOUNG,
            poisson: POISSON,
        },
    )
    .expect("the wall is measured");
    let materials = vec![steel(0.0); plate.tets.len()];
    let energy = solid_strain_energy(
        &plate.vertices,
        &plate.displacements,
        &plate.tets,
        &materials,
    )
    .expect("the energy is summed");
    wall.missing_energy / (energy + wall.missing_energy)
}

fn steel(thermal_strain: f64) -> TetMaterial {
    TetMaterial {
        young: YOUNG,
        poisson: POISSON,
        thermal_strain,
    }
}

const ACROSS: usize = 2;
const ALONG: usize = 0;

#[test]
fn the_locking_law_matches_a_linear_tetrahedron_cantilever() {
    let converged = cantilever(3, ElementOrder::Quadratic, ACROSS).tip;
    for n in 1..=4 {
        let measured = cantilever(n, ElementOrder::Linear, ACROSS).tip / converged;
        let law = linear_tet_bending_ratio(n as f64);
        assert!(
            (measured - law).abs() < 0.02,
            "{n} elements through: measured {measured:.3}, law {law:.3}"
        );
    }
}

#[test]
fn the_estimate_matches_the_compliance_a_bent_plate_lacks() {
    let converged = cantilever(3, ElementOrder::Quadratic, ACROSS).tip;
    for n in 1..=4 {
        let linear = cantilever(n, ElementOrder::Linear, ACROSS);
        // A tip load's work is its compliance: the linear solve's shortfall.
        let lacks = 1.0 - linear.tip / converged;
        let estimated = estimate(&linear);
        if n >= 3 {
            assert!(
                (estimated - lacks).abs() < 0.03,
                "{n} elements through: lacks {lacks:.3}, estimated {estimated:.3}"
            );
        } else {
            // Low where the plate is locked solid, but far over the 20 % bar.
            assert!(
                estimated > 0.35 && estimated < lacks,
                "{n} elements through: lacks {lacks:.3}, estimated {estimated:.3}"
            );
        }
    }
}

#[test]
fn a_stretched_plate_misses_almost_nothing() {
    let pulled = cantilever(1, ElementOrder::Linear, ALONG);
    let estimated = estimate(&pulled);
    assert!(estimated < 0.01, "estimated {estimated:.4}");
}

/// A 60×40×2 mm box of cubes 2 mm on a side.
fn slab() -> (Vec<[f64; 3]>, Vec<[u32; 4]>) {
    let material = Isotropic::new(0, YOUNG, POISSON).expect("valid material");
    let plate = support::box_mesh([30, 20, 1], [60.0, 40.0, 2.0], material);
    (plate.vertices, plate.mesh.tets().to_vec())
}

fn field(vertices: &[[f64; 3]], displacement: impl Fn([f64; 3]) -> [f64; 3]) -> Vec<f64> {
    vertices
        .iter()
        .flat_map(|&point| displacement(point))
        .collect()
}

#[test]
fn a_rigid_motion_has_no_strain_energy() {
    let (vertices, tets) = slab();
    // A small rotation about z plus a shift.
    let rigid = field(&vertices, |point| {
        [1.0 - 1e-3 * point[1], 2.0 + 1e-3 * point[0], 3.0]
    });
    let materials = vec![steel(0.0); tets.len()];
    let energy =
        solid_strain_energy(&vertices, &rigid, &tets, &materials).expect("the energy is summed");
    assert!(energy.abs() < 1e-9, "energy {energy:e}");
}

#[test]
fn a_uniaxial_stretch_stores_its_textbook_energy() {
    let (vertices, tets) = slab();
    // σxx = E·ε with free lateral contraction: U = ½ E ε² V.
    let strain = 1e-4;
    let stretch = field(&vertices, |point| {
        [
            strain * point[0],
            -POISSON * strain * point[1],
            -POISSON * strain * point[2],
        ]
    });
    let materials = vec![steel(0.0); tets.len()];
    let energy =
        solid_strain_energy(&vertices, &stretch, &tets, &materials).expect("the energy is summed");
    let expected = 0.5 * YOUNG * strain * strain * 60.0 * 40.0 * 2.0;
    assert!(
        (energy - expected).abs() < 1e-9 * expected,
        "{energy} vs {expected}"
    );
}

#[test]
fn free_thermal_expansion_stores_no_energy() {
    let (vertices, tets) = slab();
    let strain = 1.2e-3;
    let expansion = field(&vertices, |point| point.map(|value| strain * value));
    let free = solid_strain_energy(
        &vertices,
        &expansion,
        &tets,
        &vec![steel(strain); tets.len()],
    )
    .expect("the energy is summed");
    // Held instead of free, the same strain stores 3/2 · E ε² / (1 − 2ν) · V.
    let still = vec![0.0; 3 * vertices.len()];
    let held = solid_strain_energy(&vertices, &still, &tets, &vec![steel(strain); tets.len()])
        .expect("the energy is summed");
    let expected = 1.5 * YOUNG * strain * strain / (1.0 - 2.0 * POISSON) * 60.0 * 40.0 * 2.0;
    assert!(free.abs() < 1e-9 * expected, "free {free:e}");
    assert!((held - expected).abs() < 1e-9 * expected, "held {held:e}");
}

#[test]
fn an_energy_with_an_invalid_material_is_refused() {
    let (vertices, tets) = slab();
    let still = vec![0.0; 3 * vertices.len()];
    for (young, poisson, thermal_strain) in [
        (YOUNG, 0.5, 0.0),
        (0.0, POISSON, 0.0),
        (f64::NAN, POISSON, 0.0),
        (YOUNG, POISSON, f64::INFINITY),
    ] {
        let mut materials = vec![steel(0.0); tets.len()];
        materials[7] = TetMaterial {
            young,
            poisson,
            thermal_strain,
        };
        assert!(solid_strain_energy(&vertices, &still, &tets, &materials).is_err());
    }
}

#[test]
fn a_displacement_array_of_the_wrong_length_is_refused() {
    let (vertices, _) = slab();
    let short = vec![0.0; 3];
    let result = wall_bending(
        &vertices,
        &short,
        &WallFaces {
            face: &[[0, 1, 32]],
            partner: &[[651, 652, 683]],
            thickness: 2.0,
            young: YOUNG,
            poisson: POISSON,
        },
    );
    assert!(result.is_err());
}
