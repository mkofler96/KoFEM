// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The Heaviside projection of SIMP (KOF-249): the relaxed projection of a
//! density-filtered field, its derivative, the chain rule back to the design
//! variable, and the β continuation.

#![allow(
    clippy::expect_used,
    clippy::cast_precision_loss,
    reason = "test fixtures: a run that fails should abort the test; counts fit any float"
)]

mod topology_support;

use kofem_fem::topology::{
    chain_projected_sensitivity, optimize, projected_density, BetaContinuation, DensityFilter,
    HeavisideProjection, Objective, ProjectionSettings, SimpResult, SimpSettings, SimpSolver,
    COMPLIANCE_LIMIT_SLACK,
};
use topology_support::{mbb_with_cells, Problem};

fn projection(beta: f64) -> HeavisideProjection {
    HeavisideProjection::new(0.5, beta).expect("a valid projection")
}

#[test]
fn the_projection_keeps_void_and_solid_and_splits_at_the_threshold() {
    for beta in [1.0, 8.0, 32.0] {
        let projection = projection(beta);
        assert!(projection.project(0.0).abs() < 1e-12, "β = {beta}");
        assert!((projection.project(1.0) - 1.0).abs() < 1e-12, "β = {beta}");
        assert!((projection.project(0.5) - 0.5).abs() < 1e-12, "β = {beta}");
    }
}

#[test]
fn a_sharp_projection_pushes_gray_toward_void_and_solid() {
    let sharp = projection(32.0);
    assert!(sharp.project(0.4) < 1e-2);
    assert!(sharp.project(0.6) > 1.0 - 1e-2);
    let mild = projection(1.0);
    assert!((mild.project(0.4) - 0.4).abs() < 0.02);
}

#[test]
fn an_off_center_threshold_moves_the_split() {
    let projection = HeavisideProjection::new(0.3, 32.0).expect("a valid projection");
    assert!(projection.project(0.25) < 0.2);
    assert!(projection.project(0.35) > 0.8);
}

#[test]
fn the_derivative_matches_central_differences() {
    let step = 1e-6;
    for beta in [1.0, 8.0, 32.0] {
        let projection = projection(beta);
        for index in 0..=20 {
            let filtered = f64::from(index) / 20.0;
            let numeric = (projection.project(filtered + step)
                - projection.project(filtered - step))
                / (2.0 * step);
            let exact = projection.derivative(filtered);
            assert!(
                (numeric - exact).abs() <= 1e-6 * exact.abs().max(1.0),
                "β = {beta}, ρ̃ = {filtered}: {exact} vs {numeric}"
            );
        }
    }
}

#[test]
fn a_threshold_outside_the_unit_interval_or_a_bad_sharpness_is_refused() {
    for (threshold, beta) in [
        (0.0, 1.0),
        (1.0, 1.0),
        (-0.1, 1.0),
        (0.5, 0.0),
        (0.5, f64::NAN),
        (0.5, -1.0),
    ] {
        let refused = HeavisideProjection::new(threshold, beta).expect_err("refused");
        assert!(
            refused.to_string().contains("projection"),
            "η = {threshold}, β = {beta}: {refused}"
        );
    }
}

/// A scattered cloud of centroids, so every filter row has its own weights.
fn cloud(count: usize) -> Vec<[f64; 3]> {
    (0..count)
        .map(|index| {
            let step = index as f64;
            [
                (step * 0.37).sin() * 2.0,
                (step * 0.91).cos() * 2.0,
                (step * 0.13).sin(),
            ]
        })
        .collect()
}

#[test]
fn the_design_maps_through_the_filter_then_the_projection() {
    let centroids = cloud(30);
    let filter = DensityFilter::new(&centroids, 1.2).expect("filter");
    let design: Vec<f64> = (0..30)
        .map(|index| 0.1 + 0.8 * f64::from(index % 7) / 6.0)
        .collect();
    let projection = projection(4.0);
    let (filtered, projected) =
        projected_density(&filter, &projection, &design).expect("projected");
    assert_eq!(filtered, filter.filter_density(&design).expect("filtered"));
    for (value, expected) in projected.iter().zip(&filtered) {
        assert!((value - projection.project(*expected)).abs() < 1e-15);
    }
}

#[test]
fn the_chained_sensitivity_matches_central_differences() {
    // f(x) = Σ w_e ρ̄_e(x): its gradient is the chain the optimizer applies to
    // every response it differentiates with respect to ρ̄.
    let centroids = cloud(30);
    let filter = DensityFilter::new(&centroids, 1.2).expect("filter");
    let weights: Vec<f64> = (0..30)
        .map(|index| 1.0 + (f64::from(index) * 0.7).cos())
        .collect();
    let design: Vec<f64> = (0..30)
        .map(|index| 0.2 + 0.6 * f64::from(index % 5) / 4.0)
        .collect();
    let projection = projection(8.0);
    let response = |design: &[f64]| -> f64 {
        let (_, projected) = projected_density(&filter, &projection, design).expect("projected");
        projected
            .iter()
            .zip(&weights)
            .map(|(rho, weight)| rho * weight)
            .sum()
    };
    let (filtered, _) = projected_density(&filter, &projection, &design).expect("projected");
    let mut gradient = weights.clone();
    chain_projected_sensitivity(&filter, &projection, &filtered, &mut gradient).expect("chained");
    let step = 1e-6;
    for variable in 0..design.len() {
        let mut up = design.clone();
        let mut down = design.clone();
        up[variable] += step;
        down[variable] -= step;
        let numeric = (response(&up) - response(&down)) / (2.0 * step);
        assert!(
            (numeric - gradient[variable]).abs() <= 1e-6 * gradient[variable].abs().max(1.0),
            "variable {variable}: {} vs {numeric}",
            gradient[variable]
        );
    }
}

#[test]
fn beta_doubles_once_a_stage_settles_and_stops_at_its_maximum() {
    let mut continuation = BetaContinuation::new(1.0, 8.0, 50).expect("continuation");
    assert_eq!(continuation.beta(), 1.0);
    assert!(!continuation.advance(0.05, 0.01), "not settled yet");
    assert!(continuation.advance(0.005, 0.01), "settled: double");
    assert_eq!(continuation.beta(), 2.0);
    assert!(continuation.advance(0.001, 0.01));
    assert!(continuation.advance(0.001, 0.01));
    assert_eq!(continuation.beta(), 8.0);
    assert!(continuation.at_max());
    assert!(!continuation.advance(0.001, 0.01), "already at the maximum");
    assert_eq!(continuation.beta(), 8.0);
}

#[test]
fn beta_doubles_after_a_stage_of_iterations_even_unsettled() {
    let mut continuation = BetaContinuation::new(1.0, 32.0, 3).expect("continuation");
    assert!(!continuation.advance(0.5, 0.01));
    assert!(!continuation.advance(0.5, 0.01));
    assert!(continuation.advance(0.5, 0.01), "third iteration at β = 1");
    assert_eq!(continuation.beta(), 2.0);
    assert!(
        !continuation.advance(0.5, 0.01),
        "the count restarts with each β"
    );
}

#[test]
fn the_last_doubling_lands_on_the_maximum() {
    let mut continuation = BetaContinuation::new(1.0, 12.0, 50).expect("continuation");
    for _ in 0..3 {
        continuation.advance(0.0, 0.01);
    }
    assert_eq!(continuation.beta(), 8.0);
    continuation.advance(0.0, 0.01);
    assert_eq!(continuation.beta(), 12.0);
    assert!(continuation.at_max());
}

#[test]
fn a_continuation_that_cannot_run_is_refused() {
    for (start, max, stage) in [
        (0.0, 32.0, 50),
        (2.0, 1.0, 50),
        (1.0, f64::INFINITY, 50),
        (1.0, 32.0, 0),
    ] {
        let refused = BetaContinuation::new(start, max, stage).expect_err("refused");
        assert!(refused.to_string().contains("projection"), "{refused}");
    }
}

fn mbb_settings(projection: Option<ProjectionSettings>) -> SimpSettings {
    SimpSettings {
        volume_fraction: 0.5,
        filter_radius: Some(0.25),
        max_iterations: 400,
        projection,
        ..SimpSettings::default()
    }
}

fn run(problem: &Problem, settings: &SimpSettings) -> SimpResult {
    optimize(problem.model(SimpSolver::default()), settings, |_, _| {}).expect("a finished run")
}

/// Σ 4ρ(1 − ρ)·`V_e` / V: 0 for a black-and-white design, 1 for all gray.
fn grayness(problem: &Problem, density: &[f64]) -> f64 {
    let model = problem.model(SimpSolver::default());
    let total: f64 = model.volumes().iter().sum();
    model
        .volumes()
        .iter()
        .zip(density)
        .map(|(volume, rho)| 4.0 * rho * (1.0 - rho) * volume)
        .sum::<f64>()
        / total
}

fn volume_fraction(problem: &Problem, density: &[f64]) -> f64 {
    let model = problem.model(SimpSolver::default());
    let total: f64 = model.volumes().iter().sum();
    model
        .volumes()
        .iter()
        .zip(density)
        .map(|(volume, rho)| volume * rho)
        .sum::<f64>()
        / total
}

#[test]
fn projection_turns_the_gray_mbb_design_black_and_white_at_its_volume() {
    let problem = mbb_with_cells(36, 12);
    let gray = run(&problem, &mbb_settings(None));
    let crisp = run(&problem, &mbb_settings(Some(ProjectionSettings::default())));
    let (before, after) = (
        grayness(&problem, &gray.density),
        grayness(&problem, &crisp.density),
    );
    assert!(
        before > 0.1,
        "the sensitivity-filtered design is gray: {before}"
    );
    assert!(
        after < 0.05,
        "the projected design is crisp: {after} (unprojected {before})"
    );
    let volume = volume_fraction(&problem, &crisp.density);
    assert!(
        volume <= 0.5 * 1.01,
        "the volume budget holds on the projected density: {volume}"
    );
    let (unprojected, projected) = (
        gray.history.last().expect("history").compliance,
        crisp.history.last().expect("history").compliance,
    );
    assert!(
        projected <= unprojected * 1.1,
        "a crisp design is about as stiff: {projected} vs {unprojected}"
    );
}

#[test]
fn a_projected_run_converges_only_at_the_sharpest_projection() {
    let problem = mbb_with_cells(36, 12);
    let projection = ProjectionSettings::default();
    let result = run(&problem, &mbb_settings(Some(projection)));
    assert!(result.converged, "the MBB settles within the iteration cap");
    let betas: Vec<f64> = result
        .history
        .iter()
        .map(|entry| entry.beta.expect("a projected run records β"))
        .collect();
    assert_eq!(betas[0], projection.beta_start);
    assert_eq!(*betas.last().expect("history"), projection.beta_max);
    assert!(
        betas.windows(2).all(|pair| pair[1] >= pair[0]),
        "β never falls: {betas:?}"
    );
}

#[test]
fn a_run_without_projection_records_no_beta() {
    let result = run(&mbb_with_cells(18, 6), &mbb_settings(None));
    assert!(result.history.iter().all(|entry| entry.beta.is_none()));
}

#[test]
fn the_returned_projected_design_reproduces_its_last_compliance() {
    let problem = mbb_with_cells(18, 6);
    let settings = mbb_settings(Some(ProjectionSettings::default()));
    let result = run(&problem, &settings);
    let again = problem
        .model(SimpSolver::default())
        .evaluate_compliance(&result.density, settings.penalty, settings.emin_rel)
        .expect("re-evaluation")
        .compliance;
    let last = result.history.last().expect("history").compliance;
    assert!((again - last).abs() <= 1e-9 * last, "{again} vs {last}");
}

#[test]
fn a_projected_min_volume_run_meets_its_compliance_limit() {
    let problem = mbb_with_cells(18, 6);
    let settings = mbb_settings(Some(ProjectionSettings::default()));
    let mut model = problem.model(SimpSolver::default());
    let solid = vec![1.0; model.element_count()];
    let full = model
        .evaluate_compliance(&solid, settings.penalty, settings.emin_rel)
        .expect("the full part")
        .compliance;
    let limit = 2.0 * full;
    let result = run(
        &problem,
        &SimpSettings {
            objective: Objective::MinVolume,
            compliance_limit: Some(limit),
            ..settings
        },
    );
    let last = result.history.last().expect("history");
    assert!(last.compliance <= limit * (1.0 + COMPLIANCE_LIMIT_SLACK));
    assert!(last.volume < 0.9, "material came out: {}", last.volume);
    assert!(grayness(&problem, &result.density) < 0.1);
}

#[test]
fn bad_projection_settings_are_refused_before_any_solve() {
    let problem = mbb_with_cells(18, 6);
    for projection in [
        ProjectionSettings {
            threshold: 1.0,
            ..ProjectionSettings::default()
        },
        ProjectionSettings {
            beta_max: 0.5,
            ..ProjectionSettings::default()
        },
        ProjectionSettings {
            stage_iterations: 0,
            ..ProjectionSettings::default()
        },
    ] {
        let refused = optimize(
            problem.model(SimpSolver::default()),
            &mbb_settings(Some(projection)),
            |_, _| {},
        )
        .expect_err("refused");
        assert!(refused.to_string().contains("projection"), "{refused}");
    }
}
