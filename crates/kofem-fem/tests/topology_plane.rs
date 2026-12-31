// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! SIMP on a 2D design domain ([`PlaneSimpModel`], KOF-611): the compliance
//! sensitivity of linear and quadratic triangles against central differences,
//! the full-material compliance against the static plane solve, the MBB
//! half-beam of Sigmund's 99-line code forming a truss, and the load cases
//! the 2D path refuses.

#![allow(
    clippy::expect_used,
    clippy::cast_precision_loss,
    reason = "a fixture that fails to build should abort the test; element counts are small"
)]

mod plane_support;

use kofem_fem::plane::{Idealisation, PlaneLoadCase};
use kofem_fem::topology::{
    optimize, DesignModel, PlaneSimpModel, ProjectionSettings, SimpOptimizer, SimpSettings,
    StressConstraint, VOLUME_LIMIT_SLACK,
};
use kofem_fem::ElementOrder;
use plane_support::{force, group, rectangle, relative, support, Grid, Model};

/// CG to 1e-12, for finite-difference checks.
const TIGHT: f64 = 1e-12;

/// A cantilever: the left edge clamped, a downward force on the right edge.
fn cantilever(grid: &Grid) -> PlaneLoadCase {
    PlaneLoadCase {
        groups: vec![group(&grid.sides.left), group(&grid.sides.right)],
        supports: vec![support(0, Some(0.0), Some(0.0))],
        loads: vec![force(1, [0.0, -1000.0])],
    }
}

fn cantilever_model(order: ElementOrder, tolerance: f64) -> PlaneSimpModel {
    let grid = rectangle(8, 4, 40.0, 20.0, true);
    let model = Model::new(&grid, Idealisation::PlaneStress, order);
    PlaneSimpModel::new(model.mesh(), &cantilever(&grid), tolerance).expect("valid 2D design")
}

/// Central differences of the compliance against the analytic sensitivity,
/// at `elements`, within `percent`.
fn assert_sensitivities(model: &mut PlaneSimpModel, rho: &[f64], elements: &[usize], percent: f64) {
    let (penalty, emin, step) = (3.0, 1e-9, 1e-6);
    let analytic = model
        .evaluate_compliance(rho, penalty, emin)
        .expect("solve")
        .dcompliance;
    for &element in elements {
        let mut perturbed = rho.to_vec();
        perturbed[element] = rho[element] + step;
        let plus = model
            .evaluate_compliance(&perturbed, penalty, emin)
            .expect("solve")
            .compliance;
        perturbed[element] = rho[element] - step;
        let minus = model
            .evaluate_compliance(&perturbed, penalty, emin)
            .expect("solve")
            .compliance;
        let central = (plus - minus) / (2.0 * step);
        let error = 100.0 * (analytic[element] - central).abs() / central.abs();
        assert!(
            error < percent,
            "element {element}: dc/drho {} vs central difference {central} ({error:.3} %)",
            analytic[element]
        );
    }
}

fn varied_density(count: usize) -> Vec<f64> {
    (0..count)
        .map(|element| 0.35 + 0.5 * ((element * 7) % 11) as f64 / 11.0)
        .collect()
}

#[test]
fn the_triangles_at_loads_and_supports_touch_the_clamped_or_the_loaded_edge() {
    let grid = rectangle(8, 4, 40.0, 20.0, true);
    let model = Model::new(&grid, Idealisation::PlaneStress, ElementOrder::Linear);
    let mesh = model.mesh();
    let edge_nodes: Vec<u32> = grid
        .sides
        .left
        .iter()
        .chain(&grid.sides.right)
        .flatten()
        .copied()
        .collect();
    let expected: Vec<usize> = (0..mesh.triangle_count())
        .filter(|&triangle| {
            mesh.element_nodes(triangle)
                .iter()
                .any(|node| edge_nodes.contains(node))
        })
        .collect();
    // The first and the last column of cells.
    assert_eq!(expected.len(), 2 * 2 * 4);
    let design = PlaneSimpModel::new(mesh, &cantilever(&grid), TIGHT).expect("valid 2D design");
    assert_eq!(design.elements_at_loads_and_supports(), expected);
}

#[test]
fn linear_triangle_sensitivity_matches_central_differences() {
    let mut model = cantilever_model(ElementOrder::Linear, TIGHT);
    let rho = varied_density(model.element_count());
    let every_third: Vec<usize> = (0..model.element_count()).step_by(3).collect();
    assert_sensitivities(&mut model, &rho, &every_third, 0.1);
}

#[test]
fn quadratic_triangle_sensitivity_matches_central_differences() {
    let mut model = cantilever_model(ElementOrder::Quadratic, TIGHT);
    let rho = varied_density(model.element_count());
    let every_fifth: Vec<usize> = (0..model.element_count()).step_by(5).collect();
    assert_sensitivities(&mut model, &rho, &every_fifth, 0.1);
}

#[test]
fn full_material_reproduces_the_static_plane_compliance() {
    let grid = rectangle(8, 4, 40.0, 20.0, true);
    for order in [ElementOrder::Linear, ElementOrder::Quadratic] {
        let model = Model::new(&grid, Idealisation::PlaneStrain, order);
        let solved = model.solve(cantilever(&grid));
        let applied = solved.case.apply(&solved.mesh).expect("valid case");
        let work: f64 = applied
            .forces
            .iter()
            .zip(&solved.solution.displacements)
            .map(|(force, displacement)| force * displacement)
            .sum();

        let mut simp =
            PlaneSimpModel::new(model.mesh(), &cantilever(&grid), TIGHT).expect("valid 2D design");
        let evaluation = simp
            .evaluate_compliance(&vec![1.0; simp.element_count()], 3.0, 1e-9)
            .expect("solve");
        assert!(
            relative(evaluation.compliance, work) < 1e-8,
            "{order:?}: SIMP compliance {} vs fᵀu {work}",
            evaluation.compliance
        );
        assert_eq!(evaluation.displacements.len(), 3 * solved.mesh.node_count());
    }
}

#[test]
fn element_measures_are_area_times_thickness_and_centres_lie_on_the_plane() {
    let model = cantilever_model(ElementOrder::Linear, TIGHT);
    let total: f64 = model.volumes().iter().sum();
    // 40 × 20 at t = 5.
    assert!(relative(total, 4000.0) < 1e-12, "{total}");
    assert_eq!(model.centroids().len(), model.element_count());
    assert_eq!(model.dof_count(), 2 * 45);
}

/// The MBB half-beam of Sigmund's 99-line code (Struct. Multidisc. Optim. 21,
/// 2001, <https://www.topopt.mek.dtu.dk/apps-and-software>): 3 × 1, the
/// symmetry edge on the left held in u, the bottom right corner on a roller,
/// a downward force at the top left.
#[test]
fn the_mbb_half_beam_forms_a_truss() {
    let (nx, ny) = (30, 10);
    let grid = rectangle(nx, ny, 60.0, 20.0, false);
    let top_left = grid.sides.top[0];
    let bottom_right = grid.sides.bottom[nx - 1];
    let case = PlaneLoadCase {
        groups: vec![
            group(&grid.sides.left),
            group(&[bottom_right]),
            group(&[top_left]),
        ],
        supports: vec![support(0, Some(0.0), None), support(1, None, Some(0.0))],
        loads: vec![force(2, [0.0, -1.0])],
    };
    let model = Model::new(&grid, Idealisation::PlaneStress, ElementOrder::Linear);
    let simp = PlaneSimpModel::new(model.mesh(), &case, 1e-8).expect("valid 2D design");
    let volume_fraction = 0.5;
    let settings = SimpSettings {
        volume_fraction,
        filter_radius: Some(1.5 * 60.0 / nx as f64 * 2.0_f64.sqrt()),
        max_iterations: 80,
        ..SimpSettings::default()
    };
    let result = optimize(simp, &settings, |_, _| {}).expect("the MBB beam optimizes");
    let (first, last) = (
        &result.history[0],
        &result.history[result.history.len() - 1],
    );
    // The uniform start carries the load in bending; the truss in members.
    assert!(
        last.compliance < 0.6 * first.compliance,
        "compliance {} → {}",
        first.compliance,
        last.compliance
    );
    assert!(
        last.volume <= volume_fraction * (1.0 + VOLUME_LIMIT_SLACK),
        "volume {}",
        last.volume
    );
    // Cell (i, j) of the grid is triangles 2·(j·nx + i) and the next one.
    let mean = |columns: std::ops::Range<usize>, rows: std::ops::Range<usize>| {
        let cells: Vec<usize> = rows
            .flat_map(|row| columns.clone().map(move |column| row * nx + column))
            .collect();
        cells
            .iter()
            .map(|&cell| result.density[2 * cell] + result.density[2 * cell + 1])
            .sum::<f64>()
            / (2.0 * cells.len() as f64)
    };
    // Solid chords along the top and bottom by the symmetry edge, where the
    // bending moment peaks, and a void between the last diagonals.
    let top = mean(0..10, ny - 1..ny);
    let bottom = mean(0..15, 0..1);
    let pocket = mean(26..30, 4..7);
    assert!(top > 0.9, "top chord mean density {top}");
    assert!(bottom > 0.9, "bottom chord mean density {bottom}");
    assert!(pocket < 0.1, "pocket mean density {pocket}");
}

#[test]
fn projection_makes_the_2d_mbb_truss_black_and_white() {
    let (nx, ny) = (30, 10);
    let grid = rectangle(nx, ny, 60.0, 20.0, false);
    let case = PlaneLoadCase {
        groups: vec![
            group(&grid.sides.left),
            group(&[grid.sides.bottom[nx - 1]]),
            group(&[grid.sides.top[0]]),
        ],
        supports: vec![support(0, Some(0.0), None), support(1, None, Some(0.0))],
        loads: vec![force(2, [0.0, -1.0])],
    };
    let model = Model::new(&grid, Idealisation::PlaneStress, ElementOrder::Linear);
    let settings = SimpSettings {
        volume_fraction: 0.5,
        filter_radius: Some(1.5 * 60.0 / nx as f64 * 2.0_f64.sqrt()),
        max_iterations: 200,
        projection: Some(ProjectionSettings::default()),
        ..SimpSettings::default()
    };
    let simp = PlaneSimpModel::new(model.mesh(), &case, 1e-8).expect("valid 2D design");
    let areas = simp.volumes().to_vec();
    let result = optimize(simp, &settings, |_, _| {}).expect("the MBB beam optimizes");
    let total: f64 = areas.iter().sum();
    let grayness = areas
        .iter()
        .zip(&result.density)
        .map(|(area, rho)| 4.0 * rho * (1.0 - rho) * area)
        .sum::<f64>()
        / total;
    assert!(grayness < 0.05, "projected 2D grayness {grayness}");
    let last = result.history.last().expect("history");
    assert!(last.volume <= 0.5 * 1.01, "volume {}", last.volume);
}

#[test]
fn a_prescribed_displacement_is_refused() {
    let grid = rectangle(4, 2, 40.0, 20.0, false);
    let mut case = cantilever(&grid);
    case.supports.push(support(1, Some(0.5), None));
    let model = Model::new(&grid, Idealisation::PlaneStress, ElementOrder::Linear);
    let Err(error) = PlaneSimpModel::new(model.mesh(), &case, TIGHT) else {
        panic!("a prescribed displacement was accepted");
    };
    assert!(error.to_string().contains("prescribed"), "{error}");
}

#[test]
fn a_model_without_load_is_refused() {
    let grid = rectangle(4, 2, 40.0, 20.0, false);
    let mut case = cantilever(&grid);
    case.loads.clear();
    let model = Model::new(&grid, Idealisation::PlaneStress, ElementOrder::Linear);
    let Err(error) = PlaneSimpModel::new(model.mesh(), &case, TIGHT) else {
        panic!("an unloaded model was accepted");
    };
    assert!(error.to_string().contains("applied load"), "{error}");
}

#[test]
fn a_stress_limit_on_a_2d_model_is_refused() {
    let settings = SimpSettings {
        rho_min: 1e-3,
        stress: Some(StressConstraint::new(100.0)),
        ..SimpSettings::default()
    };
    let Err(error) = SimpOptimizer::new(cantilever_model(ElementOrder::Linear, TIGHT), &settings)
    else {
        panic!("a stress-limited 2D run was accepted");
    };
    assert!(
        error.to_string().contains("all-solid models only"),
        "{error}"
    );
}

/// The default filter radius is 1.5 mean element sizes, measured in the
/// plane: a plane strain slice 1000 mm deep has the same triangles as a
/// 5 mm plate, so the same radius.
#[test]
fn the_default_filter_radius_ignores_the_thickness() {
    let grid = rectangle(8, 4, 40.0, 20.0, false);
    for thickness in [5.0, 1000.0] {
        let mut model = Model::new(&grid, Idealisation::PlaneStrain, ElementOrder::Linear);
        model.thickness = thickness;
        let simp =
            PlaneSimpModel::new(model.mesh(), &cantilever(&grid), TIGHT).expect("valid 2D design");
        let optimizer = SimpOptimizer::new(simp, &SimpSettings::default()).expect("valid run");
        // 64 triangles of 12.5 mm² each.
        let expected = 1.5 * 12.5_f64.sqrt();
        assert!(
            relative(optimizer.filter_radius(), expected) < 1e-12,
            "t = {thickness}: radius {}, expected {expected}",
            optimizer.filter_radius()
        );
    }
}

/// Every case of a 2D model is solved as if it were alone (KOF-685), and
/// the run minimizes their weighted mean.
#[test]
fn every_load_case_is_solved_as_if_it_were_alone() {
    let grid = rectangle(8, 4, 40.0, 20.0, true);
    let model = Model::new(&grid, Idealisation::PlaneStress, ElementOrder::Quadratic);
    let down = cantilever(&grid);
    let pull = PlaneLoadCase {
        loads: vec![force(1, [5000.0, 0.0])],
        ..down.clone()
    };
    let both = [(1.0, down.clone()), (3.0, pull.clone())];
    let mut design =
        PlaneSimpModel::with_load_cases(model.mesh(), &both, TIGHT).expect("valid 2D design");
    let rho = varied_density(design.element_count());
    let together = design.evaluate_load_cases(&rho, 3.0, 1e-9).expect("solve");
    assert_eq!(together.len(), 2);
    for (evaluation, case) in together.iter().zip([&down, &pull]) {
        let alone = PlaneSimpModel::new(model.mesh(), case, TIGHT)
            .expect("valid 2D design")
            .evaluate_compliance(&rho, 3.0, 1e-9)
            .expect("solve");
        assert!(relative(evaluation.compliance, alone.compliance) < 1e-9);
    }

    let settings = SimpSettings::default();
    let start = vec![settings.volume_fraction; design.element_count()];
    let at_start = design
        .evaluate_load_cases(&start, settings.penalty, settings.emin_rel)
        .expect("solve");
    let mean = 0.25 * at_start[0].compliance + 0.75 * at_start[1].compliance;
    let first = SimpOptimizer::new(design, &settings)
        .expect("valid run")
        .step()
        .expect("step")
        .entry
        .compliance;
    assert!(relative(first, mean) < 1e-9, "{first} vs {mean}");
}

#[test]
fn load_cases_on_different_supports_are_refused() {
    let grid = rectangle(8, 4, 40.0, 20.0, true);
    let model = Model::new(&grid, Idealisation::PlaneStress, ElementOrder::Linear);
    let clamped = cantilever(&grid);
    let sliding = PlaneLoadCase {
        supports: vec![support(0, Some(0.0), None), support(1, None, Some(0.0))],
        loads: vec![force(1, [1000.0, 0.0])],
        ..clamped.clone()
    };
    let Err(error) =
        PlaneSimpModel::with_load_cases(model.mesh(), &[(1.0, clamped), (1.0, sliding)], TIGHT)
    else {
        panic!("one stiffness matrix cannot serve two sets of supports");
    };
    assert!(error.to_string().contains("same supports"), "{error}");
}
