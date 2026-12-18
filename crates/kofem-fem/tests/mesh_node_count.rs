// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The node count the app shows (KOF-634): the nodes the solve has unknowns
//! at, so a quadratic mesh counts its edge, face and centre nodes as the
//! example pages do, not only the corners the mesher returns.

use kofem_fem::{mesh_node_count, ElementOrder, FemError, Isotropic, TetMesh};

/// A unit cube's corners in CHEXA order: the bottom face, then the top face.
const CUBE: [f64; 24] = [
    0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 1.0, 0.0, //
    0.0, 0.0, 1.0, 1.0, 0.0, 1.0, 1.0, 1.0, 1.0, 0.0, 1.0, 1.0,
];

/// The cube as six tetrahedra about its 0–6 diagonal: 12 unit edges, 6 face
/// diagonals and the space diagonal, 19 edges in all.
const CUBE_TETS: [u32; 24] = [
    0, 1, 2, 6, 0, 2, 3, 6, 0, 3, 7, 6, 0, 7, 4, 6, 0, 4, 5, 6, 0, 5, 1, 6,
];

#[test]
fn a_linear_mesh_counts_its_corners() -> Result<(), FemError> {
    assert_eq!(
        mesh_node_count(&CUBE, &CUBE_TETS, &[], &[], ElementOrder::Linear)?,
        8
    );
    Ok(())
}

#[test]
fn quadratic_tetrahedra_add_one_node_per_distinct_edge() -> Result<(), FemError> {
    assert_eq!(
        mesh_node_count(&CUBE, &CUBE_TETS, &[], &[], ElementOrder::Quadratic)?,
        8 + 19
    );
    Ok(())
}

#[test]
fn a_quadratic_hexahedron_has_27_nodes() -> Result<(), FemError> {
    let hex: Vec<u32> = (0..8).collect();
    assert_eq!(
        mesh_node_count(&CUBE, &[], &hex, &[], ElementOrder::Quadratic)?,
        27
    );
    Ok(())
}

#[test]
fn quadratic_2d_triangles_add_one_node_per_distinct_edge() -> Result<(), FemError> {
    // Two triangles of the unit square sharing the 0–2 diagonal: 5 edges.
    let square = [0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 1.0, 0.0];
    let triangles = [0, 1, 2, 0, 2, 3];
    assert_eq!(
        mesh_node_count(&square, &[], &[], &triangles, ElementOrder::Quadratic)?,
        4 + 5
    );
    Ok(())
}

/// The count is the one the solve numbers, transition nodes included.
#[test]
fn the_count_is_the_solves_own() -> Result<(), FemError> {
    for order in [ElementOrder::Linear, ElementOrder::Quadratic] {
        let hex: Vec<u32> = (0..8).collect();
        let solved =
            TetMesh::with_hexahedra(&CUBE, &[], &hex, &[0], vec![Isotropic::new(0, 1.0, 0.3)?])?
                .with_order(order)?
                .node_count();
        assert_eq!(mesh_node_count(&CUBE, &[], &hex, &[], order)?, solved);
    }
    Ok(())
}

/// Shell facets and beams are linear at either order, so a model of them
/// alone has its corners and nothing more.
#[test]
fn a_mesh_without_solid_or_2d_elements_counts_its_corners() -> Result<(), FemError> {
    for order in [ElementOrder::Linear, ElementOrder::Quadratic] {
        assert_eq!(mesh_node_count(&CUBE, &[], &[], &[], order)?, 8);
    }
    Ok(())
}
