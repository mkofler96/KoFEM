// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The plotted field at each element's nodes (KOF-428): every element's own
//! values, or values averaged at the shared nodes by volume or by patch
//! recovery, where the elements there agree to within a threshold of the
//! field's range and, if asked, only within one body.

use kofem_fem::{
    element_nodal_field, element_node_percentiles, nodal_recovery_corners, tensor_von_mises,
    AveragingOptions, ElementMesh, FemError, NodalAveraging,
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
