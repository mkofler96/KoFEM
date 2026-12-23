// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Structured 2D meshes for the plane stress / plane strain tests, laid on a
//! tilted plane in 3D so that every test also exercises the projection onto
//! the plane's (u, v) frame.

#![allow(
    dead_code,
    clippy::cast_possible_truncation,
    clippy::cast_possible_wrap,
    clippy::cast_precision_loss,
    clippy::expect_used,
    reason = "shared by several test crates, each using part of it; structured meshes whose \
              indices fit any integer type, and a fixture that fails to build should abort the \
              test"
)]

use kofem_fem::plane::{
    assemble_plane_stiffness, solve_plane_static, EdgeGroup, EdgeLoad, EdgeLoadKind, EdgeMidpoint,
    EdgeSupport, Idealisation, PlaneFrame, PlaneLoadCase, PlaneMesh, PlaneSection, PlaneSolution,
};
use kofem_fem::{CgSettings, ElementOrder, StoppingRule};

pub const SETTINGS: CgSettings = CgSettings {
    relative_tolerance: 1e-12,
    max_iterations: 200_000,
    stopping: StoppingRule::ResidualNorm,
};

/// A plane through (10, −20, 5) whose u axis is (1, 1, 0)/√2: no axis of the
/// frame is a global axis, so a projection that drops a coordinate fails.
pub const ORIGIN: [f64; 3] = [10.0, -20.0, 5.0];
pub const U_AXIS: [f64; 3] = [
    std::f64::consts::FRAC_1_SQRT_2,
    std::f64::consts::FRAC_1_SQRT_2,
    0.0,
];
pub const V_AXIS: [f64; 3] = [-0.5, 0.5, std::f64::consts::FRAC_1_SQRT_2];
pub const NORMAL: [f64; 3] = [0.5, -0.5, std::f64::consts::FRAC_1_SQRT_2];

pub fn frame() -> PlaneFrame {
    PlaneFrame::new(ORIGIN, U_AXIS, V_AXIS, NORMAL).expect("the test frame is orthonormal")
}

/// 3D coordinates of in-plane points (u, v), flat x, y, z.
pub fn embed(points: &[[f64; 2]]) -> Vec<f64> {
    points
        .iter()
        .flat_map(|&[along_u, along_v]| {
            (0..3).map(move |axis| ORIGIN[axis] + along_u * U_AXIS[axis] + along_v * V_AXIS[axis])
        })
        .collect()
}

/// A structured triangulation with named boundary edges.
pub struct Grid {
    pub points: Vec<[f64; 2]>,
    pub triangles: Vec<u32>,
    /// Boundary edges as vertex pairs, by side.
    pub sides: Sides,
}

#[derive(Default)]
pub struct Sides {
    /// u = min (rectangle) or the θ = 90° edge (annulus).
    pub left: Vec<[u32; 2]>,
    /// u = max (rectangle) or the outer arc (annulus).
    pub right: Vec<[u32; 2]>,
    /// v = min (rectangle) or the θ = 0 edge (annulus).
    pub bottom: Vec<[u32; 2]>,
    /// v = max (rectangle) or the inner arc (annulus).
    pub top: Vec<[u32; 2]>,
}

/// Split cell (i, j) of an (nx + 1)-wide node grid into two triangles, with
/// the diagonal alternating so the mesh has no preferred direction.
fn split_cells(nx: usize, ny: usize, triangles: &mut Vec<u32>) {
    let id = |i: usize, j: usize| (j * (nx + 1) + i) as u32;
    for j in 0..ny {
        for i in 0..nx {
            let (low_left, low_right) = (id(i, j), id(i + 1, j));
            let (high_right, high_left) = (id(i + 1, j + 1), id(i, j + 1));
            if (i + j) % 2 == 0 {
                triangles.extend([
                    low_left, low_right, high_right, low_left, high_right, high_left,
                ]);
            } else {
                triangles.extend([
                    low_left, low_right, high_left, low_right, high_right, high_left,
                ]);
            }
        }
    }
}

fn grid_sides(nx: usize, ny: usize) -> Sides {
    let id = |i: usize, j: usize| (j * (nx + 1) + i) as u32;
    Sides {
        left: (0..ny).map(|j| [id(0, j), id(0, j + 1)]).collect(),
        right: (0..ny).map(|j| [id(nx, j), id(nx, j + 1)]).collect(),
        bottom: (0..nx).map(|i| [id(i, 0), id(i + 1, 0)]).collect(),
        top: (0..nx).map(|i| [id(i, ny), id(i + 1, ny)]).collect(),
    }
}

/// A `width` × `height` rectangle from (0, 0) of nx × ny cells. With
/// `distort`, interior nodes are moved off the grid by a fixed pattern, so a
/// patch test sees elements of every shape.
pub fn rectangle(nx: usize, ny: usize, width: f64, height: f64, distort: bool) -> Grid {
    let mut points = Vec::new();
    for j in 0..=ny {
        for i in 0..=nx {
            let mut along_u = width * i as f64 / nx as f64;
            let mut along_v = height * j as f64 / ny as f64;
            if distort && i > 0 && i < nx && j > 0 && j < ny {
                let phase = (3 * i + 7 * j) as f64;
                along_u += 0.27 * width / nx as f64 * phase.sin();
                along_v += 0.23 * height / ny as f64 * (1.3 * phase).cos();
            }
            points.push([along_u, along_v]);
        }
    }
    let mut triangles = Vec::new();
    split_cells(nx, ny, &mut triangles);
    Grid {
        points,
        triangles,
        sides: grid_sides(nx, ny),
    }
}

/// A quarter annulus a ≤ r ≤ b, 0 ≤ θ ≤ 90°, of `radial` × `around` cells,
/// graded geometrically towards r = a by `grading` (ratio of the outermost
/// to the innermost cell). Sides: bottom = θ 0 (y = 0), left = θ 90° (x = 0),
/// top = inner arc, right = outer arc.
pub fn quarter_annulus(inner: f64, outer: f64, radial: usize, around: usize, grading: f64) -> Grid {
    let ratio = grading.powf(1.0 / (radial as f64 - 1.0).max(1.0));
    let first = if (ratio - 1.0).abs() < 1e-12 {
        (outer - inner) / radial as f64
    } else {
        (outer - inner) * (ratio - 1.0) / (ratio.powi(radial as i32) - 1.0)
    };
    let mut radii = vec![inner];
    for k in 0..radial {
        radii.push(radii[k] + first * ratio.powi(k as i32));
    }
    radii[radial] = outer;
    // Node (i, j): i along θ, j along r.
    let mut points = Vec::new();
    for &radius in &radii {
        for i in 0..=around {
            let angle = std::f64::consts::FRAC_PI_2 * i as f64 / around as f64;
            points.push([radius * angle.cos(), radius * angle.sin()]);
        }
    }
    let mut triangles = Vec::new();
    split_cells(around, radial, &mut triangles);
    let grid = grid_sides(around, radial);
    Grid {
        points,
        triangles,
        sides: Sides {
            // Grid "bottom" runs along θ at the inner radius; "left" along r
            // at θ = 0.
            top: grid.bottom,
            right: grid.top,
            bottom: grid.left,
            left: grid.right,
        },
    }
}

/// The points of the circle of `radius` about (0, 0) halfway along each of
/// `edges` (by angle): where a CAD arc puts their quadratic midpoints.
pub fn arc_midpoints(grid: &Grid, edges: &[[u32; 2]], radius: f64) -> Vec<EdgeMidpoint> {
    edges
        .iter()
        .map(|&ends| {
            let [first, second] = ends.map(|vertex| {
                let [along_u, along_v] = grid.points[vertex as usize];
                along_v.atan2(along_u)
            });
            let angle = f64::midpoint(first, second);
            let point = embed(&[[radius * angle.cos(), radius * angle.sin()]]);
            EdgeMidpoint {
                ends,
                point: [point[0], point[1], point[2]],
            }
        })
        .collect()
}

pub struct Solved {
    pub mesh: PlaneMesh,
    pub solution: PlaneSolution,
    pub case: PlaneLoadCase,
}

pub struct Model<'grid> {
    pub grid: &'grid Grid,
    /// The midpoints of the edges on a curve; every other edge's is the
    /// middle of its chord.
    pub edge_midpoints: Vec<EdgeMidpoint>,
    pub materials: Vec<[f64; 2]>,
    pub material_of_triangle: Vec<u32>,
    pub thickness: f64,
    pub idealisation: Idealisation,
    pub order: ElementOrder,
}

impl<'grid> Model<'grid> {
    pub fn new(grid: &'grid Grid, idealisation: Idealisation, order: ElementOrder) -> Self {
        Self {
            grid,
            edge_midpoints: Vec::new(),
            materials: vec![[210_000.0, 0.3]],
            material_of_triangle: vec![0; grid.triangles.len() / 3],
            thickness: 5.0,
            idealisation,
            order,
        }
    }

    pub fn section(&self) -> PlaneSection {
        PlaneSection {
            idealisation: self.idealisation,
            thickness: self.thickness,
            order: self.order,
        }
    }

    pub fn mesh(&self) -> PlaneMesh {
        PlaneMesh::new(
            &embed(&self.grid.points),
            &self.grid.triangles,
            &self.edge_midpoints,
            &self.material_of_triangle,
            &self.materials,
            frame(),
            self.section(),
        )
        .expect("the test mesh is valid")
    }

    pub fn solve(&self, case: PlaneLoadCase) -> Solved {
        let mesh = self.mesh();
        let stiffness = assemble_plane_stiffness(&mesh);
        let solution =
            solve_plane_static(&mesh, &stiffness, &case, SETTINGS).expect("the test model solves");
        Solved {
            mesh,
            solution,
            case,
        }
    }
}

pub fn group(edges: &[[u32; 2]]) -> EdgeGroup {
    EdgeGroup {
        edges: edges.to_vec(),
    }
}

pub fn support(group: usize, ux: Option<f64>, uy: Option<f64>) -> EdgeSupport {
    EdgeSupport { group, ux, uy }
}

pub fn force(group: usize, force: [f64; 2]) -> EdgeLoad {
    EdgeLoad {
        group,
        kind: EdgeLoadKind::Force(force),
    }
}

pub fn pressure(group: usize, pressure: f64) -> EdgeLoad {
    EdgeLoad {
        group,
        kind: EdgeLoadKind::Pressure(pressure),
    }
}

/// Relative difference |measured − expected| / |expected|.
pub fn relative(measured: f64, expected: f64) -> f64 {
    (measured - expected).abs() / expected.abs()
}
