// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The result section cut (KOF-390): a plane normal to x, y or z cuts the
//! solid elements into a filled cap and the shell facets into lines, both
//! carrying each element's field at its corners interpolated linearly along
//! the cut edges (KOF-428). A unit cube carrying a linear field makes every
//! area and value exact.

#![allow(
    clippy::expect_used,
    reason = "a cut that fails on valid input should abort the test"
)]

use kofem_fem::{section_cut, FemError, SectionMesh, SectionPlane};

/// Corner `index` of the unit cube at (index & 1, (index >> 1) & 1, (index >> 2) & 1).
fn cube_points() -> Vec<f64> {
    (0..8u32)
        .flat_map(|index| {
            [
                f64::from(index & 1),
                f64::from((index >> 1) & 1),
                f64::from((index >> 2) & 1),
            ]
        })
        .collect()
}

fn field(point: [f64; 3]) -> f64 {
    point[0] + 2.0 * point[1] + 3.0 * point[2]
}

/// The linear field at each corner of the elements `connectivity` lists, as
/// a field averaged at the nodes gives it.
fn corner_values(points: &[f64], connectivity: &[u32]) -> Vec<f64> {
    let points = points.as_chunks::<3>().0;
    connectivity
        .iter()
        .map(|&node| field(points[node as usize]))
        .collect()
}

/// Six tetrahedra about the 0–7 diagonal.
const CUBE_TETS: [u32; 24] = [
    0, 1, 3, 7, 0, 3, 2, 7, 0, 2, 6, 7, 0, 6, 4, 7, 0, 4, 5, 7, 0, 5, 1, 7,
];
/// The same cube as one hexahedron, in the CHEXA order (bottom face, then top).
const CUBE_HEX: [u32; 8] = [0, 1, 3, 2, 4, 5, 7, 6];

/// Every point of a flat x, y, z array.
fn points_of(flat: &[f64]) -> &[[f64; 3]] {
    flat.as_chunks::<3>().0
}

/// Area of the cap and its area-weighted mean normal component along `axis`.
fn cap_area(cut: &kofem_fem::SectionCut, axis: usize) -> (f64, f64) {
    let points = points_of(&cut.cap_points);
    let mut area = 0.0;
    let mut facing = 0.0;
    for triangle in cut.cap_triangles.as_chunks::<3>().0 {
        let [first, second, third] = triangle.map(|corner| points[corner as usize]);
        let along = [0, 1, 2].map(|k| second[k] - first[k]);
        let across = [0, 1, 2].map(|k| third[k] - first[k]);
        let normal = [
            along[1] * across[2] - along[2] * across[1],
            along[2] * across[0] - along[0] * across[2],
            along[0] * across[1] - along[1] * across[0],
        ];
        area += 0.5 * normal.iter().map(|value| value * value).sum::<f64>().sqrt();
        facing += 0.5 * normal[axis];
    }
    (area, facing)
}

#[test]
fn a_cut_through_tetrahedra_fills_the_whole_cross_section() {
    let points = cube_points();
    let values = corner_values(&points, &CUBE_TETS);
    for axis in 0..3 {
        let cut = section_cut(
            &SectionMesh {
                points: &points,
                values: &values,
                tets: &CUBE_TETS,
                hexes: &[],
                shell_triangles: &[],
            },
            SectionPlane {
                axis,
                level: 0.3,
                flipped: false,
            },
        )
        .expect("the cube cuts");
        let (area, facing) = cap_area(&cut, axis);
        assert!((area - 1.0).abs() < 1e-12, "axis {axis}: area {area}");
        // Kept below the plane, the cap faces +axis, toward the removed part.
        assert!((facing - 1.0).abs() < 1e-12, "axis {axis}: facing {facing}");
        for (point, value) in points_of(&cut.cap_points).iter().zip(&cut.cap_values) {
            assert!((point[axis] - 0.3).abs() < 1e-12);
            assert!((value - field(*point)).abs() < 1e-12);
        }
    }
}

#[test]
fn flipping_keeps_the_other_side_and_turns_the_cap_round() {
    let points = cube_points();
    let values = corner_values(&points, &CUBE_TETS);
    let cut = section_cut(
        &SectionMesh {
            points: &points,
            values: &values,
            tets: &CUBE_TETS,
            hexes: &[],
            shell_triangles: &[],
        },
        SectionPlane {
            axis: 2,
            level: 0.6,
            flipped: true,
        },
    )
    .expect("the cube cuts");
    let (area, facing) = cap_area(&cut, 2);
    assert!((area - 1.0).abs() < 1e-12);
    assert!((facing + 1.0).abs() < 1e-12, "facing {facing}");
}

#[test]
fn a_hexahedron_is_cut_like_the_tetrahedra_it_splits_into() {
    let points = cube_points();
    let values = corner_values(&points, &CUBE_HEX);
    let cut = section_cut(
        &SectionMesh {
            points: &points,
            values: &values,
            tets: &[],
            hexes: &CUBE_HEX,
            shell_triangles: &[],
        },
        SectionPlane {
            axis: 1,
            level: 0.45,
            flipped: false,
        },
    )
    .expect("the hexahedron cuts");
    let (area, _) = cap_area(&cut, 1);
    assert!((area - 1.0).abs() < 1e-12, "area {area}");
    for (point, value) in points_of(&cut.cap_points).iter().zip(&cut.cap_values) {
        assert!((value - field(*point)).abs() < 1e-12);
    }
}

#[test]
fn shell_facets_are_cut_into_lines() {
    // The cube's bottom face as two shell facets, cut by x = 0.25.
    let points = cube_points();
    let values = corner_values(&points, &[0, 1, 3, 0, 3, 2]);
    let cut = section_cut(
        &SectionMesh {
            points: &points,
            values: &values,
            tets: &[],
            hexes: &[],
            shell_triangles: &[0, 1, 3, 0, 3, 2],
        },
        SectionPlane {
            axis: 0,
            level: 0.25,
            flipped: false,
        },
    )
    .expect("the facets cut");
    assert_eq!(cut.cap_triangles, Vec::<u32>::new());
    // Two segments, one per facet, together spanning y = 0 … 1 at x = 0.25.
    assert_eq!(cut.line_points.len(), 2 * 2 * 3);
    let ends = points_of(&cut.line_points);
    let length: f64 = ends
        .as_chunks::<2>()
        .0
        .iter()
        .map(|[start, end]| {
            (0..3)
                .map(|k| (end[k] - start[k]).powi(2))
                .sum::<f64>()
                .sqrt()
        })
        .sum();
    assert!((length - 1.0).abs() < 1e-12, "length {length}");
    for (point, value) in ends.iter().zip(&cut.line_values) {
        assert!((point[0] - 0.25).abs() < 1e-12);
        assert!((value - field(*point)).abs() < 1e-12);
    }
}

#[test]
fn a_plane_that_misses_the_model_cuts_nothing() {
    let points = cube_points();
    let values = corner_values(&points, &CUBE_TETS);
    let cut = section_cut(
        &SectionMesh {
            points: &points,
            values: &values,
            tets: &CUBE_TETS,
            hexes: &[],
            shell_triangles: &[],
        },
        SectionPlane {
            axis: 0,
            level: 2.0,
            flipped: false,
        },
    )
    .expect("a miss is not an error");
    assert_eq!(cut, kofem_fem::SectionCut::default());
}

#[test]
fn malformed_input_is_refused_by_name() {
    let points = cube_points();
    let values = corner_values(&points, &CUBE_TETS);
    let mesh = |values: &[f64], tets: &[u32]| {
        section_cut(
            &SectionMesh {
                points: &points,
                values,
                tets,
                hexes: &[],
                shell_triangles: &[],
            },
            SectionPlane {
                axis: 0,
                level: 0.5,
                flipped: false,
            },
        )
    };
    let reason = |error: FemError| error.to_string();
    assert!(
        reason(mesh(&values[..23], &CUBE_TETS).expect_err("short values"))
            .contains("23 values for 24 element corners")
    );
    assert!(
        reason(mesh(&values[..6], &CUBE_TETS[..6]).expect_err("ragged tets"))
            .contains("multiple of 4")
    );
    assert!(reason(mesh(&values[..4], &[0, 1, 2, 9]).expect_err("bad node")).contains("node 9"));
    let bad_axis = section_cut(
        &SectionMesh {
            points: &points,
            values: &values,
            tets: &CUBE_TETS,
            hexes: &[],
            shell_triangles: &[],
        },
        SectionPlane {
            axis: 3,
            level: 0.5,
            flipped: false,
        },
    )
    .expect_err("axis 3");
    assert!(reason(bad_axis).contains("axis"));
}

#[test]
fn a_jump_between_elements_stays_in_the_cap() {
    // The two tets of the cube's 0–7 diagonal on either side of the face
    // 0-3-7, the first at 10 and the second at 40 everywhere, as an
    // unaveraged plot gives them: the cap carries both values along the cut
    // of the shared face, at the same points, and nothing in between.
    let points = cube_points();
    let tets = &CUBE_TETS[..8];
    let values = [10.0, 10.0, 10.0, 10.0, 40.0, 40.0, 40.0, 40.0];
    let cut = section_cut(
        &SectionMesh {
            points: &points,
            values: &values,
            tets,
            hexes: &[],
            shell_triangles: &[],
        },
        SectionPlane {
            axis: 2,
            level: 0.5,
            flipped: false,
        },
    )
    .expect("the tets cut");
    let mut seen: Vec<f64> = cut.cap_values.clone();
    seen.sort_by(f64::total_cmp);
    seen.dedup();
    assert_eq!(seen, vec![10.0, 40.0]);
    // Every point of the shared face's cut is there twice, once per value.
    let on_face = |point: &[f64; 3]| (point[0] - point[1]).abs() < 1e-12;
    let on_face_at = |wanted: f64| {
        points_of(&cut.cap_points)
            .iter()
            .zip(&cut.cap_values)
            .filter(|(point, &value)| on_face(point) && (value - wanted).abs() < 1e-12)
            .count()
    };
    let (low, high) = (on_face_at(10.0), on_face_at(40.0));
    assert!(
        low > 0 && low == high,
        "{low} and {high} points on the face"
    );
}

#[test]
fn a_field_that_agrees_at_the_nodes_shares_the_cap_points() {
    // Averaged, the six tets give the same value at each node: one cap point
    // per cut edge, as a nodal field gives.
    let points = cube_points();
    let values = corner_values(&points, &CUBE_TETS);
    let cut = section_cut(
        &SectionMesh {
            points: &points,
            values: &values,
            tets: &CUBE_TETS,
            hexes: &[],
            shell_triangles: &[],
        },
        SectionPlane {
            axis: 2,
            level: 0.5,
            flipped: false,
        },
    )
    .expect("the cube cuts");
    let mut keys: Vec<[u64; 3]> = points_of(&cut.cap_points)
        .iter()
        .map(|point| point.map(f64::to_bits))
        .collect();
    let count = keys.len();
    keys.sort_unstable();
    keys.dedup();
    assert_eq!(keys.len(), count, "a cap point is repeated");
}
