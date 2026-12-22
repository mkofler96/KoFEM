// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Conjugate gradients on the complement of a few directions
//! ([`Restricted`]): a matrix that falls short of positive only along the
//! directions left out is solved there, one that falls short elsewhere is
//! refused however stiff the preconditioner's matrix is, and directions that
//! depend on each other leave out their span once.

#![allow(
    clippy::expect_used,
    reason = "a fixture that fails to build should abort the test"
)]

use kofem_fem::amg::SymmetricGaussSeidel;
use kofem_fem::cg::{PcgRun, PcgStatus, Restricted, StoppingRule};
use kofem_fem::error::FemError;
use kofem_fem::sparse::CsrMatrix;

fn matrix(rows: &[[f64; 4]]) -> CsrMatrix {
    CsrMatrix::from_rows(
        &rows
            .iter()
            .map(|row| row.iter().copied().enumerate().collect())
            .collect::<Vec<_>>(),
    )
    .expect("square")
}

/// `rows` shifted by `shift` on the diagonal, symmetric Gauss–Seidel on it.
fn shifted(rows: &[[f64; 4]], shift: f64) -> SymmetricGaussSeidel {
    let mut shifted = rows.to_vec();
    for (index, row) in shifted.iter_mut().enumerate() {
        row[index] += shift;
    }
    SymmetricGaussSeidel::new(matrix(&shifted))
}

fn run(system: &mut Restricted, rhs: &[f64]) -> Result<Vec<f64>, FemError> {
    let mut run = PcgRun::start(system, rhs, 1e-12, StoppingRule::PreconditionedNorm)?;
    assert_eq!(run.advance(system, 100)?, PcgStatus::Converged);
    Ok(run.into_solution()?.0)
}

fn dot(lhs: &[f64], rhs: &[f64]) -> f64 {
    lhs.iter().zip(rhs).map(|(left, right)| left * right).sum()
}

/// Negative along (1, 1, 0, 0), coupled to the rest, positive definite on
/// its complement.
const SHORT_ALONG_LEFT_OUT: [[f64; 4]; 4] = [
    [0.5, -1.5, 0.3, 0.0],
    [-1.5, 0.5, 0.3, 0.0],
    [0.3, 0.3, 3.0, 1.0],
    [0.0, 0.0, 1.0, 4.0],
];

#[test]
fn a_matrix_short_only_along_the_directions_left_out_is_solved_on_the_rest() {
    let left_out = vec![1.0, 1.0, 0.0, 0.0];
    let operator = matrix(&SHORT_ALONG_LEFT_OUT);
    let rhs = [1.0, 2.0, 3.0, 4.0];
    let plain = PcgRun::start(
        &mut shifted(&SHORT_ALONG_LEFT_OUT, 0.0),
        &rhs,
        1e-12,
        StoppingRule::PreconditionedNorm,
    )
    .and_then(|mut run| run.advance(&mut shifted(&SHORT_ALONG_LEFT_OUT, 0.0), 100));
    assert!(
        matches!(plain, Err(FemError::NotPositiveDefinite { .. })),
        "unrestricted, CG breaks down: {plain:?}"
    );
    let mut system = Restricted::new(
        operator.clone(),
        Box::new(shifted(&SHORT_ALONG_LEFT_OUT, 5.0)),
        std::slice::from_ref(&left_out),
    )
    .expect("one direction");
    let solution = run(&mut system, &rhs).expect("positive definite on the rest");
    assert!(dot(&solution, &left_out).abs() <= 1e-12);
    let mut product = vec![0.0; 4];
    operator.mul_vec(&solution, &mut product);
    let residual: Vec<f64> = rhs
        .iter()
        .zip(&product)
        .map(|(load, force)| load - force)
        .collect();
    // The residual is left along the direction left out alone.
    let along = dot(&residual, &left_out) / dot(&left_out, &left_out);
    for (value, direction) in residual.iter().zip(&left_out) {
        assert!((value - along * direction).abs() <= 1e-10, "{residual:?}");
    }
}

#[test]
fn a_matrix_short_along_another_direction_is_refused_whatever_the_preconditioner() {
    let rows = [
        [2.0, 0.0, 0.0, 0.0],
        [0.0, -1.0, 0.2, 0.0],
        [0.0, 0.2, 3.0, 1.0],
        [0.0, 0.0, 1.0, 4.0],
    ];
    let mut system = Restricted::new(
        matrix(&rows),
        Box::new(shifted(&rows, 1e6)),
        &[vec![1.0, 0.0, 0.0, 0.0]],
    )
    .expect("one direction");
    let solved = run(&mut system, &[0.0, 1.0, 1.0, 1.0]);
    assert!(
        matches!(solved, Err(FemError::NotPositiveDefinite { .. })),
        "{solved:?}"
    );
}

#[test]
fn directions_that_depend_on_each_other_leave_out_their_span_once() {
    let left_out = vec![1.0, 1.0, 0.0, 0.0];
    let mut system = Restricted::new(
        matrix(&SHORT_ALONG_LEFT_OUT),
        Box::new(shifted(&SHORT_ALONG_LEFT_OUT, 5.0)),
        &[
            left_out.clone(),
            vec![0.0; 4],
            left_out.iter().map(|value| -3.0 * value).collect(),
        ],
    )
    .expect("dependent directions");
    let solution = run(&mut system, &[1.0, 2.0, 3.0, 4.0]).expect("solved on the rest");
    assert!(dot(&solution, &left_out).abs() <= 1e-12);
    assert!(solution[2].abs() > 0.1, "the rest is solved: {solution:?}");
}

#[test]
fn directions_of_another_length_are_refused() {
    let refused = Restricted::new(
        matrix(&SHORT_ALONG_LEFT_OUT),
        Box::new(shifted(&SHORT_ALONG_LEFT_OUT, 5.0)),
        &[vec![1.0, 1.0, 0.0]],
    );
    assert!(matches!(refused, Err(FemError::ForceLength { .. })));
}
