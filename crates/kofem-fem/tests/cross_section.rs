// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A beam's cross-section properties from a triangle mesh of the section
//! (KOF-548), against closed forms:
//!
//! * Area, centroid and second moments of a polygon are integrated exactly,
//!   so they match to round-off on any mesh.
//! * Rectangle b × h, Saint-Venant torsion: J = (c³a/3)·[1 − (192c/(π⁵a))
//!   Σ_{n odd} tanh(nπa/(2c))/n⁵] with a the long and c the short side
//!   (S. P. Timoshenko and J. N. Goodier, *Theory of Elasticity*, 3rd ed.,
//!   McGraw-Hill 1970, §109; a closed book, the series is also in
//!   <https://en.wikipedia.org/wiki/Torsion_constant>).
//! * Rectangle with ν = 0: the shear stress of a shear force is the parabola
//!   of beam theory, so the shear area is 5A/6 (Timoshenko's coefficient).
//! * Disc and tube: the warping vanishes and J is the polar moment.
//! * Thin-walled channel: J ≈ Σ bt³/3 and the shear centre lies behind the
//!   web at e = 3b²/(h + 6b) from its centreline (thin-walled theory, e.g.
//!   R. C. Hibbeler, *Mechanics of Materials*, §7.4, a closed book; derived
//!   openly in <https://en.wikipedia.org/wiki/Shear_center>). Thin-walled
//!   theory neglects terms of order t/b, 4 % here, which sets the tolerance.
//! * I-section: the values of *sectionproperties* 3.10.2 (R. van Leeuwen,
//!   MIT licence, <https://github.com/robbievanleeuwen/section-properties>)
//!   for `i_section(d=200, b=100, t_f=10, t_w=6, r=0)` on its finest mesh
//!   (`mesh_sizes=[0.5]`, 9710 elements), E = 1 and ν = 0.3:
//!   J = 77 293.5, shear areas 1 682.9 (along the flanges) and 1 122.8
//!   (along the web). The re-entrant corners make J converge slowly; its
//!   three meshes gave 77 478.7, 77 341.1 and 77 293.5, so 0.5 % covers the
//!   remaining discretisation error of both codes.

#![allow(
    clippy::expect_used,
    reason = "a fixture or a solve that fails should abort the test"
)]

mod cross_section_support;

use std::f64::consts::PI;

use cross_section_support::{annulus, cells, rectangle, relative, Section, SETTINGS};
use kofem_fem::beam::{cross_section_properties, CrossSectionMesh};
use kofem_fem::{count_as_f64, ElementOrder, FemError};

/// Saint-Venant torsion constant of a solid rectangle by the series.
fn rectangle_torsion(width: f64, height: f64) -> f64 {
    let (long, short) = (width.max(height), width.min(height));
    let series: f64 = (0..50)
        .map(|k| f64::from(2 * k + 1))
        .map(|n| (n * PI * long / (2.0 * short)).tanh() / n.powi(5))
        .sum();
    short.powi(3) * long / 3.0 * (1.0 - 192.0 * short / (PI.powi(5) * long) * series)
}

#[test]
fn area_centroid_and_second_moments_of_a_rectangle_are_exact_on_a_coarse_mesh() {
    let (width, height) = (20.0, 10.0);
    let section = rectangle([3.0, -7.0], width, height, 4, 2);
    for order in [ElementOrder::Linear, ElementOrder::Quadratic] {
        let mesh = CrossSectionMesh::new(&section.points, &section.triangles, order)
            .expect("a valid mesh");
        let properties = cross_section_properties(&mesh, 0.3, SETTINGS).expect("it solves");
        assert!(relative(properties.area, width * height) < 1e-12);
        assert!(relative(properties.centroid[0], 3.0 + width / 2.0) < 1e-12);
        assert!(relative(properties.centroid[1], -7.0 + height / 2.0) < 1e-12);
        let moments = properties.second_moments;
        assert!(relative(moments.iy, width * height.powi(3) / 12.0) < 1e-12);
        assert!(relative(moments.iz, height * width.powi(3) / 12.0) < 1e-12);
        assert!(moments.iyz.abs() < 1e-9 * moments.iy);
    }
}

#[test]
fn torsion_constant_of_rectangles_matches_the_series_within_half_a_percent() {
    for (width, height, cells_y, cells_z) in [
        (10.0, 10.0, 16, 16),
        (20.0, 10.0, 24, 12),
        (100.0, 10.0, 100, 10),
    ] {
        let properties = rectangle([0.0, 0.0], width, height, cells_y, cells_z).properties(0.3);
        let expected = rectangle_torsion(width, height);
        let error = relative(properties.torsion_constant, expected);
        assert!(
            error < 5e-3,
            "b/h = {}: J = {}, series {expected}, error {error}",
            width / height,
            properties.torsion_constant
        );
    }
}

#[test]
fn torsion_constant_error_falls_as_the_mesh_is_refined() {
    let expected = rectangle_torsion(20.0, 10.0);
    let errors: Vec<f64> = [2, 4, 8]
        .iter()
        .map(|&refine| {
            let section = rectangle([0.0, 0.0], 20.0, 10.0, 2 * refine, refine);
            relative(section.properties(0.3).torsion_constant, expected)
        })
        .collect();
    assert!(
        errors[1] < errors[0] / 4.0 && errors[2] < errors[1] / 4.0,
        "errors {errors:?} should fall at least fourfold per halving of the mesh"
    );
}

#[test]
fn shear_area_of_a_rectangle_is_five_sixths_of_its_area_without_poisson_contraction() {
    let section = rectangle([0.0, 0.0], 20.0, 10.0, 24, 12).shifted([5.0, 2.0]);
    let properties = section.properties(0.0);
    let five_sixths = 5.0 / 6.0 * 200.0;
    assert!(relative(properties.shear_areas.along_y, five_sixths) < 5e-3);
    assert!(relative(properties.shear_areas.along_z, five_sixths) < 5e-3);
    for axis in 0..2 {
        assert!(
            (properties.shear_centre[axis] - properties.centroid[axis]).abs() < 1e-6,
            "a doubly symmetric section shears about its centroid: {:?} vs {:?}",
            properties.shear_centre,
            properties.centroid
        );
    }
}

#[test]
fn section_moduli_of_a_rectangle_come_from_its_extreme_fibres() {
    let (width, height) = (20.0, 10.0);
    let section = rectangle([3.0, -7.0], width, height, 4, 2);
    let properties = section.properties(0.3);
    let fibres = properties.fibres;
    let z_of = |node: u32| section.points[2 * node as usize + 1];
    let y_of = |node: u32| section.points[2 * node as usize];
    // Bending about y stresses the fibres at the top and bottom faces.
    assert!((z_of(fibres.about_y[0].node) - 3.0).abs() < 1e-12);
    assert!((z_of(fibres.about_y[1].node) + 7.0).abs() < 1e-12);
    assert!((y_of(fibres.about_z[0].node) - 23.0).abs() < 1e-12);
    assert!((y_of(fibres.about_z[1].node) - 3.0).abs() < 1e-12);
    for fibre in fibres.about_y {
        assert!(relative(fibre.distance, height / 2.0) < 1e-12);
        assert!(relative(fibre.modulus, width * height.powi(2) / 6.0) < 1e-12);
    }
    for fibre in fibres.about_z {
        assert!(relative(fibre.distance, width / 2.0) < 1e-12);
        assert!(relative(fibre.modulus, height * width.powi(2) / 6.0) < 1e-12);
    }
}

#[test]
fn principal_axes_of_a_rotated_rectangle_follow_its_sides() {
    let (width, height) = (20.0, 10.0);
    let flat = rectangle([-10.0, -5.0], width, height, 8, 4);
    let angle = PI / 6.0;
    let (sin, cos) = angle.sin_cos();
    let points = flat
        .points
        .as_chunks::<2>()
        .0
        .iter()
        .flat_map(|point| {
            [
                point[0] * cos - point[1] * sin,
                point[0] * sin + point[1] * cos,
            ]
        })
        .collect();
    let rotated = Section {
        points,
        triangles: flat.triangles,
    };
    let properties = rotated.properties(0.3);
    let principal = properties.principal;
    assert!(relative(principal.i1, height * width.powi(3) / 12.0) < 1e-12);
    assert!(relative(principal.i2, width * height.powi(3) / 12.0) < 1e-12);
    // Axis 1 carries the larger moment, so it is the rotated z axis, along
    // the short side at 30° + 90° from y. An axis is a line, so compare
    // directions up to sign.
    let axis_1 = [principal.angle.cos(), principal.angle.sin()];
    let along_short_side = [-sin, cos];
    let alignment = axis_1[0] * along_short_side[0] + axis_1[1] * along_short_side[1];
    assert!(
        (alignment.abs() - 1.0).abs() < 1e-12,
        "axis 1 at {}",
        principal.angle
    );
    for fibre in properties.fibres.about_1 {
        assert!(relative(fibre.distance, width / 2.0) < 1e-12);
    }
    for fibre in properties.fibres.about_2 {
        assert!(relative(fibre.distance, height / 2.0) < 1e-12);
    }
}

#[test]
fn torsion_constant_of_a_disc_is_its_polar_moment() {
    let radius = 10.0;
    let properties = annulus(0.0, radius, 16, 128).properties(0.3);
    let moments = properties.second_moments;
    // The 128-gon's polar moment falls short of the circle's by about
    // (2π/128)²/3 ≈ 0.08 %.
    assert!(relative(properties.torsion_constant, PI * radius.powi(4) / 2.0) < 2e-3);
    assert!(relative(properties.torsion_constant, moments.iy + moments.iz) < 1e-4);
}

#[test]
fn torsion_constant_of_a_thick_tube_is_its_polar_moment() {
    let (inner, outer) = (6.0, 10.0);
    let properties = annulus(inner, outer, 8, 128).properties(0.3);
    let moments = properties.second_moments;
    let polar = PI * (outer.powi(4) - inner.powi(4)) / 2.0;
    assert!(relative(properties.torsion_constant, polar) < 2e-3);
    assert!(relative(properties.torsion_constant, moments.iy + moments.iz) < 1e-4);
}

/// A channel of wall thickness t = 1 opening towards +y: web centreline at
/// y = 0, flange centrelines at z = ±25 (h = 50), flange tips at y = 25 (b =
/// 25 from the web centreline), on 0.25 mm cells.
fn channel() -> Section {
    let (thickness, cell) = (1.0, 0.25);
    cells([-0.5, -25.5], cell, 102, 204, |along_y, along_z| {
        along_y < thickness / 2.0 || along_z.abs() > 25.0 - thickness / 2.0
    })
}

#[test]
fn torsion_constant_of_a_thin_channel_is_the_sum_of_its_walls() {
    let properties = channel().properties(0.3);
    let thin_walled = (2.0 * 25.0 + 50.0) / 3.0;
    assert!(
        relative(properties.torsion_constant, thin_walled) < 0.05,
        "J = {}, thin-walled {thin_walled}",
        properties.torsion_constant
    );
}

#[test]
fn shear_centre_of_a_thin_channel_lies_behind_its_web() {
    let properties = channel().properties(0.3);
    let [y_shear, z_shear] = properties.shear_centre;
    assert!(
        y_shear < -0.5,
        "outside the web (y < −t/2), got y = {y_shear}"
    );
    let thin_walled = 3.0 * 25.0_f64.powi(2) / (50.0 + 6.0 * 25.0);
    assert!(
        relative(-y_shear, thin_walled) < 0.05,
        "e = {}, thin-walled {thin_walled}",
        -y_shear
    );
    assert!(
        z_shear.abs() < 1e-6,
        "on the axis of symmetry, got z = {z_shear}"
    );
}

#[test]
fn i_section_matches_sectionproperties() {
    // d = 200 along z, b = 100 along y, flanges 10, web 6, on 1 mm cells.
    let section = cells([-50.0, -100.0], 1.0, 100, 200, |along_y, along_z| {
        along_z.abs() > 90.0 || along_y.abs() < 3.0
    });
    let properties = section.properties(0.3);
    assert!(relative(properties.area, 3080.0) < 1e-12);
    let moments = properties.second_moments;
    assert!(relative(moments.iy, 20_982_666.666_666_67) < 1e-12);
    assert!(relative(moments.iz, 1_669_906.666_666_67) < 1e-12);
    assert!(relative(properties.torsion_constant, 77_293.5) < 5e-3);
    assert!(relative(properties.shear_areas.along_y, 1_682.94) < 5e-3);
    assert!(relative(properties.shear_areas.along_z, 1_122.78) < 5e-3);
    assert!(properties.shear_centre[0].abs() < 1e-6 && properties.shear_centre[1].abs() < 1e-6);
}

#[test]
fn nodal_warping_has_one_value_per_node_and_zero_mean() {
    let section = rectangle([0.0, 0.0], 20.0, 10.0, 6, 3);
    let mesh = CrossSectionMesh::new(&section.points, &section.triangles, ElementOrder::Quadratic)
        .expect("a valid mesh");
    let properties = cross_section_properties(&mesh, 0.3, SETTINGS).expect("it solves");
    assert_eq!(properties.warping.len(), mesh.node_count());
    assert_eq!(properties.shear_function_y.len(), mesh.node_count());
    assert_eq!(properties.shear_function_z.len(), mesh.node_count());
    assert_eq!(mesh.node_coordinates().len(), mesh.node_count());
    // A rectangle warps antisymmetrically about both of its axes.
    let largest = properties
        .warping
        .iter()
        .fold(0.0_f64, |most, value| most.max(value.abs()));
    assert!(largest > 1.0);
    let sum: f64 = properties.warping.iter().sum();
    assert!(sum.abs() < 1e-9 * largest * count_as_f64(properties.warping.len()));
}

fn refusal(points: &[f64], triangles: &[u32]) -> FemError {
    CrossSectionMesh::new(points, triangles, ElementOrder::Quadratic)
        .expect_err("the section must be refused")
}

#[test]
fn an_empty_section_is_refused() {
    assert!(matches!(refusal(&[], &[]), FemError::CrossSection { .. }));
}

#[test]
fn a_degenerate_triangle_is_refused() {
    let points = [0.0, 0.0, 1.0, 0.0, 2.0, 0.0];
    assert_eq!(
        refusal(&points, &[0, 1, 2]),
        FemError::DegenerateTriangle { triangle: 0 }
    );
}

#[test]
fn a_vertex_out_of_range_is_refused() {
    let points = [0.0, 0.0, 1.0, 0.0, 0.0, 1.0];
    assert_eq!(
        refusal(&points, &[0, 1, 3]),
        FemError::TriangleVertexOutOfRange {
            triangle: 0,
            vertex: 3,
            count: 3
        }
    );
}

#[test]
fn malformed_arrays_and_coordinates_are_refused() {
    assert!(matches!(
        refusal(&[0.0, 0.0, 1.0], &[0, 1, 2]),
        FemError::CrossSection { .. }
    ));
    assert!(matches!(
        refusal(&[0.0, 0.0, 1.0, 0.0, 0.0, 1.0], &[0, 1]),
        FemError::TriangleArrayLength { len: 2 }
    ));
    assert!(matches!(
        refusal(&[0.0, 0.0, f64::NAN, 0.0, 0.0, 1.0], &[0, 1, 2]),
        FemError::CrossSection { .. }
    ));
}

#[test]
fn a_section_in_two_pieces_is_refused() {
    let points = [
        0.0, 0.0, 1.0, 0.0, 0.0, 1.0, // first triangle
        5.0, 0.0, 6.0, 0.0, 5.0, 1.0, // second, apart from it
    ];
    assert!(matches!(
        refusal(&points, &[0, 1, 2, 3, 4, 5]),
        FemError::CrossSection { .. }
    ));
}

#[test]
fn a_poisson_ratio_outside_its_range_is_refused() {
    let section = rectangle([0.0, 0.0], 2.0, 1.0, 2, 1);
    let mesh = CrossSectionMesh::new(&section.points, &section.triangles, ElementOrder::Quadratic)
        .expect("a valid mesh");
    for poisson in [-1.0, 0.5, f64::NAN] {
        assert!(matches!(
            cross_section_properties(&mesh, poisson, SETTINGS),
            Err(FemError::CrossSection { .. })
        ));
    }
}
