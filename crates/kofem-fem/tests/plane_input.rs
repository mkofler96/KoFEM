// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The 2D model refuses what it cannot solve with an explicit error, never a
//! silent fallback (KOF-520).

mod plane_support;

use kofem_fem::plane::{
    assemble_plane_stiffness, solve_plane_static, Idealisation, PlaneFrame, PlaneLoadCase,
    PlaneMesh, PlaneSection,
};
use kofem_fem::{ElementOrder, FemError};
use plane_support::{embed, force, frame, group, pressure, rectangle, support, Model, SETTINGS};

fn message(error: &FemError) -> String {
    error.to_string()
}

fn build(model: &Model<'_>) -> Result<PlaneMesh, FemError> {
    PlaneMesh::new(
        &embed(&model.grid.points),
        &model.grid.triangles,
        &model.edge_midpoints,
        &model.material_of_triangle,
        &model.materials,
        frame(),
        model.section(),
    )
}

#[test]
fn a_missing_or_invalid_thickness_is_refused() {
    let grid = rectangle(2, 2, 10.0, 10.0, false);
    for thickness in [f64::NAN, 0.0, -1.0, f64::INFINITY] {
        for idealisation in [Idealisation::PlaneStress, Idealisation::PlaneStrain] {
            let mut model = Model::new(&grid, idealisation, ElementOrder::Linear);
            model.thickness = thickness;
            let error = build(&model).expect_err("the thickness is refused");
            assert!(
                message(&error).contains("thickness"),
                "{thickness}: {error}"
            );
        }
    }
}

#[test]
fn incompressible_plane_strain_is_refused() {
    let grid = rectangle(2, 2, 10.0, 10.0, false);
    let mut model = Model::new(&grid, Idealisation::PlaneStrain, ElementOrder::Linear);
    model.materials = vec![[210_000.0, 0.5]];
    let error = build(&model).expect_err("ν = 0.5 under plane strain is refused");
    assert!(message(&error).contains("plane strain"), "{error}");
    assert!(message(&error).contains("0.5"), "{error}");
}

/// Plane stress stays finite at ν = 0.5 (E/(1 − ν²)), so it is a valid model.
#[test]
fn incompressible_plane_stress_is_accepted() {
    let grid = rectangle(2, 2, 10.0, 10.0, false);
    let mut model = Model::new(&grid, Idealisation::PlaneStress, ElementOrder::Linear);
    model.materials = vec![[210_000.0, 0.5]];
    assert!(build(&model).is_ok());
}

#[test]
fn materials_out_of_range_are_refused() {
    let grid = rectangle(2, 2, 10.0, 10.0, false);
    for material in [
        [0.0, 0.3],
        [f64::NAN, 0.3],
        [210_000.0, -1.0],
        [210_000.0, 0.6],
    ] {
        let mut model = Model::new(&grid, Idealisation::PlaneStress, ElementOrder::Linear);
        model.materials = vec![material];
        assert!(build(&model).is_err(), "{material:?}");
    }
    let mut model = Model::new(&grid, Idealisation::PlaneStress, ElementOrder::Linear);
    model.material_of_triangle[3] = 1;
    let error = build(&model).expect_err("material 1 is undefined");
    assert!(message(&error).contains("material 1"), "{error}");
}

#[test]
fn degenerate_triangles_are_refused() {
    let mut grid = rectangle(2, 1, 10.0, 10.0, false);
    // Collapse triangle 0 onto a line: its third vertex onto its first.
    let first = grid.triangles[0] as usize;
    let third = grid.triangles[2];
    grid.triangles[1] = third;
    grid.points[first] = grid.points[third as usize];
    let model = Model::new(&grid, Idealisation::PlaneStress, ElementOrder::Linear);
    let error = build(&model).expect_err("a degenerate triangle is refused");
    assert_eq!(error, FemError::DegenerateTriangle { triangle: 0 });
}

/// A triangle listed clockwise in (u, v) is still a valid element: the
/// orientation depends on which side the normal points to, not on the part.
#[test]
fn clockwise_triangles_solve() {
    let mut grid = rectangle(3, 2, 30.0, 20.0, false);
    for triangle in grid.triangles.chunks_mut(3) {
        triangle.swap(1, 2);
    }
    let model = Model::new(&grid, Idealisation::PlaneStress, ElementOrder::Quadratic);
    let solved = model.solve(PlaneLoadCase {
        groups: vec![group(&grid.sides.left), group(&grid.sides.right)],
        supports: vec![support(0, Some(0.0), Some(0.0))],
        loads: vec![pressure(1, -10.0)],
    });
    assert!(solved
        .solution
        .displacements
        .iter()
        .all(|value| value.is_finite()));
    let tip = solved.solution.displacements[2 * 3];
    assert!(
        tip > 0.0,
        "a negative pressure pulls the right edge out: {tip}"
    );
}

#[test]
fn a_model_without_supports_is_refused() {
    let grid = rectangle(2, 2, 10.0, 10.0, false);
    let model = Model::new(&grid, Idealisation::PlaneStress, ElementOrder::Linear);
    let mesh = model.mesh();
    let stiffness = assemble_plane_stiffness(&mesh);
    let case = PlaneLoadCase {
        groups: vec![group(&grid.sides.right)],
        supports: vec![],
        loads: vec![force(0, [100.0, 0.0])],
    };
    let error = solve_plane_static(&mesh, &stiffness, &case, SETTINGS).expect_err("no supports");
    assert!(message(&error).contains("no support"), "{error}");
}

/// Supports that leave a rigid motion free are named before the solve breaks
/// down: a roller in u alone leaves the part free to slide in v.
#[test]
fn supports_that_leave_a_rigid_motion_free_are_refused() {
    let grid = rectangle(2, 2, 10.0, 10.0, false);
    let model = Model::new(&grid, Idealisation::PlaneStrain, ElementOrder::Quadratic);
    let mesh = model.mesh();
    let stiffness = assemble_plane_stiffness(&mesh);
    let slide = PlaneLoadCase {
        groups: vec![group(&grid.sides.left), group(&grid.sides.right)],
        supports: vec![support(0, Some(0.0), None)],
        loads: vec![force(1, [100.0, 0.0])],
    };
    let error = solve_plane_static(&mesh, &stiffness, &slide, SETTINGS).expect_err("slides in v");
    assert!(message(&error).contains("translation in v"), "{error}");
    // Rollers turned the wrong way: u held along v = 0 and v held along
    // u = 0 stop both translations but not the rotation about the corner.
    let turned = PlaneLoadCase {
        groups: vec![
            group(&grid.sides.bottom),
            group(&grid.sides.left),
            group(&grid.sides.right),
        ],
        supports: vec![support(0, Some(0.0), None), support(1, None, Some(0.0))],
        loads: vec![force(2, [100.0, 0.0])],
    };
    let error = solve_plane_static(&mesh, &stiffness, &turned, SETTINGS).expect_err("rotates");
    assert!(message(&error).contains("rotation"), "{error}");
}

#[test]
fn edges_off_the_boundary_or_mesh_are_refused() {
    let grid = rectangle(2, 2, 10.0, 10.0, false);
    let model = Model::new(&grid, Idealisation::PlaneStress, ElementOrder::Linear);
    let mesh = model.mesh();
    let stiffness = assemble_plane_stiffness(&mesh);
    // Vertices 1 and 4 are joined by an interior edge: a pressure on it has
    // no outward side.
    let interior = PlaneLoadCase {
        groups: vec![group(&grid.sides.left), group(&[[1, 4]])],
        supports: vec![support(0, Some(0.0), Some(0.0))],
        loads: vec![pressure(1, 1.0)],
    };
    let error = solve_plane_static(&mesh, &stiffness, &interior, SETTINGS).expect_err("interior");
    assert!(message(&error).contains("boundary"), "{error}");
    // Vertices 0 and 8 share no triangle.
    let unknown = PlaneLoadCase {
        groups: vec![group(&grid.sides.left), group(&[[0, 8]])],
        supports: vec![support(0, Some(0.0), Some(0.0))],
        loads: vec![force(1, [1.0, 0.0])],
    };
    let error = solve_plane_static(&mesh, &stiffness, &unknown, SETTINGS).expect_err("no edge");
    assert!(message(&error).contains("not an edge"), "{error}");
    // A support naming a group that does not exist.
    let missing = PlaneLoadCase {
        groups: vec![group(&grid.sides.left)],
        supports: vec![support(3, Some(0.0), Some(0.0))],
        loads: vec![],
    };
    let error = solve_plane_static(&mesh, &stiffness, &missing, SETTINGS).expect_err("no group");
    assert!(message(&error).contains("group 3"), "{error}");
    // A support that holds nothing.
    let empty = PlaneLoadCase {
        groups: vec![group(&grid.sides.left)],
        supports: vec![support(0, None, None)],
        loads: vec![],
    };
    let error = solve_plane_static(&mesh, &stiffness, &empty, SETTINGS).expect_err("holds nothing");
    assert!(message(&error).contains("holds neither"), "{error}");
}

#[test]
fn a_frame_that_is_not_orthonormal_is_refused() {
    let tilted = [0.0, 0.6, 0.8];
    assert!(PlaneFrame::new([0.0; 3], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]).is_ok());
    // v not perpendicular to u.
    assert!(PlaneFrame::new([0.0; 3], [1.0, 0.0, 0.0], [0.6, 0.8, 0.0], [0.0, 0.0, 1.0]).is_err());
    // Not unit length.
    assert!(PlaneFrame::new([0.0; 3], [2.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]).is_err());
    // A left-handed frame: normal ≠ u × v.
    assert!(PlaneFrame::new([0.0; 3], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, -1.0]).is_err());
    // Not finite.
    assert!(PlaneFrame::new(
        [f64::NAN, 0.0, 0.0],
        [1.0, 0.0, 0.0],
        tilted,
        [0.0, -0.8, 0.6]
    )
    .is_err());
}

#[test]
fn vertices_off_the_plane_are_refused() {
    let grid = rectangle(2, 2, 10.0, 10.0, false);
    let model = Model::new(&grid, Idealisation::PlaneStress, ElementOrder::Linear);
    let mut vertices = embed(&grid.points);
    // Lift vertex 4 out of the plane by 0.1 mm along the normal.
    for axis in 0..3 {
        vertices[3 * 4 + axis] += 0.1 * plane_support::NORMAL[axis];
    }
    let error = PlaneMesh::new(
        &vertices,
        &grid.triangles,
        &[],
        &model.material_of_triangle,
        &model.materials,
        frame(),
        model.section(),
    )
    .expect_err("vertex 4 is off the plane");
    assert!(message(&error).contains("vertex 4"), "{error}");
    assert!(message(&error).contains("plane"), "{error}");
}

#[test]
fn malformed_arrays_are_refused() {
    let grid = rectangle(2, 2, 10.0, 10.0, false);
    let model = Model::new(&grid, Idealisation::PlaneStress, ElementOrder::Linear);
    let vertices = embed(&grid.points);
    let build = |vertices: &[f64], triangles: &[u32], materials: &[u32]| {
        PlaneMesh::new(
            vertices,
            triangles,
            &[],
            materials,
            &model.materials,
            frame(),
            model.section(),
        )
    };
    assert!(build(
        &vertices[..vertices.len() - 1],
        &grid.triangles,
        &model.material_of_triangle
    )
    .is_err());
    assert!(build(&vertices, &grid.triangles[..5], &model.material_of_triangle).is_err());
    assert!(build(&vertices, &[], &[]).is_err());
    assert!(build(&vertices, &grid.triangles, &model.material_of_triangle[1..]).is_err());
    let mut out_of_range = grid.triangles.clone();
    out_of_range[0] = 99;
    assert!(build(&vertices, &out_of_range, &model.material_of_triangle).is_err());
}

/// Two triangles that share only a vertex form a hinge: either can rotate
/// about it, so the mesh is not a connected 2D region and is refused before
/// a support check could count them as one part.
#[test]
fn triangles_joined_only_at_a_vertex_are_refused() {
    let points = [
        [0.0, 0.0],
        [10.0, 0.0],
        [0.0, 10.0],
        [-10.0, 0.0],
        [0.0, -10.0],
    ];
    let error = PlaneMesh::new(
        &embed(&points),
        &[0, 1, 2, 0, 3, 4],
        &[],
        &[0, 0],
        &[[210_000.0, 0.3]],
        frame(),
        PlaneSection {
            idealisation: Idealisation::PlaneStress,
            thickness: 5.0,
            order: ElementOrder::Linear,
        },
    )
    .expect_err("a hinge at vertex 0 is refused");
    assert!(message(&error).contains("vertex 0"), "{error}");
    assert!(message(&error).contains("share no edge"), "{error}");
}
