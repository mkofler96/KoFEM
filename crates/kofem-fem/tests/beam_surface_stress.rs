// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Beam stress at the vertices of a region's display tessellation (KOF-551).
//! The display tessellation is the region's CAD shape drawn as triangles; a
//! beam region is drawn as that shape, coloured by the stress that the beam's
//! section forces give at each vertex's axial position and point (y, z) of
//! the section.
//!
//! The model is a box beam, a rectangular tube 20 × 12 with 2 mm walls,
//! 100 long, clamped at x = 0 and pulled at its tip down and outwards. The
//! bending moment is largest at the clamp and the axial pull adds to the
//! bending tension on top, so von Mises peaks on the clamp's top edge
//! (Euler–Bernoulli beam theory: σ = N/A + My z/Iy).

#![allow(
    clippy::expect_used,
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    reason = "a fixture or a solve that fails should abort the test; small fixtures whose \
              indices fit any integer type"
)]

mod beam_support;
mod cross_section_support;

use beam_support::{section_stress, Cantilever, POISSON};
use cross_section_support::cells;
use kofem_fem::beam::{
    beam_section_forces, display_volume_shares, BeamRegion, SectionStress, SurfacePoint,
};
use kofem_fem::{
    field_peak, nodal_percentiles, nodal_volume_shares, weighted_percentiles, BoundaryGroup,
    Condition, ElementMesh, FemError, PeakInput, PickGeometry, Selection, StatisticsMesh,
};

const LENGTH: f64 = 100.0;
const HALF_WIDTH: f64 = 10.0;
const HALF_HEIGHT: f64 = 6.0;
const WALL: f64 = 2.0;
const TOLERANCE: f64 = 1e-6;

fn box_section() -> SectionStress {
    let tube = cells(
        [-HALF_WIDTH, -HALF_HEIGHT],
        1.0,
        20,
        12,
        |along_y, along_z| along_y.abs() > HALF_WIDTH - WALL || along_z.abs() > HALF_HEIGHT - WALL,
    );
    section_stress(&tube.points, &tube.triangles, POISSON)
}

/// The display tessellation: positions (x, y, z per vertex) and triangles.
struct Tessellation {
    positions: Vec<f64>,
    triangles: Vec<u32>,
}

impl Tessellation {
    /// A planar quadrilateral on `steps` × 1 cells along its first side.
    fn quad(&mut self, corners: [[f64; 3]; 4], steps: usize) {
        let start = (self.positions.len() / 3) as u32;
        let [start_low, end_low, end_high, start_high] = corners;
        for step in 0..=steps {
            let fraction = step as f64 / steps as f64;
            for (from, to) in [(start_low, end_low), (start_high, end_high)] {
                for axis in 0..3 {
                    self.positions
                        .push(from[axis] + fraction * (to[axis] - from[axis]));
                }
            }
        }
        for step in 0..steps as u32 {
            let [lower, upper, next_lower, next_upper] = [
                start + 2 * step,
                start + 2 * step + 1,
                start + 2 * step + 2,
                start + 2 * step + 3,
            ];
            self.triangles
                .extend([lower, next_lower, next_upper, lower, next_upper, upper]);
        }
    }

    fn vertex(&self, vertex: usize) -> [f64; 3] {
        [0, 1, 2].map(|axis| self.positions[3 * vertex + axis])
    }
}

/// The tube's outer and inner side faces split along x, and its two
/// end faces as frames of four quadrilaterals.
fn box_tessellation() -> Tessellation {
    let mut drawn = Tessellation {
        positions: Vec::new(),
        triangles: Vec::new(),
    };
    for (half_y, half_z) in [
        (HALF_WIDTH, HALF_HEIGHT),
        (HALF_WIDTH - WALL, HALF_HEIGHT - WALL),
    ] {
        let ring = [
            [half_y, half_z],
            [-half_y, half_z],
            [-half_y, -half_z],
            [half_y, -half_z],
        ];
        for side in 0..4 {
            let [from, to] = [ring[side], ring[(side + 1) % 4]];
            drawn.quad(
                [
                    [0.0, from[0], from[1]],
                    [LENGTH, from[0], from[1]],
                    [LENGTH, to[0], to[1]],
                    [0.0, to[0], to[1]],
                ],
                20,
            );
        }
    }
    let (outer, inner) = (
        [HALF_WIDTH, HALF_HEIGHT],
        [HALF_WIDTH - WALL, HALF_HEIGHT - WALL],
    );
    for station in [0.0, LENGTH] {
        for side in 0..4 {
            let corner = |size: [f64; 2], k: usize| {
                let signs = [[1.0, 1.0], [-1.0, 1.0], [-1.0, -1.0], [1.0, -1.0]][k % 4];
                [station, signs[0] * size[0], signs[1] * size[1]]
            };
            drawn.quad(
                [
                    corner(outer, side),
                    corner(outer, side + 1),
                    corner(inner, side + 1),
                    corner(inner, side),
                ],
                4,
            );
        }
    }
    drawn
}

/// Whether `position` lies on the clamped end's edge at `height` (z).
fn on_clamp_edge(position: [f64; 3], height: f64) -> bool {
    position[0].abs() < 1e-12 && (position[2] - height).abs() < 1e-12
}

struct Solved {
    section: SectionStress,
    beam: Cantilever,
}

fn solved() -> Solved {
    let section = box_section();
    let beam = Cantilever::solve(&section, LENGTH, 8, [2_000.0, 0.0, -500.0, 0.0, 0.0, 0.0]);
    Solved { section, beam }
}

fn surface(solved: &Solved, positions: &[f64]) -> Result<Vec<SurfacePoint>, FemError> {
    let region = BeamRegion::new(&solved.beam.mesh, &solved.beam.elements(), &solved.section)
        .expect("a straight region");
    let forces = beam_section_forces(&solved.beam.mesh, &solved.beam.dofs).expect("forces");
    region.surface_stress(&forces, positions, TOLERANCE)
}

#[test]
fn every_vertex_of_a_box_beam_gets_a_stress_and_the_clamp_top_edge_carries_the_largest() {
    let solved = solved();
    let drawn = box_tessellation();
    let points = surface(&solved, &drawn.positions).expect("every vertex lies on the beam");
    assert_eq!(points.len(), drawn.positions.len() / 3);
    let mut peak = (0, f64::NEG_INFINITY);
    for (vertex, point) in points.iter().enumerate() {
        let position = drawn.vertex(vertex);
        assert!(
            point.stress.von_mises.is_finite() && point.stress.von_mises > 0.0,
            "vertex {vertex} at {position:?} has the stress {:?}",
            point.stress
        );
        assert!((point.axial - position[0]).abs() < 1e-9, "axial position");
        assert!((point.section[0] - position[1]).abs() < 1e-9, "section y");
        assert!((point.section[1] - position[2]).abs() < 1e-9, "section z");
        if point.stress.von_mises > peak.1 {
            peak = (vertex, point.stress.von_mises);
        }
    }
    let at = drawn.vertex(peak.0);
    assert!(
        on_clamp_edge(at, HALF_HEIGHT),
        "von Mises peaks at {at:?}, not on the clamp's top edge"
    );
    let edge = |height: f64| {
        points
            .iter()
            .enumerate()
            .filter(|&(vertex, _)| {
                let position = drawn.vertex(vertex);
                on_clamp_edge(position, height)
            })
            .map(|(_, point)| point.stress.von_mises)
            .collect::<Vec<f64>>()
    };
    let top = edge(HALF_HEIGHT);
    let bottom = edge(-HALF_HEIGHT);
    assert!(!top.is_empty() && !bottom.is_empty());
    let least_on_top = top.iter().copied().fold(f64::INFINITY, f64::min);
    for (vertex, point) in points.iter().enumerate() {
        let position = drawn.vertex(vertex);
        if !on_clamp_edge(position, HALF_HEIGHT) {
            assert!(
                point.stress.von_mises < least_on_top,
                "vertex {vertex} at {position:?} ({}) exceeds the clamp top edge's least \
                 value {least_on_top}",
                point.stress.von_mises
            );
        }
    }
    // The clamp's top fibre: N/A + My·c/Iy, with My = 500·L at the clamp.
    let properties = solved.section.properties();
    let expected =
        2_000.0 / properties.area + 500.0 * LENGTH * HALF_HEIGHT / properties.second_moments.iy;
    let normal = points[peak.0].stress.normal;
    assert!(
        ((normal - expected) / expected).abs() < 1e-9,
        "σ at the clamp's top edge = {normal}, N/A + M c/I = {expected}"
    );
}

#[test]
fn a_vertex_beyond_the_beam_end_is_refused_not_moved_onto_it() {
    let solved = solved();
    for beyond in [LENGTH + 0.5, -0.5] {
        let positions = [50.0, 0.0, HALF_HEIGHT, beyond, 0.0, HALF_HEIGHT];
        let error = surface(&solved, &positions).expect_err("refused");
        assert!(
            matches!(&error, FemError::Beam { reason }
                if reason.contains("vertex 1") && reason.contains("outside the beam")),
            "got {error:?}"
        );
    }
}

#[test]
fn a_vertex_beside_the_section_is_refused() {
    let solved = solved();
    let positions = [50.0, HALF_WIDTH + 1.0, 0.0];
    let error = surface(&solved, &positions).expect_err("refused");
    assert!(
        matches!(&error, FemError::Beam { reason }
            if reason.contains("vertex 0") && reason.contains("outside the section")),
        "got {error:?}"
    );
}

#[test]
fn a_region_of_elements_that_do_not_line_up_is_refused() {
    let solved = solved();
    let error = BeamRegion::new(&solved.beam.mesh, &[0, 2], &solved.section)
        .expect_err("a gap between elements 0 and 2");
    assert!(
        matches!(&error, FemError::Beam { reason } if reason.contains("gap")),
        "got {error:?}"
    );
    let error = BeamRegion::new(&solved.beam.mesh, &[], &solved.section).expect_err("no elements");
    assert!(matches!(error, FemError::Beam { .. }), "got {error:?}");
}

#[test]
fn a_region_with_another_section_is_refused() {
    let solved = solved();
    let other = {
        let plank = cross_section_support::rectangle([-5.0, -5.0], 10.0, 10.0, 4, 4);
        section_stress(&plank.points, &plank.triangles, POISSON)
    };
    let error =
        BeamRegion::new(&solved.beam.mesh, &solved.beam.elements(), &other).expect_err("refused");
    assert!(
        matches!(&error, FemError::Beam { reason } if reason.contains("section")),
        "got {error:?}"
    );
}

#[test]
fn the_beam_display_field_feeds_the_volume_percentiles_with_the_beam_volume() {
    let solved = solved();
    let drawn = box_tessellation();
    let points = surface(&solved, &drawn.positions).expect("on the beam");
    let values: Vec<f64> = points.iter().map(|point| point.stress.von_mises).collect();
    let volume = solved.section.properties().area * LENGTH;
    let shares = display_volume_shares(&drawn.positions, &drawn.triangles, volume)
        .expect("a tessellation with area");
    let total: f64 = shares.iter().sum();
    assert!(
        ((total - volume) / volume).abs() < 1e-12,
        "{total} ≠ {volume}"
    );
    let [median, p99, top] =
        weighted_percentiles(&values, &shares, &[0.5, 0.99, 1.0]).expect("percentiles")[..]
    else {
        unreachable!("three quantiles asked")
    };
    let max = values.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    assert_eq!(top, max);
    assert!(median < p99 && p99 <= max, "{median} < {p99} ≤ {max}");

    // A solid next to the beam: its nodal volume shares join the beam's, and
    // alone they give what `nodal_percentiles` gives.
    let solid_points = [
        0.0, 0.0, 0.0, 10.0, 0.0, 0.0, 0.0, 10.0, 0.0, 0.0, 0.0, 10.0,
    ];
    let solid_values = [5.0, 15.0, 25.0, 35.0];
    let elements = ElementMesh {
        points: &solid_points,
        tets: &[0, 1, 2, 3],
        tet_nodes: 4,
        hexes: &[],
        shell_triangles: &[],
        shell_thicknesses: &[],
    };
    let solid_shares = nodal_volume_shares(&elements).expect("a tetrahedron");
    let alone = nodal_percentiles(
        &StatisticsMesh {
            points: &solid_points,
            values: &solid_values,
            tets: &[0, 1, 2, 3],
            tet_nodes: 4,
            hexes: &[],
            shell_triangles: &[],
            shell_thicknesses: &[],
        },
        &[0.25, 0.5, 0.99],
    )
    .expect("percentiles");
    assert_eq!(
        weighted_percentiles(&solid_values, &solid_shares, &[0.25, 0.5, 0.99])
            .expect("percentiles"),
        alone
    );
    let both_values: Vec<f64> = values.iter().chain(&solid_values).copied().collect();
    let both_shares: Vec<f64> = shares.iter().chain(&solid_shares).copied().collect();
    let [both_top] =
        weighted_percentiles(&both_values, &both_shares, &[1.0]).expect("percentiles")[..]
    else {
        unreachable!("one quantile asked")
    };
    assert_eq!(both_top, max.max(35.0));
}

#[test]
fn display_volume_shares_refuse_a_tessellation_without_area() {
    let error = display_volume_shares(&[0.0; 9], &[0, 1, 2], 10.0).expect_err("refused");
    assert!(matches!(error, FemError::Beam { .. }), "got {error:?}");
}

#[test]
fn the_beam_display_field_peak_is_found_on_the_clamped_end_face() {
    let solved = solved();
    let drawn = box_tessellation();
    let points = surface(&solved, &drawn.positions).expect("on the beam");
    let values: Vec<f64> = points.iter().map(|point| point.stress.von_mises).collect();
    let clamp_face: Vec<u32> = points
        .iter()
        .enumerate()
        .filter(|(_, point)| point.axial.abs() < 1e-12)
        .map(|(vertex, _)| vertex as u32)
        .collect();
    let offsets: Vec<u32> = (0..=drawn.triangles.len() as u32 / 3)
        .map(|triangle| 3 * triangle)
        .collect();
    let groups = [BoundaryGroup {
        condition: Condition::Support {
            dofs: vec![0, 1, 2, 3, 4, 5],
        },
        selections: vec![Selection {
            geometry: PickGeometry::Face,
            nodes: clamp_face,
        }],
    }];
    let peak = field_peak(&PeakInput {
        points: &drawn.positions,
        values: &values,
        shell_triangles: &[],
        plane_triangles: &[],
        element_nodes: &drawn.triangles,
        element_offsets: &offsets,
        groups: &groups,
        couplings: &[],
    })
    .expect("a peak");
    assert_eq!(peak.at[0], 0.0);
    assert_eq!(peak.at[2], HALF_HEIGHT);
    assert_eq!(
        peak.idealised,
        vec![0],
        "the peak sits on the clamped end face"
    );
}
