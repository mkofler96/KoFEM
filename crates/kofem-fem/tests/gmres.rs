// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Restarted, right-preconditioned GMRES for the non-symmetric tangent of
//! finite-deformation contact.
//!
//! * A non-symmetric convection–diffusion system is solved to the tolerance
//!   on the true residual ‖b − A·x‖ / ‖b‖, with and without restarts.
//! * An exact preconditioner solves in one iteration.
//! * The iterate is formed from the preconditioned vectors the Arnoldi
//!   steps used, so a preconditioner whose output differs between
//!   applications, as rounding amplified by it does, still reaches the
//!   tolerance on the true residual.
//! * Stepping the run in small budgets gives the same iterate as one go.
//! * A system whose solution makes the tolerance unattainable in floating
//!   point stops once its residual is rounding noise.
//! * Restarts that stall on a few small eigenvalues are overcome by
//!   carrying approximate eigenvectors across them (deflated restarting),
//!   real and complex, with and without a preconditioner, and in small
//!   budgets as in one go.
//! * Invalid settings and an unfinished run are refused.

#![allow(
    clippy::expect_used,
    clippy::cast_precision_loss,
    reason = "test fixtures: grid indices far below 2^52, and a fixture that fails to build \
              should abort the test"
)]

use kofem_fem::gmres::{GmresRun, GmresSettings, GmresStatus, Identity, Preconditioning};
use kofem_fem::{CsrMatrix, FemError};

/// Upwind convection–diffusion on an n × n grid with Dirichlet boundaries:
/// −Δu + c·∇u, strongly non-symmetric for a large Péclet number.
fn convection_diffusion(cells: usize, convection: f64) -> CsrMatrix {
    let size = cells * cells;
    let spacing = 1.0 / (cells as f64 + 1.0);
    let mut rows: Vec<Vec<(usize, f64)>> = vec![Vec::new(); size];
    for row in 0..cells {
        for column in 0..cells {
            let index = row * cells + column;
            let diffusion = 1.0 / (spacing * spacing);
            let upwind = convection / spacing;
            rows[index].push((index, 4.0 * diffusion + 2.0 * upwind));
            if column > 0 {
                rows[index].push((index - 1, -diffusion - upwind));
            }
            if column + 1 < cells {
                rows[index].push((index + 1, -diffusion));
            }
            if row > 0 {
                rows[index].push((index - cells, -diffusion - upwind));
            }
            if row + 1 < cells {
                rows[index].push((index + cells, -diffusion));
            }
        }
    }
    CsrMatrix::from_rows(&rows).expect("a valid grid matrix")
}

fn load(size: usize) -> Vec<f64> {
    (0..size).map(|index| 1.0 + (index % 7) as f64).collect()
}

fn residual_norm(matrix: &CsrMatrix, solution: &[f64], rhs: &[f64]) -> f64 {
    let mut product = vec![0.0; rhs.len()];
    matrix.mul_vec(solution, &mut product);
    let residual: f64 = product
        .iter()
        .zip(rhs)
        .map(|(value, load)| (load - value).powi(2))
        .sum();
    let load: f64 = rhs.iter().map(|value| value * value).sum();
    (residual / load).sqrt()
}

fn settings(restart: usize) -> GmresSettings {
    GmresSettings {
        relative_tolerance: 1e-10,
        restart,
        deflation: 0,
        max_iterations: 5_000,
    }
}

fn run_to_end(
    matrix: &mut CsrMatrix,
    preconditioner: &mut dyn Preconditioning,
    rhs: &[f64],
    settings: GmresSettings,
    budget: usize,
) -> (Vec<f64>, usize) {
    let mut run = GmresRun::start(matrix, rhs, settings).expect("valid settings");
    loop {
        let until = run.iterations() + budget;
        if run
            .advance(matrix, preconditioner, rhs, until)
            .expect("no breakdown")
            == GmresStatus::Converged
        {
            break;
        }
        assert!(
            run.iterations() < settings.max_iterations,
            "did not converge"
        );
    }
    let iterations = run.iterations();
    let (solution, outcome) = run.into_solution().expect("converged");
    assert!(!outcome.at_rounding_floor);
    (solution, iterations)
}

#[test]
fn a_non_symmetric_system_is_solved_to_the_true_residual() {
    let mut matrix = convection_diffusion(20, 40.0);
    let rhs = load(matrix.rows());
    for restart in [10, 30, 400] {
        let (solution, iterations) =
            run_to_end(&mut matrix, &mut Identity, &rhs, settings(restart), 10_000);
        let reached = residual_norm(&matrix, &solution, &rhs);
        assert!(
            reached <= 1e-10,
            "GMRES({restart}): true relative residual {reached:e} after {iterations} iterations"
        );
    }
}

#[test]
fn full_gmres_needs_no_more_iterations_than_restarted() {
    let mut matrix = convection_diffusion(16, 20.0);
    let rhs = load(matrix.rows());
    let (_, full) = run_to_end(&mut matrix, &mut Identity, &rhs, settings(400), 10_000);
    let (_, restarted) = run_to_end(&mut matrix, &mut Identity, &rhs, settings(8), 10_000);
    assert!(full <= restarted, "full {full}, restarted {restarted}");
}

/// The inverse of a diagonal matrix, as a preconditioner.
struct InverseDiagonal(Vec<f64>);

impl Preconditioning for InverseDiagonal {
    fn apply(&mut self, input: &[f64], output: &mut [f64]) -> Result<(), FemError> {
        for ((out, value), diagonal) in output.iter_mut().zip(input).zip(&self.0) {
            *out = value / diagonal;
        }
        Ok(())
    }
}

#[test]
fn an_exact_preconditioner_solves_in_one_iteration() {
    let size = 50;
    let diagonal: Vec<f64> = (0..size).map(|index| 1.0 + index as f64).collect();
    let rows: Vec<Vec<(usize, f64)>> = diagonal
        .iter()
        .enumerate()
        .map(|(index, &value)| vec![(index, value)])
        .collect();
    let mut matrix = CsrMatrix::from_rows(&rows).expect("a diagonal matrix");
    let rhs = load(size);
    let (solution, iterations) = run_to_end(
        &mut matrix,
        &mut InverseDiagonal(diagonal.clone()),
        &rhs,
        settings(30),
        100,
    );
    assert_eq!(iterations, 1);
    for ((value, load), diagonal) in solution.iter().zip(&rhs).zip(&diagonal) {
        assert!((value - load / diagonal).abs() <= 1e-12 * (load / diagonal).abs());
    }
}

/// A preconditioner that is not linear in its input, as one whose rounding
/// it amplifies is not: a unit vector, as every Arnoldi basis vector is,
/// comes back as it is, any other vector doubled.
struct UnitOnly;

impl Preconditioning for UnitOnly {
    fn apply(&mut self, input: &[f64], output: &mut [f64]) -> Result<(), FemError> {
        let length = input.iter().map(|value| value * value).sum::<f64>().sqrt();
        let factor = if (length - 1.0).abs() <= 1e-12 {
            1.0
        } else {
            2.0
        };
        for (out, value) in output.iter_mut().zip(input) {
            *out = factor * value;
        }
        Ok(())
    }
}

#[test]
fn a_preconditioner_that_differs_between_applications_still_converges() {
    let mut matrix = convection_diffusion(12, 10.0);
    let rhs = load(matrix.rows());
    let (solution, iterations) = run_to_end(&mut matrix, &mut UnitOnly, &rhs, settings(20), 10_000);
    let reached = residual_norm(&matrix, &solution, &rhs);
    assert!(
        reached <= 1e-10,
        "true relative residual {reached:e} after {iterations} iterations"
    );
}

#[test]
fn stepping_in_small_budgets_gives_the_same_iterate() {
    let mut matrix = convection_diffusion(12, 30.0);
    let rhs = load(matrix.rows());
    let (whole, whole_iterations) =
        run_to_end(&mut matrix, &mut Identity, &rhs, settings(10), 10_000);
    let (stepped, stepped_iterations) =
        run_to_end(&mut matrix, &mut Identity, &rhs, settings(10), 3);
    assert_eq!(whole_iterations, stepped_iterations);
    assert_eq!(whole, stepped);
}

/// A free chain of springs of uneven stiffness, each node also on a weak
/// spring `weak` times its diagonal to the ground: K + weak·diag(K), nearly
/// singular along the translation of the whole chain.
fn weakly_grounded_chain(size: usize, weak: f64) -> CsrMatrix {
    let stiffness = |link: usize| 1.0 + 0.37 * ((link * 7) % 11) as f64 / 3.0;
    let mut rows: Vec<Vec<(usize, f64)>> = vec![Vec::new(); size];
    for link in 0..size - 1 {
        let value = stiffness(link);
        for (node, other) in [(link, link + 1), (link + 1, link)] {
            rows[node].push((node, value));
            rows[node].push((other, -value));
        }
    }
    for row in &mut rows {
        let diagonal: f64 = row
            .iter()
            .filter(|&&(_, value)| value > 0.0)
            .map(|&(_, value)| value)
            .sum();
        row.push((row[0].0, weak * diagonal));
    }
    // Merge each row's repeated diagonal entries.
    let rows: Vec<Vec<(usize, f64)>> = rows
        .into_iter()
        .enumerate()
        .map(|(index, row)| {
            let mut merged: Vec<(usize, f64)> = Vec::new();
            for (column, value) in row {
                match merged.iter_mut().find(|(at, _)| *at == column) {
                    Some((_, sum)) => *sum += value,
                    None => merged.push((column, value)),
                }
            }
            merged.sort_by_key(|&(column, _)| column);
            debug_assert!(merged.iter().any(|&(column, _)| column == index));
            merged
        })
        .collect();
    CsrMatrix::from_rows(&rows).expect("a valid chain matrix")
}

#[test]
fn a_tolerance_rounding_cannot_reach_stops_at_rounding_noise() {
    let size = 40;
    let weak = 1e-9;
    let mut matrix = weakly_grounded_chain(size, weak);
    let diagonal: Vec<f64> = (0..size).map(|row| matrix.diagonal(row)).collect();
    let rhs: Vec<f64> = (0..size)
        .map(|index| 1.0 + 0.01 * (index as f64).sin())
        .collect();
    let settings = GmresSettings {
        relative_tolerance: 1e-14,
        restart: 100,
        deflation: 0,
        max_iterations: 2_000,
    };
    let mut run = GmresRun::start(&matrix, &rhs, settings).expect("valid settings");
    let status = run
        .advance(&mut matrix, &mut InverseDiagonal(diagonal), &rhs, 2_000)
        .expect("no breakdown");
    assert_eq!(status, GmresStatus::AtRoundingFloor);
    assert!(!run.is_converged(), "the tolerance is not met");
    let (solution, outcome) = run.into_solution().expect("stopped at the rounding floor");
    assert!(outcome.at_rounding_floor);
    assert!(
        outcome.relative_residual > settings.relative_tolerance,
        "{outcome:?}"
    );
    // Summed over the chain the springs between nodes cancel, so the
    // weak springs alone carry the load's sum: Σᵢ wᵢ xᵢ = Σᵢ bᵢ, wᵢ the row
    // sums of the matrix.
    let carried: f64 = (0..size)
        .map(|row| {
            let row_sum: f64 = matrix.row_range(row).map(|at| matrix.values()[at]).sum();
            row_sum * solution[row]
        })
        .sum();
    let load: f64 = rhs.iter().sum();
    assert!(
        (carried / load - 1.0).abs() <= 1e-6,
        "the weak springs carry {carried:e} of the load {load:e}"
    );
}

/// Morgan and Wilcox's first example: bidiagonal, 0.1, 1, 2, … on the
/// diagonal and ones above it, so a few eigenvalues near zero that a short
/// restart cannot resolve (R. B. Morgan, W. Wilcox, "Deflated iterative
/// methods for linear equations with multiple right-hand sides", preprint
/// (2004), Example 1, <https://arxiv.org/abs/math-ph/0405053>).
fn small_eigenvalues(size: usize) -> CsrMatrix {
    let rows: Vec<Vec<(usize, f64)>> = (0..size)
        .map(|row| {
            let diagonal = if row == 0 { 0.1 } else { row as f64 };
            let mut entries = vec![(row, diagonal)];
            if row + 1 < size {
                entries.push((row + 1, 1.0));
            }
            entries
        })
        .collect();
    CsrMatrix::from_rows(&rows).expect("a bidiagonal matrix")
}

/// As [`small_eigenvalues`], with the eigenvalues nearest zero two
/// complex pairs, 0.05 ± 0.05i and 0.2 ± 0.1i, from 2 × 2 rotation blocks
/// on the diagonal.
fn small_complex_eigenvalues(size: usize) -> CsrMatrix {
    let blocks = [(0.05, 0.05), (0.2, 0.1)];
    let rows: Vec<Vec<(usize, f64)>> = (0..size)
        .map(|row| {
            if let Some(&(real, imaginary)) = blocks.get(row / 2) {
                let (partner, sign) = if row % 2 == 0 {
                    (row + 1, 1.0)
                } else {
                    (row - 1, -1.0)
                };
                let mut entries = vec![(row, real), (partner, sign * imaginary)];
                if row % 2 == 1 {
                    entries.push((row + 1, 1.0));
                }
                entries
            } else {
                let mut entries = vec![(row, row as f64)];
                if row + 1 < size {
                    entries.push((row + 1, 1.0));
                }
                entries
            }
        })
        .collect();
    CsrMatrix::from_rows(&rows).expect("a block bidiagonal matrix")
}

fn deflated(restart: usize, deflation: usize) -> GmresSettings {
    GmresSettings {
        relative_tolerance: 1e-8,
        restart,
        deflation,
        max_iterations: 3_000,
    }
}

/// The iterations GMRES takes to the tolerance, or `None` where it does
/// not reach it within the settings' limit; the true residual of a run
/// that converged is checked.
fn iterations_to_converge(
    matrix: &mut CsrMatrix,
    preconditioner: &mut dyn Preconditioning,
    rhs: &[f64],
    settings: GmresSettings,
) -> Option<usize> {
    let mut run = GmresRun::start(matrix, rhs, settings).expect("valid settings");
    let status = run
        .advance(matrix, preconditioner, rhs, settings.max_iterations)
        .expect("no breakdown");
    (status == GmresStatus::Converged).then(|| {
        let (solution, outcome) = run.into_solution().expect("converged");
        let iterations = outcome.iterations;
        let reached = residual_norm(matrix, &solution, rhs);
        assert!(
            reached <= settings.relative_tolerance,
            "true relative residual {reached:e} after {iterations} iterations"
        );
        iterations
    })
}

#[test]
fn deflated_restarting_overcomes_restarts_that_stall_on_small_eigenvalues() {
    let mut matrix = small_eigenvalues(2_000);
    let rhs = load(matrix.rows());
    let plain = iterations_to_converge(&mut matrix, &mut Identity, &rhs, deflated(25, 0));
    assert_eq!(plain, None, "GMRES(25) converged in {plain:?} iterations");
    let deflating = iterations_to_converge(&mut matrix, &mut Identity, &rhs, deflated(25, 10))
        .expect("GMRES-DR(25, 10) converges");
    assert!(deflating <= 400, "GMRES-DR(25, 10): {deflating} iterations");
}

#[test]
fn complex_pairs_of_small_eigenvalues_are_deflated_whole() {
    let mut matrix = small_complex_eigenvalues(2_000);
    let rhs = load(matrix.rows());
    let plain = iterations_to_converge(&mut matrix, &mut Identity, &rhs, deflated(25, 0));
    assert_eq!(plain, None, "GMRES(25) converged in {plain:?} iterations");
    let deflating = iterations_to_converge(&mut matrix, &mut Identity, &rhs, deflated(25, 10))
        .expect("GMRES-DR(25, 10) converges");
    assert!(deflating <= 400, "GMRES-DR(25, 10): {deflating} iterations");
}

/// A fixed right preconditioner that is not the operator's inverse: rows
/// scaled by 1, 1/2, …, 1/5 in turn.
struct UnevenScaling;

impl Preconditioning for UnevenScaling {
    fn apply(&mut self, input: &[f64], output: &mut [f64]) -> Result<(), FemError> {
        for (index, (out, value)) in output.iter_mut().zip(input).enumerate() {
            *out = value / (1.0 + (index % 5) as f64);
        }
        Ok(())
    }
}

#[test]
fn deflated_restarting_solves_through_a_preconditioner() {
    let mut matrix = small_eigenvalues(2_000);
    let rhs = load(matrix.rows());
    let deflating = iterations_to_converge(&mut matrix, &mut UnevenScaling, &rhs, deflated(25, 10));
    assert!(deflating.is_some(), "GMRES-DR(25, 10) did not converge");
    let mut matrix = convection_diffusion(12, 10.0);
    let rhs = load(matrix.rows());
    let settings = GmresSettings {
        deflation: 6,
        ..settings(20)
    };
    let (solution, iterations) = run_to_end(&mut matrix, &mut UnitOnly, &rhs, settings, 10_000);
    let reached = residual_norm(&matrix, &solution, &rhs);
    assert!(
        reached <= 1e-10,
        "true relative residual {reached:e} after {iterations} iterations"
    );
}

#[test]
fn deflated_restarting_in_small_budgets_gives_the_same_iterate() {
    let mut matrix = small_eigenvalues(500);
    let rhs = load(matrix.rows());
    let (whole, whole_iterations) =
        run_to_end(&mut matrix, &mut Identity, &rhs, deflated(15, 5), 10_000);
    let (stepped, stepped_iterations) =
        run_to_end(&mut matrix, &mut Identity, &rhs, deflated(15, 5), 7);
    assert_eq!(whole_iterations, stepped_iterations);
    assert_eq!(whole, stepped);
}

/// A solve from an iterate that already meets the tolerance, measured
/// against the load, takes no iteration; one from a nearer iterate takes
/// fewer than from zero, and one from a worse iterate starts from zero.
#[test]
fn a_solve_continues_from_the_iterate_it_is_given() {
    let mut matrix = convection_diffusion(12, 40.0);
    let rhs = load(matrix.rows());
    let settings = settings(30);
    let mut solve = |guess: Vec<f64>| {
        let mut run = GmresRun::start_from(&mut matrix, &rhs, guess, settings).expect("valid");
        let status = run
            .advance(&mut matrix, &mut Identity, &rhs, 10_000)
            .expect("regular");
        assert_eq!(status, GmresStatus::Converged);
        let (solution, outcome) = run.into_solution().expect("converged");
        assert!(residual_norm(&matrix, &solution, &rhs) <= 1.01 * settings.relative_tolerance);
        (solution, outcome.iterations)
    };
    let (solution, from_zero) = solve(vec![0.0; rhs.len()]);
    assert_eq!(solve(solution.clone()).1, 0);
    let near: Vec<f64> = solution.iter().map(|value| 1.0001 * value).collect();
    assert!(solve(near).1 < from_zero);
    let far: Vec<f64> = solution.iter().map(|value| -3.0 * value).collect();
    assert_eq!(solve(far).1, from_zero);
}

#[test]
fn no_load_is_solved_by_zero_at_once() {
    let matrix = convection_diffusion(5, 1.0);
    let rhs = vec![0.0; matrix.rows()];
    let run = GmresRun::start(&matrix, &rhs, settings(10)).expect("valid");
    assert_eq!(run.iterations(), 0);
    let (solution, _) = run.into_solution().expect("converged at once");
    assert!(solution.iter().all(|value| *value == 0.0));
}

#[test]
fn invalid_settings_are_refused() {
    let matrix = convection_diffusion(5, 1.0);
    let rhs = load(matrix.rows());
    for bad in [
        GmresSettings {
            restart: 0,
            ..settings(10)
        },
        GmresSettings {
            relative_tolerance: 0.0,
            ..settings(10)
        },
        GmresSettings {
            relative_tolerance: f64::NAN,
            ..settings(10)
        },
        GmresSettings {
            deflation: 10,
            ..settings(10)
        },
    ] {
        assert!(matches!(
            GmresRun::start(&matrix, &rhs, bad),
            Err(FemError::InvalidSettings { .. })
        ));
    }
    let short = vec![1.0; 3];
    assert!(matches!(
        GmresRun::start(&matrix, &short, settings(10)),
        Err(FemError::ForceLength { .. })
    ));
}

#[test]
fn an_unfinished_run_has_no_solution() {
    let mut matrix = convection_diffusion(12, 30.0);
    let rhs = load(matrix.rows());
    let mut run = GmresRun::start(&matrix, &rhs, settings(10)).expect("valid");
    assert_eq!(
        run.advance(&mut matrix, &mut Identity, &rhs, 2)
            .expect("no breakdown"),
        GmresStatus::Running
    );
    assert!(run.relative_residual() > 1e-10);
    assert!(matches!(
        run.into_solution(),
        Err(FemError::GmresNotConverged { iterations: 2, .. })
    ));
}

#[test]
fn a_singular_operator_is_reported_as_singular() {
    let mut matrix = CsrMatrix::from_rows(&[vec![(0, 0.0)], vec![(1, 0.0)]]).expect("a 2 × 2 zero");
    let rhs = vec![1.0, 2.0];
    let mut run = GmresRun::start(&matrix, &rhs, settings(10)).expect("valid");
    assert!(matches!(
        run.advance(&mut matrix, &mut Identity, &rhs, 10),
        Err(FemError::GmresSingular { iterations: 1 })
    ));
}

/// A matrix singular to working precision, and a load it does not reach:
/// the least-squares problem's solution is so long that the rounding in A·x
/// outweighs b, and the next cycles only amplify it. That is a singular
/// operator, not one that needs more iterations (KOF-604).
#[test]
fn an_operator_singular_to_working_precision_is_reported_as_singular() {
    let nearly = 1.0 + f64::EPSILON;
    let mut matrix = CsrMatrix::from_rows(&[
        vec![(0, 1.0), (1, 3.0), (2, 1.0 / 3.0)],
        vec![(0, nearly), (1, 3.0), (2, 1.0 / 3.0)],
        vec![(0, 1.0), (1, 3.0), (2, nearly / 3.0)],
    ])
    .expect("3 × 3");
    let rhs = vec![1.0, -2.0, 0.7];
    let mut run = GmresRun::start(&matrix, &rhs, settings(3)).expect("valid");
    let outcome = run.advance(&mut matrix, &mut Identity, &rhs, 5000);
    assert!(
        matches!(outcome, Err(FemError::GmresSingular { .. })),
        "{outcome:?}, relative residual {}",
        run.relative_residual()
    );
}

/// A pivot so small that the solution overflows, in a finite operator: a
/// singular operator, where one with a NaN in it is a defect of whatever
/// built it and stays reported as that.
#[test]
fn a_solution_that_overflows_is_told_from_an_operator_that_is_not_finite() {
    let solve = |entry: f64| {
        let mut matrix = CsrMatrix::from_rows(&[vec![(0, 1.0)], vec![(1, entry)]]).expect("2 × 2");
        let rhs = vec![1.0, 1.0];
        GmresRun::start(&matrix, &rhs, settings(2))
            .expect("valid")
            .advance(&mut matrix, &mut Identity, &rhs, 100)
    };
    let overflowing = solve(1e-310);
    assert!(
        matches!(overflowing, Err(FemError::GmresSingular { .. })),
        "{overflowing:?}"
    );
    let not_finite = solve(f64::NAN);
    assert!(
        matches!(not_finite, Err(FemError::NonFinite { .. })),
        "{not_finite:?}"
    );
}

#[test]
fn a_matrix_entry_outside_the_matrix_is_refused() {
    assert!(matches!(
        CsrMatrix::from_rows(&[vec![(0, 1.0)], vec![(5, 1.0)]]),
        Err(FemError::MatrixEntry {
            row: 1,
            column: 5,
            count: 2
        })
    ));
}
