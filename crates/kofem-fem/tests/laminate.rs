// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Laminated shell facets (KOF-437): orthotropic plies, the laminate A, B and
//! D matrices of classical lamination theory, the per-facet material frame
//! from a reference direction, and the laminate facet stiffness against
//! closed-form references.
//!
//! Classical lamination theory as in R. M. Jones, *Mechanics of Composite
//! Materials*, 2nd ed., Taylor & Francis 1999, ch. 4, a closed source. The
//! published reference numbers come from open sources instead: Vannucci's
//! T300/5208 tables (arXiv:2307.15018) and Roylance's MIT notes, cited where
//! they are used. The closed-form references build Q̄ from the Tsai–Pagano
//! invariants (S. W. Tsai and N. J. Pagano, 1968; restated in the open NASA
//! RP-1351, M. Nettles 1994, <https://ntrs.nasa.gov/citations/19950009349>),
//! a different route to Q̄ from the code's transformation matrix.

#![allow(
    clippy::expect_used,
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    reason = "test fixtures: small structured meshes whose indices fit any integer type, \
              and a fixture that fails to build should abort the test"
)]

use kofem_fem::shell::{facet_stiffness, Lamina, Laminate, Ply, ShellSection};
use kofem_fem::{
    assemble_shell_stiffness, solve_shell_static, CgSettings, FemError, Isotropic, SectionError,
    ShellMesh, StoppingRule,
};

const SETTINGS: CgSettings = CgSettings {
    relative_tolerance: 1e-12,
    max_iterations: 200_000,
    stopping: StoppingRule::ResidualNorm,
};

// ── T300/5208 carbon/epoxy ───────────────────────────────────────────────────

/// T300/5208, moduli in N/mm²: E1 = 181 000, E2 = 10 300, ν12 = 0.28,
/// G12 = 7 170. Tsai and Hahn's values (*Introduction to Composite
/// Materials*, Technomic 1980, a closed source) as the open NASA TM-87601
/// (1985), table II, <https://ntrs.nasa.gov/citations/19860001446>, and
/// Vannucci (arXiv:2307.15018), table 4, restate them.
const T300: [f64; 4] = [181_000.0, 10_300.0, 0.28, 7_170.0];
/// Ply thickness in mm, as in Vannucci's table 4.
const PLY: f64 = 0.125;

fn t300() -> Lamina {
    let [e1, e2, nu12, g12] = T300;
    Lamina::new(0, e1, e2, nu12, g12).expect("T300/5208 is a valid lamina")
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

/// The reduced stiffness Q of T300/5208 in its material axes.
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

/// Q̄ of a ply at 0°, ±45° or 90° from the Tsai–Pagano invariants, with the
/// exact cos 2θ, cos 4θ, sin 2θ, sin 4θ of those angles.
fn rotated_stiffness(angle: i32) -> Matrix3 {
    let law = reduced_stiffness();
    let (q11, q22, q12, q66) = (law[0][0], law[1][1], law[0][1], law[2][2]);
    let u1 = (3.0 * q11 + 3.0 * q22 + 2.0 * q12 + 4.0 * q66) / 8.0;
    let u2 = (q11 - q22) / 2.0;
    let u3 = (q11 + q22 - 2.0 * q12 - 4.0 * q66) / 8.0;
    let u4 = (q11 + q22 + 6.0 * q12 - 4.0 * q66) / 8.0;
    let u5 = (q11 + q22 - 2.0 * q12 + 4.0 * q66) / 8.0;
    let (c2, c4, s2, s4) = match angle {
        0 => (1.0, 1.0, 0.0, 0.0),
        90 => (-1.0, 1.0, 0.0, 0.0),
        45 => (0.0, -1.0, 1.0, 0.0),
        -45 => (0.0, -1.0, -1.0, 0.0),
        _ => unreachable!("only 0, ±45 and 90 have exact references"),
    };
    let q16 = u2 * s2 / 2.0 + u3 * s4;
    let q26 = u2 * s2 / 2.0 - u3 * s4;
    [
        [u1 + u2 * c2 + u3 * c4, u4 - u3 * c4, q16],
        [u4 - u3 * c4, u1 - u2 * c2 + u3 * c4, q26],
        [q16, q26, u5 - u3 * c4],
    ]
}

/// Σ wₖ·Q̄ₖ.
fn combine(terms: &[(f64, i32)]) -> Matrix3 {
    let mut sum = [[0.0; 3]; 3];
    for &(weight, angle) in terms {
        let ply = rotated_stiffness(angle);
        for (row, entries) in sum.iter_mut().enumerate() {
            for (col, entry) in entries.iter_mut().enumerate() {
                *entry += weight * ply[row][col];
            }
        }
    }
    sum
}

fn largest(matrix: &[[f64; 3]]) -> f64 {
    matrix
        .iter()
        .flatten()
        .fold(0.0_f64, |acc, value| acc.max(value.abs()))
}

/// Every entry within `tolerance` of the reference, relative to the
/// reference's largest entry (zero entries have no relative error of their
/// own).
fn assert_matrix(name: &str, computed: &Matrix3, reference: &Matrix3, tolerance: f64) {
    assert_matrix_scaled(name, computed, reference, tolerance * largest(reference));
}

/// Every entry within `allowed` of the reference.
fn assert_matrix_scaled(name: &str, computed: &Matrix3, reference: &Matrix3, allowed: f64) {
    for row in 0..3 {
        for col in 0..3 {
            let (value, expected) = (computed[row][col], reference[row][col]);
            assert!(
                (value - expected).abs() <= allowed,
                "{name}[{}{}] = {value:e}, reference {expected:e}",
                row + 1,
                col + 1
            );
        }
    }
}

const ZERO: Matrix3 = [[0.0; 3]; 3];

/// B of a symmetric stack is zero; its round-off is measured against the
/// coupling scale A·h, which has B's units.
fn assert_no_coupling(stack: &Laminate) {
    let allowed = 1e-10 * largest(stack.extension()) * stack.thickness();
    assert_matrix_scaled("B", stack.coupling(), &ZERO, allowed);
}

// ── Lamina validation ────────────────────────────────────────────────────────

#[test]
fn lamina_refuses_each_invalid_input_with_its_own_error() {
    let [e1, e2, nu12, g12] = T300;
    for bad in [0.0, -1.0, f64::NAN, f64::INFINITY] {
        assert!(matches!(
            Lamina::new(3, bad, e2, nu12, g12),
            Err(FemError::Section(SectionError::LaminaModulus {
                lamina: 3,
                modulus: "E1",
                ..
            }))
        ));
        assert!(matches!(
            Lamina::new(3, e1, bad, nu12, g12),
            Err(FemError::Section(SectionError::LaminaModulus {
                lamina: 3,
                modulus: "E2",
                ..
            }))
        ));
        assert!(matches!(
            Lamina::new(3, e1, e2, nu12, bad),
            Err(FemError::Section(SectionError::LaminaModulus {
                lamina: 3,
                modulus: "G12",
                ..
            }))
        ));
    }
    // ν12² < E1/E2 keeps ν12·ν21 < 1, the compliance positive definite.
    let limit = (e1 / e2).sqrt();
    for bad in [limit, -limit, 1.01 * limit, f64::NAN, f64::INFINITY] {
        assert!(matches!(
            Lamina::new(3, e1, e2, bad, g12),
            Err(FemError::Section(SectionError::LaminaPoisson {
                lamina: 3,
                ..
            }))
        ));
    }
    let error = Lamina::new(3, e1, e2, nu12, -g12).expect_err("negative G12");
    assert!(
        error.to_string().contains("lamina 3"),
        "the error names the material: {error}"
    );
    assert!(Lamina::new(3, e1, e2, 0.99 * limit, g12).is_ok());
}

#[test]
fn laminate_refuses_an_empty_stack_and_bad_plies() {
    assert!(matches!(
        Laminate::new(2, Vec::new()),
        Err(FemError::Section(SectionError::EmptyLaminate {
            laminate: 2
        }))
    ));
    for thickness in [0.0, -0.1, f64::NAN] {
        let plies = vec![
            Ply {
                lamina: t300(),
                thickness: PLY,
                angle: 0.0,
            },
            Ply {
                lamina: t300(),
                thickness,
                angle: 0.0,
            },
        ];
        assert!(matches!(
            Laminate::new(2, plies),
            Err(FemError::Section(SectionError::PlyThickness {
                laminate: 2,
                ply: 1,
                ..
            }))
        ));
    }
    let plies = vec![Ply {
        lamina: t300(),
        thickness: PLY,
        angle: f64::INFINITY,
    }];
    assert!(matches!(
        Laminate::new(2, plies),
        Err(FemError::Section(SectionError::PlyAngle {
            laminate: 2,
            ply: 0,
            ..
        }))
    ));
}

#[test]
fn laminate_refuses_a_quasi_isotropic_poisson_ratio_the_membrane_cannot_take() {
    // A valid lamina (ν12² < E1/E2) whose quasi-isotropic Poisson ratio
    // U4/U1 ≈ 0.95 lies outside (−1, ½): the OPT membrane's β₀ =
    // (1 − 4ν²)/2 would be negative.
    let ply = Lamina::new(0, 1.0, 1.0, 0.9, 0.01).expect("a valid lamina");
    let result = Laminate::new(
        4,
        vec![Ply {
            lamina: ply,
            thickness: 1.0,
            angle: 0.0,
        }],
    );
    assert!(
        matches!(
            result,
            Err(FemError::Section(SectionError::QuasiIsotropicPoisson { laminate: 4, value }))
                if (value - 0.947).abs() < 1e-3
        ),
        "{result:?}"
    );
}

// ── A, B and D of classical lamination theory ────────────────────────────────

#[test]
fn cross_ply_symmetric_abd_matches_lamination_theory() {
    // [0/90]s: plies 0, 90, 90, 0 from the bottom, z from −2t to 2t.
    let ply = PLY;
    let stack = laminate(&[0.0, 90.0, 90.0, 0.0]);
    assert!((stack.thickness() - 4.0 * ply).abs() <= 1e-15);
    assert_matrix(
        "A",
        stack.extension(),
        &combine(&[(2.0 * ply, 0), (2.0 * ply, 90)]),
        1e-10,
    );
    assert_no_coupling(&stack);
    let expected_bending = combine(&[(14.0 * ply.powi(3) / 3.0, 0), (2.0 * ply.powi(3) / 3.0, 90)]);
    assert_matrix("D", stack.bending(), &expected_bending, 1e-10);
}

#[test]
fn angle_ply_symmetric_abd_matches_lamination_theory() {
    // [±45]s: plies 45, −45, −45, 45.
    let ply = PLY;
    let stack = laminate(&[45.0, -45.0, -45.0, 45.0]);
    assert_matrix(
        "A",
        stack.extension(),
        &combine(&[(2.0 * ply, 45), (2.0 * ply, -45)]),
        1e-10,
    );
    assert_no_coupling(&stack);
    let expected_bending = combine(&[
        (14.0 * ply.powi(3) / 3.0, 45),
        (2.0 * ply.powi(3) / 3.0, -45),
    ]);
    assert_matrix("D", stack.bending(), &expected_bending, 1e-10);
    // A balanced angle ply has no shear–extension coupling, but its outer
    // +45° plies leave bending–twisting coupling.
    assert!(stack.extension()[0][2].abs() <= 1e-10 * largest(stack.extension()));
    assert!(stack.bending()[0][2].abs() > 1e-3 * largest(stack.bending()));
}

#[test]
fn unsymmetric_cross_ply_couples_extension_and_bending() {
    // [0/90]: the 0° ply at the bottom, z ∈ [−ply, 0]; the 90° ply on top.
    let ply = PLY;
    let stack = laminate(&[0.0, 90.0]);
    assert_matrix(
        "A",
        stack.extension(),
        &combine(&[(ply, 0), (ply, 90)]),
        1e-10,
    );
    assert_matrix(
        "B",
        stack.coupling(),
        &combine(&[(-ply * ply / 2.0, 0), (ply * ply / 2.0, 90)]),
        1e-10,
    );
    assert_matrix(
        "D",
        stack.bending(),
        &combine(&[(ply.powi(3) / 3.0, 0), (ply.powi(3) / 3.0, 90)]),
        1e-10,
    );
}

#[test]
fn antisymmetric_angle_ply_couples_extension_and_twist() {
    // [+45/−45]: B16 and B26 are the only coupling.
    let ply = PLY;
    let stack = laminate(&[45.0, -45.0]);
    let expected_coupling = combine(&[(-ply * ply / 2.0, 45), (ply * ply / 2.0, -45)]);
    assert_matrix("B", stack.coupling(), &expected_coupling, 1e-10);
    assert!(expected_coupling[0][2].abs() > 0.0 && expected_coupling[1][2].abs() > 0.0);
    assert!(expected_coupling[0][0].abs() <= 1e-10 * largest(&expected_coupling));
}

// ── A, B and D against published values ─────────────────────────────────────

/// Polar invariants (T0, T1, R0, R1) of a plane stiffness in engineering
/// notation (P. Vannucci, *Anisotropic Elasticity*, and arXiv:2307.15018
/// eqs. (12)–(13)): 8T0 = M11 − 2M12 + 4M66 + M22, 8T1 = M11 + 2M12 + M22,
/// 8R0·e^{4iΦ0} = M11 − 2M12 − 4M66 + M22 + 4i(M16 − M26),
/// 8R1·e^{2iΦ1} = M11 − M22 + 2i(M16 + M26).
fn polar(matrix: &Matrix3) -> [f64; 4] {
    let t0 = (matrix[0][0] - 2.0 * matrix[0][1] + 4.0 * matrix[2][2] + matrix[1][1]) / 8.0;
    let t1 = (matrix[0][0] + 2.0 * matrix[0][1] + matrix[1][1]) / 8.0;
    let r0 = f64::hypot(
        matrix[0][0] - 2.0 * matrix[0][1] - 4.0 * matrix[2][2] + matrix[1][1],
        4.0 * (matrix[0][2] - matrix[1][2]),
    ) / 8.0;
    let r1 = f64::hypot(
        matrix[0][0] - matrix[1][1],
        2.0 * (matrix[0][2] + matrix[1][2]),
    ) / 8.0;
    [t0, t1, r0, r1]
}

fn scaled(matrix: &Matrix3, factor: f64) -> Matrix3 {
    matrix.map(|row| row.map(|entry| entry * factor))
}

/// Within half a unit of the last printed digit `unit`.
fn assert_printed(name: &str, value: f64, printed: f64, unit: f64) {
    assert!(
        (value - printed).abs() <= 0.5 * unit,
        "{name} = {value}, printed {printed} (±{})",
        0.5 * unit
    );
}

#[test]
fn t300_ply_matches_its_published_polar_moduli() {
    // P. Vannucci, "Coupled thermoelastic isotropic laminates", J. Eng. Mech.
    // 2024, open preprint https://arxiv.org/abs/2307.15018, table 4:
    // T300/5208 with T0 = 26880, T1 = 24740, R0 = 19710, R1 = 21430 MPa,
    // Φ0 = Φ1 = 0. The same E1, E2, G12, ν12 are in NASA TM-87601 (1985),
    // table II, https://ntrs.nasa.gov/citations/19860001446.
    let ply = laminate(&[0.0]);
    let [t0, t1, r0, r1] = polar(&scaled(ply.extension(), 1.0 / PLY));
    assert_printed("T0", t0, 26_880.0, 10.0);
    assert_printed("T1", t1, 24_740.0, 10.0);
    assert_printed("R0", r0, 19_710.0, 10.0);
    assert_printed("R1", r1, 21_430.0, 10.0);
}

#[test]
fn t300_quasi_homogeneous_laminate_matches_its_published_a_b_d() {
    // Vannucci (arXiv:2307.15018), example 3: the first 16-ply sequence of
    // table 1, T300/5208 plies of height = 0.125 mm (table 4), listed from the
    // bottom. Table 5 gives A* = A/height and D* = 12·D/h³ isotropic with
    // T0 = 26880 and T1 = 24740 MPa, and B* = 2·B/h² with R1 = 3684 MPa at
    // Φ1 = −90° and every other modulus null; eq. (73) turns that into
    // B*11 = −4·R1, B*22 = 4·R1.
    let stack = laminate(&[
        0.0, 45.0, -45.0, 0.0, -45.0, 90.0, 0.0, 45.0, 45.0, 90.0, 0.0, -45.0, 90.0, -45.0, 45.0,
        90.0,
    ]);
    let height = stack.thickness();
    for (name, normalised) in [
        ("A*", scaled(stack.extension(), 1.0 / height)),
        ("D*", scaled(stack.bending(), 12.0 / height.powi(3))),
    ] {
        let [t0, t1, r0, r1] = polar(&normalised);
        assert_printed(&format!("{name} T0"), t0, 26_880.0, 10.0);
        assert_printed(&format!("{name} T1"), t1, 24_740.0, 10.0);
        assert!(r0 <= 1e-10 * t0 && r1 <= 1e-10 * t0, "{name} is isotropic");
    }
    let coupling = scaled(stack.coupling(), 2.0 / (height * height));
    assert_printed("B*11 / −4", -coupling[0][0] / 4.0, 3_684.0, 1.0);
    assert_printed("B*22 / 4", coupling[1][1] / 4.0, 3_684.0, 1.0);
    let rest = [
        coupling[0][1],
        coupling[0][2],
        coupling[1][2],
        coupling[2][2],
    ];
    assert!(rest
        .iter()
        .all(|entry| entry.abs() <= 1e-10 * coupling[1][1]));
}

#[test]
fn unsymmetric_cross_ply_matches_roylance_example() {
    // D. Roylance, "Laminated composite plates", MIT 3.11 notes (2000),
    // example 2, https://web.mit.edu/course/3/3.11/www/modules/laminates.pdf:
    // [0/90] from the bottom, E1 = 230 GPa, E2 = 6.6 GPa, ν12 = 0.25,
    // G12 = 4.8 GPa, plies 0.5 thick, printed to 4 significant digits (Pa,
    // unit width). Its 16 and 26 entries are cos 90° round-off.
    let ply = Lamina::new(0, 230e9, 6.6e9, 0.25, 4.8e9).expect("valid lamina");
    let stack = Laminate::new(
        0,
        [0.0, 90.0]
            .map(|angle| Ply {
                lamina: ply,
                thickness: 0.5,
                angle,
            })
            .to_vec(),
    )
    .expect("valid layup");
    let (extension, coupling, bending) = (stack.extension(), stack.coupling(), stack.bending());
    for (name, value, printed, unit) in [
        ("A11", extension[0][0], 0.1185e12, 1e8),
        ("A22", extension[1][1], 0.1185e12, 1e8),
        ("A12", extension[0][1], 0.1653e10, 1e6),
        ("A66", extension[2][2], 0.4800e10, 1e6),
        ("B11", coupling[0][0], -0.2798e11, 1e7),
        ("B22", coupling[1][1], 0.2798e11, 1e7),
        ("B12", coupling[0][1], 0.0, 1e7),
        ("B66", coupling[2][2], 0.0, 1e7),
        ("D11", bending[0][0], 0.9876e10, 1e6),
        ("D22", bending[1][1], 0.9876e10, 1e6),
        ("D12", bending[0][1], 0.1377e9, 1e5),
        ("D66", bending[2][2], 0.4000e9, 1e5),
    ] {
        assert_printed(name, value, printed, unit);
    }
}

// ── Facet stiffness ──────────────────────────────────────────────────────────

/// A tilted, scalene facet with no edge along a global axis.
const CORNERS: [[f64; 3]; 3] = [[0.1, 0.2, 0.3], [1.3, 0.1, 0.5], [0.4, 1.1, 0.9]];

fn normal_of(corners: &[[f64; 3]; 3]) -> [f64; 3] {
    let first = sub(corners[1], corners[0]);
    let second = sub(corners[2], corners[0]);
    let normal = cross(first, second);
    let length = dot(normal, normal).sqrt();
    normal.map(|component| component / length)
}

fn own_axes(corners: &[[f64; 3]; 3]) -> [[f64; 3]; 3] {
    [normal_of(corners); 3]
}

/// One facet carrying `section`, with `direction` as its reference
/// direction.
fn single_facet(
    corners: &[[f64; 3]; 3],
    section: ShellSection,
    direction: [f64; 3],
) -> Result<ShellMesh, FemError> {
    let flat: Vec<f64> = corners.iter().flatten().copied().collect();
    ShellMesh::with_sections(&flat, &[0, 1, 2], &[0], vec![section], &direction)
}

fn facet_matrix(mesh: &ShellMesh) -> [[f64; 18]; 18] {
    mesh.facet_stiffness(0, &mesh.drilling_normals()[0])
}

fn largest18(matrix: &[[f64; 18]; 18]) -> f64 {
    matrix
        .iter()
        .flatten()
        .fold(0.0_f64, |acc, value| acc.max(value.abs()))
}

fn assert_same_facet(name: &str, computed: &[[f64; 18]; 18], reference: &[[f64; 18]; 18]) {
    let scale = largest18(reference);
    for row in 0..18 {
        for col in 0..18 {
            assert!(
                (computed[row][col] - reference[row][col]).abs() <= 1e-12 * scale,
                "{name}: K[{row}][{col}] = {:e}, reference {:e}",
                computed[row][col],
                reference[row][col]
            );
        }
    }
}

#[test]
fn a_homogeneous_section_is_bit_for_bit_the_isotropic_facet() {
    let material = Isotropic::new(0, 200_000.0, 0.3).expect("valid material");
    let mesh = single_facet(
        &CORNERS,
        ShellSection::Homogeneous {
            thickness: 0.02,
            material,
        },
        [1.0, 0.0, 0.0],
    )
    .expect("valid mesh");
    let reference = facet_stiffness(&CORNERS, &own_axes(&CORNERS), 0.02, &material);
    assert_eq!(facet_matrix(&mesh), reference);
    let classic = ShellMesh::new(
        &CORNERS.iter().flatten().copied().collect::<Vec<_>>(),
        &[0, 1, 2],
        &[0.02],
        &[0],
        vec![material],
    )
    .expect("valid mesh");
    assert_eq!(facet_matrix(&classic), reference);
}

#[test]
fn a_single_isotropic_ply_gives_the_homogeneous_facet() {
    let (young, poisson, thickness) = (200_000.0, 0.3, 0.02);
    let material = Isotropic::new(0, young, poisson).expect("valid material");
    let reference = facet_stiffness(&CORNERS, &own_axes(&CORNERS), thickness, &material);
    let ply = Lamina::new(0, young, young, poisson, young / (2.0 * (1.0 + poisson)))
        .expect("an isotropic ply");
    // The ply angle and the reference direction must not matter.
    for (angle, direction) in [(0.0, [1.0, 0.0, 0.0]), (37.0, [0.3, -0.8, 0.2])] {
        let stack = Laminate::new(
            0,
            vec![Ply {
                lamina: ply,
                thickness,
                angle,
            }],
        )
        .expect("one ply");
        let mesh =
            single_facet(&CORNERS, ShellSection::Laminate(stack), direction).expect("valid mesh");
        assert_same_facet("single isotropic ply", &facet_matrix(&mesh), &reference);
    }
}

/// An unsymmetric, unbalanced layup: every A, B and D entry non-zero.
fn general_layup() -> Laminate {
    laminate(&[0.0, 30.0, -60.0, 90.0, 15.0])
}

/// The 18 DOFs of a rigid motion: translation for mode 0..3, rotation about
/// the global axis `mode − 3` through the origin for 3..6.
fn rigid_mode(corners: &[[f64; 3]; 3], mode: usize) -> [f64; 18] {
    let mut motion = [0.0; 18];
    for (node, corner) in corners.iter().enumerate() {
        if mode < 3 {
            motion[6 * node + mode] = 1.0;
        } else {
            let mut spin = [0.0; 3];
            spin[mode - 3] = 1.0;
            motion[6 * node..6 * node + 3].copy_from_slice(&cross(spin, *corner));
            motion[6 * node + 3..6 * node + 6].copy_from_slice(&spin);
        }
    }
    motion
}

#[test]
fn a_laminate_facet_is_symmetric_with_exactly_six_rigid_modes() {
    for stack in [
        general_layup(),
        laminate(&[0.0, 90.0]),
        laminate(&[45.0, -45.0]),
    ] {
        let mesh = single_facet(&CORNERS, ShellSection::Laminate(stack), [0.2, 0.9, -0.1])
            .expect("valid mesh");
        let stiffness = facet_matrix(&mesh);
        let scale = largest18(&stiffness);
        for row in 0..18 {
            for col in 0..18 {
                assert!(
                    (stiffness[row][col] - stiffness[col][row]).abs() <= 1e-12 * scale,
                    "K[{row}][{col}] ≠ K[{col}][{row}]"
                );
            }
        }
        for mode in 0..6 {
            let motion = rigid_mode(&CORNERS, mode);
            for (dof, row) in stiffness.iter().enumerate() {
                let force: f64 = row
                    .iter()
                    .zip(&motion)
                    .map(|(entry, value)| entry * value)
                    .sum();
                assert!(
                    force.abs() <= 1e-10 * scale,
                    "rigid mode {mode} loads DOF {dof} with {force:e}"
                );
            }
        }
        let eigenvalues = symmetric_eigenvalues(stiffness);
        let zero = eigenvalues
            .iter()
            .filter(|value| value.abs() <= 1e-10 * scale)
            .count();
        assert_eq!(zero, 6, "eigenvalues {eigenvalues:?}");
        assert!(
            eigenvalues.iter().all(|&value| value > -1e-10 * scale),
            "positive semi-definite: {eigenvalues:?}"
        );
    }
}

/// `direction` turned by `angle` degrees about the unit `axis` (Rodrigues).
fn turn(direction: [f64; 3], axis: [f64; 3], angle: f64) -> [f64; 3] {
    let (sin, cos) = angle.to_radians().sin_cos();
    let across = cross(axis, direction);
    let along = dot(axis, direction);
    std::array::from_fn(|i| direction[i] * cos + across[i] * sin + axis[i] * along * (1.0 - cos))
}

#[test]
fn turning_the_reference_and_counter_turning_the_plies_changes_nothing() {
    let angles = [0.0, 30.0, -60.0, 90.0, 15.0];
    // Out of the facet plane on purpose: only its projection counts.
    let direction = [0.2, 0.9, -0.1];
    let normal = normal_of(&CORNERS);
    let reference = facet_matrix(
        &single_facet(
            &CORNERS,
            ShellSection::Laminate(laminate(&angles)),
            direction,
        )
        .expect("valid mesh"),
    );
    for phi in [25.0, -70.0, 180.0] {
        let turned: Vec<f64> = angles.iter().map(|angle| angle - phi).collect();
        let mesh = single_facet(
            &CORNERS,
            ShellSection::Laminate(laminate(&turned)),
            turn(direction, normal, phi),
        )
        .expect("valid mesh");
        assert_same_facet(&format!("φ = {phi}°"), &facet_matrix(&mesh), &reference);
    }
    // And the turn alone does change it: the test is not vacuous.
    let turned_only = facet_matrix(
        &single_facet(
            &CORNERS,
            ShellSection::Laminate(laminate(&angles)),
            turn(direction, normal, 25.0),
        )
        .expect("valid mesh"),
    );
    let differs = (0..18).any(|row| {
        (0..18).any(|col| {
            (turned_only[row][col] - reference[row][col]).abs() > 1e-6 * largest18(&reference)
        })
    });
    assert!(differs);
}

#[test]
fn a_reference_direction_near_the_normal_is_refused() {
    // The facet lies in z = 0 with normal +z.
    let corners = [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]];
    let section = || ShellSection::Laminate(laminate(&[0.0, 90.0, 90.0, 0.0]));
    for degrees in [0.0, 5.0, 9.9, 170.1, 180.0] {
        let (sin, cos) = f64::to_radians(degrees).sin_cos();
        let result = single_facet(&corners, section(), [sin, 0.0, cos]);
        assert!(
            matches!(
                result,
                Err(FemError::Section(SectionError::ReferenceAlongNormal {
                    triangle: 0,
                    section: 0,
                    ..
                }))
            ),
            "{degrees}° from the normal: {result:?}"
        );
    }
    for degrees in [10.1, 45.0, 90.0, 169.9] {
        let (sin, cos) = f64::to_radians(degrees).sin_cos();
        assert!(
            single_facet(&corners, section(), [sin, 0.0, cos]).is_ok(),
            "{degrees}° from the normal"
        );
    }
    let error = single_facet(&corners, section(), [0.0, 0.0, 1.0]).expect_err("along normal");
    let message = error.to_string();
    assert!(
        message.contains("triangle 0") && message.contains("section 0"),
        "{message}"
    );
    for bad in [[0.0, 0.0, 0.0], [f64::NAN, 1.0, 0.0]] {
        assert!(matches!(
            single_facet(&corners, section(), bad),
            Err(FemError::Section(SectionError::ReferenceDirection {
                triangle: 0,
                ..
            }))
        ));
    }
}

#[test]
fn with_sections_checks_its_arrays() {
    let flat: Vec<f64> = CORNERS.iter().flatten().copied().collect();
    let section = || ShellSection::Laminate(laminate(&[0.0, 90.0]));
    assert!(matches!(
        ShellMesh::with_sections(&flat, &[0, 1, 2], &[1], vec![section()], &[1.0, 0.0, 0.0]),
        Err(FemError::ShellSectionOutOfRange {
            triangle: 0,
            section: 1,
            count: 1
        })
    ));
    assert!(matches!(
        ShellMesh::with_sections(&flat, &[0, 1, 2], &[0], vec![section()], &[1.0, 0.0]),
        Err(FemError::ReferenceDirectionCount {
            count: 2,
            triangles: 1
        })
    ));
}

// ── Strips: coupling and bending against lamination theory ───────────────────

/// A flat strip [0, L]×[0, b] in z = 0, nx × ny cells of two triangles, node
/// (i, j) = i·(ny + 1) + j, the reference direction along x.
struct Strip {
    size: [f64; 2],
    cells: [usize; 2],
    mesh: ShellMesh,
}

impl Strip {
    fn new(size: [f64; 2], cells: [usize; 2], stack: Laminate) -> Self {
        let [nx, ny] = cells;
        let mut vertices = Vec::new();
        for i in 0..=nx {
            for j in 0..=ny {
                vertices.extend([
                    size[0] * i as f64 / nx as f64,
                    size[1] * j as f64 / ny as f64,
                    0.0,
                ]);
            }
        }
        let id = |i: usize, j: usize| (i * (ny + 1) + j) as u32;
        let mut triangles = Vec::new();
        for i in 0..nx {
            for j in 0..ny {
                // Alternate the diagonal so the mesh has no preferred skew.
                let (a0, a1, a2, a3) = (id(i, j), id(i + 1, j), id(i + 1, j + 1), id(i, j + 1));
                if (i + j) % 2 == 0 {
                    triangles.extend([a0, a1, a2, a0, a2, a3]);
                } else {
                    triangles.extend([a0, a1, a3, a1, a2, a3]);
                }
            }
        }
        let count = triangles.len() / 3;
        let directions: Vec<f64> = [1.0, 0.0, 0.0].repeat(count);
        let mesh = ShellMesh::with_sections(
            &vertices,
            &triangles,
            &vec![0; count],
            vec![ShellSection::Laminate(stack)],
            &directions,
        )
        .expect("valid strip");
        Self { size, cells, mesh }
    }

    fn node(&self, i: usize, j: usize) -> usize {
        i * (self.cells[1] + 1) + j
    }

    /// The force each node of the edge x = `i`·Δx carries from `total`
    /// spread evenly over the width: half shares at the two corners.
    fn edge_shares(&self, total: f64) -> Vec<f64> {
        let ny = self.cells[1];
        (0..=ny)
            .map(|j| {
                let share = total / ny as f64;
                if j == 0 || j == ny {
                    share / 2.0
                } else {
                    share
                }
            })
            .collect()
    }

    fn solve(&self, fixed: &[u32], forces: &[f64]) -> Vec<f64> {
        let stiffness = assemble_shell_stiffness(&self.mesh);
        let values = vec![0.0; fixed.len()];
        solve_shell_static(&self.mesh, &stiffness, fixed, &values, forces, SETTINGS)
            .expect("the strip solves")
            .dofs
    }
}

/// Inverse of a 6×6 matrix by Gauss–Jordan elimination with partial
/// pivoting.
fn invert6(matrix: &[[f64; 6]; 6]) -> [[f64; 6]; 6] {
    let mut work = *matrix;
    let mut inverse: [[f64; 6]; 6] =
        std::array::from_fn(|row| std::array::from_fn(|col| f64::from(u8::from(row == col))));
    for step in 0..6 {
        let pivot = (step..6)
            .max_by(|&first, &second| work[first][step].abs().total_cmp(&work[second][step].abs()))
            .expect("rows remain");
        work.swap(step, pivot);
        inverse.swap(step, pivot);
        let scale = work[step][step];
        for col in 0..6 {
            work[step][col] /= scale;
            inverse[step][col] /= scale;
        }
        for row in 0..6 {
            if row != step {
                let factor = work[row][step];
                for col in 0..6 {
                    work[row][col] -= factor * work[step][col];
                    inverse[row][col] -= factor * inverse[step][col];
                }
            }
        }
    }
    inverse
}

/// [ε⁰; κ] for the resultants [N; M] from the inverse of [[A, B], [B, D]].
fn midplane_response(stack: &Laminate, resultants: [f64; 6]) -> [f64; 6] {
    let (extension, coupling, bending) = (stack.extension(), stack.coupling(), stack.bending());
    let abd: [[f64; 6]; 6] = std::array::from_fn(|row| {
        std::array::from_fn(|col| match (row < 3, col < 3) {
            (true, true) => extension[row][col],
            (true, false) => coupling[row][col - 3],
            (false, true) => coupling[row - 3][col],
            (false, false) => bending[row - 3][col - 3],
        })
    });
    let inverse = invert6(&abd);
    std::array::from_fn(|row| (0..6).map(|col| inverse[row][col] * resultants[col]).sum())
}

/// Pull a free strip with the line force `resultant` (N/mm) along x, loaded
/// as the element lumps a uniform edge traction, and read
/// the mid-plane strain εx and the curvatures (κx, κy, κxy) across its
/// middle. The DKT rotations give the plate curvature directly:
/// βx = θy and βy = −θx, so κx = ∂θy/∂x, κy = −∂θx/∂y and
/// κxy = ∂θy/∂y − ∂θx/∂x (Batoz, Bathe & Ho 1980), and ε(z) = ε⁰ + z·κ
/// along the facet normal.
fn pulled_strip(stack: Laminate, resultant: f64) -> ([f64; 4], [f64; 6]) {
    let response = midplane_response(&stack, [resultant, 0.0, 0.0, 0.0, 0.0, 0.0]);
    let strip = Strip::new([40.0, 10.0], [16, 4], stack);
    let [nx, ny] = strip.cells;
    let mut forces = vec![0.0; 6 * strip.mesh.vertex_count()];
    for (j, share) in strip
        .edge_shares(resultant * strip.size[1])
        .iter()
        .enumerate()
    {
        forces[6 * strip.node(nx, j)] += share;
        forces[6 * strip.node(0, j)] -= share;
    }
    // The OPT membrane lumps a uniform edge traction q into q·Δ/2 at each
    // end of a segment of length Δ plus drilling moments ∓α_b·q·Δ²/12 there
    // (α_b = 3/2, Felippa 2003, the boundary field of its basic stiffness):
    // they cancel between segments and remain at the corners.
    let segment = strip.size[1] / ny as f64;
    let drilling = 1.5 * resultant * segment * segment / 12.0;
    for j in 0..ny {
        forces[6 * strip.node(nx, j) + 5] -= drilling;
        forces[6 * strip.node(nx, j + 1) + 5] += drilling;
        forces[6 * strip.node(0, j) + 5] += drilling;
        forces[6 * strip.node(0, j + 1) + 5] -= drilling;
    }
    // Hold one corner fully: the load is self-equilibrated, so the support
    // carries nothing and the strip deforms freely.
    let fixed: Vec<u32> = (0..6)
        .map(|component| (6 * strip.node(0, 0) + component) as u32)
        .collect();
    let dofs = strip.solve(&fixed, &forces);
    let value = |i: usize, j: usize, component: usize| dofs[6 * strip.node(i, j) + component];
    let (dx, dy) = (strip.size[0] / nx as f64, strip.size[1] / ny as f64);
    let (i, j) = (nx / 2, ny / 2);
    let measured = [
        (value(i + 1, j, 0) - value(i - 1, j, 0)) / (2.0 * dx),
        (value(i + 1, j, 4) - value(i - 1, j, 4)) / (2.0 * dx),
        -(value(i, j + 1, 3) - value(i, j - 1, 3)) / (2.0 * dy),
        (value(i, j + 1, 4) - value(i, j - 1, 4)) / (2.0 * dy)
            - (value(i + 1, j, 3) - value(i - 1, j, 3)) / (2.0 * dx),
    ];
    (measured, response)
}

#[test]
fn an_unsymmetric_cross_ply_strip_curves_under_tension() {
    let (measured, expected) = pulled_strip(laminate(&[0.0, 90.0]), 100.0);
    let [strain, kx, ky, kxy] = measured;
    assert!(expected[3].abs() > 1e-3 * expected[0].abs(), "B bends it");
    assert_close("εx", strain, expected[0], 1e-6);
    assert_close("κx", kx, expected[3], 1e-6);
    // B22 = −B11 and A11 = A22 leave κy at round-off in lamination theory.
    assert!(expected[4].abs() <= 1e-12 * kx.abs());
    assert!(
        ky.abs() <= 1e-6 * kx.abs(),
        "no transverse bending: κy = {ky:e}"
    );
    assert!(kxy.abs() <= 1e-6 * kx.abs(), "no twist: κxy = {kxy:e}");
}

#[test]
fn an_antisymmetric_angle_ply_strip_twists_under_tension() {
    let (measured, expected) = pulled_strip(laminate(&[45.0, -45.0]), 100.0);
    let [strain, kx, ky, kxy] = measured;
    assert!(
        expected[5].abs() > 1e-3 * expected[0].abs(),
        "B16 twists it"
    );
    assert_close("εx", strain, expected[0], 1e-6);
    assert_close("κxy", kxy, expected[5], 1e-6);
    assert!(kx.abs() <= 1e-6 * kxy.abs(), "no bending: κx = {kx:e}");
    assert!(ky.abs() <= 1e-6 * kxy.abs(), "no bending: κy = {ky:e}");
}

fn assert_close(name: &str, value: f64, expected: f64, tolerance: f64) {
    assert!(
        (value - expected).abs() <= tolerance * expected.abs(),
        "{name} = {value:e}, lamination theory {expected:e} (error {:.3e})",
        (value - expected).abs() / expected.abs()
    );
}

/// Tip deflection of a cantilever strip L × b (clamped at x = 0, the line
/// load `force` shared over the tip edge) on a mesh of nx × ny cells, as the
/// mean w across the tip.
fn cantilever_tip(stack: Laminate, cells: [usize; 2], force: f64) -> f64 {
    let strip = Strip::new([100.0, 10.0], cells, stack);
    let [nx, ny] = cells;
    let mut fixed = Vec::new();
    for j in 0..=ny {
        fixed.extend((0..6).map(|component| (6 * strip.node(0, j) + component) as u32));
    }
    let mut forces = vec![0.0; 6 * strip.mesh.vertex_count()];
    for (j, share) in strip.edge_shares(force).iter().enumerate() {
        forces[6 * strip.node(nx, j) + 2] += share;
    }
    let dofs = strip.solve(&fixed, &forces);
    (0..=ny)
        .map(|j| dofs[6 * strip.node(nx, j) + 2])
        .sum::<f64>()
        / (ny + 1) as f64
}

#[test]
fn orthotropic_cantilever_strips_match_beam_theory() {
    let (length, width, force): (f64, f64, f64) = (100.0, 10.0, 1.0);
    for angle in [0.0, 90.0] {
        let stack = laminate(&[angle; 8]);
        // A narrow strip bends with M_y free: its rigidity is 1/D*₁₁, where
        // D* = D⁻¹, and δ = P·L³·D*₁₁/(3·b).
        let bending = stack.bending();
        let compliance = invert3(bending)[0][0];
        let reference = force * length.powi(3) * compliance / (3.0 * width);
        let tips: Vec<f64> = [[10, 1], [20, 2], [40, 4], [80, 8]]
            .into_iter()
            .map(|cells| cantilever_tip(stack.clone(), cells, force))
            .collect();
        // The last refinement changes the tip less than the first, and by
        // less than 0.01 %. The limit is the plate's, a little stiffer than
        // the beam's because the clamp holds the anticlastic curvature (by at
        // most ν12·ν21 = 0.45 % here).
        let changes: Vec<f64> = tips
            .windows(2)
            .map(|pair| ((pair[1] - pair[0]) / reference).abs())
            .collect();
        let last = changes[changes.len() - 1];
        assert!(
            last < changes[0] && last < 1e-4,
            "[{angle}]₈ converges: tips {tips:?}, reference {reference}"
        );
        let error = (tips[tips.len() - 1] - reference) / reference;
        assert!(
            error.abs() < 0.01,
            "[{angle}]₈ within 1 %: tips {tips:?}, reference {reference}"
        );
        println!("[{angle}]₈: reference {reference:.6e}, tips {tips:?}");
    }
}

fn invert3(matrix: &Matrix3) -> Matrix3 {
    let cofactor = |row: usize, col: usize| {
        let (r1, r2) = ((row + 1) % 3, (row + 2) % 3);
        let (c1, c2) = ((col + 1) % 3, (col + 2) % 3);
        matrix[r1][c1] * matrix[r2][c2] - matrix[r1][c2] * matrix[r2][c1]
    };
    let determinant: f64 = (0..3).map(|col| matrix[0][col] * cofactor(0, col)).sum();
    std::array::from_fn(|row| std::array::from_fn(|col| cofactor(col, row) / determinant))
}

// ── Small linear algebra ─────────────────────────────────────────────────────

fn sub(lhs: [f64; 3], rhs: [f64; 3]) -> [f64; 3] {
    [lhs[0] - rhs[0], lhs[1] - rhs[1], lhs[2] - rhs[2]]
}

fn dot(lhs: [f64; 3], rhs: [f64; 3]) -> f64 {
    lhs[0] * rhs[0] + lhs[1] * rhs[1] + lhs[2] * rhs[2]
}

fn cross(lhs: [f64; 3], rhs: [f64; 3]) -> [f64; 3] {
    [
        lhs[1] * rhs[2] - lhs[2] * rhs[1],
        lhs[2] * rhs[0] - lhs[0] * rhs[2],
        lhs[0] * rhs[1] - lhs[1] * rhs[0],
    ]
}

/// Eigenvalues of a symmetric matrix by cyclic Jacobi rotations (G. H.
/// Golub and C. F. Van Loan, *Matrix Computations*, §8.5, the textbook
/// method).
fn symmetric_eigenvalues(mut matrix: [[f64; 18]; 18]) -> Vec<f64> {
    for _sweep in 0..100 {
        let off: f64 = (0..18)
            .flat_map(|row| {
                (0..18)
                    .filter(move |&col| col != row)
                    .map(move |col| (row, col))
            })
            .map(|(row, col)| matrix[row][col] * matrix[row][col])
            .sum();
        if off <= 1e-30 * largest18(&matrix).powi(2) {
            break;
        }
        for first in 0..18 {
            for second in first + 1..18 {
                let pivot = matrix[first][second];
                if pivot == 0.0 {
                    continue;
                }
                let theta = (matrix[second][second] - matrix[first][first]) / (2.0 * pivot);
                let tangent = if theta == 0.0 {
                    1.0
                } else {
                    theta.signum() / (theta.abs() + theta.mul_add(theta, 1.0).sqrt())
                };
                let cosine = 1.0 / tangent.mul_add(tangent, 1.0).sqrt();
                let sine = tangent * cosine;
                for row in &mut matrix {
                    let (left, right) = (row[first], row[second]);
                    row[first] = cosine * left - sine * right;
                    row[second] = sine * left + cosine * right;
                }
                let (upper, lower) = matrix.split_at_mut(second);
                for (left, right) in upper[first].iter_mut().zip(lower[0].iter_mut()) {
                    let (top, bottom) = (*left, *right);
                    *left = cosine * top - sine * bottom;
                    *right = sine * top + cosine * bottom;
                }
            }
        }
    }
    (0..18).map(|i| matrix[i][i]).collect()
}
