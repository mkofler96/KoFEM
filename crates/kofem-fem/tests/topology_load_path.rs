// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The load-path check of a crisp design (KOF-249): material joins a load to
//! a support only through whole shared faces, or through a coupling.

#![allow(
    clippy::expect_used,
    reason = "test fixtures: a run that fails should abort the test"
)]

mod topology_support;

use kofem_fem::topology::{
    load_path_joined, mean_element_size, optimize, DesignModel, ElementTopology, KeepSolid,
    ProjectionSettings, SimpOptimizer, SimpResult, SimpSettings, SimpSolver,
};
use topology_support::{cantilever_of, Problem};

/// `corners` over `node_count` nodes, the load at `loaded`, the support at
/// `held`.
fn topology(
    corners: Vec<Vec<usize>>,
    node_count: usize,
    loaded: &[usize],
    held: &[usize],
) -> ElementTopology {
    let mask = |nodes: &[usize]| {
        let mut mask = vec![false; node_count];
        for &node in nodes {
            mask[node] = true;
        }
        mask
    };
    ElementTopology {
        measures: vec![1.0; corners.len()],
        corners,
        links: Vec::new(),
        loaded: mask(loaded),
        held: mask(held),
    }
}

#[test]
fn tets_sharing_a_face_join_the_load_to_the_support() {
    // Tet 0 holds node 0 (loaded), tet 1 node 4 (held); they share 1, 2, 3.
    let model = topology(vec![vec![0, 1, 2, 3], vec![1, 2, 3, 4]], 5, &[0], &[4]);
    assert!(load_path_joined(&model, &[1.0, 1.0], 0.5));
}

#[test]
fn tets_sharing_only_an_edge_do_not() {
    let model = topology(vec![vec![0, 1, 2, 3], vec![2, 3, 4, 5]], 6, &[0], &[5]);
    assert!(!load_path_joined(&model, &[1.0, 1.0], 0.5));
}

#[test]
fn a_void_element_cuts_the_path() {
    // A chain of three face-sharing tets with the middle one void.
    let corners = vec![vec![0, 1, 2, 3], vec![1, 2, 3, 4], vec![2, 3, 4, 5]];
    let model = topology(corners, 6, &[0], &[5]);
    assert!(load_path_joined(&model, &[1.0, 0.6, 1.0], 0.5));
    assert!(!load_path_joined(&model, &[1.0, 0.4, 1.0], 0.5));
}

#[test]
fn a_load_on_void_alone_is_not_carried() {
    let model = topology(vec![vec![0, 1, 2, 3], vec![1, 2, 3, 4]], 5, &[0], &[4]);
    assert!(!load_path_joined(&model, &[0.2, 1.0], 0.5));
}

#[test]
fn every_load_must_reach_a_support() {
    // Tets 0–1 join node 0 to the support at 4; tet 2 stands apart.
    let corners = vec![vec![0, 1, 2, 3], vec![1, 2, 3, 4], vec![5, 6, 7, 8]];
    let model = topology(corners.clone(), 9, &[0], &[4]);
    assert!(load_path_joined(&model, &[1.0, 1.0, 1.0], 0.5));
    let model = topology(corners, 9, &[0, 8], &[4]);
    assert!(!load_path_joined(&model, &[1.0, 1.0, 1.0], 0.5));
}

#[test]
fn hexahedra_join_through_a_face_but_not_an_edge() {
    let first = vec![0, 1, 2, 3, 4, 5, 6, 7];
    let by_face = vec![1, 8, 9, 2, 5, 10, 11, 6];
    let by_edge = vec![1, 8, 9, 2, 12, 13, 14, 15];
    let model = topology(vec![first.clone(), by_face], 16, &[0], &[8]);
    assert!(load_path_joined(&model, &[1.0, 1.0], 0.5));
    let model = topology(vec![first, by_edge], 16, &[0], &[8]);
    assert!(!load_path_joined(&model, &[1.0, 1.0], 0.5));
}

#[test]
fn triangles_join_through_an_edge_but_not_a_corner() {
    let model = topology(vec![vec![0, 1, 2], vec![1, 2, 3]], 4, &[0], &[3]);
    assert!(load_path_joined(&model, &[1.0, 1.0], 0.5));
    let model = topology(vec![vec![0, 1, 2], vec![2, 3, 4]], 5, &[0], &[4]);
    assert!(!load_path_joined(&model, &[1.0, 1.0], 0.5));
}

#[test]
fn a_facet_on_a_tet_edge_joins_it() {
    // A shell facet hanging from the solid along the edge 2–3.
    let model = topology(vec![vec![0, 1, 2, 3], vec![2, 3, 4]], 5, &[4], &[0]);
    assert!(load_path_joined(&model, &[1.0, 1.0], 0.5));
}

#[test]
fn a_coupling_carries_a_load_at_its_reference_node() {
    // The load acts on node 5, a reference node no element touches; the
    // coupling's patch is the face 1, 2, 3 of the tet at the support.
    let mut model = topology(vec![vec![0, 1, 2, 3]], 6, &[5], &[0]);
    assert!(!load_path_joined(&model, &[1.0], 0.5));
    model.links = vec![vec![5, 1, 2, 3]];
    assert!(load_path_joined(&model, &[1.0], 0.5));
    assert!(!load_path_joined(&model, &[0.1], 0.5));
}

/// A bar of two solid tets at each end and one between them, among void tets
/// on the middle one's nodes.
fn member_one_element_thick(void_measure: f64) -> ElementTopology {
    let mut corners = vec![
        vec![0, 1, 2, 3],
        vec![1, 2, 3, 4],
        vec![2, 3, 4, 5],
        vec![3, 4, 5, 6],
        vec![4, 5, 6, 7],
    ];
    corners.extend([vec![2, 3, 4, 8], vec![3, 4, 5, 9], vec![2, 4, 5, 10]]);
    let mut model = topology(corners, 11, &[0], &[7]);
    model.measures[5..].fill(void_measure);
    model
}

/// The smooth shape is drawn through the mean density at the nodes, where a
/// thin member among void fades away though its elements share whole faces.
#[test]
fn a_member_that_fades_from_the_smooth_shape_does_not_join() {
    let density = [1.0, 1.0, 1.0, 1.0, 1.0, 0.0, 0.0, 0.0];
    assert!(load_path_joined(
        &member_one_element_thick(0.1),
        &density,
        0.5
    ));
    assert!(!load_path_joined(
        &member_one_element_thick(10.0),
        &density,
        0.5
    ));
}

/// A node at the edge of the material is below the cut, and a load there is
/// still carried by the material it lies on.
#[test]
fn a_load_at_the_edge_of_the_material_is_carried() {
    let corners = vec![vec![0, 1, 2, 3], vec![1, 2, 3, 4], vec![0, 5, 6, 7]];
    let mut model = topology(corners, 8, &[0], &[4]);
    model.measures[2] = 5.0;
    assert!(load_path_joined(&model, &[1.0, 1.0, 0.0], 0.5));
}

/// A force on a held DOF goes into the support's reaction, so the design
/// need not carry it; a force on the free DOF of a partly held node must.
#[test]
fn only_a_force_on_a_free_dof_makes_a_node_loaded() {
    let mut problem = cantilever_of([2, 1, 1], [2.0, 1.0, 1.0]);
    let fully_held = problem.fixed[0] as usize / 3;
    let partly_held = problem.fixed[3] as usize / 3;
    assert_ne!(fully_held, partly_held);
    problem.forces[3 * fully_held] = 5.0;
    problem
        .fixed
        .retain(|&dof| dof as usize != 3 * partly_held + 1);
    problem.forces[3 * partly_held + 1] = 5.0;

    let topology = problem.model(SimpSolver::default()).topology();
    assert!(!topology.loaded[fully_held]);
    assert!(topology.held[fully_held]);
    assert!(topology.loaded[partly_held]);
    assert!(topology.held[partly_held]);
}

/// The beam of the KOF-629 report: 1000 × 100 × 100 of 36 × 4 × 4 cubes,
/// six tets each, clamped at x = 0 and loaded down at x = 1000.
fn coarse_beam() -> Problem {
    cantilever_of([36, 4, 4], [1000.0, 100.0, 100.0])
}

/// A new optimization's settings, as the app sends them.
fn app_settings(projection: bool) -> SimpSettings {
    SimpSettings {
        volume_fraction: 0.5,
        max_iterations: 100,
        keep_solid: Some(KeepSolid::AtLoadsAndSupports),
        projection: projection.then(ProjectionSettings::default),
        ..SimpSettings::default()
    }
}

fn mean_size(problem: &Problem) -> f64 {
    let model = problem.model(SimpSolver::default());
    mean_element_size(model.volumes()).expect("positive volumes")
}

fn run(problem: &Problem, settings: &SimpSettings) -> SimpResult {
    optimize(problem.model(SimpSolver::default()), settings, |_, _| {}).expect("a finished run")
}

#[test]
fn a_crisp_run_widens_the_default_filter_to_two_element_sizes() {
    let problem = coarse_beam();
    let size = mean_size(&problem);
    let radius = |projection| {
        SimpOptimizer::new(
            problem.model(SimpSolver::default()),
            &app_settings(projection),
        )
        .expect("a valid run")
        .filter_radius()
    };
    assert!((radius(false) - 1.5 * size).abs() < 1e-9 * size);
    assert!((radius(true) - 2.0 * size).abs() < 1e-9 * size);
}

#[test]
fn a_crisp_run_on_a_coarse_beam_holds_together() {
    let result = run(&coarse_beam(), &app_settings(true));
    assert!(result.converged);
    assert_eq!(result.load_path_broken, Some(false));
}

#[test]
fn a_crisp_run_too_fine_for_its_radius_reports_the_broken_path() {
    let problem = coarse_beam();
    let settings = SimpSettings {
        filter_radius: Some(1.5 * mean_size(&problem)),
        ..app_settings(true)
    };
    assert_eq!(run(&problem, &settings).load_path_broken, Some(true));
}

/// KOF-671: a design read back from a file is checked again on a new run of
/// the same model, which takes no step.
#[test]
fn a_finished_design_checked_again_gives_the_runs_answer() {
    let problem = coarse_beam();
    for filter_radius in [None, Some(1.5 * mean_size(&problem))] {
        let settings = SimpSettings {
            filter_radius,
            ..app_settings(true)
        };
        let result = run(&problem, &settings);
        let fresh = SimpOptimizer::new(problem.model(SimpSolver::default()), &settings)
            .expect("a valid run");
        assert_eq!(
            Some(fresh.breaks_load_path(&result.density).expect("a check")),
            result.load_path_broken
        );
    }
}

#[test]
fn a_design_that_does_not_fit_the_mesh_is_not_checked() {
    let fresh = SimpOptimizer::new(
        coarse_beam().model(SimpSolver::default()),
        &app_settings(true),
    )
    .expect("a valid run");
    assert!(fresh.breaks_load_path(&[1.0]).is_err());
}

#[test]
fn a_plain_run_is_not_checked() {
    let settings = SimpSettings {
        max_iterations: 3,
        ..app_settings(false)
    };
    assert_eq!(run(&coarse_beam(), &settings).load_path_broken, None);
}

#[test]
fn a_capped_crisp_run_returns_its_last_design_as_not_converged() {
    // The solid layer lifts the first design above the volume fraction; a
    // plain run capped there returns it unconverged, and so does a crisp one.
    let settings = SimpSettings {
        max_iterations: 1,
        ..app_settings(true)
    };
    let result = run(&coarse_beam(), &settings);
    assert!(!result.converged);
    assert_eq!(result.iterations, 1);
}

#[test]
fn a_capped_crisp_run_is_not_checked() {
    // Stopped below β_max the design is still gray, so a cut at ρ = 0.5 says
    // nothing about the design the run would reach; the cap is the finding.
    let settings = SimpSettings {
        max_iterations: 3,
        ..app_settings(true)
    };
    let result = run(&coarse_beam(), &settings);
    assert!(!result.converged);
    assert_eq!(result.load_path_broken, None);
}
