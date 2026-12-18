// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! How many elements a mesh at given sizes will have, before Netgen is asked
//! for it (KOF-618): the number the Mesh panel shows, and the one above which
//! the app asks first. It is measured on the display tessellation of the CAD
//! file, body by body, because each body may have a size of its own.
//!
//! The count per body is the calibration of `web/src/lib/meshSizing.ts`,
//! which suggests a part's first size from the same formula: 6·V/h³
//! tetrahedra for the interior plus 2·A/h² triangles for the boundary. A body
//! meshed as a 2D section is 2·A/h² triangles of the section alone.
//!
//! Netgen does not mesh a body at its max size throughout: short edges,
//! curved faces and faces with a size of their own refine it, down to the
//! min size (KOF-630). For a body meshed as a volume the count adds what
//! Netgen's size field ([`field`]) refines over the max size. That needs the
//! CAD faces: on a tessellation saved without face ids the count is the
//! formula alone. A 2D section is counted at its size alone.

mod curvature;
mod edges;
mod field;
mod inside;
mod vector;

use std::collections::{BTreeMap, BTreeSet};

use crate::error::FemError;
use crate::mesh::{cross, dot, sub};

/// Tetrahedra per h³ of volume: a cube of edge h splits into six.
const TETS_PER_VOLUME_CELL: f64 = 6.0;
/// Triangles per h² of surface: a square of edge h splits into two.
const TRIANGLES_PER_AREA_CELL: f64 = 2.0;

/// The Netgen parameters the size field depends on, as the app meshes with
/// them (`web/src/lib/engineOptions.ts` and the min size).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MeshingParameters {
    /// No size goes below this (`minh`); 0 for none.
    pub min_size: f64,
    /// How fast the size may grow away from a finer one (`grading`).
    pub grading: f64,
    /// Elements at least along every CAD edge (`segmentsperedge`).
    pub elements_per_edge: f64,
    /// Elements per radius of curvature (`curvaturesafety`).
    pub elements_per_curve: f64,
    /// How far the count is worked out: a face whose own triangles alone
    /// are more is counted by its area, without the size field around it,
    /// so the estimate is past this at once (a typo needs no sampling of a
    /// billion points to be found far too fine).
    pub count_up_to: f64,
}

/// A tessellation triangle of a body meshed as a volume.
struct Triangle {
    points: [u32; 3],
    corners: [[f64; 3]; 3],
    body: u32,
    face: u32,
}

/// The display tessellation of a CAD file.
#[derive(Debug, Clone, Copy)]
pub struct Tessellation<'a> {
    /// x, y, z per point.
    pub points: &'a [f64],
    /// Three point indices per triangle, wound outward.
    pub triangles: &'a [u32],
    /// The body of each triangle.
    pub bodies: &'a [u32],
    /// The CAD face of each triangle, or empty for a tessellation saved
    /// without face ids.
    pub faces: &'a [u32],
}

/// How a body is meshed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BodyMeshing {
    /// Tetrahedra, or the shell a thin body becomes, counted alike.
    Volume,
    /// Triangles of one 2D section: the basis face itself, or with `None` a
    /// cut plane through the body.
    Section { basis_face: Option<u32> },
}

/// A body that gets a mesh, and its maximum element size.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BodySize {
    pub body: u32,
    pub size: f64,
    pub meshing: BodyMeshing,
}

fn invalid(reason: String) -> FemError {
    FemError::MeshEstimateInput { reason }
}

#[derive(Default)]
struct BodyMeasure {
    six_volume: f64,
    area: f64,
}

struct Measures {
    bodies: BTreeMap<u32, BodyMeasure>,
    // Area and body of each CAD face.
    faces: BTreeMap<u32, (f64, u32)>,
}

/// Volume and area of each body, and area of each face, in one pass over the
/// triangles. The volume is the divergence-theorem sum V = (1/6) Σ a·(b×c),
/// exact for the closed tessellated polyhedron.
fn measure(tessellation: &Tessellation) -> Result<Measures, FemError> {
    let Tessellation {
        points,
        triangles,
        bodies,
        faces,
    } = *tessellation;
    if !points.len().is_multiple_of(3) {
        return Err(invalid(format!(
            "{} point coordinates are not x, y, z per point",
            points.len()
        )));
    }
    let (corners, rest) = triangles.as_chunks::<3>();
    if !rest.is_empty() {
        return Err(invalid(format!(
            "{} triangle indices are not three per triangle",
            triangles.len()
        )));
    }
    if bodies.len() != corners.len() {
        return Err(invalid(format!(
            "{} bodies for {} triangles",
            bodies.len(),
            corners.len()
        )));
    }
    if !faces.is_empty() && faces.len() != corners.len() {
        return Err(invalid(format!(
            "{} faces for {} triangles",
            faces.len(),
            corners.len()
        )));
    }
    let point_count = points.len() / 3;
    let point = |index: u32| -> Result<[f64; 3], FemError> {
        let first = 3 * index as usize;
        points
            .get(first..first + 3)
            .map(|xyz| [xyz[0], xyz[1], xyz[2]])
            .ok_or_else(|| invalid(format!("a triangle names point {index} of {point_count}")))
    };
    let mut measures = Measures {
        bodies: BTreeMap::new(),
        faces: BTreeMap::new(),
    };
    for (k, &[first, second, third]) in corners.iter().enumerate() {
        let [pa, pb, pc] = [point(first)?, point(second)?, point(third)?];
        let normal = cross(sub(pb, pa), sub(pc, pa));
        let area = 0.5 * dot(normal, normal).sqrt();
        let body = bodies[k];
        let own = measures.bodies.entry(body).or_default();
        own.six_volume += dot(pa, cross(pb, pc));
        own.area += area;
        if let Some(&face) = faces.get(k) {
            measures.faces.entry(face).or_insert((0.0, body)).0 += area;
        }
    }
    Ok(measures)
}

fn check_size(size: f64, of: &str) -> Result<f64, FemError> {
    if size.is_finite() && size > 0.0 {
        Ok(size)
    } else {
        Err(invalid(format!(
            "the size {size} of {of} is not positive and finite"
        )))
    }
}

/// About how many elements a mesh of `bodies` has: each body at its own size,
/// plus what Netgen's size field (`parameters`) refines below it: at short
/// edges, curved faces and faces with a finer size of their own
/// (`face_sizes`, face id and size). A 2D body on a basis face is meshed at that face's
/// size where it is finer, as the engine does (`domain_sizes` in
/// `engine/cpp/plane_basis.cpp`). A body left out of `bodies` (suppressed, or
/// a beam) counts for nothing.
///
/// # Errors
/// [`FemError::MeshEstimateInput`] for a tessellation whose arrays do not
/// match or that names a missing point, a size that is not positive and
/// finite, a body listed twice or without triangles, a basis face that is not
/// one of its body's faces, a face size on a tessellation without face ids,
/// or parameters out of range.
pub fn estimate_elements(
    tessellation: &Tessellation,
    bodies: &[BodySize],
    face_sizes: &[(u32, f64)],
    parameters: &MeshingParameters,
) -> Result<f64, FemError> {
    check_parameters(parameters)?;
    let measures = measure(tessellation)?;
    if !face_sizes.is_empty() && tessellation.faces.is_empty() {
        return Err(invalid(
            "a face size on a tessellation without face ids".to_owned(),
        ));
    }
    let mut finest_face = BTreeMap::<u32, f64>::new();
    for &(face, size) in face_sizes {
        let size = check_size(size, &format!("face {face}"))?;
        finest_face
            .entry(face)
            .and_modify(|finest| *finest = finest.min(size))
            .or_insert(size);
    }
    let mut seen = BTreeSet::new();
    let mut elements = 0.0;
    let mut volume_sizes = BTreeMap::<u32, f64>::new();
    for listed in bodies {
        let body = listed.body;
        let size = check_size(listed.size, &format!("body {body}"))?;
        if !seen.insert(body) {
            return Err(invalid(format!("body {body} is listed twice")));
        }
        let Some(measure) = measures.bodies.get(&body) else {
            return Err(invalid(format!("body {body} has no triangles")));
        };
        match listed.meshing {
            BodyMeshing::Section { basis_face: None } => {
                elements += TRIANGLES_PER_AREA_CELL * (measure.area / 2.0) / size.powi(2);
            }
            BodyMeshing::Section {
                basis_face: Some(face),
            } => {
                let area = match measures.faces.get(&face) {
                    Some(&(area, owner)) if owner == body => area,
                    _ => {
                        return Err(invalid(format!(
                            "the basis face {face} is not a face of body {body}"
                        )))
                    }
                };
                let size = finest_face.get(&face).map_or(size, |&own| own.min(size));
                elements += TRIANGLES_PER_AREA_CELL * area / size.powi(2);
            }
            BodyMeshing::Volume => {
                let volume = measure.six_volume.abs() / 6.0;
                elements += TETS_PER_VOLUME_CELL * volume / size.powi(3)
                    + TRIANGLES_PER_AREA_CELL * measure.area / size.powi(2);
                volume_sizes.insert(body, size);
            }
        }
    }
    if !volume_sizes.is_empty() && !tessellation.faces.is_empty() {
        let (sampled, past_count) =
            face_sizes_to_sample(&measures, &volume_sizes, &finest_face, parameters);
        let (triangles, points) = volume_triangles(tessellation, &volume_sizes)?;
        elements += past_count
            + field::refinement(&triangles, &points, &volume_sizes, &sampled, parameters);
    }
    Ok(elements)
}

/// The finer face sizes of the volume bodies, floored at the min size as
/// Netgen floors them, that the size field samples; and the triangles of the
/// faces past `count_up_to`, counted by their area instead.
fn face_sizes_to_sample(
    measures: &Measures,
    volume_sizes: &BTreeMap<u32, f64>,
    finest_face: &BTreeMap<u32, f64>,
    parameters: &MeshingParameters,
) -> (BTreeMap<u32, f64>, f64) {
    let mut sampled = BTreeMap::new();
    let mut past_count = 0.0;
    for (&face, &typed) in finest_face {
        let Some(&(area, owner)) = measures.faces.get(&face) else {
            continue;
        };
        let Some(&own) = volume_sizes.get(&owner) else {
            continue;
        };
        let size = typed.max(parameters.min_size);
        if size >= own {
            continue;
        }
        let triangles = TRIANGLES_PER_AREA_CELL * area / size.powi(2);
        if triangles > parameters.count_up_to {
            past_count += triangles - TRIANGLES_PER_AREA_CELL * area / own.powi(2);
        } else {
            sampled.insert(face, size);
        }
    }
    (sampled, past_count)
}

fn check_parameters(parameters: &MeshingParameters) -> Result<(), FemError> {
    let MeshingParameters {
        min_size,
        grading,
        elements_per_edge,
        elements_per_curve,
        count_up_to,
    } = *parameters;
    if !(min_size.is_finite() && min_size >= 0.0) {
        return Err(invalid(format!(
            "the min size {min_size} is not zero or positive and finite"
        )));
    }
    for (value, name) in [
        (grading, "grading"),
        (elements_per_edge, "elements per edge"),
        (elements_per_curve, "elements per curve"),
        (count_up_to, "count limit"),
    ] {
        if !(value.is_finite() && value > 0.0) {
            return Err(invalid(format!(
                "the {name} {value} is not positive and finite"
            )));
        }
    }
    Ok(())
}

/// The triangles of the bodies in `sizes`, with their corners, and all points.
fn volume_triangles(
    tessellation: &Tessellation,
    sizes: &BTreeMap<u32, f64>,
) -> Result<(Vec<Triangle>, Vec<[f64; 3]>), FemError> {
    let (xyz, _) = tessellation.points.as_chunks::<3>();
    let points: Vec<[f64; 3]> = xyz.to_vec();
    let (corners, _) = tessellation.triangles.as_chunks::<3>();
    let mut triangles = Vec::new();
    for (k, &indices) in corners.iter().enumerate() {
        let body = tessellation.bodies[k];
        if !sizes.contains_key(&body) {
            continue;
        }
        let corner = |i: usize| {
            points
                .get(indices[i] as usize)
                .copied()
                .ok_or_else(|| invalid(format!("a triangle names point {}", indices[i])))
        };
        triangles.push(Triangle {
            points: indices,
            corners: [corner(0)?, corner(1)?, corner(2)?],
            body,
            face: tessellation.faces[k],
        });
    }
    Ok((triangles, points))
}
