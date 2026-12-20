// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The numbers of the analysis report (KOF-391): the largest displacement and
//! the largest and 99th-percentile von Mises stress of the nodal fields the
//! app draws.

#![allow(
    clippy::expect_used,
    reason = "a fixture that fails should abort the test"
)]

use kofem_fem::{report_stats, ElementMesh, FemError, ReportStress};

/// `count` nodes zigzagging along x, (i, i mod 2, 0), joined into a strip of
/// shell facets (i, i + 1, i + 2): every node is used.
fn strip(count: u32) -> (Vec<f64>, Vec<u32>, Vec<f64>) {
    let points = (0..count)
        .flat_map(|node| [f64::from(node), f64::from(node % 2), 0.0])
        .collect();
    let facets: Vec<u32> = (0..count - 2)
        .flat_map(|node| [node, node + 1, node + 2])
        .collect();
    let thicknesses = vec![1.0; facets.len() / 3];
    (points, facets, thicknesses)
}

fn shells<'a>(points: &'a [f64], facets: &'a [u32], thicknesses: &'a [f64]) -> ElementMesh<'a> {
    ElementMesh {
        points,
        tets: &[],
        tet_nodes: 4,
        hexes: &[],
        shell_triangles: facets,
        shell_thicknesses: thicknesses,
    }
}

#[test]
fn report_stats_reads_the_peaks_and_the_percentile() {
    let (points, facets, thicknesses) = strip(101);
    // |u| = 1, 5 (3-4-0) and 2 at the first three nodes, 0 elsewhere.
    let mut displacements = vec![0.0; 3 * 101];
    displacements[..9].copy_from_slice(&[1.0, 0.0, 0.0, 3.0, -4.0, 0.0, 0.0, 0.0, 2.0]);
    let von_mises: Vec<f64> = (0..=100).map(f64::from).collect();
    let stats = report_stats(
        &displacements,
        ReportStress::Nodal(&von_mises),
        &shells(&points, &facets, &thicknesses),
    )
    .expect("stats");
    assert_eq!(stats.max_displacement, 5.0);
    assert_eq!(stats.max_displacement_node, 1);
    assert_eq!(stats.max_von_mises, 100.0);
    assert!((stats.p99_von_mises - 99.0).abs() < 1e-12);
}

#[test]
fn report_stats_refuses_a_broken_field() {
    let (points, facets, thicknesses) = strip(3);
    let mesh = shells(&points, &facets, &thicknesses);
    let refused = |displacements: &[f64], von_mises: &[f64]| {
        matches!(
            report_stats(displacements, ReportStress::Nodal(von_mises), &mesh),
            Err(FemError::ReportField { .. })
        )
    };
    let still = [0.0; 9];
    assert!(refused(&[1.0, 2.0], &[1.0, 1.0, 1.0]));
    assert!(refused(&[], &[1.0, 1.0, 1.0]));
    let mut moving = still;
    moving[0] = f64::INFINITY;
    assert!(refused(&moving, &[1.0, 1.0, 1.0]));
    assert!(refused(&still, &[1.0, 1.0]));
    assert!(refused(&still, &[1.0, f64::INFINITY, 1.0]));
    // Every node here belongs to a facet, so each must have a stress: a NaN
    // is a broken field, not a node without a value (KOF-565).
    assert!(refused(&still, &[1.0, f64::NAN, 1.0]));
}

/// KOF-632: the report's 99th percentile is the one the Results panel and the
/// safety factor show, the volume-weighted percentile of
/// [`kofem_fem::nodal_percentiles`], not a percentile over the node count.
/// The strip's facets grow along x and the stress falls along it, so the
/// high stress at its first nodes holds far less volume than their count,
/// and the two percentiles differ.
#[test]
fn report_percentile_is_the_panels_volume_weighted_percentile() {
    let count = 101_u32;
    let points: Vec<f64> = (0..count)
        .flat_map(|node| {
            let along = f64::from(node) * f64::from(node);
            [along, f64::from(node % 2), 0.0]
        })
        .collect();
    let facets: Vec<u32> = (0..count - 2)
        .flat_map(|node| [node, node + 1, node + 2])
        .collect();
    let thicknesses = vec![1.0; facets.len() / 3];
    let mesh = shells(&points, &facets, &thicknesses);
    let von_mises: Vec<f64> = (0..count).map(|node| f64::from(count - 1 - node)).collect();
    let displacements = vec![0.0; 3 * count as usize];
    let panel = kofem_fem::nodal_percentiles(
        &kofem_fem::StatisticsMesh {
            points: &points,
            values: &von_mises,
            tets: &[],
            tet_nodes: 4,
            hexes: &[],
            shell_triangles: &facets,
            shell_thicknesses: &thicknesses,
        },
        &[0.99],
    )
    .expect("panel percentile")[0];
    let stats =
        report_stats(&displacements, ReportStress::Nodal(&von_mises), &mesh).expect("stats");
    assert!(
        (panel - 99.0).abs() > 0.5,
        "the fixture must tell the two apart"
    );
    assert_eq!(stats.p99_von_mises, panel);
}

/// KOF-632: an unaveraged plot gives the stress at each element's nodes; the
/// report then reads the percentile the panel reads,
/// [`kofem_fem::element_node_percentiles`], and the max over those values.
#[test]
fn report_reads_an_unaveraged_field_as_the_panel_does() {
    let (points, facets, thicknesses) = strip(51);
    let mesh = shells(&points, &facets, &thicknesses);
    // Each facet's own value at its three nodes, so the nodes it shares
    // with its neighbours carry three different values.
    let values: Vec<f64> = (0..facets.len())
        .map(|k| f64::from(u32::try_from(k).expect("small") % 7) * 10.0)
        .collect();
    let panel =
        kofem_fem::element_node_percentiles(&mesh, &values, &[0.99]).expect("panel percentile")[0];
    let stats = report_stats(
        &vec![0.0; 3 * 51],
        ReportStress::ElementNodes(&values),
        &mesh,
    )
    .expect("stats");
    assert_eq!(stats.p99_von_mises, panel);
    assert_eq!(stats.max_von_mises, 60.0);
}
