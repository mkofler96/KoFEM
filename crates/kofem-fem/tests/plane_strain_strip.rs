// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A plane-strain strip against the same strip solved in 3D with both end
//! faces held in z (KOF-520). Holding uz = 0 on both faces of a prismatic
//! part makes the 3D problem exactly plane strain, so the two must agree up
//! to their discretisations: a cantilever of length L, height h and depth d,
//! clamped at x = 0 and loaded by a total shear force at x = L.

#![allow(
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    clippy::expect_used,
    reason = "structured meshes whose indices fit any integer type, and a fixture that fails to \
              build should abort the test"
)]

mod plane_support;

use kofem_fem::plane::{plane_corner_stresses, Idealisation, PlaneLoadCase};
use kofem_fem::{
    assemble_stiffness, corner_stress_tensors, solve_static, AmgSettings, BoundaryFaces,
    CgSettings, ElementOrder, Isotropic, PreconditionerChoice, StoppingRule, SurfaceLoadKind,
    TetMesh,
};
use plane_support::{force, group, rectangle, relative, support, Model};

const LENGTH: f64 = 100.0;
const HEIGHT: f64 = 10.0;
const DEPTH: f64 = 4.0;
const LOAD: f64 = -2000.0;
const YOUNG: f64 = 210_000.0;
const POISSON: f64 = 0.3;
const CELLS: [usize; 3] = [40, 8, 2];

/// Vertex (i, j, k) of the hexahedral strip.
fn id(i: usize, j: usize, k: usize) -> u32 {
    let [nx, ny, _] = CELLS;
    (i + (nx + 1) * (j + (ny + 1) * k)) as u32
}

/// The quadratic hexahedral strip and its hexes' corner vertices.
fn strip() -> (TetMesh, Vec<u32>) {
    let [nx, ny, nz] = CELLS;
    let mut vertices = Vec::new();
    for k in 0..=nz {
        for j in 0..=ny {
            for i in 0..=nx {
                vertices.extend([
                    LENGTH * i as f64 / nx as f64,
                    HEIGHT * j as f64 / ny as f64,
                    DEPTH * k as f64 / nz as f64,
                ]);
            }
        }
    }
    let mut hexes = Vec::new();
    for k in 0..nz {
        for j in 0..ny {
            for i in 0..nx {
                hexes.extend([
                    id(i, j, k),
                    id(i + 1, j, k),
                    id(i + 1, j + 1, k),
                    id(i, j + 1, k),
                    id(i, j, k + 1),
                    id(i + 1, j, k + 1),
                    id(i + 1, j + 1, k + 1),
                    id(i, j + 1, k + 1),
                ]);
            }
        }
    }
    let material = Isotropic::new(0, YOUNG, POISSON).expect("valid material");
    let mesh = TetMesh::with_hexahedra(
        &vertices,
        &[],
        &hexes,
        &vec![0; nx * ny * nz],
        vec![material],
    )
    .and_then(|mesh| mesh.with_order(ElementOrder::Quadratic))
    .expect("valid mesh");
    (mesh, hexes)
}

/// (uy at (L, h/2), σxx and σzz at (L/2, h)) from the 3D hexahedral model.
fn solid() -> (f64, f64, f64) {
    let [nx, ny, nz] = CELLS;
    let (mesh, hexes) = strip();
    let mut fixed_dofs = Vec::new();
    for (node, point) in mesh.node_coordinates().iter().enumerate() {
        let node = node as u32;
        if point[0].abs() < 1e-9 {
            fixed_dofs.extend([3 * node, 3 * node + 1, 3 * node + 2]);
        } else if point[2].abs() < 1e-9 || (point[2] - DEPTH).abs() < 1e-9 {
            fixed_dofs.push(3 * node + 2);
        }
    }
    let fixed_values = vec![0.0; fixed_dofs.len()];
    let end: Vec<[u32; 4]> = (0..nz)
        .flat_map(|k| {
            (0..ny).map(move |j| {
                [
                    id(nx, j, k),
                    id(nx, j + 1, k),
                    id(nx, j + 1, k + 1),
                    id(nx, j, k + 1),
                ]
            })
        })
        .collect();
    let mut forces = vec![0.0; mesh.dof_count()];
    BoundaryFaces::new(&mesh)
        .apply(
            &mesh,
            0,
            &[],
            &end,
            SurfaceLoadKind::Force([0.0, LOAD, 0.0]),
            &mut forces,
        )
        .expect("the end face is on the boundary");
    let stiffness = assemble_stiffness(&mesh);
    let settings = CgSettings {
        relative_tolerance: 1e-11,
        max_iterations: 20_000,
        stopping: StoppingRule::ResidualNorm,
    };
    let solution = solve_static(
        &mesh,
        &stiffness,
        &fixed_dofs,
        &fixed_values,
        &forces,
        settings,
        PreconditionerChoice::SmoothedAggregation(AmgSettings::default()),
    )
    .expect("the 3D strip solves");
    let tip = id(nx, ny / 2, nz / 2) as usize;
    let tip_deflection = solution.displacements[3 * tip + 1];
    // Mean corner stress at the vertex (L/2, h, d/2) over the hexes there.
    let probe = id(nx / 2, ny, nz / 2);
    let corners = corner_stress_tensors(&mesh, &solution.displacements).expect("stresses");
    let (mut sxx, mut szz, mut count) = (0.0, 0.0, 0.0);
    for (hex, nodes) in hexes.chunks(8).enumerate() {
        for (corner, &node) in nodes.iter().enumerate() {
            if node == probe {
                sxx += corners[8 * hex + corner][0];
                szz += corners[8 * hex + corner][2];
                count += 1.0;
            }
        }
    }
    (tip_deflection, sxx / count, szz / count)
}

/// (uy at (L, h/2), σxx and σzz at (L/2, h)) from the 2D plane-strain model.
fn plane() -> (f64, f64, f64) {
    let [nx, ny, _] = CELLS;
    let grid = rectangle(nx, ny, LENGTH, HEIGHT, false);
    let mut model = Model::new(&grid, Idealisation::PlaneStrain, ElementOrder::Quadratic);
    model.materials = vec![[YOUNG, POISSON]];
    model.thickness = DEPTH;
    let solved = model.solve(PlaneLoadCase {
        groups: vec![group(&grid.sides.left), group(&grid.sides.right)],
        supports: vec![support(0, Some(0.0), Some(0.0))],
        loads: vec![force(1, [0.0, LOAD])],
    });
    let id = |i: usize, j: usize| (j * (nx + 1) + i) as u32;
    let tip = id(nx, ny / 2) as usize;
    let probe = id(nx / 2, ny);
    let corners =
        plane_corner_stresses(&solved.mesh, &solved.solution.displacements).expect("stresses");
    let (mut sxx, mut szz, mut count) = (0.0, 0.0, 0.0);
    for (triangle, nodes) in grid.triangles.chunks(3).enumerate() {
        for (corner, &node) in nodes.iter().enumerate() {
            if node == probe {
                sxx += corners[3 * triangle + corner].sxx;
                szz += corners[3 * triangle + corner].szz;
                count += 1.0;
            }
        }
    }
    (
        solved.solution.displacements[2 * tip + 1],
        sxx / count,
        szz / count,
    )
}

/// Tolerance: 0.5 % on the tip deflection and 1 % on σxx and σzz at mid-span
/// on the top fibre (quadratic triangles against 27-node hexahedra).
#[test]
fn plane_strain_strip_matches_a_solid_held_in_z() {
    let (solid_tip, solid_sxx, solid_szz) = solid();
    let (plane_tip, plane_sxx, plane_szz) = plane();
    println!(
        "strip: uy(L) 2D {plane_tip:.6e} / 3D {solid_tip:.6e} ({:.3} %), σxx(L/2, h) 2D \
         {plane_sxx:.4} / 3D {solid_sxx:.4} ({:.3} %), σzz 2D {plane_szz:.4} / 3D {solid_szz:.4} \
         ({:.3} %)",
        100.0 * relative(plane_tip, solid_tip),
        100.0 * relative(plane_sxx, solid_sxx),
        100.0 * relative(plane_szz, solid_szz),
    );
    assert!(relative(plane_tip, solid_tip) < 0.005);
    assert!(relative(plane_sxx, solid_sxx) < 0.01);
    assert!(relative(plane_szz, solid_szz) < 0.01);
}
