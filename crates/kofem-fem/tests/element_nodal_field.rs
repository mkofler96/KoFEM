// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The plotted field at each element's nodes (KOF-428): every element's own
//! values, or values averaged at the shared nodes by volume or by patch
//! recovery, where the elements there agree to within a threshold of the
//! field's range and, if asked, only within one body.

use kofem_fem::{
    element_nodal_field, element_node_percentiles, nodal_recovery_corners, tensor_von_mises,
    AveragingOptions, ElementMesh, ElementOrder, FemError, NodalAveraging,
};

const BY_TYPE: NodalAveraging = NodalAveraging::ByElementType {
    triangles: ElementOrder::Linear,
};

fn assert_close(actual: f64, expected: f64) {
    assert!(
        (actual - expected).abs() <= 1e-12 * expected.abs().max(1.0),
        "{actual}, expected {expected}"
    );
}

fn assert_all_close(actual: &[f64], expected: &[f64]) {
    assert_eq!(actual.len(), expected.len());
    for (value, wanted) in actual.iter().zip(expected) {
        assert_close(*value, *wanted);
    }
}

/// Two linear tetrahedra on either side of the face 0-1-2, the second twice
/// as tall: volumes 1/6 and 2/6. The second lists the face as 0-2-1.
const POINTS: [f64; 15] = [
    0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, -2.0,
];
const TETS: [u32; 8] = [0, 1, 2, 3, 0, 2, 1, 4];

fn mesh() -> ElementMesh<'static> {
    ElementMesh {
        points: &POINTS,
        tets: &TETS,
        tet_nodes: 4,
        hexes: &[],
        shell_triangles: &[],
        shell_thicknesses: &[],
    }
}

/// The first element reads 10 at every corner; the second agrees at node 0,
/// nearly at node 2 and not at node 1. In node order 0, 2, 1, 4 of the
/// second element.
const VALUES: [f64; 8] = [10.0, 10.0, 10.0, 10.0, 10.0, 12.0, 40.0, 40.0];

fn options(method: NodalAveraging, threshold: f64, across_bodies: bool) -> AveragingOptions {
    AveragingOptions {
        method,
        threshold,
        across_bodies,
    }
}

#[test]
fn unaveraged_keeps_every_elements_own_values() {
    let field = element_nodal_field(
        &mesh(),
        &[0, 0],
        &VALUES,
        options(NodalAveraging::None, 1.0, true),
    )
    .unwrap();
    assert_all_close(&field, &VALUES);
}

#[test]
fn the_mean_weighs_the_elements_at_a_node_by_volume() {
    let field = element_nodal_field(
        &mesh(),
        &[0, 0],
        &VALUES,
        options(NodalAveraging::Mean, 1.0, true),
    )
    .unwrap();
    let node2 = (10.0 + 2.0 * 12.0) / 3.0;
    let node1 = (10.0 + 2.0 * 40.0) / 3.0;
    assert_all_close(
        &field,
        &[10.0, node1, node2, 10.0, 10.0, node2, node1, 40.0],
    );
}

#[test]
fn a_node_whose_elements_differ_by_more_than_the_threshold_is_not_averaged() {
    // The field spans 10 to 40. At node 2 the elements differ by 2 (7 % of
    // that), at node 1 by 30 (100 %): with a 75 % threshold node 2 is
    // averaged and node 1 keeps both values.
    let field = element_nodal_field(
        &mesh(),
        &[0, 0],
        &VALUES,
        options(NodalAveraging::Mean, 0.75, true),
    )
    .unwrap();
    let node2 = (10.0 + 2.0 * 12.0) / 3.0;
    assert_all_close(&field, &[10.0, 10.0, node2, 10.0, 10.0, node2, 40.0, 40.0]);
}

#[test]
fn averaging_within_bodies_keeps_each_bodys_values_at_a_shared_node() {
    let field = element_nodal_field(
        &mesh(),
        &[1, 2],
        &VALUES,
        options(NodalAveraging::Mean, 1.0, false),
    )
    .unwrap();
    assert_all_close(&field, &VALUES);
}

#[test]
fn within_bodies_the_threshold_is_a_share_of_the_bodys_own_range() {
    // Two bodies of two tetrahedra each: the second body's values span 1, so
    // a jump of 0.9 between its elements is 90 % of its range, though only
    // 0.9 % of the model's.
    const SPLIT_POINTS: [f64; 24] = [
        0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, //
        0.0, 0.0, -2.0, 5.0, 0.0, 0.0, 6.0, 0.0, 0.0, 5.0, 1.0, 0.0,
    ];
    const SPLIT_TETS: [u32; 16] = [0, 1, 2, 3, 0, 2, 1, 4, 5, 6, 7, 3, 5, 7, 6, 4];
    let mesh = ElementMesh {
        points: &SPLIT_POINTS,
        tets: &SPLIT_TETS,
        tet_nodes: 4,
        hexes: &[],
        shell_triangles: &[],
        shell_thicknesses: &[],
    };
    let values = [
        0.0, 0.0, 0.0, 0.0, 100.0, 100.0, 100.0, 100.0, //
        1.0, 1.0, 1.0, 1.0, 1.9, 1.9, 1.9, 1.9,
    ];
    let within = element_nodal_field(
        &mesh,
        &[0, 0, 1, 1],
        &values,
        options(NodalAveraging::Mean, 0.75, false),
    )
    .unwrap();
    // Node 5, shared in body 1: not averaged, its jump is 90 % of the body's.
    assert_close(within[8], 1.0);
    assert_close(within[12], 1.9);
    let across = element_nodal_field(
        &mesh,
        &[0, 0, 1, 1],
        &values,
        options(NodalAveraging::Mean, 0.75, true),
    )
    .unwrap();
    // Across bodies the jump is 0.9 % of the model's 100: averaged.
    assert_close(across[8], across[12]);
}

#[test]
fn patch_recovery_across_bodies_without_a_threshold_is_the_recovered_nodal_field() {
    let nodal = nodal_recovery_corners(&mesh(), &VALUES).unwrap();
    let field = element_nodal_field(
        &mesh(),
        &[0, 7],
        &VALUES,
        options(NodalAveraging::PatchRecovery, 1.0, true),
    )
    .unwrap();
    let expected: Vec<f64> = TETS.iter().map(|&node| nodal[node as usize]).collect();
    assert_all_close(&field, &expected);
}

/// The tetrahedra of [`mesh`] and, in the plane z = 0 on the side x, y ≤ 0, a
/// 2 × 2 grid of unit shell squares, each split into two triangles: points 5
/// to 12 with node 0 as the grid's corner (0, 0), the one node the shells
/// share with the tetrahedra.
const MIXED_POINTS: [f64; 39] = [
    0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, -2.0, //
    -1.0, 0.0, 0.0, -2.0, 0.0, 0.0, 0.0, -1.0, 0.0, -1.0, -1.0, 0.0, -2.0, -1.0, 0.0, //
    0.0, -2.0, 0.0, -1.0, -2.0, 0.0, -2.0, -2.0, 0.0,
];
/// The grid's nodes by row (y = 0, −1, −2) and column (x = 0, −1, −2).
const GRID: [[u32; 3]; 3] = [[0, 5, 6], [7, 8, 9], [10, 11, 12]];
const SHELL_THICKNESS: f64 = 0.1;

fn grid_triangles() -> Vec<u32> {
    let mut triangles = Vec::new();
    for row in 0..2 {
        for column in 0..2 {
            let [near, far] = [GRID[row][column], GRID[row][column + 1]];
            let [below, diagonal] = [GRID[row + 1][column], GRID[row + 1][column + 1]];
            triangles.extend([near, far, diagonal, near, diagonal, below]);
        }
    }
    triangles
}

/// Each triangle's own values at its corners: a field that varies over the
/// grid, offset per triangle so that the elements at a node disagree.
fn grid_values(triangles: &[u32]) -> Vec<f64> {
    triangles
        .iter()
        .enumerate()
        .map(|(at, &node)| {
            let [across, along] = [
                MIXED_POINTS[3 * node as usize],
                MIXED_POINTS[3 * node as usize + 1],
            ];
            #[expect(clippy::cast_precision_loss, reason = "eight triangles")]
            let offset = 0.3 * (at / 3) as f64;
            5.0 + 2.0 * across - 3.0 * along + across * along + offset
        })
        .collect()
}

fn mixed_mesh<'a>(
    tets: &'a [u32],
    triangles: &'a [u32],
    thicknesses: &'a [f64],
) -> ElementMesh<'a> {
    ElementMesh {
        points: &MIXED_POINTS,
        tets,
        tet_nodes: 4,
        hexes: &[],
        shell_triangles: triangles,
        shell_thicknesses: thicknesses,
    }
}

#[test]
fn by_element_type_averages_solid_elements_by_the_mean() {
    let mean = element_nodal_field(
        &mesh(),
        &[0, 0],
        &VALUES,
        options(NodalAveraging::Mean, 1.0, true),
    )
    .unwrap();
    let by_type =
        element_nodal_field(&mesh(), &[0, 0], &VALUES, options(BY_TYPE, 1.0, true)).unwrap();
    assert_all_close(&by_type, &mean);
}

#[test]
fn by_element_type_recovers_triangles_by_patch_recovery() {
    let triangles = grid_triangles();
    let thicknesses = [SHELL_THICKNESS; 8];
    let shells = mixed_mesh(&[], &triangles, &thicknesses);
    let values = grid_values(&triangles);
    let field = |method| {
        element_nodal_field(&shells, &[0; 8], &values, options(method, 1.0, true)).unwrap()
    };
    let patch = field(NodalAveraging::PatchRecovery);
    let mean = field(NodalAveraging::Mean);
    assert!(
        patch
            .iter()
            .zip(&mean)
            .any(|(recovered, averaged)| (recovered - averaged).abs() > 1e-6),
        "the grid's field must tell patch recovery from the mean"
    );
    assert_all_close(&field(BY_TYPE), &patch);
}

/// A quadratic triangle's stress is linear, as a quadratic tetrahedron's is,
/// and patch recovery fits it linearly, so a fit only smooths away the
/// variation it carries: the plotted field of a 2D model solved with quadratic
/// triangles is their mean, as for solid elements (KOF-635).
#[test]
fn by_element_type_averages_quadratic_triangles_by_the_mean() {
    let triangles = grid_triangles();
    let thicknesses = [SHELL_THICKNESS; 8];
    let shells = mixed_mesh(&[], &triangles, &thicknesses);
    let values = grid_values(&triangles);
    let field = |method| {
        element_nodal_field(&shells, &[0; 8], &values, options(method, 1.0, true)).unwrap()
    };
    assert_all_close(
        &field(NodalAveraging::ByElementType {
            triangles: ElementOrder::Quadratic,
        }),
        &field(NodalAveraging::Mean),
    );
}

#[test]
fn by_element_type_weighs_the_solid_mean_and_the_shell_patch_by_volume_where_they_meet() {
    let triangles = grid_triangles();
    let thicknesses = [SHELL_THICKNESS; 8];
    let shell_values = grid_values(&triangles);
    let shell_patch = element_nodal_field(
        &mixed_mesh(&[], &triangles, &thicknesses),
        &[0; 8],
        &shell_values,
        options(NodalAveraging::PatchRecovery, 1.0, true),
    )
    .unwrap();
    let values: Vec<f64> = VALUES.iter().chain(&shell_values).copied().collect();
    let field = element_nodal_field(
        &mixed_mesh(&TETS, &triangles, &thicknesses),
        &[0; 10],
        &values,
        options(BY_TYPE, 1.0, true),
    )
    .unwrap();
    // Away from node 0 each kind keeps its own method: the tetrahedra's mean
    // of the tetrahedra-only test, the triangles' patch recovery.
    let solid_mean = element_nodal_field(
        &mesh(),
        &[0, 0],
        &VALUES,
        options(NodalAveraging::Mean, 1.0, true),
    )
    .unwrap();
    for (at, &node) in TETS.iter().enumerate() {
        if node != 0 {
            assert_close(field[at], solid_mean[at]);
        }
    }
    for (at, &node) in triangles.iter().enumerate() {
        if node != 0 {
            assert_close(field[TETS.len() + at], shell_patch[at]);
        }
    }
    // At node 0 both tetrahedra read 10 (volumes 1/6 and 2/6); the shell
    // triangles there weigh their area, 1/2 each, times the thickness.
    let facets_at_node_0 = triangles
        .chunks(3)
        .filter(|facet| facet.contains(&0))
        .count();
    #[expect(clippy::cast_precision_loss, reason = "two triangles")]
    let shell_volume = facets_at_node_0 as f64 * 0.5 * SHELL_THICKNESS;
    let recovered_at_node_0 = shell_patch[triangles.iter().position(|&node| node == 0).unwrap()];
    let expected = (0.5 * 10.0 + shell_volume * recovered_at_node_0) / (0.5 + shell_volume);
    for (at, &node) in TETS.iter().chain(&triangles).enumerate() {
        if node == 0 {
            assert_close(field[at], expected);
        }
    }
}

/// The message of a statistics input error; none for any other outcome.
fn refusal(result: Result<Vec<f64>, FemError>) -> Option<String> {
    match result {
        Err(error @ FemError::StatisticsInput { .. }) => Some(error.to_string()),
        _ => None,
    }
}

#[test]
fn refuses_a_threshold_outside_zero_to_one() {
    let message = refusal(element_nodal_field(
        &mesh(),
        &[0, 0],
        &VALUES,
        options(NodalAveraging::Mean, 1.5, true),
    ))
    .expect("refused");
    assert!(message.contains("threshold"), "{message}");
}

#[test]
fn refuses_a_body_count_other_than_the_element_count() {
    let message = refusal(element_nodal_field(
        &mesh(),
        &[0],
        &VALUES,
        options(NodalAveraging::Mean, 1.0, true),
    ))
    .expect("refused");
    assert!(message.contains("bod"), "{message}");
}

#[test]
fn element_node_percentiles_weigh_each_node_by_its_element_share() {
    // Element 0 (volume 1/6) at 1 everywhere, element 1 (volume 2/6) at 3:
    // a third of the volume at 1, so the median is 3 and the 30th
    // percentile 1.
    let values = [1.0, 1.0, 1.0, 1.0, 3.0, 3.0, 3.0, 3.0];
    let [low, median] = element_node_percentiles(&mesh(), &values, &[0.3, 0.5]).unwrap()[..] else {
        panic!("two quantiles asked")
    };
    assert_eq!((low, median), (1.0, 3.0));
}

#[test]
fn element_node_percentiles_refuse_a_value_per_node() {
    assert!(element_node_percentiles(&mesh(), &[1.0; 5], &[0.5]).is_err());
}

#[test]
fn tensor_von_mises_is_the_von_mises_of_each_tensor() {
    // Uniaxial 100 and pure shear 10: √3·10.
    let tensors = [
        100.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 10.0, 0.0, 0.0,
    ];
    let von_mises = tensor_von_mises(&tensors).unwrap();
    assert!((von_mises[0] - 100.0).abs() < 1e-12);
    assert!((von_mises[1] - 10.0 * 3.0_f64.sqrt()).abs() < 1e-12);
}

#[test]
fn tensor_von_mises_refuses_a_partial_tensor() {
    assert!(tensor_von_mises(&[1.0; 7]).is_err());
}
