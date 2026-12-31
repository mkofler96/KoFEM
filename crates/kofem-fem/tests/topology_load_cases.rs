// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Topology optimization under several load cases (KOF-685): every case is
//! solved on its own, minimum compliance minimizes the weighted mean of
//! their compliances, and a compliance or stress limit holds in every case.
//! The shell, coupled and 2D domains are in `topology_mixed` and
//! `topology_plane`.

#![allow(
    clippy::expect_used,
    clippy::cast_precision_loss,
    reason = "test fixtures: a run that fails should abort the test; element counts fit \
              any float"
)]

mod topology_support;

use kofem_fem::topology::{
    optimize, optimize_level_set, DesignModel, LevelSetOptimizer, LevelSetSettings, LoadCases,
    Objective, SimpModel, SimpOptimizer, SimpResult, SimpSettings, SimpSolver, StressConstraint,
    COMPLIANCE_LIMIT_SLACK, STRESS_LIMIT_SLACK,
};
use kofem_fem::FemError;
use topology_support::{cantilever, cantilever_of, tight_solver, Problem, TOL};

const PENALTY: f64 = 3.0;
const EMIN: f64 = 1e-9;

/// `problem`'s load turned to push along `axis` with `scale`.
fn turned(problem: &Problem, axis: usize, scale: f64) -> Vec<f64> {
    let mut forces = vec![0.0; problem.forces.len()];
    for (node, force) in problem.forces.as_chunks::<3>().0.iter().enumerate() {
        forces[3 * node + axis] = scale * force[1];
    }
    forces
}

fn under(problem: &Problem, cases: LoadCases, solver: SimpSolver) -> SimpModel {
    SimpModel::new(problem.mesh.clone(), &problem.fixed, cases, solver).expect("valid model")
}

fn cases(weighted: Vec<(f64, Vec<f64>)>) -> LoadCases {
    LoadCases::new(weighted).expect("valid load cases")
}

fn varied_density(count: usize) -> Vec<f64> {
    (0..count)
        .map(|element| 0.35 + 0.5 * ((element * 7) % 11) as f64 / 11.0)
        .collect()
}

fn settings() -> SimpSettings {
    SimpSettings {
        volume_fraction: 0.5,
        filter_radius: Some(0.4),
        max_iterations: 80,
        ..SimpSettings::default()
    }
}

/// A thin cantilever plate, and its load applied at the top and at the
/// bottom corner of the free end: mirror images in y.
fn corner_loads() -> (Problem, Vec<f64>, Vec<f64>) {
    let size = [3.0, 1.0, 0.25];
    let problem = cantilever_of([12, 8, 1], size);
    let at = |height: f64| {
        let corner: Vec<usize> = (0..problem.vertices.len())
            .filter(|&vertex| {
                let point = problem.vertices[vertex];
                point[0] > size[0] - TOL && (point[1] - height).abs() < TOL
            })
            .collect();
        let mut forces = vec![0.0; problem.forces.len()];
        for vertex in &corner {
            // Along the plate and across it, so the two cases want different
            // material.
            forces[3 * vertex + 1] = -1.0 / corner.len() as f64;
            forces[3 * vertex] = if height > 0.5 { 4.0 } else { -4.0 } / corner.len() as f64;
        }
        forces
    };
    let (top, bottom) = (at(1.0), at(0.0));
    (problem, top, bottom)
}

fn compliance_under(problem: &Problem, forces: &[f64], density: &[f64]) -> f64 {
    under(problem, forces.to_vec().into(), SimpSolver::default())
        .evaluate_compliance(density, PENALTY, EMIN)
        .expect("solve")
        .compliance
}

#[test]
fn every_case_is_solved_as_if_it_were_alone() {
    let problem = cantilever();
    let (down, side) = (problem.forces.clone(), turned(&problem, 2, 2.0));
    let rho = varied_density(problem.mesh.element_count());
    let together = under(
        &problem,
        cases(vec![(1.0, down.clone()), (3.0, side.clone())]),
        tight_solver(),
    )
    .evaluate_load_cases(&rho, PENALTY, EMIN)
    .expect("solve");
    assert_eq!(together.len(), 2);
    for (evaluation, forces) in together.iter().zip([down, side]) {
        let alone = under(&problem, forces.into(), tight_solver())
            .evaluate_compliance(&rho, PENALTY, EMIN)
            .expect("solve");
        assert!((evaluation.compliance - alone.compliance).abs() < 1e-10 * alone.compliance);
        for (got, want) in evaluation.dcompliance.iter().zip(&alone.dcompliance) {
            assert!((got - want).abs() <= 1e-9 * alone.compliance);
        }
    }
}

#[test]
fn min_compliance_minimizes_the_weighted_mean() {
    let problem = cantilever();
    let (down, side) = (problem.forces.clone(), turned(&problem, 2, 2.0));
    let start = vec![0.5; problem.mesh.element_count()];
    let expected = 0.25 * compliance_under(&problem, &down, &start)
        + 0.75 * compliance_under(&problem, &side, &start);
    let mut optimizer = SimpOptimizer::new(
        under(
            &problem,
            cases(vec![(1.0, down), (3.0, side)]),
            SimpSolver::default(),
        ),
        &settings(),
    )
    .expect("valid run");
    let first = optimizer.step().expect("step").entry.compliance;
    assert!(
        (first - expected).abs() < 1e-6 * expected,
        "{first} vs the weighted mean {expected}"
    );
}

#[test]
fn the_weight_of_a_single_case_changes_nothing() {
    let problem = cantilever();
    let run = |cases: LoadCases| -> SimpResult {
        optimize(
            under(&problem, cases, SimpSolver::default()),
            &settings(),
            |_, _| {},
        )
        .expect("optimization")
    };
    let plain = run(problem.forces.clone().into());
    let weighted = run(cases(vec![(7.0, problem.forces.clone())]));
    assert_eq!(plain, weighted);
}

/// Compliance is even in the load, so a load and its opposite ask for the
/// design the load alone does. Applied at once they cancel, and there is
/// nothing to optimize for.
#[test]
fn opposite_loads_are_two_cases_and_not_no_load() {
    let problem = cantilever();
    let up = turned(&problem, 1, -1.0);
    let run = |cases: LoadCases| {
        optimize(
            under(&problem, cases, SimpSolver::default()),
            &settings(),
            |_, _| {},
        )
        .expect("optimization")
    };
    let one = run(problem.forces.clone().into());
    let both = run(cases(vec![
        (1.0, problem.forces.clone()),
        (1.0, up.clone()),
    ]));
    for (lhs, rhs) in one.density.iter().zip(&both.density) {
        assert!((lhs - rhs).abs() < 1e-6, "{lhs} vs {rhs}");
    }

    let summed: Vec<f64> = problem
        .forces
        .iter()
        .zip(&up)
        .map(|(one, other)| one + other)
        .collect();
    let refused = SimpModel::new(
        problem.mesh.clone(),
        &problem.fixed,
        summed,
        SimpSolver::default(),
    );
    assert!(
        matches!(refused, Err(FemError::TopologyInput { ref reason })
        if reason.contains("needs an applied load"))
    );
}

#[test]
fn a_design_for_two_cases_is_the_better_compromise() {
    let (problem, top, bottom) = corner_loads();
    let design = |cases: LoadCases| {
        optimize(
            under(&problem, cases, SimpSolver::default()),
            &settings(),
            |_, _| {},
        )
        .expect("optimization")
        .density
    };
    let for_both = design(cases(vec![(1.0, top.clone()), (1.0, bottom.clone())]));
    let for_top = design(top.clone().into());
    let mean = |density: &[f64]| {
        f64::midpoint(
            compliance_under(&problem, &top, density),
            compliance_under(&problem, &bottom, density),
        )
    };
    assert!(
        mean(&for_both) < 0.95 * mean(&for_top),
        "for both cases {} vs for one {}",
        mean(&for_both),
        mean(&for_top)
    );
}

#[test]
fn a_compliance_limit_holds_in_every_case() {
    let (problem, top, bottom) = corner_loads();
    let base = SimpSettings {
        objective: Objective::MinVolume,
        compliance_limit: Some(1.0),
        rho_min: 1e-3,
        // Wide enough for this coarse plate: at 0.4 a run under one load
        // case cuts itself apart and recovers too.
        filter_radius: Some(0.6),
        max_iterations: 100,
        ..settings()
    };
    let both = || {
        under(
            &problem,
            cases(vec![(1.0, top.clone()), (1.0, bottom.clone())]),
            SimpSolver::default(),
        )
    };
    // The full part's compliance is that of its worst case: the least limit
    // any design meets.
    let full = SimpOptimizer::new(both(), &base)
        .expect("valid run")
        .full_compliance()
        .expect("solve");
    let solid = vec![1.0; problem.mesh.element_count()];
    let worst =
        compliance_under(&problem, &top, &solid).max(compliance_under(&problem, &bottom, &solid));
    assert!((full - worst).abs() < 1e-6 * worst, "{full} vs {worst}");

    let limit = 1.6 * full;
    let run = |model: SimpModel| {
        let settings = SimpSettings {
            compliance_limit: Some(limit),
            ..base.clone()
        };
        let result = optimize(model, &settings, |_, _| {}).expect("optimization");
        assert!(result.converged);
        result
    };
    let reached =
        |density: &[f64]| [&top, &bottom].map(|forces| compliance_under(&problem, forces, density));
    let allowed = limit * (1.0 + 2.0 * COMPLIANCE_LIMIT_SLACK);

    // Designed for the first case alone, the part breaks the limit in the
    // second; designed for both, it keeps it in each.
    let one = run(under(&problem, top.clone().into(), SimpSolver::default()));
    let one = reached(&one.density);
    assert!(one[0] <= allowed && one[1] > 1.2 * limit, "{one:?} {limit}");
    let result = run(both());
    let two = reached(&result.density);
    assert!(
        two.iter().all(|&compliance| compliance <= allowed),
        "{two:?} vs {limit}"
    );

    let last = result.history.last().expect("history");
    let largest = two[0].max(two[1]);
    assert!((last.compliance - largest).abs() < 1e-5 * largest);
    assert!(last.volume < 0.95, "volume {}", last.volume);
}

/// A compliance limit starts from the full part and holds in every case, so
/// every run measures the full part's worst case, a minimum-compliance run
/// too, whose own compliance is the mean.
#[test]
fn the_full_part_is_measured_in_its_worst_case() {
    let problem = cantilever();
    let (down, side) = (problem.forces.clone(), turned(&problem, 2, 2.0));
    let solid = vec![1.0; problem.mesh.element_count()];
    let worst = compliance_under(&problem, &side, &solid);
    let model = || {
        under(
            &problem,
            cases(vec![(3.0, down.clone()), (1.0, side.clone())]),
            SimpSolver::default(),
        )
    };
    let simp = SimpOptimizer::new(model(), &settings())
        .expect("valid run")
        .full_compliance()
        .expect("solve");
    assert!((simp - worst).abs() < 1e-6 * worst, "{simp} vs {worst}");
    let mut level_set =
        LevelSetOptimizer::new(model(), &LevelSetSettings::default()).expect("valid run");
    for _ in 0..2 {
        let full = level_set.full_compliance().expect("solve");
        assert!((full - worst).abs() < 1e-6 * worst, "{full} vs {worst}");
        level_set.step().expect("step");
    }
}

#[test]
fn a_stress_limit_holds_in_every_case() {
    let problem = cantilever();
    // The second case is the governing one, so a run that watched only the
    // first would break the limit.
    let (down, side) = (problem.forces.clone(), turned(&problem, 2, 1.5));
    let peak = |forces: &[f64], density: &[f64]| {
        let mut model = under(&problem, forces.to_vec().into(), SimpSolver::default());
        let state = model
            .evaluate_compliance(density, PENALTY, EMIN)
            .expect("solve");
        model
            .evaluate_stress(
                density,
                &state.displacements,
                PENALTY,
                EMIN,
                0.5,
                &StressConstraint::new(1.0),
                None,
            )
            .expect("stress")
            .max_relaxed
    };
    let solid = vec![1.0; problem.mesh.element_count()];
    let limit = 1.6 * peak(&side, &solid);
    let result = optimize(
        under(
            &problem,
            cases(vec![(1.0, down.clone()), (1.0, side.clone())]),
            SimpSolver::default(),
        ),
        &SimpSettings {
            objective: Objective::MinVolume,
            stress: Some(StressConstraint::new(limit)),
            rho_min: 1e-3,
            max_iterations: 150,
            ..settings()
        },
        |_, _| {},
    )
    .expect("optimization");
    let last = result.history.last().expect("history");
    assert!(last.volume < 0.95, "volume {}", last.volume);
    let peaks = [&down, &side].map(|forces| peak(forces, &result.density));
    let largest = peaks[0].max(peaks[1]);
    assert!(
        largest <= limit * (1.0 + STRESS_LIMIT_SLACK + 1e-4),
        "{peaks:?} vs the limit {limit}"
    );
    let recorded = last.max_stress.expect("max stress recorded");
    assert!((recorded - largest).abs() < 1e-4 * largest);
}

#[test]
fn the_elements_at_the_loads_of_every_case_are_kept_solid() {
    let (problem, top, bottom) = corner_loads();
    let kept = |cases: LoadCases| {
        under(&problem, cases, SimpSolver::default()).elements_at_loads_and_supports()
    };
    let both = kept(cases(vec![(1.0, top.clone()), (1.0, bottom.clone())]));
    let mut union = kept(top.into());
    union.extend(kept(bottom.into()));
    union.sort_unstable();
    union.dedup();
    assert_eq!(both, union);
}

#[test]
fn the_level_set_minimizes_the_weighted_mean() {
    let (problem, top, bottom) = corner_loads();
    let settings = LevelSetSettings {
        volume_fraction: 0.6,
        max_iterations: 60,
        ..LevelSetSettings::default()
    };
    let run = |cases: LoadCases| {
        optimize_level_set(
            under(&problem, cases, SimpSolver::default()),
            &settings,
            |_, _| {},
        )
        .expect("optimization")
    };
    let for_both = run(cases(vec![(1.0, top.clone()), (1.0, bottom.clone())]));
    assert!(!for_both.load_path_broken);
    let mean = |density: &[f64]| {
        [&top, &bottom]
            .map(|forces| {
                under(&problem, forces.clone().into(), SimpSolver::default())
                    .evaluate_compliance(density, 1.0, settings.emin_rel)
                    .expect("solve")
                    .compliance
            })
            .iter()
            .sum::<f64>()
            / 2.0
    };
    let recorded = for_both.history.last().expect("history").compliance;
    let reached = mean(&for_both.density);
    assert!(
        (recorded - reached).abs() < 1e-5 * reached,
        "{recorded} vs {reached}"
    );
    let for_top = run(top.clone().into());
    assert!(reached < mean(&for_top.density));
}

#[test]
fn malformed_load_cases_are_refused() {
    let problem = cantilever();
    let reason = |result: Result<LoadCases, FemError>| match result {
        Err(FemError::TopologyInput { reason }) => reason,
        other => panic!("expected a refusal, got {other:?}"),
    };
    assert!(reason(LoadCases::new(Vec::new())).contains("at least one load case"));
    for weight in [0.0, -1.0, f64::NAN, f64::INFINITY] {
        assert!(
            reason(LoadCases::new(vec![(weight, problem.forces.clone())])).contains("weight"),
            "weight {weight}"
        );
    }

    let new = |cases: LoadCases| {
        SimpModel::new(
            problem.mesh.clone(),
            &problem.fixed,
            cases,
            SimpSolver::default(),
        )
    };
    // A case without a load asks nothing of the design: it is named.
    let empty = new(cases(vec![
        (1.0, problem.forces.clone()),
        (1.0, vec![0.0; problem.forces.len()]),
    ]));
    assert!(matches!(empty, Err(FemError::TopologyInput { ref reason })
            if reason.contains("load case 2") && reason.contains("needs an applied load")));
    let short = new(cases(vec![(1.0, problem.forces.clone()), (1.0, vec![1.0])]));
    assert!(matches!(short, Err(FemError::ForceLength { len: 1, .. })));
}
