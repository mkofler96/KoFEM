// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Volume meshing of a STEP part with netgen-rs, the Rust port of Netgen
//! (<https://github.com/mkofler96/netgen-rs>), behind the app's dev-only
//! `netgenRs` feature flag (KOF-612).
//!
//! The engine meshes with C++ Netgen on the shape OCCT read
//! (`engine/cpp/mesh_netgen.cpp`). netgen-rs reads the STEP file itself,
//! through solidcore, and runs the same nglib pipeline with the same
//! parameters. Its result has the engine's form: Netgen's node order, one body
//! id per tetrahedron and one OCCT face number per surface triangle,
//! which the app's supports and loads are keyed on.
//!
//! The faces are matched by the STEP face entity each reader built them from:
//! the engine reports that entity for every OCCT face, netgen-rs for
//! every face of its geometry. Only a part of one solid is meshed: OCCT
//! imprints the touching faces of an assembly, which splits them, so its faces
//! are no longer the file's.

use std::collections::HashMap;

use netgen_mesh::Mesh;
use netgen_meshing::improve2::optimize_surface;
use netgen_meshing::meshfunc::{mesh_volume, optimize_volume, remove_illegal_elements};
use netgen_meshing::meshing3::Meshing3Result;
use netgen_meshing::params::MeshingParameters;
use netgen_nglib::{MeshingParameters as NglibParameters, Nglib};
use netgen_solidcore::{read_step_traced, SolidGeometry};

/// The nglib parameters the app sets (`netgen_parameters` in
/// `engine/cpp/mesh_netgen.cpp`; the values in
/// `web/src/lib/engineOptions.ts`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MeshOptions {
    /// Largest element size, mm.
    pub max_size: f64,
    /// Smallest element size the curvature refinement may reach, mm.
    pub min_size: f64,
    /// How fast the element size may grow away from a fine region.
    pub grading: f64,
    /// Elements per CAD edge at least (`segmentsperedge`).
    pub elements_per_edge: f64,
    /// Elements per radius of curvature (`curvaturesafety`).
    pub elements_per_curve: f64,
    /// Surface mesh optimisation steps.
    pub optsteps_2d: i32,
    /// Volume mesh optimisation steps.
    pub optsteps_3d: i32,
}

/// A tetrahedral mesh in the form the engine's `generate_fem_mesh` returns.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct VolumeMesh {
    /// x, y, z per node.
    pub vertices: Vec<f64>,
    /// Four 0-based nodes per tetrahedron, in Netgen's order.
    pub tetrahedra: Vec<i32>,
    /// The 1-based OCCT solid of each tetrahedron.
    pub body_ids: Vec<i32>,
    /// Three 0-based nodes per surface triangle, in Netgen's winding.
    pub surface_triangles: Vec<i32>,
    /// The 1-based OCCT face of each surface triangle.
    pub surface_face_ids: Vec<i32>,
}

/// Why netgen-rs did not mesh a part.
#[derive(Debug, thiserror::Error)]
pub enum MeshError {
    #[error("netgen-rs mesh options: {0}")]
    Options(String),
    #[error("netgen-rs could not read the STEP file: {0}")]
    Read(String),
    #[error("netgen-rs could not read every solid of the STEP file: {}", .0.join("; "))]
    UnreadSolids(Vec<String>),
    #[error("netgen-rs meshes parts of one solid only; this STEP file has {0}")]
    NotOneSolid(usize),
    #[error("OCCT read {occt} faces from this STEP file and netgen-rs {netgen}: their faces cannot be matched")]
    FaceCount { occt: usize, netgen: usize },
    #[error("OCCT repaired face {0} of this part, so it matches no face of the STEP file that netgen-rs could mesh")]
    FaceWithoutEntity(usize),
    #[error("OCCT face {face} (STEP #{entity}) matches no face netgen-rs read that is not matched already")]
    FaceNotMatched { face: usize, entity: u32 },
    #[error("netgen-rs could not mesh the edges of this part")]
    Edges,
    #[error("netgen-rs could not mesh {0} faces of this part")]
    Faces(usize),
    #[error("netgen-rs could not fill the volume of this part ({0})")]
    Volume(String),
    #[error("netgen-rs made a volume element with {0} nodes; only tetrahedra are meshed")]
    NotTetrahedron(usize),
    #[error("netgen-rs made an element of domain {0}; the part has one solid")]
    Domain(i32),
    #[error("netgen-rs made a mesh too large for 32-bit indices")]
    TooLarge,
    #[error("netgen-rs made an element on point index {0}, which is not a point of its mesh")]
    InvalidPoint(i32),
    #[error("netgen-rs made a surface element of face region {0}, which its mesh does not hold")]
    MissingFaceRegion(i32),
    #[error("netgen-rs gave a surface element the surface number {surface}; this part has {faces} faces")]
    SurfaceNumber { surface: i32, faces: usize },
}

/// Meshes the one solid of `step` and numbers its faces as OCCT does:
/// `occt_faces[k]` is the STEP face entity OCCT built its face
/// `k + 1` from, 0 for a face its repair rebuilt.
///
/// # Errors
///
/// Invalid sizes; a file of more than one solid; faces that do not match
/// OCCT's one to one; and every step of the mesher that fails.
pub fn mesh_step(
    step: &str,
    occt_faces: &[u32],
    options: &MeshOptions,
) -> Result<VolumeMesh, MeshError> {
    check(options)?;
    let read = read_step_traced(step).map_err(|error| MeshError::Read(error.to_string()))?;
    if !read.failures.is_empty() {
        return Err(MeshError::UnreadSolids(read.failures));
    }
    let solids = read.geometry.geometry.solids.len();
    if solids != 1 {
        return Err(MeshError::NotOneSolid(solids));
    }
    let face_ids = occt_numbers(&read.face_entities, occt_faces)?;
    let mesh = generate(&read.geometry, &parameters(options))?;
    volume_mesh(&mesh, &face_ids)
}

fn check(options: &MeshOptions) -> Result<(), MeshError> {
    let MeshOptions {
        max_size, min_size, ..
    } = *options;
    if !(max_size.is_finite() && max_size > 0.0) {
        return Err(MeshError::Options(format!(
            "the max size must be a positive number of mm, got {max_size}"
        )));
    }
    if !(min_size.is_finite() && (0.0..=max_size).contains(&min_size)) {
        return Err(MeshError::Options(format!(
            "the min size must be between 0 and the max size ({max_size} mm), got {min_size}"
        )));
    }
    Ok(())
}

/// The OCCT face number (1-based) of every netgen-rs face.
fn occt_numbers(netgen_faces: &[Option<u64>], occt_faces: &[u32]) -> Result<Vec<i32>, MeshError> {
    if netgen_faces.len() != occt_faces.len() {
        return Err(MeshError::FaceCount {
            occt: occt_faces.len(),
            netgen: netgen_faces.len(),
        });
    }
    let mut unmatched: HashMap<u64, Vec<usize>> = HashMap::new();
    for (netgen_face, entity) in netgen_faces.iter().enumerate() {
        if let Some(entity) = entity {
            unmatched.entry(*entity).or_default().push(netgen_face);
        }
    }
    let mut numbers = vec![0; netgen_faces.len()];
    for (index, &entity) in occt_faces.iter().enumerate() {
        let face = index + 1;
        if entity == 0 {
            return Err(MeshError::FaceWithoutEntity(face));
        }
        let netgen_face = unmatched
            .get_mut(&u64::from(entity))
            .and_then(Vec::pop)
            .ok_or(MeshError::FaceNotMatched { face, entity })?;
        numbers[netgen_face] = i32::try_from(face).map_err(|_| MeshError::TooLarge)?;
    }
    // Equal counts and every OCCT face matched: every netgen-rs face is.
    Ok(numbers)
}

/// netgen's parameters from the app's, as nglib's `Transfer_Parameters`
/// copies them (netgen-rs `Nglib::transfer_parameters`), with the values
/// `netgen_parameters` in `engine/cpp/mesh_netgen.cpp` sets.
fn parameters(options: &MeshOptions) -> MeshingParameters {
    let nglib = NglibParameters {
        uselocalh: true,
        maxh: options.max_size,
        minh: options.min_size,
        grading: options.grading,
        elementsperedge: options.elements_per_edge,
        elementspercurve: options.elements_per_curve,
        second_order: false,
        quad_dominated: false,
        optsteps_2d: options.optsteps_2d,
        optsteps_3d: options.optsteps_3d,
        invert_tets: false,
        invert_trigs: false,
        check_overlap: true,
        check_overlapping_boundary: true,
        ..NglibParameters::default()
    };
    let mut library = Nglib::init();
    library.transfer_parameters(&nglib);
    library.mparam
}

/// The engine's pipeline (`mesh_solids` in `engine/cpp/mesh_netgen.cpp`):
/// `Ng_OCC_SetLocalMeshSize`, `Ng_OCC_GenerateEdgeMesh`, the surface mesh
/// with its optimisation only when every face meshed, then
/// `Ng_GenerateVolumeMesh` (nglib.cpp: `CalcLocalH`, `MeshVolume`,
/// `RemoveIllegalElements`, `OptimizeVolume`).
fn generate(geometry: &SolidGeometry, mp: &MeshingParameters) -> Result<Mesh, MeshError> {
    let mut mesh = Mesh::new();
    geometry.set_local_mesh_size(&mut mesh, mp);
    if !geometry.generate_edge_mesh(&mut mesh, mp) {
        return Err(MeshError::Edges);
    }
    // MeshSurface optimises the surface mesh itself when every face meshed.
    let failed = geometry.geometry.mesh_surface(&mut mesh, mp);
    if failed > 0 {
        return Err(MeshError::Faces(failed));
    }
    optimize_surface(&mut mesh, &geometry.geometry, mp);
    mesh.calc_surfaces_of_node();

    mesh.calc_local_h(mp.grading, 1);
    let filled = mesh_volume(mp, &mut mesh);
    if filled != Meshing3Result::Ok {
        return Err(MeshError::Volume(format!("{filled:?}")));
    }
    remove_illegal_elements(&mut mesh, 0);
    optimize_volume(mp, &mut mesh);
    if mesh.volume_elements().is_empty() {
        return Err(MeshError::Volume("no tetrahedra".to_owned()));
    }
    Ok(mesh)
}

fn node(point: netgen_mesh::index::PointIndex) -> Result<i32, MeshError> {
    let index = point.idx().ok_or(MeshError::InvalidPoint(point.nr0()))?;
    i32::try_from(index).map_err(|_| MeshError::TooLarge)
}

/// The OCCT face of a netgen-rs surface number: `mesh_surface` gives netgen
/// face k the surface number k + 1.
fn occt_face(surface: i32, face_ids: &[i32]) -> Result<i32, MeshError> {
    let invalid = MeshError::SurfaceNumber {
        surface,
        faces: face_ids.len(),
    };
    let Some(netgen_face) = surface
        .checked_sub(1)
        .and_then(|face| usize::try_from(face).ok())
    else {
        return Err(invalid);
    };
    face_ids.get(netgen_face).copied().ok_or(invalid)
}

fn volume_mesh(mesh: &Mesh, face_ids: &[i32]) -> Result<VolumeMesh, MeshError> {
    let mut out = VolumeMesh::default();
    for point in mesh.points() {
        out.vertices.extend(point.point().0);
    }
    for element in mesh.volume_elements() {
        if element.np() != 4 {
            return Err(MeshError::NotTetrahedron(element.np()));
        }
        let domain = element.index().nr1();
        if domain != 1 {
            return Err(MeshError::Domain(domain));
        }
        for &point in element.pnums() {
            out.tetrahedra.push(node(point)?);
        }
        out.body_ids.push(1);
    }
    for element in mesh.surface_elements() {
        let region = mesh
            .face_descriptor(element.index())
            .ok_or(MeshError::MissingFaceRegion(element.index().nr1()))?;
        let face = occt_face(region.surfnr(), face_ids)?;
        for &point in element.pnums() {
            out.surface_triangles.push(node(point)?);
        }
        out.surface_face_ids.push(face);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::{occt_face, MeshError};

    #[test]
    fn a_surface_number_names_its_occt_face() {
        assert!(matches!(occt_face(2, &[3, 1, 4]), Ok(1)));
    }

    #[test]
    fn a_surface_number_past_the_faces_is_named_in_the_error() {
        for surface in [0, 4, -1] {
            let error = occt_face(surface, &[3, 1, 4]).expect_err("refused");
            assert!(
                matches!(error, MeshError::SurfaceNumber { surface: named, faces: 3 } if named == surface),
                "{error}"
            );
        }
    }
}
