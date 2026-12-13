// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Eigenvalues and dominant invariant subspaces of small dense
//! non-symmetric matrices, as GMRES with deflated restarting takes them
//! from its least-squares matrix.
//!
//! * The eigenvalues of a triangular matrix are its diagonal.
//! * A rotation block gives its complex conjugate pair.
//! * The roots of a polynomial are the eigenvalues of its companion matrix.
//! * The subspace of the largest eigenvalues of a dense non-symmetric
//!   matrix is invariant and orthonormal, a complex pair kept whole.
//! * A non-finite matrix is refused.

#![allow(
    clippy::expect_used,
    clippy::cast_precision_loss,
    reason = "test fixtures: small matrices whose indices are far below 2^52, and a fixture \
              that fails to build should abort the test"
)]

use kofem_fem::dense_eigen::{dominant_subspace, eigenvalues, Square};
use kofem_fem::FemError;

/// A deterministic sequence in [−1, 1) (a linear congruential generator).
fn pseudo_random(count: usize, seed: u64) -> Vec<f64> {
    let mut state = seed;
    (0..count)
        .map(|_| {
            state = state
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            (state >> 11) as f64 / (1_u64 << 52) as f64 - 1.0
        })
        .collect()
}

fn dot(left: &[f64], right: &[f64]) -> f64 {
    left.iter()
        .zip(right)
        .map(|(first, second)| first * second)
        .sum()
}

fn square(size: usize, entries: &[f64]) -> Square {
    Square::from_row_major(size, entries.to_vec()).expect("a square matrix")
}

/// Every expected eigenvalue matched by its own found one within
/// `tolerance`.
fn assert_close(found: &[(f64, f64)], expected: &[(f64, f64)], tolerance: f64) {
    assert_eq!(
        found.len(),
        expected.len(),
        "{found:?} against {expected:?}"
    );
    let mut unmatched = found.to_vec();
    for wanted in expected {
        let at = unmatched
            .iter()
            .position(|value| (value.0 - wanted.0).hypot(value.1 - wanted.1) <= tolerance);
        let at = at.unwrap_or_else(|| unreachable!("{wanted:?} not among {found:?}"));
        unmatched.swap_remove(at);
    }
}

#[test]
fn a_triangular_matrix_has_its_diagonal_as_eigenvalues() {
    let entries = [
        5.0, 1.0, 2.0, 3.0, //
        0.0, -4.0, 1.0, 7.0, //
        0.0, 0.0, 0.1, 2.0, //
        0.0, 0.0, 0.0, 3.0,
    ];
    let found = eigenvalues(&square(4, &entries)).expect("converges");
    assert_close(
        &found,
        &[(5.0, 0.0), (-4.0, 0.0), (0.1, 0.0), (3.0, 0.0)],
        1e-12,
    );
}

#[test]
fn a_rotation_block_gives_its_complex_pair() {
    let entries = [
        0.5, -2.0, 0.3, //
        2.0, 0.5, 0.7, //
        0.0, 0.0, -1.0,
    ];
    let found = eigenvalues(&square(3, &entries)).expect("converges");
    assert_close(&found, &[(0.5, 2.0), (0.5, -2.0), (-1.0, 0.0)], 1e-12);
}

#[test]
fn the_roots_of_a_polynomial_are_its_companion_matrix_eigenvalues() {
    // (x − 1)(x − 2)(x − 3)(x² − 2x + 2) = x⁵ − 8x⁴ + 25x³ − 40x² + 34x − 12.
    let coefficients = [-8.0, 25.0, -40.0, 34.0, -12.0];
    let size = coefficients.len();
    let mut entries = vec![0.0; size * size];
    for (column, coefficient) in coefficients.iter().enumerate() {
        entries[column] = -coefficient;
    }
    for row in 1..size {
        entries[row * size + row - 1] = 1.0;
    }
    let found = eigenvalues(&square(size, &entries)).expect("converges");
    assert_close(
        &found,
        &[(1.0, 0.0), (2.0, 0.0), (3.0, 0.0), (1.0, 1.0), (1.0, -1.0)],
        1e-9,
    );
}

#[test]
fn the_subspace_of_the_largest_eigenvalues_is_invariant_and_orthonormal() {
    let size = 30;
    let matrix = square(size, &pseudo_random(size * size, 7));
    let all = eigenvalues(&matrix).expect("converges");
    let mut moduli: Vec<f64> = all.iter().map(|value| value.0.hypot(value.1)).collect();
    moduli.sort_by(|first, second| second.total_cmp(first));
    for wanted in [1, 4, 9] {
        let basis = dominant_subspace(&matrix, wanted).expect("converges");
        let count = basis.len();
        assert!(
            count == wanted || count + 1 == wanted,
            "{count} vectors for {wanted} eigenvalues"
        );
        for (i, first) in basis.iter().enumerate() {
            for (j, second) in basis.iter().enumerate() {
                let product = dot(first, second);
                let expected = if i == j { 1.0 } else { 0.0 };
                assert!(
                    (product - expected).abs() <= 1e-12,
                    "QᵀQ[{i}][{j}] = {product}"
                );
            }
        }
        // B·Q = Q·(Qᵀ·B·Q) on an invariant subspace.
        let applied: Vec<Vec<f64>> = basis.iter().map(|column| matrix.apply(column)).collect();
        let mut projected = vec![0.0; count * count];
        for (row, vector) in basis.iter().enumerate() {
            for (column, image) in applied.iter().enumerate() {
                projected[row * count + column] = dot(vector, image);
            }
        }
        for (column, image) in applied.iter().enumerate() {
            let mut left = image.clone();
            for (row, vector) in basis.iter().enumerate() {
                for (value, basis_value) in left.iter_mut().zip(vector) {
                    *value -= projected[row * count + column] * basis_value;
                }
            }
            let error = left.iter().map(|value| value * value).sum::<f64>().sqrt();
            assert!(error <= 1e-10 * moduli[0], "‖B·q − Q·Qᵀ·B·q‖ = {error:e}");
        }
        let inside = eigenvalues(&square(count, &projected)).expect("converges");
        let mut inside: Vec<f64> = inside.iter().map(|value| value.0.hypot(value.1)).collect();
        inside.sort_by(|first, second| second.total_cmp(first));
        for (found, wanted) in inside.iter().zip(&moduli) {
            assert!(
                (found - wanted).abs() <= 1e-10 * moduli[0],
                "the subspace holds |λ| = {inside:?}, the largest are {:?}",
                &moduli[..count]
            );
        }
    }
}

#[test]
fn a_non_finite_matrix_is_refused() {
    let entries = [1.0, f64::NAN, 0.0, 1.0];
    assert!(matches!(
        eigenvalues(&square(2, &entries)),
        Err(FemError::NonFinite { .. })
    ));
    assert!(matches!(
        Square::from_row_major(2, vec![1.0; 3]),
        Err(FemError::InvalidSettings { .. })
    ));
}
