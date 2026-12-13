// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The singularity note on a 2D (plane stress or plane strain) model
//! (KOF-631). A 2D model's edge is the boundary of the part, as a shell's edge
//! is: a symmetry support along it leaves the part free to slide, so the peak
//! at the hole edge of a plate on its symmetry line is the real stress. A 2D
//! clamp holds both in-plane translations, which is all a 2D node has, so a
//! clamp up to a re-entrant corner still concentrates the stress there.

use kofem_fem::{
    field_peak, BoundaryGroup, Condition, FemError, FieldPeak, PeakInput, PickGeometry, Selection,
};

/// A 2D mesh: node coordinates, triangles and a field.
struct Plane {
    points: Vec<f64>,
    triangles: Vec<u32>,
    values: Vec<f64>,
}

impl Plane {
    fn offsets(&self) -> Vec<u32> {
        (0..=self.triangles.len()).step_by(3).map(index).collect()
    }

    fn peak(&self, groups: &[BoundaryGroup]) -> Result<FieldPeak, FemError> {
        let offsets = self.offsets();
        field_peak(&PeakInput {
            points: &self.points,
            values: &self.values,
            shell_triangles: &[],
            plane_triangles: &self.triangles,
            element_nodes: &self.triangles,
            element_offsets: &offsets,
            groups,
            couplings: &[],
        })
    }

    /// The nodes for which `on` holds.
    fn nodes_where(&self, on: impl Fn(f64, f64) -> bool) -> Vec<u32> {
        (0..self.points.len() / 3)
            .filter(|&n| on(self.points[3 * n], self.points[3 * n + 1]))
            .map(index)
            .collect()
    }
}

fn index(value: usize) -> u32 {
    u32::try_from(value).unwrap_or(u32::MAX)
}

/// Two triangles per cell of a `columns` × `rows` grid of nodes, numbered
/// row by row; `keep` drops the cells it refuses (by lower-left grid index).
fn grid_triangles(columns: u32, rows: u32, keep: impl Fn(u32, u32) -> bool) -> Vec<u32> {
    let mut triangles = Vec::new();
    for j in 0..rows - 1 {
        for i in 0..columns - 1 {
            if !keep(i, j) {
                continue;
            }
            let lower = j * columns + i;
            let upper = lower + columns;
            triangles.extend([lower, lower + 1, upper + 1, lower, upper + 1, upper]);
        }
    }
    triangles
}

/// A quarter of a plate with a hole of radius 10 mm, out to 30 mm, in polar
/// cells, under a tension σ = 1 along x: σθθ at each node from Kirsch's
/// solution (Timoshenko & Goodier, Theory of Elasticity, 1951, §35). It peaks
/// at 3σ on the hole edge at θ = 90°, the node (0, 10) on the symmetry line
/// x = 0.
fn plate_with_hole(height: f64) -> Plane {
    const RADIAL: u32 = 9;
    const ANGULAR: u32 = 13;
    let (hole, outer) = (10.0_f64, 30.0_f64);
    let mut points = Vec::new();
    let mut values = Vec::new();
    for j in 0..RADIAL {
        let radius = hole + (outer - hole) * f64::from(j) / f64::from(RADIAL - 1);
        for i in 0..ANGULAR {
            let theta = std::f64::consts::FRAC_PI_2 * f64::from(i) / f64::from(ANGULAR - 1);
            points.extend([radius * theta.cos(), radius * theta.sin(), height]);
            let ratio = (hole / radius).powi(2);
            values.push(
                f64::midpoint(1.0, ratio)
                    - f64::midpoint(1.0, 3.0 * ratio * ratio) * (2.0 * theta).cos(),
            );
        }
    }
    Plane {
        points,
        triangles: grid_triangles(ANGULAR, RADIAL, |_, _| true),
        values,
    }
}

/// An L-shaped plate: a 20 × 20 mm square with its upper right quarter cut
/// away, so the re-entrant corner is at (10, 10). Its field grows towards the
/// corner, as the elastic stress does (Williams, 1952, J. Appl. Mech. 19,
/// 526–528: r^(λ−1) with λ ≈ 0.544 for a 270° corner).
fn l_plate() -> Plane {
    const NODES: u32 = 11;
    let mut points = Vec::new();
    let mut values = Vec::new();
    for j in 0..NODES {
        for i in 0..NODES {
            let (x_mm, y_mm) = (2.0 * f64::from(i), 2.0 * f64::from(j));
            points.extend([x_mm, y_mm, 0.0]);
            let distance = (x_mm - 10.0).hypot(y_mm - 10.0);
            values.push((distance + 0.5).powf(0.544 - 1.0));
        }
    }
    Plane {
        points,
        triangles: grid_triangles(NODES, NODES, |i, j| i < 5 || j < 5),
        values,
    }
}

fn group(condition: Condition, geometry: PickGeometry, nodes: Vec<u32>) -> BoundaryGroup {
    BoundaryGroup {
        condition,
        selections: vec![Selection { geometry, nodes }],
    }
}

fn support(dofs: &[u32], geometry: PickGeometry, nodes: Vec<u32>) -> BoundaryGroup {
    group(
        Condition::Support {
            dofs: dofs.to_vec(),
        },
        geometry,
        nodes,
    )
}

const NEAR: f64 = 1e-9;

#[test]
fn the_2d_plate_with_a_hole_raises_no_singularity_note() {
    let plate = plate_with_hole(0.0);
    let groups = [
        support(
            &[0],
            PickGeometry::Edge,
            plate.nodes_where(|x_mm, _| x_mm.abs() < NEAR),
        ),
        support(
            &[1],
            PickGeometry::Edge,
            plate.nodes_where(|_, y_mm| y_mm.abs() < NEAR),
        ),
        group(
            Condition::Load,
            PickGeometry::Edge,
            plate.nodes_where(|x_mm, y_mm| x_mm.hypot(y_mm) > 30.0 - NEAR),
        ),
    ];
    let peak = plate.peak(&groups).unwrap();
    assert!((peak.at[0]).abs() < NEAR && (peak.at[1] - 10.0).abs() < NEAR);
    assert!((peak.value - 3.0).abs() < 1e-12);
    assert_eq!(peak.idealised, Vec::<usize>::new());
}

#[test]
fn a_2d_section_off_the_xy_plane_is_read_in_its_own_plane() {
    let plate = plate_with_hole(5.0);
    let groups = [support(
        &[0, 2],
        PickGeometry::Edge,
        plate.nodes_where(|x_mm, _| x_mm.abs() < NEAR),
    )];
    assert_eq!(plate.peak(&groups).unwrap().idealised, Vec::<usize>::new());
}

#[test]
fn a_2d_clamp_up_to_a_re_entrant_corner_raises_the_note() {
    let plate = l_plate();
    // Clamped along the edge y = 10 from the corner out to x = 0, holding
    // both in-plane translations: all a 2D node has.
    let groups = [support(
        &[0, 1],
        PickGeometry::Edge,
        plate.nodes_where(|x_mm, y_mm| (y_mm - 10.0).abs() < NEAR && x_mm <= 10.0 + NEAR),
    )];
    let peak = plate.peak(&groups).unwrap();
    assert!((peak.at[0] - 10.0).abs() < NEAR && (peak.at[1] - 10.0).abs() < NEAR);
    assert_eq!(peak.idealised, vec![0]);
}

#[test]
fn a_point_load_at_a_2d_corner_raises_the_note() {
    let plate = l_plate();
    let groups = [group(
        Condition::Load,
        PickGeometry::Point,
        plate.nodes_where(|x_mm, y_mm| (x_mm - 10.0).abs() < NEAR && (y_mm - 10.0).abs() < NEAR),
    )];
    assert_eq!(plate.peak(&groups).unwrap().idealised, vec![0]);
}

#[test]
fn a_2d_roller_at_a_re_entrant_corner_raises_no_note() {
    let plate = l_plate();
    let groups = [support(
        &[1],
        PickGeometry::Edge,
        plate.nodes_where(|x_mm, y_mm| (y_mm - 10.0).abs() < NEAR && x_mm <= 10.0 + NEAR),
    )];
    assert_eq!(plate.peak(&groups).unwrap().idealised, Vec::<usize>::new());
}

#[test]
fn plane_triangles_off_one_plane_are_refused() {
    let mut plate = plate_with_hole(0.0);
    // Lift one node 1 mm out of the plane the others lie in.
    plate.points[3 * 40 + 2] = 1.0;
    let offsets = plate.offsets();
    let error = field_peak(&PeakInput {
        points: &plate.points,
        values: &plate.values,
        shell_triangles: &[],
        plane_triangles: &plate.triangles,
        element_nodes: &plate.triangles,
        element_offsets: &offsets,
        groups: &[],
        couplings: &[],
    })
    .unwrap_err();
    assert!(error.to_string().contains("plane"), "{error}");
}
