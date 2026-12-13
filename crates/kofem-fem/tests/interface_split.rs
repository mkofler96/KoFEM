// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Opening a removed interface in a conforming mesh (KOF-541): the nodes on
//! the removed faces get one copy per side, bonded faces keep theirs.

use kofem_fem::{split_interfaces, surface_owners, InterfaceSplitError};

// Two unit tetrahedra glued on the triangle 0-1-2 (CAD face 7): body 1 above
// it with apex 3, body 2 below with apex 4. Outer faces carry CAD faces 1 and 2.
const TETS: [u32; 8] = [0, 1, 2, 3, 0, 2, 1, 4];
const BODIES: [u32; 2] = [1, 2];
const SURFACE: [u32; 21] = [
    0, 1, 2, // the shared face
    0, 1, 3, 0, 2, 3, 1, 2, 3, // body 1's outside
    0, 1, 4, 0, 2, 4, 1, 2, 4, // body 2's outside
];
const FACES: [u32; 7] = [7, 1, 1, 1, 2, 2, 2];

#[test]
fn a_removed_face_gives_the_second_body_its_own_nodes() {
    let split = split_interfaces(5, &TETS, &BODIES, &SURFACE, &FACES, &[1, 2], &[7]).unwrap();
    assert_eq!(split.copied_from, vec![0, 1, 2]);
    // Body 1 keeps 0, 1, 2; body 2 is on the copies 5, 6, 7.
    assert_eq!(split.tets, vec![0, 1, 2, 3, 5, 7, 6, 4]);
    // The shared face comes back once per side, on CAD face 7 both times.
    assert_eq!(&split.surface_triangles[..6], &[0, 1, 2, 5, 6, 7]);
    assert_eq!(split.surface_faces, vec![7, 7, 1, 1, 1, 2, 2, 2]);
    // Body 2's outside follows it onto the copies.
    assert_eq!(&split.surface_triangles[15..], &[5, 6, 4, 5, 7, 4, 6, 7, 4]);
}

#[test]
fn nothing_removed_leaves_the_mesh_as_it_is() {
    let split = split_interfaces(5, &TETS, &BODIES, &SURFACE, &FACES, &[], &[]).unwrap();
    assert_eq!(split.copied_from, Vec::<u32>::new());
    assert_eq!(split.tets, TETS);
    assert_eq!(split.surface_triangles, SURFACE);
    assert_eq!(split.surface_faces, FACES);
}

// Three tetrahedra around the edge 0-1, one per body: body 1 (apex 2..3),
// body 2 and body 3 share the edge. Body 1 and 2 meet on face 0-1-3 (CAD 10),
// body 2 and 3 on 0-1-4 (CAD 11), body 3 and 1 on 0-1-2 (CAD 12).
const FAN_TETS: [u32; 12] = [0, 1, 2, 3, 0, 1, 3, 4, 0, 1, 4, 2];
const FAN_BODIES: [u32; 3] = [1, 2, 3];
const FAN_SURFACE: [u32; 9] = [0, 1, 3, 0, 1, 4, 0, 1, 2];
const FAN_FACES: [u32; 3] = [10, 11, 12];

#[test]
fn a_node_still_bonded_through_a_third_body_keeps_one_copy() {
    // Removing 1 ↔ 2 alone: both still bond to body 3 along the edge 0-1, so
    // the edge stays one; only node 3, on the removed face alone, splits.
    let split = split_interfaces(
        5,
        &FAN_TETS,
        &FAN_BODIES,
        &FAN_SURFACE,
        &FAN_FACES,
        &[1, 2],
        &[10],
    )
    .unwrap();
    assert_eq!(split.copied_from, vec![3]);
    assert_eq!(split.tets, vec![0, 1, 2, 3, 0, 1, 5, 4, 0, 1, 4, 2]);
}

#[test]
fn removing_every_pair_around_a_node_gives_each_body_a_copy() {
    let split = split_interfaces(
        5,
        &FAN_TETS,
        &FAN_BODIES,
        &FAN_SURFACE,
        &FAN_FACES,
        &[1, 2, 2, 3, 3, 1],
        &[10, 11, 12],
    )
    .unwrap();
    // Nodes 0 and 1 get a copy each for bodies 2 and 3, nodes 2, 3, 4 one
    // for the second body around them.
    assert_eq!(split.copied_from, vec![0, 0, 1, 1, 2, 3, 4]);
    let body = |index: usize| &split.tets[4 * index..4 * index + 4];
    for (corner, node) in body(0).iter().enumerate() {
        assert!(
            !body(1).contains(node) && !body(2).contains(node),
            "body 1 corner {corner} is shared"
        );
    }
    for node in body(1) {
        assert!(!body(2).contains(node));
    }
    assert_eq!(split.surface_triangles.len(), 2 * FAN_SURFACE.len());
}

#[test]
fn a_removed_face_between_bodies_of_a_kept_pair_is_refused() {
    assert_eq!(
        split_interfaces(5, &TETS, &BODIES, &SURFACE, &FACES, &[1, 3], &[7]),
        Err(InterfaceSplitError::PairNotRemoved {
            triangle: 0,
            face: 7,
            first: 1,
            second: 2
        })
    );
}

#[test]
fn a_removed_face_on_the_outside_is_refused() {
    assert_eq!(
        split_interfaces(5, &TETS, &BODIES, &SURFACE, &FACES, &[1, 2], &[1]),
        Err(InterfaceSplitError::NotBetweenTwo {
            triangle: 1,
            face: 1,
            owners: 1
        })
    );
}

#[test]
fn a_removed_face_the_mesh_lacks_is_refused() {
    assert_eq!(
        split_interfaces(5, &TETS, &BODIES, &SURFACE, &FACES, &[1, 2], &[7, 9]),
        Err(InterfaceSplitError::FaceNotMeshed { face: 9 })
    );
}

#[test]
fn mismatched_arrays_are_refused() {
    assert_eq!(
        split_interfaces(5, &TETS, &[1], &SURFACE, &FACES, &[1, 2], &[7]),
        Err(InterfaceSplitError::BodyCount { tets: 2, bodies: 1 })
    );
    assert_eq!(
        split_interfaces(4, &TETS, &BODIES, &SURFACE, &FACES, &[1, 2], &[7]),
        Err(InterfaceSplitError::NodeOutOfRange {
            what: "a tetrahedron",
            node: 4,
            count: 4
        })
    );
}

// Four tetrahedra around the edge 0-1, one per body, each sharing a face with
// its two neighbours: 1|2 on 0-1-3, 2|3 on 0-1-4, 3|4 on 0-1-5, 4|1 on 0-1-2.
// Bodies 1 and 3 (and 2 and 4) touch only along the edge, through no face.
const RING_TETS: [u32; 16] = [0, 1, 2, 3, 0, 1, 3, 4, 0, 1, 4, 5, 0, 1, 5, 2];
const RING_BODIES: [u32; 4] = [1, 2, 3, 4];
const RING_SURFACE: [u32; 12] = [0, 1, 3, 0, 1, 4, 0, 1, 5, 0, 1, 2];
const RING_FACES: [u32; 4] = [20, 21, 22, 23];

#[test]
fn bodies_touching_only_along_an_edge_are_not_joined_once_every_face_is_removed() {
    let split = split_interfaces(
        6,
        &RING_TETS,
        &RING_BODIES,
        &RING_SURFACE,
        &RING_FACES,
        &[1, 2, 2, 3, 3, 4, 4, 1],
        &[20, 21, 22, 23],
    )
    .unwrap();
    let body = |index: usize| &split.tets[4 * index..4 * index + 4];
    for first in 0..4 {
        for second in first + 1..4 {
            for node in body(first) {
                assert!(
                    !body(second).contains(node),
                    "bodies {} and {} share node {node}",
                    first + 1,
                    second + 1
                );
            }
        }
    }
}

#[test]
fn removing_one_face_of_the_ring_keeps_the_edge_joined_round_the_other_way() {
    // 1|2 removed: 1 and 2 still meet through 4 and 3 along the edge.
    let split = split_interfaces(
        6,
        &RING_TETS,
        &RING_BODIES,
        &RING_SURFACE,
        &RING_FACES,
        &[1, 2],
        &[20],
    )
    .unwrap();
    assert_eq!(split.copied_from, vec![3]);
}

#[test]
fn each_surface_triangle_names_the_bodies_whose_tetrahedra_own_it() {
    // The shared face between both bodies, body 1's outside, body 2's outside.
    let owners = surface_owners(5, &TETS, &BODIES, &SURFACE).unwrap();
    assert_eq!(owners, vec![1, 2, 1, 0, 1, 0, 1, 0, 2, 0, 2, 0, 2, 0]);
}

#[test]
fn a_surface_triangle_no_tetrahedron_owns_names_no_body() {
    let owners = surface_owners(5, &TETS, &BODIES, &[0, 3, 4]).unwrap();
    assert_eq!(owners, vec![0, 0]);
}

// Bodies an imprinted assembly joins at an edge or a point, through no face
// (KOF-623): BOPAlgo_MakeConnected shares the edge or vertex where they
// touch, so the mesh joins them at single nodes. Each body gets its own.

// Two tetrahedra on the edge 0-1, through no common face: body 1 with apexes
// 2 and 3, body 2 with apexes 4 and 5.
const EDGE_TETS: [u32; 8] = [0, 1, 2, 3, 0, 1, 4, 5];
const EDGE_BODIES: [u32; 2] = [1, 2];
const EDGE_SURFACE: [u32; 24] = [
    0, 1, 2, 0, 1, 3, 0, 2, 3, 1, 2, 3, // body 1's outside
    0, 1, 4, 0, 1, 5, 0, 4, 5, 1, 4, 5, // body 2's outside
];
const EDGE_FACES: [u32; 8] = [1, 1, 1, 1, 2, 2, 2, 2];

#[test]
fn bodies_touching_only_along_an_edge_get_their_own_nodes_there() {
    let split = split_interfaces(
        6,
        &EDGE_TETS,
        &EDGE_BODIES,
        &EDGE_SURFACE,
        &EDGE_FACES,
        &[],
        &[],
    )
    .unwrap();
    assert_eq!(split.copied_from, vec![0, 1]);
    assert_eq!(split.tets, vec![0, 1, 2, 3, 6, 7, 4, 5]);
    // Body 2's outside follows it onto the copies.
    assert_eq!(
        &split.surface_triangles[12..],
        &[6, 7, 4, 6, 7, 5, 6, 4, 5, 7, 4, 5]
    );
    assert_eq!(split.surface_faces, EDGE_FACES);
}

#[test]
fn bodies_touching_only_at_a_point_get_their_own_node_there() {
    let tets = [0, 1, 2, 3, 0, 4, 5, 6];
    let surface = [0, 1, 2, 0, 4, 5];
    let split = split_interfaces(7, &tets, &EDGE_BODIES, &surface, &[1, 2], &[], &[]).unwrap();
    assert_eq!(split.copied_from, vec![0]);
    assert_eq!(split.tets, vec![0, 1, 2, 3, 7, 4, 5, 6]);
    assert_eq!(split.surface_triangles, vec![0, 1, 2, 7, 4, 5]);
}

#[test]
fn a_body_on_the_rim_of_a_bonded_face_parts_and_the_bonded_pair_stays() {
    // Bodies 1 and 2 bond on the face 0-1-2 (CAD 7, as TETS). Body 3 touches
    // body 1 along its edge 0-3 only (apexes 5 and 6).
    let tets = [0, 1, 2, 3, 0, 2, 1, 4, 0, 3, 5, 6];
    let split = split_interfaces(7, &tets, &[1, 2, 3], &SURFACE, &FACES, &[], &[]).unwrap();
    assert_eq!(split.copied_from, vec![0, 3]);
    assert_eq!(split.tets, vec![0, 1, 2, 3, 0, 2, 1, 4, 7, 8, 5, 6]);
}

#[test]
fn a_face_two_bodies_share_bonds_them_whether_or_not_it_is_a_surface_triangle() {
    // The mesher's surface triangles list body 1's outside alone: the bond on
    // 0-1-2 is read from the tetrahedra.
    let split =
        split_interfaces(5, &TETS, &BODIES, &SURFACE[3..12], &FACES[1..4], &[], &[]).unwrap();
    assert_eq!(split.copied_from, Vec::<u32>::new());
    assert_eq!(split.tets, TETS);
}
