// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A beam region as the app builds it from the CAD (KOF-552): its section
//! from the triangle mesh of an end face, which lies in space across the
//! beam axis, and its axis split into elements.
//!
//! The section's y axis is the world axis least along the beam, made
//! square to it, and z = x × y completes a right-handed frame with the beam
//! axis x, as [`crate::beam::beam_axes`] expects. The face is measured in
//! that frame by [`cross_section_properties`] on quadratic triangles, which
//! integrate the warping and shear functions to the accuracy the beam needs
//! on a face meshed at the region's element size.

use crate::beam::cross_section::{cross_section_properties, CrossSectionProperties};
use crate::beam::element::beam_error;
use crate::beam::section_mesh::CrossSectionMesh;
use crate::cg::CgSettings;
use crate::error::FemError;
use crate::mesh::{cross, dot, sub, ElementOrder};

/// How far a unit axis may be from length 1.
const UNIT: f64 = 1e-9;

/// How far a face vertex may lie off the plane across the axis, relative to
/// the face's size.
const PLANAR: f64 = 1e-6;

/// A beam section measured on a face in space.
#[derive(Debug, Clone, PartialEq)]
pub struct FaceSection {
    properties: CrossSectionProperties,
    section_y: [f64; 3],
    centroid: [f64; 3],
}

impl FaceSection {
    /// The section's properties in its (y, z) axes.
    #[must_use]
    pub fn properties(&self) -> &CrossSectionProperties {
        &self.properties
    }

    /// The section's y axis in space, square to the beam axis.
    #[must_use]
    pub fn section_y(&self) -> [f64; 3] {
        self.section_y
    }

    /// The section's centroid in space.
    #[must_use]
    pub fn centroid(&self) -> [f64; 3] {
        self.centroid
    }
}

fn section_error(reason: String) -> FemError {
    FemError::CrossSection { reason }
}

/// A face across a beam meshed in the beam's section axes: the quadratic
/// triangle mesh in (y, z) from `origin`, and the section's y axis in space.
pub(crate) struct PlanarSection {
    pub mesh: CrossSectionMesh,
    pub section_y: [f64; 3],
    pub section_z: [f64; 3],
    pub origin: [f64; 3],
}

/// The face meshed by `triangles` over `vertices` (x,y,z each) in the axes
/// of a beam along the unit `axis`.
///
/// # Errors
/// [`FemError::CrossSection`] when `axis` is no unit vector, the
/// coordinates are not whole points or not finite, or the face does not lie
/// in one plane across the axis; the errors of [`CrossSectionMesh::new`].
pub(crate) fn planar_section(
    vertices: &[f64],
    triangles: &[u32],
    axis: [f64; 3],
) -> Result<PlanarSection, FemError> {
    let length = dot(axis, axis).sqrt();
    if !length.is_finite() || (length - 1.0).abs() > UNIT {
        return Err(section_error(format!(
            "the beam axis must be a unit vector, got {axis:?}"
        )));
    }
    let (points, rest) = vertices.as_chunks::<3>();
    if !rest.is_empty() || points.is_empty() {
        return Err(section_error(format!(
            "{} coordinates do not make whole x,y,z points",
            vertices.len()
        )));
    }
    if vertices.iter().any(|value| !value.is_finite()) {
        return Err(section_error(
            "the face has a coordinate that is not finite".to_owned(),
        ));
    }
    let section_y = square_world_axis(axis);
    let section_z = cross(axis, section_y);
    let origin = points[0];
    let mut size: f64 = 0.0;
    let mut off_plane: f64 = 0.0;
    let mut planar = Vec::with_capacity(2 * points.len());
    for &point in points {
        let offset = sub(point, origin);
        size = size.max(dot(offset, offset).sqrt());
        off_plane = off_plane.max(dot(offset, axis).abs());
        planar.push(dot(offset, section_y));
        planar.push(dot(offset, section_z));
    }
    if off_plane > PLANAR * size {
        return Err(section_error(format!(
            "the face does not lie across the beam axis: a vertex is {off_plane:.3e} mm off \
             the plane square to it, on a face {size:.3e} mm across"
        )));
    }
    Ok(PlanarSection {
        mesh: CrossSectionMesh::new(&planar, triangles, ElementOrder::Quadratic)?,
        section_y,
        section_z,
        origin,
    })
}

/// The section of a beam along the unit `axis`, from the triangle mesh of a
/// face across it: `vertices` x,y,z each, `triangles` three vertex indices
/// each, for a material of Poisson's ratio `poisson`.
///
/// # Errors
/// As [`planar_section`] and [`cross_section_properties`].
pub fn beam_face_section(
    vertices: &[f64],
    triangles: &[u32],
    axis: [f64; 3],
    poisson: f64,
    settings: CgSettings,
) -> Result<FaceSection, FemError> {
    let planar = planar_section(vertices, triangles, axis)?;
    let properties = cross_section_properties(&planar.mesh, poisson, settings)?;
    let [along_y, along_z] = properties.centroid;
    let centroid = std::array::from_fn(|k| {
        planar.origin[k] + along_y * planar.section_y[k] + along_z * planar.section_z[k]
    });
    Ok(FaceSection {
        properties,
        section_y: planar.section_y,
        centroid,
    })
}

/// The world axis least along `axis`, the lowest one of a tie, made square
/// to it and of unit length.
fn square_world_axis(axis: [f64; 3]) -> [f64; 3] {
    let mut least = 0;
    for k in 1..3 {
        if axis[k].abs() < axis[least].abs() {
            least = k;
        }
    }
    let mut world = [0.0; 3];
    world[least] = 1.0;
    let along = dot(world, axis);
    let square: [f64; 3] = std::array::from_fn(|k| world[k] - along * axis[k]);
    let length = dot(square, square).sqrt();
    square.map(|value| value / length)
}

/// The nodes of a beam axis from `start` to `end`, split into the fewest
/// equal elements no longer than `max_size`, ends included.
///
/// # Errors
/// [`FemError::Beam`] for an axis of no length or a size that is not a
/// positive number.
pub fn beam_axis_points(
    start: [f64; 3],
    end: [f64; 3],
    max_size: f64,
) -> Result<Vec<[f64; 3]>, FemError> {
    if !(max_size.is_finite() && max_size > 0.0) {
        return Err(beam_error(format!(
            "the beam's element size must be a positive number of mm, got {max_size}"
        )));
    }
    let span = sub(end, start);
    let length = dot(span, span).sqrt();
    if !(length.is_finite() && length > 0.0) {
        return Err(beam_error(format!(
            "the beam axis from {start:?} to {end:?} has no length"
        )));
    }
    let ratio = (length / max_size).ceil();
    #[allow(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "a positive whole number of elements, far below usize::MAX for any real part"
    )]
    let count = (ratio as usize).max(1);
    #[allow(
        clippy::cast_precision_loss,
        reason = "element counts are far below 2^52"
    )]
    let points = (0..=count)
        .map(|node| {
            let fraction = node as f64 / count as f64;
            std::array::from_fn(|k| start[k] + fraction * span[k])
        })
        .collect();
    Ok(points)
}
