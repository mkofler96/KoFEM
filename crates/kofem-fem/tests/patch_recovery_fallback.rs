// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The nodes patch recovery could not fit (KOF-609). Where no patch about a
//! node gives a unique least-squares fit, the node takes the volume-weighted
//! mean instead, and the recovered field names that node, so the plot, its
//! peak and the report can say which nodes the mean stands in at. A group
//! averaged by choice (a solid in `ByElementType`, any group under `Mean`) is
//! not one of them.

#![allow(
    clippy::expect_used,
    clippy::cast_precision_loss,
    reason = "test fixtures: a fixture that fails to build should abort the test, and grid \
              indices are small"
)]

use kofem_fem::{
    element_nodal_field, element_nodal_von_mises, nodal_recovery, nodal_recovery_corners,
    AveragingOptions, ElementMesh, NodalAveraging,
};

fn options(method: NodalAveraging) -> AveragingOptions {
    AveragingOptions {
        method,
        threshold: 1.0,
        across_bodies: true,
    }
}

fn shells<'a>(points: &'a [f64], triangles: &'a [u32], thicknesses: &'a [f64]) -> ElementMesh<'a> {
    ElementMesh {
        points,
        tets: &[],
        tet_nodes: 4,
        hexes: &[],
        shell_triangles: triangles,
        shell_thicknesses: thicknesses,
    }
}

/// Two facets of one square: two samples, too few for any linear fit.
const PAIR_POINTS: [f64; 12] = [0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 1.0, 0.0];
const PAIR: [u32; 6] = [0, 1, 2, 0, 2, 3];
const PAIR_THICKNESSES: [f64; 2] = [1.0, 3.0];
const PAIR_VALUES: [f64; 6] = [2.0, 2.0, 2.0, 30.0, 30.0, 30.0];

/// A flat n × n grid of unit squares in z = 0, each split into two triangles.
fn grid(cells: usize) -> (Vec<f64>, Vec<u32>) {
    let mut points = Vec::new();
    for row in 0..=cells {
        for column in 0..=cells {
            points.extend([column as f64, row as f64, 0.0]);
        }
    }
    let id =
        |column: usize, row: usize| u32::try_from(row * (cells + 1) + column).expect("small grid");
    let mut triangles = Vec::new();
    for row in 0..cells {
        for column in 0..cells {
            let [low_left, low_right, up_right, up_left] = [
                id(column, row),
                id(column + 1, row),
                id(column + 1, row + 1),
                id(column, row + 1),
            ];
            triangles.extend([low_left, low_right, up_right, low_left, up_right, up_left]);
        }
    }
    (points, triangles)
}

#[test]
fn a_sheet_too_small_to_fit_names_every_node_averaged() {
    let mesh = shells(&PAIR_POINTS, &PAIR, &PAIR_THICKNESSES);
    let recovered = nodal_recovery_corners(&mesh, &PAIR_VALUES).expect("recovered");
    assert_eq!(recovered.averaged_nodes, [0, 1, 2, 3]);
    let recovered = nodal_recovery(&mesh, &[2.0, 30.0]).expect("recovered");
    assert_eq!(recovered.averaged_nodes, [0, 1, 2, 3]);
}

#[test]
fn the_plotted_field_names_the_nodes_patch_recovery_could_not_fit() {
    let mesh = shells(&PAIR_POINTS, &PAIR, &PAIR_THICKNESSES);
    for method in [NodalAveraging::PatchRecovery, NodalAveraging::ByElementType] {
        let field =
            element_nodal_field(&mesh, &[0, 0], &PAIR_VALUES, options(method)).expect("plotted");
        assert_eq!(field.averaged_nodes, [0, 1, 2, 3], "{method:?}");
    }
}

#[test]
fn the_plotted_von_mises_names_the_nodes_patch_recovery_could_not_fit() {
    let mesh = shells(&PAIR_POINTS, &PAIR, &PAIR_THICKNESSES);
    // Each facet's tensor the same at its corners: one sample per facet.
    let tensors: Vec<f64> = PAIR_VALUES
        .iter()
        .flat_map(|&stress| [stress, 0.0, 0.0, 0.0, 0.0, 0.0])
        .collect();
    let field = element_nodal_von_mises(
        &mesh,
        &[0, 0],
        &[&tensors],
        options(NodalAveraging::PatchRecovery),
    )
    .expect("plotted");
    assert_eq!(field.averaged_nodes, [0, 1, 2, 3]);
}

#[test]
fn a_sheet_that_fits_everywhere_names_no_node() {
    let (points, triangles) = grid(4);
    let thicknesses = vec![1.0; triangles.len() / 3];
    let values: Vec<f64> = (0..triangles.len()).map(|at| at as f64).collect();
    let recovered = nodal_recovery_corners(&shells(&points, &triangles, &thicknesses), &values)
        .expect("recovered");
    assert_eq!(recovered.averaged_nodes, Vec::<u32>::new());
}

/// The mean and the solids of `ByElementType` are averaged by choice, and an
/// unaveraged plot averages nothing.
#[test]
fn a_chosen_mean_names_no_node() {
    let mesh = shells(&PAIR_POINTS, &PAIR, &PAIR_THICKNESSES);
    for method in [NodalAveraging::Mean, NodalAveraging::None] {
        let field =
            element_nodal_field(&mesh, &[0, 0], &PAIR_VALUES, options(method)).expect("plotted");
        assert_eq!(field.averaged_nodes, Vec::<u32>::new(), "{method:?}");
    }
    let tet_points = [
        0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, -2.0,
    ];
    let solids = ElementMesh {
        points: &tet_points,
        tets: &[0, 1, 2, 3, 0, 2, 1, 4],
        tet_nodes: 4,
        hexes: &[],
        shell_triangles: &[],
        shell_thicknesses: &[],
    };
    let field = element_nodal_field(
        &solids,
        &[0, 0],
        &[100.0; 8],
        options(NodalAveraging::ByElementType),
    )
    .expect("plotted");
    assert_eq!(field.averaged_nodes, Vec::<u32>::new());
}

/// A node whose elements differ by more than the threshold keeps each
/// element's own value: nothing stands in for a fit there.
#[test]
fn a_node_left_unaveraged_by_the_threshold_is_not_named() {
    let mesh = shells(&PAIR_POINTS, &PAIR, &PAIR_THICKNESSES);
    let field = element_nodal_field(
        &mesh,
        &[0, 0],
        &PAIR_VALUES,
        AveragingOptions {
            method: NodalAveraging::PatchRecovery,
            threshold: 0.5,
            across_bodies: true,
        },
    )
    .expect("plotted");
    // Nodes 0 and 2 are on both facets, 2 against 30: left unaveraged.
    assert_eq!(field.averaged_nodes, [1, 3]);
}
