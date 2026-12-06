// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A hexahedron's corner stresses are extrapolated from its 2 × 2 × 2 Gauss
//! points (KOF-428), the optimal stress points of Barlow (1976), through the
//! trilinear functions on those points. A 27-node hexahedron's strain can be
//! quadratic along an axis; the extrapolation keeps its linear part.

#![allow(
    clippy::expect_used,
    reason = "test fixtures that fail to build should abort the test"
)]

use kofem_fem::{corner_stress_tensors, ElementOrder, Isotropic, TetMesh};

/// The unit cube as one hexahedron, CHEXA corner order.
const CUBE: [f64; 24] = [
    0.0, 0.0, 0.0, //
    1.0, 0.0, 0.0, //
    1.0, 1.0, 0.0, //
    0.0, 1.0, 0.0, //
    0.0, 0.0, 1.0, //
    1.0, 0.0, 1.0, //
    1.0, 1.0, 1.0, //
    0.0, 1.0, 1.0,
];

fn cube(order: ElementOrder) -> TetMesh {
    let material = Isotropic::new(0, 210_000.0, 0.3).expect("valid material");
    TetMesh::with_hexahedra(&CUBE, &[], &[0, 1, 2, 3, 4, 5, 6, 7], &[0], vec![material])
        .and_then(|mesh| mesh.with_order(order))
        .expect("valid hex")
}

/// εxx at each corner of the cube under ux = x·y², read back from σyy = λ·εxx
/// (uy = uz = 0, so εyy = εzz = 0).
fn strain_xx_at_corners(order: ElementOrder) -> Vec<(f64, f64)> {
    let mesh = cube(order);
    let field: Vec<f64> = mesh
        .node_coordinates()
        .iter()
        .flat_map(|point| [point[0] * point[1] * point[1], 0.0, 0.0])
        .collect();
    let (lambda, _) = mesh.material(0).lame();
    let corners = corner_stress_tensors(&mesh, &field).expect("fits");
    corners
        .iter()
        .zip(CUBE.as_chunks::<3>().0)
        .map(|(tensor, corner)| (corner[1], tensor[1] / lambda))
        .collect()
}

#[test]
fn a_quadratic_hex_extrapolates_its_strain_from_the_gauss_points() {
    // εxx = y² at the 2-point Gauss points y = ½ ∓ ½/√3, extrapolated
    // linearly: 5/6 at y = 1 and −1/6 at y = 0, where the element's own
    // field reads 1 and 0.
    for (height, strain) in strain_xx_at_corners(ElementOrder::Quadratic) {
        let expected = if height > 0.5 { 5.0 / 6.0 } else { -1.0 / 6.0 };
        assert!(
            (strain - expected).abs() < 1e-12,
            "εxx at y = {height}: {strain}, expected {expected}"
        );
    }
}

#[test]
fn a_linear_hex_on_a_box_extrapolates_to_its_own_corner_values() {
    // ux = x·y² is not in the 8-node hex's space: its nodal values give
    // ux = x·y on the unit cube, so εxx = y, which the extrapolation keeps.
    for (height, strain) in strain_xx_at_corners(ElementOrder::Linear) {
        assert!(
            (strain - height).abs() < 1e-12,
            "εxx at y = {height}: {strain}"
        );
    }
}
