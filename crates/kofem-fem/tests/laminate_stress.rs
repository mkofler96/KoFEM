// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Ply stresses and failure indices of laminated shell facets (KOF-439):
//! σ1, σ2 and τ12 at the bottom and top of every ply in its material axes,
//! the max-stress and Tsai–Wu failure indices, the Tsai–Wu reserve factor and
//! the worst ply per facet, against closed-form references.
//!
//! The ply stress of classical lamination theory is σₖ(z) = Qₖ·Tₖᵀ·(ε⁰ + z·κ)
//! (Jones, *Mechanics of Composite Materials*, 2nd ed., 1999, §4.2, a closed
//! source; the open NASA RP-1351, M. Nettles 1994,
//! <https://ntrs.nasa.gov/citations/19950009349>, and D. Roylance,
//! "Laminated composite plates", MIT 2000,
//! <https://web.mit.edu/course/3/3.11/www/modules/laminates.pdf>). Tsai–Wu as
//! in S. W. Tsai and E. M. Wu, "A general theory of strength for anisotropic
//! materials", AFML-TR-71-12 (1972), <https://apps.dtic.mil/sti/pdfs/ADA306350.pdf>,
//! also J. Composite Materials 5 (1971) 58–80.
//!
//! The strains are imposed as nodal DOFs of an exact field (uniform strain or
//! uniform curvature, which the OPT membrane and the DKT plate reproduce), or
//! come from a solve where the issue asks for a loaded plate.

#![allow(
    clippy::expect_used,
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    reason = "test fixtures: small structured meshes whose indices fit any integer type, \
              and a fixture that fails to build should abort the test"
)]

use kofem_fem::shell::{
    shell_ply_failure, shell_ply_stresses, Lamina, Laminate, Ply, PlySurface, ShellSection,
};
use kofem_fem::{
    assemble_shell_stiffness, shell_stress_tensors, shell_von_mises, solve_shell_static,
    CgSettings, FemError, Isotropic, SectionError, ShellMesh, ShellSurface, StoppingRule,
};

const SETTINGS: CgSettings = CgSettings {
    relative_tolerance: 1e-12,
    max_iterations: 200_000,
    stopping: StoppingRule::ResidualNorm,
};

/// T300/5208 moduli in N/mm², as in `tests/laminate.rs` (NASA TM-87601,
/// table II, <https://ntrs.nasa.gov/citations/19860001446>).
const T300: [f64; 4] = [181_000.0, 10_300.0, 0.28, 7_170.0];
/// Strengths Xt, Xc, Yt, Yc, S in N/mm². Test inputs, of the order of a
/// carbon/epoxy ply's and all different, so a tension/compression or
/// fibre/matrix mix-up changes the result.
const STRENGTHS: [f64; 5] = [1_500.0, 1_200.0, 40.0, 246.0, 68.0];
const PLY: f64 = 0.125;

fn t300() -> Lamina {
    let [e1, e2, nu12, g12] = T300;
    let [xt, xc, yt, yc, shear] = STRENGTHS;
    Lamina::new(3, e1, e2, nu12, g12)
        .expect("T300/5208 is a valid lamina")
        .with_strengths(xt, xc, yt, yc, shear)
        .expect("valid strengths")
}

fn laminate(angles: &[f64]) -> Laminate {
    let plies = angles
        .iter()
        .map(|&angle| Ply {
            lamina: t300(),
            thickness: PLY,
            angle,
        })
        .collect();
    Laminate::new(0, plies).expect("a valid layup")
}

type Matrix3 = [[f64; 3]; 3];

fn reduced_stiffness() -> Matrix3 {
    let [e1, e2, nu12, g12] = T300;
    let nu21 = nu12 * e2 / e1;
    let denominator = 1.0 - nu12 * nu21;
    [
        [e1 / denominator, nu12 * e2 / denominator, 0.0],
        [nu12 * e2 / denominator, e2 / denominator, 0.0],
        [0.0, 0.0, g12],
    ]
}

fn apply(matrix: &Matrix3, vector: [f64; 3]) -> [f64; 3] {
    matrix.map(|row| (0..3).map(|k| row[k] * vector[k]).sum())
}

// ── Meshes and exact fields ──────────────────────────────────────────────────

/// A unit right triangle in z = 0, normal +z, so its e1 is +x.
const FLAT: [[f64; 3]; 3] = [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]];
/// A tilted, scalene facet with no edge along a global axis.
const TILTED: [[f64; 3]; 3] = [[0.1, 0.2, 0.3], [1.3, 0.1, 0.5], [0.4, 1.1, 0.9]];

fn single_facet(corners: &[[f64; 3]; 3], section: ShellSection, direction: [f64; 3]) -> ShellMesh {
    let flat: Vec<f64> = corners.iter().flatten().copied().collect();
    ShellMesh::with_sections(&flat, &[0, 1, 2], &[0], vec![section], &direction)
        .expect("valid mesh")
}

/// The DOFs of the flat facet under the in-plane strain (εx, εy, γxy) and
/// the curvature κx: u = εx·x + ½γxy·y, v = ½γxy·x + εy·y with no drilling
/// rotation, and w = −½κx·x², θy = κx·x, the Kirchhoff plate field with
/// βx = θy = −∂w/∂x (Batoz, Bathe & Ho 1980).
fn flat_field(strain: [f64; 3], curvature: f64) -> Vec<f64> {
    let [ex, ey, gxy] = strain;
    FLAT.iter()
        .flat_map(|&[px, py, _]| {
            [
                ex * px + 0.5 * gxy * py,
                0.5 * gxy * px + ey * py,
                -0.5 * curvature * px * px,
                0.0,
                curvature * px,
                0.0,
            ]
        })
        .collect()
}

/// The stress of ply `ply` on `surface` of facet `facet` as [σ1, σ2, τ12].
fn ply_stress(
    stresses: &kofem_fem::shell::PlyStresses,
    facet: usize,
    ply: usize,
    surface: PlySurface,
) -> [f64; 3] {
    let start = stresses.ply_start[facet] as usize;
    let side = match surface {
        PlySurface::Bottom => 0,
        PlySurface::Top => 1,
    };
    let base = ((start + ply) * 2 + side) * 3;
    [
        stresses.values[base],
        stresses.values[base + 1],
        stresses.values[base + 2],
    ]
}

fn assert_close(name: &str, value: f64, expected: f64, tolerance: f64) {
    assert!(
        (value - expected).abs() <= tolerance * expected.abs().max(1.0),
        "{name} = {value:e}, expected {expected:e}"
    );
}

/// The max-stress index, Tsai–Wu index and Tsai–Wu reserve factor of ply
/// `ply` on `surface` of facet `facet`.
fn criteria(
    failure: &kofem_fem::shell::PlyFailure,
    facet: usize,
    ply: usize,
    surface: PlySurface,
) -> [f64; 3] {
    let start = failure.ply_start[facet] as usize;
    let side = match surface {
        PlySurface::Bottom => 0,
        PlySurface::Top => 1,
    };
    let base = ((start + ply) * 2 + side) * 3;
    [
        failure.values[base],
        failure.values[base + 1],
        failure.values[base + 2],
    ]
}

// ── Acceptance tests (KOF-439) ───────────────────────────────────────────────

/// The in-plane strain of uniaxial stress σ in the fibre direction of a
/// 0° ply, free to contract across: εx = σ/E1, εy = −ν12·σ/E1.
fn fibre_stress_strain(stress: f64) -> [f64; 3] {
    let [e1, _, nu12, _] = T300;
    [stress / e1, -nu12 * stress / e1, 0.0]
}

#[test]
fn fibre_stress_at_xt_or_xc_gives_index_one_and_reserve_one() {
    let [xt, xc, ..] = STRENGTHS;
    let mesh = single_facet(
        &FLAT,
        ShellSection::Laminate(laminate(&[0.0])),
        [1.0, 0.0, 0.0],
    );
    for (name, stress) in [("tension at Xt", xt), ("compression at Xc", -xc)] {
        let dofs = flat_field(fibre_stress_strain(stress), 0.0);
        let stresses = shell_ply_stresses(&mesh, &dofs).expect("ply stresses");
        let failure = shell_ply_failure(&mesh, &dofs).expect("failure indices");
        for surface in [PlySurface::Bottom, PlySurface::Top] {
            let [s1, s2, t12] = ply_stress(&stresses, 0, 0, surface);
            assert_close(&format!("{name}: σ1"), s1, stress, 1e-10);
            assert!(s2.abs() <= 1e-9 * stress.abs(), "{name}: σ2 = {s2:e}");
            assert!(t12.abs() <= 1e-9 * stress.abs(), "{name}: τ12 = {t12:e}");
            let [max_stress, tsai_wu, reserve] = criteria(&failure, 0, 0, surface);
            assert_close(&format!("{name}: max stress"), max_stress, 1.0, 1e-9);
            assert_close(&format!("{name}: Tsai–Wu"), tsai_wu, 1.0, 1e-9);
            assert_close(&format!("{name}: Tsai–Wu R"), reserve, 1.0, 1e-9);
        }
    }
}

#[test]
fn pure_shear_at_s_gives_one_for_both_criteria() {
    let [_, _, _, _, strength] = STRENGTHS;
    let [.., g12] = T300;
    let mesh = single_facet(
        &FLAT,
        ShellSection::Laminate(laminate(&[0.0])),
        [1.0, 0.0, 0.0],
    );
    // τ12 changes sign with γ, and both criteria take |τ12|.
    for shear in [strength, -strength] {
        let dofs = flat_field([0.0, 0.0, shear / g12], 0.0);
        let stresses = shell_ply_stresses(&mesh, &dofs).expect("ply stresses");
        let failure = shell_ply_failure(&mesh, &dofs).expect("failure indices");
        let [s1, s2, t12] = ply_stress(&stresses, 0, 0, PlySurface::Top);
        assert!(
            s1.abs() <= 1e-9 * strength && s2.abs() <= 1e-9 * strength,
            "{s1:e}, {s2:e}"
        );
        assert_close("τ12", t12, shear, 1e-10);
        let [max_stress, tsai_wu, reserve] = criteria(&failure, 0, 0, PlySurface::Top);
        assert_close("max stress", max_stress, 1.0, 1e-9);
        assert_close("Tsai–Wu", tsai_wu, 1.0, 1e-9);
        assert_close("Tsai–Wu R", reserve, 1.0, 1e-9);
    }
}

#[test]
fn reserve_factor_scales_the_load_to_the_tsai_wu_surface() {
    // A combined state: the reserve factor R puts R·σ on the surface F = 1.
    let mesh = single_facet(
        &FLAT,
        ShellSection::Laminate(laminate(&[30.0])),
        [1.0, 0.0, 0.0],
    );
    let strain = [2e-3, -1e-3, 3e-3];
    let full = shell_ply_failure(&mesh, &flat_field(strain, 0.0)).expect("failure");
    let half = shell_ply_failure(&mesh, &flat_field(strain.map(|value| 0.5 * value), 0.0))
        .expect("failure");
    let stresses = shell_ply_stresses(&mesh, &flat_field(strain, 0.0)).expect("ply stresses");
    let [_, _, reserve] = criteria(&full, 0, 0, PlySurface::Top);
    let [_, _, half_reserve] = criteria(&half, 0, 0, PlySurface::Top);
    let [s1, s2, t12] = ply_stress(&stresses, 0, 0, PlySurface::Top).map(|stress| reserve * stress);
    let [xt, xc, yt, yc, shear] = STRENGTHS;
    let (f11, f22) = (1.0 / (xt * xc), 1.0 / (yt * yc));
    let f12 = -0.5 * (f11 * f22).sqrt();
    let surface = (1.0 / xt - 1.0 / xc) * s1
        + (1.0 / yt - 1.0 / yc) * s2
        + f11 * s1 * s1
        + f22 * s2 * s2
        + t12 * t12 / (shear * shear)
        + 2.0 * f12 * s1 * s2;
    assert_close("F(R·σ)", surface, 1.0, 1e-10);
    // Half the load has twice the reserve: R is a load factor.
    assert_close("R at half the load", half_reserve, 2.0 * reserve, 1e-12);
}

/// [ε⁰] of a symmetric laminate under the line force Nx alone: A⁻¹·[Nx, 0, 0].
fn compliance_strain(stack: &Laminate, resultant: f64) -> [f64; 3] {
    let ext = stack.extension();
    let det = ext[0][0] * (ext[1][1] * ext[2][2] - ext[1][2] * ext[2][1])
        - ext[0][1] * (ext[1][0] * ext[2][2] - ext[1][2] * ext[2][0])
        + ext[0][2] * (ext[1][0] * ext[2][1] - ext[1][1] * ext[2][0]);
    let column = [
        ext[1][1] * ext[2][2] - ext[1][2] * ext[2][1],
        -(ext[1][0] * ext[2][2] - ext[1][2] * ext[2][0]),
        ext[1][0] * ext[2][1] - ext[1][1] * ext[2][0],
    ];
    column.map(|cofactor| cofactor * resultant / det)
}

#[test]
fn cross_ply_plate_in_tension_carries_the_textbook_ply_stresses() {
    // [0/90]s strip, 20 × 10 mm, pulled by Nx along x on its edge x = 20,
    // held in x on x = 0. Bending and drilling are held: the stack is
    // symmetric and the exact membrane field has no rotation, so they carry
    // nothing.
    let stack = laminate(&[0.0, 90.0, 90.0, 0.0]);
    let resultant = 50.0;
    let (nx, ny, length, width) = (4_usize, 2_usize, 20.0, 10.0);
    let mut vertices = Vec::new();
    for i in 0..=nx {
        for j in 0..=ny {
            vertices.extend([
                length * i as f64 / nx as f64,
                width * j as f64 / ny as f64,
                0.0,
            ]);
        }
    }
    let node = |i: usize, j: usize| i * (ny + 1) + j;
    let mut triangles = Vec::new();
    for i in 0..nx {
        for j in 0..ny {
            let (a0, a1, a2, a3) = (
                node(i, j),
                node(i + 1, j),
                node(i + 1, j + 1),
                node(i, j + 1),
            );
            triangles.extend([a0, a1, a2, a0, a2, a3].map(|id| id as u32));
        }
    }
    let count = triangles.len() / 3;
    let mesh = ShellMesh::with_sections(
        &vertices,
        &triangles,
        &vec![0; count],
        vec![ShellSection::Laminate(stack.clone())],
        &[1.0, 0.0, 0.0].repeat(count),
    )
    .expect("valid strip");
    let mut fixed = Vec::new();
    for vertex in 0..mesh.vertex_count() {
        fixed.extend([2, 3, 4, 5].map(|component| (6 * vertex + component) as u32));
    }
    for j in 0..=ny {
        fixed.push((6 * node(0, j)) as u32);
    }
    fixed.push((6 * node(0, 0) + 1) as u32);
    let mut forces = vec![0.0; 6 * mesh.vertex_count()];
    for j in 0..=ny {
        let share = resultant * width / ny as f64;
        forces[6 * node(nx, j)] += if j == 0 || j == ny {
            share / 2.0
        } else {
            share
        };
    }
    let stiffness = assemble_shell_stiffness(&mesh);
    let dofs = solve_shell_static(
        &mesh,
        &stiffness,
        &fixed,
        &vec![0.0; fixed.len()],
        &forces,
        SETTINGS,
    )
    .expect("the strip solves")
    .dofs;
    let stresses = shell_ply_stresses(&mesh, &dofs).expect("ply stresses");

    // Laminate compliance: ε⁰ = A⁻¹·N; then each ply's σ = Q·Tᵀ·ε⁰.
    let [ex, ey, gxy] = compliance_strain(&stack, resultant);
    assert!(gxy.abs() <= 1e-15, "a cross ply has no shear coupling");
    let law = reduced_stiffness();
    let zero = apply(&law, [ex, ey, 0.0]);
    let ninety = apply(&law, [ey, ex, 0.0]);
    let reference = [zero, ninety, ninety, zero];
    for facet in 0..count {
        for (ply, expected) in reference.iter().enumerate() {
            for surface in [PlySurface::Bottom, PlySurface::Top] {
                let computed = ply_stress(&stresses, facet, ply, surface);
                for component in 0..3 {
                    assert_close(
                        &format!("facet {facet}, ply {ply}, {surface:?}, component {component}"),
                        computed[component],
                        expected[component],
                        1e-8,
                    );
                }
            }
        }
    }
    // The textbook result: the 0° ply carries Q11·εx + Q12·εy along x, the
    // 90° ply Q22·εx + Q12·εy, a ratio near E1/E2; and Σ σx·t = Nx.
    let along_zero = zero[0];
    let along_ninety = ninety[1];
    assert_close(
        "Σ σx·t",
        2.0 * PLY * (along_zero + along_ninety),
        resultant,
        1e-12,
    );
    assert!(along_zero / along_ninety > 10.0);
}

#[test]
fn pure_bending_stresses_change_sign_and_scale_with_z() {
    // Three plies: the middle one spans the mid-plane, so its bottom and
    // top stresses differ in sign.
    let angles = [0.0, 90.0, 0.0];
    let mesh = single_facet(
        &FLAT,
        ShellSection::Laminate(laminate(&angles)),
        [1.0, 0.0, 0.0],
    );
    let curvature = 1e-3;
    let stresses =
        shell_ply_stresses(&mesh, &flat_field([0.0; 3], curvature)).expect("ply stresses");
    let law = reduced_stiffness();
    let half = 1.5 * PLY;
    for (ply, &angle) in angles.iter().enumerate() {
        let below = -half + ply as f64 * PLY;
        for (surface, depth) in [(PlySurface::Bottom, below), (PlySurface::Top, below + PLY)] {
            // εx = z·κx: along the fibre for 0°, across it for 90°.
            let strain = if angle == 0.0 {
                [depth * curvature, 0.0, 0.0]
            } else {
                [0.0, depth * curvature, 0.0]
            };
            let expected = apply(&law, strain);
            let computed = ply_stress(&stresses, 0, ply, surface);
            for component in 0..3 {
                assert_close(
                    &format!("ply {ply}, {surface:?}, component {component}"),
                    computed[component],
                    expected[component],
                    1e-9,
                );
            }
        }
    }
    let bottom = ply_stress(&stresses, 0, 1, PlySurface::Bottom);
    let top = ply_stress(&stresses, 0, 1, PlySurface::Top);
    assert!(bottom[1] < 0.0 && top[1] > 0.0, "{bottom:?} / {top:?}");
    assert_close("middle ply, top = −bottom", top[1], -bottom[1], 1e-12);
    // The outer plies: the top one is stretched, the bottom one shortened
    // (the facet curves away from its normal), three times the middle
    // ply's surface stress at |z| = 1.5·t against 0.5·t.
    let outer = ply_stress(&stresses, 0, 2, PlySurface::Top)[0];
    assert!(outer > 0.0);
    assert_close(
        "outer, bottom",
        ply_stress(&stresses, 0, 0, PlySurface::Bottom)[0],
        -outer,
        1e-12,
    );
}

/// DOFs of no particular field on a facet: membrane strain, curvature and
/// twist all non-zero.
const GENERAL_DOFS: [f64; 18] = [
    0.0, 0.0, 0.0, 0.0, 0.0, 0.0, //
    2e-3, -1e-3, 4e-3, 3e-3, -2e-3, 1e-3, //
    -1e-3, 3e-3, -2e-3, 1e-3, 2e-3, -3e-3,
];

fn normal_of(corners: &[[f64; 3]; 3]) -> [f64; 3] {
    let first = sub(corners[1], corners[0]);
    let second = sub(corners[2], corners[0]);
    let normal = cross(first, second);
    let length = dot(normal, normal).sqrt();
    normal.map(|component| component / length)
}

#[test]
fn a_single_isotropic_ply_gives_the_homogeneous_stresses() {
    let (young, poisson, thickness) = (200_000.0, 0.3, 0.02);
    let material = Isotropic::new(0, young, poisson).expect("valid material");
    let homogeneous = single_facet(
        &TILTED,
        ShellSection::Homogeneous {
            thickness,
            material,
        },
        [1.0, 0.0, 0.0],
    );
    let von_mises = shell_von_mises(&homogeneous, &GENERAL_DOFS).expect("von Mises")[0];
    let tensors = [ShellSurface::Bottom, ShellSurface::Top].map(|surface| {
        shell_stress_tensors(&homogeneous, &GENERAL_DOFS, surface).expect("tensor")[0]
    });
    let lamina = Lamina::new(0, young, young, poisson, young / (2.0 * (1.0 + poisson)))
        .expect("an isotropic ply");
    let normal = normal_of(&TILTED);
    for (angle, direction) in [(0.0, [1.0, 0.0, 0.0]), (37.0, [0.3, -0.8, 0.2])] {
        let stack = Laminate::new(
            0,
            vec![Ply {
                lamina,
                thickness,
                angle,
            }],
        )
        .expect("one ply");
        let mesh = single_facet(&TILTED, ShellSection::Laminate(stack), direction);
        let stresses = shell_ply_stresses(&mesh, &GENERAL_DOFS).expect("ply stresses");
        // The fibre axis: the reference direction projected onto the facet,
        // turned by the ply angle about the normal.
        let along = dot(direction, normal);
        let projected = unit(std::array::from_fn(|i| direction[i] - along * normal[i]));
        let fibre = turn(projected, normal, angle);
        let across = cross(normal, fibre);
        let mut worse = 0.0_f64;
        for (side, surface) in [PlySurface::Bottom, PlySurface::Top]
            .into_iter()
            .enumerate()
        {
            let [s1, s2, t12] = ply_stress(&stresses, 0, 0, surface);
            let tensor = tensors[side];
            let reference = [
                project(&tensor, fibre, fibre),
                project(&tensor, across, across),
                project(&tensor, fibre, across),
            ];
            for (component, (value, expected)) in
                [s1, s2, t12].into_iter().zip(reference).enumerate()
            {
                assert!(
                    (value - expected).abs() <= 1e-9 * von_mises,
                    "angle {angle}, {surface:?}, component {component}: {value:e} vs {expected:e}"
                );
            }
            worse = worse.max((s1 * s1 - s1 * s2 + s2 * s2 + 3.0 * t12 * t12).sqrt());
        }
        assert!(
            (worse - von_mises).abs() <= 1e-12 * von_mises,
            "angle {angle}: {worse:e} vs shell_von_mises {von_mises:e}"
        );
    }
}

#[test]
fn turning_the_reference_and_counter_turning_the_plies_leaves_ply_stresses() {
    let angles = [0.0, 30.0, -60.0, 90.0, 15.0];
    let direction = [0.2, 0.9, -0.1];
    let normal = normal_of(&TILTED);
    let stresses_for = |angles: &[f64], direction: [f64; 3]| {
        let mesh = single_facet(&TILTED, ShellSection::Laminate(laminate(angles)), direction);
        shell_ply_stresses(&mesh, &GENERAL_DOFS).expect("ply stresses")
    };
    let reference = stresses_for(&angles, direction);
    let scale = reference
        .values
        .iter()
        .fold(0.0_f64, |most, value| most.max(value.abs()));
    assert!(scale > 0.0);
    for phi in [25.0, -70.0, 180.0] {
        let turned: Vec<f64> = angles.iter().map(|angle| angle - phi).collect();
        let computed = stresses_for(&turned, turn(direction, normal, phi));
        assert_eq!(computed.ply_start, reference.ply_start);
        for (index, (value, expected)) in computed.values.iter().zip(&reference.values).enumerate()
        {
            assert!(
                (value - expected).abs() <= 1e-10 * scale,
                "φ = {phi}°, entry {index}: {value:e} vs {expected:e}"
            );
        }
    }
    // The turn alone does change them: the test is not vacuous.
    let turned_only = stresses_for(&angles, turn(direction, normal, 25.0));
    assert!(turned_only
        .values
        .iter()
        .zip(&reference.values)
        .any(|(value, expected)| (value - expected).abs() > 1e-6 * scale));
}

// ── Layout, envelope and refusals ────────────────────────────────────────────

#[test]
fn results_are_flat_per_facet_ply_surface_and_component() {
    // Two facets with different laminates and one homogeneous facet, which
    // has no plies.
    let vertices = [
        0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 1.0, 1.0, 0.0, 2.0, 0.0, 0.0,
    ];
    let material = Isotropic::new(0, 70_000.0, 0.3).expect("valid material");
    let mesh = ShellMesh::with_sections(
        &vertices,
        &[0, 1, 2, 1, 3, 2, 1, 4, 3],
        &[0, 1, 2],
        vec![
            ShellSection::Laminate(laminate(&[0.0, 90.0, 0.0])),
            ShellSection::Laminate(laminate(&[45.0, -45.0])),
            ShellSection::Homogeneous {
                thickness: 0.5,
                material,
            },
        ],
        &[1.0, 0.0, 0.0].repeat(3),
    )
    .expect("valid mesh");
    let dofs: Vec<f64> = (0..30).map(|i| 1e-4 * f64::from(i % 7) - 3e-4).collect();
    let stresses = shell_ply_stresses(&mesh, &dofs).expect("ply stresses");
    assert_eq!(stresses.ply_start, vec![0, 3, 5, 5]);
    assert_eq!(stresses.values.len(), 5 * 2 * 3);
    let failure = shell_ply_failure(&mesh, &dofs).expect("failure");
    assert_eq!(failure.ply_start, stresses.ply_start);
    assert_eq!(failure.values.len(), 5 * 2 * 3);
    assert!(failure.envelope[2].is_none(), "a homogeneous facet");
    // The envelope names the worst ply and surface of each criterion.
    for facet in 0..2 {
        let envelope = failure.envelope[facet].expect("a laminate facet");
        let plies = (stresses.ply_start[facet + 1] - stresses.ply_start[facet]) as usize;
        let mut largest = f64::NEG_INFINITY;
        let mut least = f64::INFINITY;
        for ply in 0..plies {
            for surface in [PlySurface::Bottom, PlySurface::Top] {
                let [max_stress, _, reserve] = criteria(&failure, facet, ply, surface);
                largest = largest.max(max_stress);
                least = least.min(reserve);
            }
        }
        assert_eq!(envelope.max_stress.value, largest);
        assert_eq!(envelope.tsai_wu.value, least);
        let [at_worst, _, _] = criteria(
            &failure,
            facet,
            envelope.max_stress.ply as usize,
            envelope.max_stress.surface,
        );
        assert_eq!(at_worst, largest);
        let [_, _, at_least] = criteria(
            &failure,
            facet,
            envelope.tsai_wu.ply as usize,
            envelope.tsai_wu.surface,
        );
        assert_eq!(at_least, least);
    }
}

#[test]
fn the_envelope_finds_the_worst_ply_and_surface() {
    // Under pure bending κx the 90° outer ply on top fails first in its
    // transverse direction: Yt is the smallest strength, and z is largest
    // there.
    let mesh = single_facet(
        &FLAT,
        ShellSection::Laminate(laminate(&[0.0, 0.0, 90.0])),
        [1.0, 0.0, 0.0],
    );
    let failure = shell_ply_failure(&mesh, &flat_field([0.0; 3], 1e-2)).expect("failure");
    let envelope = failure.envelope[0].expect("a laminate facet");
    assert_eq!(envelope.max_stress.ply, 2);
    assert_eq!(envelope.max_stress.surface, PlySurface::Top);
    assert_eq!(envelope.tsai_wu.ply, 2);
    assert_eq!(envelope.tsai_wu.surface, PlySurface::Top);
}

#[test]
fn no_strain_has_index_zero_and_unbounded_reserve() {
    let mesh = single_facet(
        &FLAT,
        ShellSection::Laminate(laminate(&[0.0, 90.0])),
        [1.0, 0.0, 0.0],
    );
    let failure = shell_ply_failure(&mesh, &[0.0; 18]).expect("failure");
    for chunk in failure.values.chunks(3) {
        assert_eq!(chunk[0], 0.0);
        assert_eq!(chunk[1], 0.0);
        assert_eq!(chunk[2], f64::INFINITY);
    }
}

#[test]
fn strengths_are_validated_naming_the_lamina_and_the_strength() {
    let [e1, e2, nu12, g12] = T300;
    let lamina = Lamina::new(7, e1, e2, nu12, g12).expect("valid lamina");
    for (index, name) in ["Xt", "Xc", "Yt", "Yc", "S"].into_iter().enumerate() {
        for bad in [0.0, -1.0, f64::NAN, f64::INFINITY] {
            let mut values = STRENGTHS;
            values[index] = bad;
            let [xt, xc, yt, yc, shear] = values;
            let error = lamina
                .with_strengths(xt, xc, yt, yc, shear)
                .expect_err("a bad strength");
            match error {
                FemError::Section(SectionError::LaminaStrength {
                    lamina: 7,
                    strength,
                    value,
                }) => {
                    assert_eq!(strength, name);
                    assert_eq!(value.to_bits(), bad.to_bits());
                }
                other => panic!("{name} = {bad}: {other:?}"),
            }
        }
    }
}

#[test]
fn failure_without_strengths_is_refused_naming_the_lamina() {
    let [e1, e2, nu12, g12] = T300;
    let bare = Lamina::new(5, e1, e2, nu12, g12).expect("valid lamina");
    let plies = vec![
        Ply {
            lamina: t300(),
            thickness: PLY,
            angle: 0.0,
        },
        Ply {
            lamina: bare,
            thickness: PLY,
            angle: 90.0,
        },
    ];
    let mesh = single_facet(
        &FLAT,
        ShellSection::Laminate(Laminate::new(0, plies).expect("valid laminate")),
        [1.0, 0.0, 0.0],
    );
    let dofs = flat_field([1e-3, 0.0, 0.0], 0.0);
    // Ply stresses need no strengths.
    assert!(shell_ply_stresses(&mesh, &dofs).is_ok());
    let error = shell_ply_failure(&mesh, &dofs).expect_err("no strengths");
    assert_eq!(
        error,
        FemError::Section(SectionError::MissingStrengths {
            lamina: 5,
            triangle: 0,
            ply: 1,
        })
    );
    assert!(error.to_string().contains("lamina 5"), "{error}");
}

#[test]
fn ply_results_check_the_displacement_length() {
    let mesh = single_facet(
        &FLAT,
        ShellSection::Laminate(laminate(&[0.0])),
        [1.0, 0.0, 0.0],
    );
    assert!(matches!(
        shell_ply_stresses(&mesh, &[0.0; 17]),
        Err(FemError::DisplacementLength { len: 17, count: 18 })
    ));
    assert!(matches!(
        shell_ply_failure(&mesh, &[0.0; 17]),
        Err(FemError::DisplacementLength { len: 17, count: 18 })
    ));
}

// ── Vector helpers ───────────────────────────────────────────────────────────

fn sub(lhs: [f64; 3], rhs: [f64; 3]) -> [f64; 3] {
    std::array::from_fn(|i| lhs[i] - rhs[i])
}

fn dot(lhs: [f64; 3], rhs: [f64; 3]) -> f64 {
    (0..3).map(|i| lhs[i] * rhs[i]).sum()
}

fn cross(lhs: [f64; 3], rhs: [f64; 3]) -> [f64; 3] {
    [
        lhs[1] * rhs[2] - lhs[2] * rhs[1],
        lhs[2] * rhs[0] - lhs[0] * rhs[2],
        lhs[0] * rhs[1] - lhs[1] * rhs[0],
    ]
}

fn unit(vector: [f64; 3]) -> [f64; 3] {
    let length = dot(vector, vector).sqrt();
    vector.map(|component| component / length)
}

/// `direction` turned by `angle` degrees about the unit `axis` (Rodrigues).
fn turn(direction: [f64; 3], axis: [f64; 3], angle: f64) -> [f64; 3] {
    let (sin, cos) = angle.to_radians().sin_cos();
    let across = cross(axis, direction);
    let along = dot(axis, direction);
    std::array::from_fn(|i| direction[i] * cos + across[i] * sin + axis[i] * along * (1.0 - cos))
}

/// leftᵀ·σ·right for a symmetric tensor stored as [σxx, σyy, σzz, τxy, τyz, τzx].
fn project(tensor: &[f64; 6], left: [f64; 3], right: [f64; 3]) -> f64 {
    let [xx, yy, zz, xy, yz, zx] = *tensor;
    let matrix = [[xx, xy, zx], [xy, yy, yz], [zx, yz, zz]];
    (0..3)
        .map(|i| {
            (0..3)
                .map(|j| left[i] * matrix[i][j] * right[j])
                .sum::<f64>()
        })
        .sum()
}
