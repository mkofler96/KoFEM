// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The plotted von Mises stress at each element's nodes (KOF-428, KOF-555).
//! Where patch recovery applies, it fits the six stress components and takes
//! the von Mises stress of the fitted tensor. A fit to the von Mises values
//! themselves, a non-negative, non-linear function of the components,
//! undershoots where the stress passes through zero and returns negative
//! stresses. The mean and the unaveraged plot stay on the von Mises values,
//! as `element_nodal_field` gives them.

#![allow(
    clippy::expect_used,
    clippy::cast_precision_loss,
    reason = "test fixtures: a fixture that fails to build should abort the test, and grid \
              indices are small"
)]

use kofem_fem::{
    element_nodal_field, element_nodal_von_mises, tensor_von_mises, AveragingOptions, ElementMesh,
    NodalAveraging,
};

fn assert_close(actual: f64, expected: f64, what: &str) {
    assert!(
        (actual - expected).abs() <= 1e-9 * expected.abs().max(1.0),
        "{what}: {actual}, expected {expected}"
    );
}

fn point(points: &[f64], node: u32) -> [f64; 3] {
    let at = 3 * node as usize;
    [points[at], points[at + 1], points[at + 2]]
}

fn von_mises(tensor: [f64; 6]) -> f64 {
    tensor_von_mises(&tensor).expect("a whole tensor")[0]
}

fn options(method: NodalAveraging) -> AveragingOptions {
    AveragingOptions {
        method,
        threshold: 1.0,
        across_bodies: true,
    }
}

/// A cube of n³ unit cells, each split into six tetrahedra about its main
/// diagonal (Kuhn), nodes on the integer lattice.
fn tet_block(cells: usize) -> (Vec<f64>, Vec<u32>) {
    const KUHN: [[usize; 4]; 6] = [
        [0, 1, 3, 7],
        [0, 3, 2, 7],
        [0, 2, 6, 7],
        [0, 6, 4, 7],
        [0, 4, 5, 7],
        [0, 5, 1, 7],
    ];
    let side = cells + 1;
    let mut points = Vec::new();
    for layer in 0..side {
        for row in 0..side {
            for column in 0..side {
                points.extend([column as f64, row as f64, layer as f64]);
            }
        }
    }
    let id = |column: usize, row: usize, layer: usize| {
        u32::try_from(column + side * (row + side * layer)).expect("small block")
    };
    let mut tets = Vec::new();
    for layer in 0..cells {
        for row in 0..cells {
            for column in 0..cells {
                let corner =
                    |bits: usize| id(column + bits % 2, row + (bits / 2) % 2, layer + bits / 4);
                for tet in KUHN {
                    tets.extend(tet.map(corner));
                }
            }
        }
    }
    (points, tets)
}

fn solids<'a>(points: &'a [f64], tets: &'a [u32]) -> ElementMesh<'a> {
    ElementMesh {
        points,
        tets,
        tet_nodes: 4,
        hexes: &[],
        shell_triangles: &[],
        shell_thicknesses: &[],
    }
}

/// A bending stress through a block, linear in x, its neutral plane at
/// x = 0.5 inside the first layer of cells next to the surface x = 0, with a
/// shear that varies along y.
fn bending([along_x, along_y, _]: [f64; 3]) -> [f64; 6] {
    [
        40.0 * (along_x - 0.5),
        0.0,
        0.0,
        5.0 * (along_y - 1.0),
        0.0,
        0.0,
    ]
}

/// Each element's tensor at each of its corners, six values per corner.
fn corner_tensors(
    points: &[f64],
    connectivity: &[u32],
    stress: fn([f64; 3]) -> [f64; 6],
) -> Vec<f64> {
    connectivity
        .iter()
        .flat_map(|&node| stress(point(points, node)))
        .collect()
}

/// Every element node, the neutral plane and the block's surface included,
/// gets the von Mises stress of the exact tensor there: the fitted components
/// of a linear field are exact, and the von Mises stress follows from them.
#[test]
fn patch_recovery_gives_the_von_mises_stress_of_a_linear_tensor_field() {
    let (points, tets) = tet_block(3);
    let tensors = corner_tensors(&points, &tets, bending);
    let bodies = vec![0; tets.len() / 4];
    let field = element_nodal_von_mises(
        &solids(&points, &tets),
        &bodies,
        &[&tensors],
        options(NodalAveraging::PatchRecovery),
    )
    .expect("recovered")
    .values;
    assert_eq!(field.len(), tets.len());
    for (slot, (&value, &node)) in field.iter().zip(&tets).enumerate() {
        let expected = von_mises(bending(point(&points, node)));
        assert_close(
            value,
            expected,
            &format!("element node {slot} (node {node})"),
        );
    }
}

/// A stress that falls to zero at the block's face x = 3 along a parabola,
/// as a bending stress does toward the free end of a cantilever under a
/// distributed load.
fn falling([along_x, _, _]: [f64; 3]) -> [f64; 6] {
    let to_end = 3.0 - along_x;
    [10.0 * to_end * to_end, 0.0, 0.0, 0.0, 0.0, 0.0]
}

/// Fitted as von Mises values, as the plot did before (KOF-555), a linear
/// fit over the patch next to the face x = 3 runs below the convex curve at
/// the patch's end and, extrapolated to the face's nodes, dips below zero, a
/// stress no state has. Fitted by its components, σxx dips below zero there
/// the same way, but the von Mises stress of the fitted tensor is never
/// negative.
#[test]
fn patch_recovery_is_never_negative_where_a_fit_to_von_mises_values_is() {
    let (points, tets) = tet_block(3);
    let mesh = solids(&points, &tets);
    let tensors = corner_tensors(&points, &tets, falling);
    let bodies = vec![0; tets.len() / 4];
    let scalar = element_nodal_field(
        &mesh,
        &bodies,
        &tensor_von_mises(&tensors).expect("whole tensors"),
        options(NodalAveraging::PatchRecovery),
    )
    .expect("fitted")
    .values;
    assert!(
        scalar.iter().any(|&value| value < 0.0),
        "the fixture should show the defect of fitting von Mises values: {scalar:?}"
    );
    let field = element_nodal_von_mises(
        &mesh,
        &bodies,
        &[&tensors],
        options(NodalAveraging::PatchRecovery),
    )
    .expect("recovered")
    .values;
    assert!(field.iter().all(|&value| value >= 0.0), "{field:?}");
}

/// The mean and the unaveraged plot are those of the von Mises values at the
/// corners: averaging a von Mises stress is the convention those plots keep.
#[test]
fn the_mean_and_the_unaveraged_plot_average_the_von_mises_values() {
    let (points, tets) = tet_block(2);
    let mesh = solids(&points, &tets);
    let tensors = corner_tensors(&points, &tets, bending);
    let corner_von_mises = tensor_von_mises(&tensors).expect("whole tensors");
    let bodies = vec![0; tets.len() / 4];
    for method in [NodalAveraging::None, NodalAveraging::Mean] {
        let expected = element_nodal_field(&mesh, &bodies, &corner_von_mises, options(method))
            .expect("field")
            .values;
        let field = element_nodal_von_mises(&mesh, &bodies, &[&tensors], options(method))
            .expect("field")
            .values;
        for (slot, (&value, &wanted)) in field.iter().zip(&expected).enumerate() {
            assert_close(value, wanted, &format!("{method:?}, element node {slot}"));
        }
    }
}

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

fn top([along_x, along_y, _]: [f64; 3]) -> [f64; 6] {
    [30.0 + 10.0 * along_x, 5.0 * along_y, 0.0, 2.0, 0.0, 0.0]
}

fn bottom([along_x, along_y, _]: [f64; 3]) -> [f64; 6] {
    [
        -(10.0 + 20.0 * along_x),
        -5.0 * along_y,
        0.0,
        -2.0,
        0.0,
        0.0,
    ]
}

/// A shell's triangles take patch recovery by default: each surface's tensor
/// is fitted, and a node takes the worse of the two von Mises stresses, as a
/// facet's own von Mises stress does.
#[test]
fn a_shell_node_takes_the_worse_of_its_two_fitted_surfaces() {
    let (points, triangles) = grid(3);
    let thicknesses = vec![1.0; triangles.len() / 3];
    let mesh = ElementMesh {
        points: &points,
        tets: &[],
        tet_nodes: 4,
        hexes: &[],
        shell_triangles: &triangles,
        shell_thicknesses: &thicknesses,
    };
    let upper = corner_tensors(&points, &triangles, top);
    let lower = corner_tensors(&points, &triangles, bottom);
    let bodies = vec![0; triangles.len() / 3];
    let field = element_nodal_von_mises(
        &mesh,
        &bodies,
        &[&upper, &lower],
        options(NodalAveraging::ByElementType),
    )
    .expect("recovered")
    .values;
    for (slot, (&value, &node)) in field.iter().zip(&triangles).enumerate() {
        let at = point(&points, node);
        let expected = von_mises(top(at)).max(von_mises(bottom(at)));
        assert_close(
            value,
            expected,
            &format!("element node {slot} (node {node})"),
        );
    }
}

/// Where the elements at a node disagree by more than the threshold, each
/// keeps its own von Mises stress there, as for any other field.
#[test]
fn a_node_beyond_the_threshold_keeps_each_elements_own_value() {
    let (points, tets) = tet_block(2);
    let mesh = solids(&points, &tets);
    let tensors = corner_tensors(&points, &tets, bending);
    let mut jumped = tensors.clone();
    // The first element reads 1000 MPa more σxx at its first corner.
    jumped[0] += 1000.0;
    let bodies = vec![0; tets.len() / 4];
    let field = element_nodal_von_mises(
        &mesh,
        &bodies,
        &[&jumped],
        AveragingOptions {
            method: NodalAveraging::PatchRecovery,
            threshold: 0.5,
            across_bodies: true,
        },
    )
    .expect("recovered")
    .values;
    let own = tensor_von_mises(&jumped).expect("whole tensors");
    assert_close(field[0], own[0], "the jumped corner");
    let node = tets[0];
    let others = tets
        .iter()
        .enumerate()
        .filter(|&(slot, &other)| slot > 0 && other == node);
    for (slot, _) in others {
        assert_close(field[slot], own[slot], &format!("element node {slot}"));
    }
}

#[test]
fn refuses_a_tensor_count_that_does_not_fit_the_mesh() {
    let (points, tets) = tet_block(1);
    // One whole tensor short.
    let short = vec![0.0; 6 * (tets.len() - 1)];
    let bodies = vec![0; tets.len() / 4];
    let error = element_nodal_von_mises(
        &solids(&points, &tets),
        &bodies,
        &[&short],
        options(NodalAveraging::PatchRecovery),
    )
    .expect_err("refused");
    assert!(error.to_string().contains("stress tensor"), "{error}");
}

#[test]
fn refuses_no_surface() {
    let (points, tets) = tet_block(1);
    let bodies = vec![0; tets.len() / 4];
    let error = element_nodal_von_mises(
        &solids(&points, &tets),
        &bodies,
        &[],
        options(NodalAveraging::PatchRecovery),
    )
    .expect_err("refused");
    assert!(error.to_string().contains("surface"), "{error}");
}
