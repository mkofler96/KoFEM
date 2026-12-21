// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The SIMP loop end to end on the MBB half-beam: both formulations, passive
//! regions, streaming, determinism and the refusal of ill-posed settings.

#![allow(
    clippy::expect_used,
    clippy::cast_precision_loss,
    reason = "test fixtures: a run that fails should abort the test; element counts fit \
              any float"
)]

mod topology_support;

use kofem_fem::topology::{
    default_filter_radius, optimize, DesignModel, KeepSolid, Objective, SimpOptimizer, SimpResult,
    SimpSettings, SimpSolver, COMPLIANCE_LIMIT_SLACK,
};
use kofem_fem::FemError;
use topology_support::{cantilever, mbb, Problem, TOL};

fn base_settings() -> SimpSettings {
    SimpSettings {
        volume_fraction: 0.5,
        penalty: 3.0,
        filter_radius: Some(0.6),
        move_limit: 0.2,
        max_iterations: 60,
        tolerance: 0.01,
        ..SimpSettings::default()
    }
}

fn run(problem: &Problem, settings: &SimpSettings) -> Result<SimpResult, FemError> {
    optimize(problem.model(SimpSolver::default()), settings, |_, _| {})
}

fn volume_fraction(problem: &Problem, density: &[f64]) -> f64 {
    let model = problem.model(SimpSolver::default());
    let total: f64 = model.volumes().iter().sum();
    let used: f64 = model
        .volumes()
        .iter()
        .zip(density)
        .map(|(volume, rho)| volume * rho)
        .sum();
    used / total
}

fn compliance_of(problem: &Problem, density: &[f64], settings: &SimpSettings) -> f64 {
    problem
        .model(SimpSolver::default())
        .evaluate_compliance(density, settings.penalty, settings.emin_rel)
        .expect("re-evaluation")
        .compliance
}

#[test]
fn min_compliance_converges_to_a_topology_that_meets_the_volume() {
    let problem = mbb();
    let settings = base_settings();
    let result = run(&problem, &settings).expect("optimization");
    let history = &result.history;
    assert!(!history.is_empty() && history.len() <= settings.max_iterations);
    assert!(
        result.converged,
        "converged within {} iterations",
        history.len()
    );
    assert_eq!(result.iterations, history.len());

    let last = history.last().expect("history");
    assert!((last.volume - 0.5).abs() < 0.01, "volume {}", last.volume);

    let first = history.first().expect("history");
    assert!(last.compliance < 0.75 * first.compliance);
    for pair in history[6..].windows(2) {
        assert!(
            pair[1].compliance <= pair[0].compliance * 1.02,
            "compliance rose from {} to {} at iteration {}",
            pair[0].compliance,
            pair[1].compliance,
            pair[1].iteration
        );
    }
    assert!(history.iter().all(|entry| entry.stress.is_none()));

    let count = result.density.len() as f64;
    let mean = result.density.iter().sum::<f64>() / count;
    let spread = (result
        .density
        .iter()
        .map(|rho| (rho - mean).powi(2))
        .sum::<f64>()
        / count)
        .sqrt();
    assert!(result.density.iter().any(|&rho| rho > 0.9), "no solid");
    assert!(result.density.iter().any(|&rho| rho < 0.1), "no void");
    assert!(spread > 0.1, "density spread {spread}");

    // The returned density is the analysed design of the last entry.
    let compliance = compliance_of(&problem, &result.density, &settings);
    assert!((compliance - last.compliance).abs() <= 1e-6 * last.compliance);
    assert!((volume_fraction(&problem, &result.density) - last.volume).abs() < 1e-12);
    assert_eq!(result.displacements.len(), 3 * problem.vertices.len());
}

#[test]
#[allow(
    clippy::float_cmp,
    reason = "a pinned density is copied, never computed, so it must be exact"
)]
fn passive_elements_stay_pinned() {
    let problem = mbb();
    let solid = problem.elements_in_box([1.0, 1.2, -1.0], [2.5, 2.0, 1.0]);
    let void = problem.elements_in_box([3.0, 0.6, -1.0], [4.5, 1.4, 1.0]);
    assert!(!solid.is_empty() && !void.is_empty());
    let settings = SimpSettings {
        rho_min: 1e-3,
        passive_solid: solid.clone(),
        passive_void: void.clone(),
        ..base_settings()
    };
    let result = run(&problem, &settings).expect("optimization");
    assert!(solid.iter().all(|&element| result.density[element] == 1.0));
    assert!(void.iter().all(|&element| result.density[element] == 1e-3));
    let last = result.history.last().expect("history");
    assert!((last.volume - 0.5).abs() < 0.01);
    assert!(last.compliance.is_finite() && last.compliance < 1e6);
}

/// The elements of `problem` with a corner on the plane x = `plane`.
fn elements_touching_x(problem: &Problem, plane: f64) -> Vec<usize> {
    (0..problem.mesh.element_count())
        .filter(|&element| {
            problem
                .mesh
                .element_nodes(element)
                .iter()
                .any(|&node| (problem.vertices[node as usize][0] - plane).abs() < TOL)
        })
        .collect()
}

#[test]
fn the_elements_at_loads_and_supports_touch_a_held_or_loaded_node() {
    // Clamped at x = 0, loaded on the x = 6 face: the first and the last
    // column of cubes.
    let problem = cantilever();
    let mut expected = elements_touching_x(&problem, 0.0);
    expected.extend(elements_touching_x(&problem, 6.0));
    expected.sort_unstable();
    assert_eq!(expected.len(), problem.mesh.element_count() / 3);
    let model = problem.model(SimpSolver::default());
    assert_eq!(model.elements_at_loads_and_supports(), expected);
}

#[test]
fn the_elements_at_given_nodes_touch_one_and_a_node_off_the_mesh_is_refused() {
    let problem = cantilever();
    let model = problem.model(SimpSolver::default());
    let clamped: Vec<usize> = (0..problem.vertices.len())
        .filter(|&vertex| problem.vertices[vertex][0] < TOL)
        .collect();
    assert_eq!(
        model
            .elements_at_nodes(&clamped)
            .expect("nodes of the mesh"),
        elements_touching_x(&problem, 0.0)
    );
    let off = problem.vertices.len();
    let refused = model.elements_at_nodes(&[off]);
    assert!(
        matches!(&refused, Err(FemError::TopologyInput { reason }) if reason.contains(&off.to_string())),
        "{refused:?}"
    );
}

#[test]
#[allow(
    clippy::float_cmp,
    reason = "a pinned density is copied, never computed, so it must be exact"
)]
fn keeping_loads_and_supports_solid_pins_them_and_leaves_region_roles() {
    let problem = cantilever();
    let mut kept = elements_touching_x(&problem, 0.0);
    kept.extend(elements_touching_x(&problem, 6.0));
    // A region the user keeps empty stays empty, even at the load.
    let empty = kept.pop().expect("an element at the load");
    let settings = SimpSettings {
        rho_min: 1e-3,
        passive_void: vec![empty],
        keep_solid: Some(KeepSolid::AtLoadsAndSupports),
        ..base_settings()
    };
    let result = run(&problem, &settings).expect("optimization");
    assert!(result.converged);
    for &element in &kept {
        assert_eq!(result.density[element], 1.0, "element {element}");
    }
    assert_eq!(result.density[empty], 1e-3);
    let last = result.history.last().expect("history");
    assert!((last.volume - 0.5).abs() < 0.01, "volume {}", last.volume);

    // Off, the same elements are design variables.
    let free = run(&problem, &base_settings()).expect("optimization");
    assert!(kept.iter().any(|&element| free.density[element] < 1.0));
}

#[test]
fn a_layer_that_takes_every_element_or_the_volume_is_refused_by_name() {
    // The MBB half-beam holds the out-of-plane motion of every vertex, so
    // every element touches a support.
    let everything = run(
        &mbb(),
        &SimpSettings {
            keep_solid: Some(KeepSolid::AtLoadsAndSupports),
            ..base_settings()
        },
    );
    assert!(
        matches!(&everything, Err(FemError::TopologyInput { reason }) if reason.contains("loads and supports")),
        "{everything:?}"
    );
    // The cantilever's layer is a third of the part.
    let too_little = run(
        &cantilever(),
        &SimpSettings {
            volume_fraction: 0.2,
            keep_solid: Some(KeepSolid::AtLoadsAndSupports),
            ..base_settings()
        },
    );
    assert!(
        matches!(&too_little, Err(FemError::TopologyInput { reason }) if reason.contains("loads and supports")),
        "{too_little:?}"
    );
}

#[test]
fn ill_posed_settings_are_refused() {
    let problem = mbb();
    let solid = problem.elements_in_box([1.0, 1.2, -1.0], [2.5, 2.0, 1.0]);
    let refused = |settings: SimpSettings| {
        matches!(
            run(&problem, &settings),
            Err(FemError::TopologyInput { .. })
        )
    };
    assert!(refused(SimpSettings {
        passive_solid: vec![solid[0]],
        passive_void: vec![solid[0]],
        ..base_settings()
    }));
    assert!(refused(SimpSettings {
        passive_solid: vec![problem.mesh.element_count()],
        ..base_settings()
    }));
    assert!(refused(SimpSettings {
        volume_fraction: 0.3,
        rho_min: 0.5,
        ..base_settings()
    }));
    assert!(refused(SimpSettings {
        volume_fraction: 0.1,
        passive_solid: problem.elements_in_box([0.0, 0.0, -1.0], [5.0, 2.0, 1.0]),
        ..base_settings()
    }));
    assert!(refused(SimpSettings {
        max_iterations: 0,
        ..base_settings()
    }));
    assert!(refused(SimpSettings {
        stream_every: 0,
        ..base_settings()
    }));
    assert!(refused(SimpSettings {
        volume_fraction: f64::NAN,
        ..base_settings()
    }));
    assert!(refused(SimpSettings {
        volume_fraction: 1.5,
        ..base_settings()
    }));
    // "Auto" and "none" are stated, never a zero (KOF-415): a radius or a limit
    // of zero or below is refused, and so is a compliance limit on the
    // objective that has no compliance row.
    for filter_radius in [0.0, -0.6] {
        assert!(refused(SimpSettings {
            filter_radius: Some(filter_radius),
            ..base_settings()
        }));
    }
    for compliance_limit in [0.0, -1.0] {
        assert!(refused(SimpSettings {
            objective: Objective::MinVolume,
            compliance_limit: Some(compliance_limit),
            ..base_settings()
        }));
    }
    assert!(refused(SimpSettings {
        compliance_limit: Some(5.0),
        ..base_settings()
    }));
    // Repeating an index pins no more material.
    let duplicate = SimpSettings {
        max_iterations: 1,
        passive_solid: vec![solid[0]; 1000],
        ..base_settings()
    };
    assert!(run(&problem, &duplicate).is_ok());
}

#[test]
fn an_unset_filter_radius_takes_one_and_a_half_mean_element_sizes() {
    let model = mbb().model(SimpSolver::default());
    let expected = default_filter_radius(model.volumes()).expect("the default radius");
    let optimizer = SimpOptimizer::new(
        model,
        &SimpSettings {
            filter_radius: None,
            ..base_settings()
        },
    )
    .expect("the optimizer");
    assert!((optimizer.filter_radius() - expected).abs() <= 1e-12 * expected);
}

#[test]
fn streams_on_its_cadence_and_always_the_final_design() {
    let problem = mbb();
    let settings = SimpSettings {
        stream_every: 3,
        ..base_settings()
    };
    let mut streamed = Vec::new();
    let mut streamed_designs = Vec::new();
    let mut last_density = Vec::new();
    let result = optimize(
        problem.model(SimpSolver::default()),
        &settings,
        |iteration, density| {
            streamed.push(iteration);
            streamed_designs.push((iteration, density.to_vec()));
            last_density = density.to_vec();
        },
    )
    .expect("optimization");
    let (last, earlier) = streamed.split_last().expect("streamed");
    assert!(earlier.iter().all(|iteration| iteration % 3 == 0));
    assert_eq!(*last, result.iterations);
    assert_eq!(last_density, result.density);

    // Each streamed field is the design its iteration analysed: re-evaluating
    // it reproduces that iteration's compliance.
    for (iteration, density) in &streamed_designs {
        let entry = result.history[iteration - 1];
        let compliance = compliance_of(&problem, density, &settings);
        assert!(
            (compliance - entry.compliance).abs() <= 1e-6 * entry.compliance,
            "streamed design of iteration {iteration}: c = {compliance}, history {}",
            entry.compliance
        );
    }

    let plain = run(&problem, &base_settings()).expect("optimization");
    assert_eq!(
        plain.density, result.density,
        "streaming changed the design"
    );
    assert_eq!(plain.history, result.history, "two runs differ");
}

#[test]
fn min_volume_meets_the_compliance_limit_and_agrees_with_min_compliance() {
    let problem = mbb();
    let baseline = run(&problem, &base_settings()).expect("baseline");
    let optimum = baseline.history.last().expect("history");
    let settings = SimpSettings {
        objective: Objective::MinVolume,
        compliance_limit: Some(optimum.compliance),
        max_iterations: 150,
        ..base_settings()
    };
    let result = run(&problem, &settings).expect("min_volume");
    let last = result.history.last().expect("history");
    assert!(result.converged);
    assert!(last.compliance <= optimum.compliance * (1.0 + COMPLIANCE_LIMIT_SLACK));
    assert!((result.history[0].volume - 1.0).abs() < 1e-12);
    assert!(last.volume < 0.8);
    assert!(
        (last.volume - optimum.volume).abs() < 0.005,
        "min_volume {} vs min_compliance {}",
        last.volume,
        optimum.volume
    );

    // Wherever the cap lands, the returned design meets the limit and is the
    // design its last entry describes.
    let mut fallbacks = 0;
    for cap in (4..=32).step_by(4) {
        let capped = run(
            &problem,
            &SimpSettings {
                max_iterations: cap,
                ..settings.clone()
            },
        )
        .expect("capped run");
        let entry = capped.history.last().expect("history");
        if capped.iterations < cap && !capped.converged {
            fallbacks += 1;
        }
        assert!(entry.compliance <= optimum.compliance * (1.0 + COMPLIANCE_LIMIT_SLACK));
        assert_eq!(capped.history.len(), capped.iterations);
        let compliance = compliance_of(&problem, &capped.density, &settings);
        assert!((compliance - entry.compliance).abs() <= 1e-6 * entry.compliance);
    }
    assert!(fallbacks > 0, "the infeasible-cap fallback never ran");

    // A looser limit buys a smaller volume.
    let loose = run(
        &problem,
        &SimpSettings {
            compliance_limit: Some(2.0 * optimum.compliance),
            ..settings.clone()
        },
    )
    .expect("loose");
    let loose_last = loose.history.last().expect("history");
    assert!(loose_last.volume < last.volume - 0.05);
    assert!(loose_last.compliance <= 2.0 * optimum.compliance * (1.0 + COMPLIANCE_LIMIT_SLACK));

    // Full material is the stiffest design: a limit below it is unreachable.
    let full = baseline.history[0].compliance * 0.5_f64.powi(3);
    for limit in [0.5 * full, 0.0] {
        let refused = run(
            &problem,
            &SimpSettings {
                compliance_limit: Some(limit),
                ..settings.clone()
            },
        );
        assert!(matches!(refused, Err(FemError::TopologyInput { .. })));
    }
}

// KOF-629: the compliance of the full part, the reference a minimum-volume
// limit is chosen against.
#[test]
fn the_full_part_compliance_is_the_solid_design_and_the_first_min_volume_step() {
    let problem = mbb();
    let full = vec![1.0; problem.mesh.element_count()];
    let expected = compliance_of(&problem, &full, &base_settings());

    let mut min_compliance =
        SimpOptimizer::new(problem.model(SimpSolver::default()), &base_settings()).expect("a run");
    min_compliance.step().expect("a step");
    let measured = min_compliance.full_compliance().expect("the full part");
    assert!(
        (measured - expected).abs() <= 1e-9 * expected,
        "{measured} vs {expected}"
    );

    let min_volume_settings = SimpSettings {
        objective: Objective::MinVolume,
        compliance_limit: Some(2.0 * expected),
        ..base_settings()
    };
    let mut min_volume =
        SimpOptimizer::new(problem.model(SimpSolver::default()), &min_volume_settings)
            .expect("a run");
    let first = min_volume.step().expect("a step").entry.compliance;
    assert!(
        (first - expected).abs() <= 1e-9 * expected,
        "{first} vs {expected}"
    );
}

// The full part during a run: the run reuses its multigrid hierarchy for up
// to three designs (AMG_REBUILD_EVERY), and one built for a gray design does
// not fit the solid part, so the full part is solved with a hierarchy of its
// own and the run's is left as it was. The result is the fresh model's, to
// the bit, whenever it is asked for.
#[test]
fn the_full_part_solves_alone_at_any_step() {
    let problem = mbb();
    let settings = base_settings();
    let reference = SimpOptimizer::new(problem.model(SimpSolver::default()), &settings)
        .expect("a run")
        .full_compliance()
        .expect("the full part before a step");
    for steps in [1, 5] {
        let mut optimizer =
            SimpOptimizer::new(problem.model(SimpSolver::default()), &settings).expect("a run");
        for _ in 0..steps {
            optimizer.step().expect("a step");
        }
        let measured = optimizer.full_compliance().expect("the full part");
        assert_eq!(
            measured.to_bits(),
            reference.to_bits(),
            "after {steps} steps"
        );
    }
}
