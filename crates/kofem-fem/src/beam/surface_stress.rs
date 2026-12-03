// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Beam stress on the region's own shape. A beam region is drawn as its CAD
//! shape (the display tessellation, positions only); each vertex is placed
//! on the beam by its axial position along the beam axis and its point
//! (y, z) in the section, and takes the stress that the section forces at
//! that axial position give at that point ([`SectionStress`]).
//!
//! A vertex that lies outside the beam, beyond an end or beside the
//! section by more than the caller's tolerance, is refused: moving it onto
//! the end would colour it with a stress the beam does not have there.

use crate::beam::element::beam_error;
use crate::beam::mesh::BeamMesh;
use crate::beam::section_forces::{section_axes, SectionForces};
use crate::beam::section_stress::{PointStress, SectionStress};
use crate::beam::BeamSection;
use crate::error::FemError;
use crate::mesh::{cross, dot, sub};

/// Relative to the region's length: how far apart element ends may lie and
/// still meet, and how far they may leave the region's axis.
const ALIGNMENT: f64 = 1e-9;

/// Poisson's ratios closer than this are the same material's.
const POISSON_MATCH: f64 = 1e-12;

/// A straight beam region: a row of elements of one section along one axis,
/// end to end, each pointing from the region's start to its end.
#[derive(Debug, Clone)]
pub struct BeamRegion<'a> {
    section: &'a SectionStress,
    origin: [f64; 3],
    /// The beam axis x and the section's y and z, as rows.
    axes: [[f64; 3]; 3],
    /// The region's elements (mesh indices) in order from its start.
    elements: Vec<u32>,
    /// The axial position of each element's start, then the region's end.
    stations: Vec<f64>,
    volume: f64,
}

/// Where a vertex lies on a beam region, and its stress there.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SurfacePoint {
    /// Distance along the beam axis from the region's start.
    pub axial: f64,
    /// (y, z) from the beam axis, in the section's axes.
    pub section: [f64; 2],
    pub stress: PointStress,
}

impl<'a> BeamRegion<'a> {
    /// The region of `elements` of `mesh`, whose section `section` models.
    ///
    /// # Errors
    /// [`FemError::Beam`] when `elements` is empty, names an element the mesh
    /// does not have or names one twice, when the elements do not have
    /// `section`'s section ([`BeamSection::from_properties`]) or Poisson's
    /// ratio, or are not one straight row: an element off the axis, pointing
    /// the other way or with another section orientation, or a gap or an
    /// overlap between consecutive elements.
    pub fn new(
        mesh: &BeamMesh,
        elements: &[u32],
        section: &'a SectionStress,
    ) -> Result<Self, FemError> {
        let Some(&first) = elements.first() else {
            return Err(beam_error(
                "a beam region needs at least one element".to_owned(),
            ));
        };
        let count = mesh.elements().len();
        if let Some(&element) = elements.iter().find(|&&element| element as usize >= count) {
            return Err(beam_error(format!(
                "the region names element {element}, but the mesh has {count} elements"
            )));
        }
        let mut named = vec![false; count];
        for &element in elements {
            if std::mem::replace(&mut named[element as usize], true) {
                return Err(beam_error(format!(
                    "the region names element {element} twice"
                )));
            }
        }
        let expected = BeamSection::from_properties(0, section.properties())?;
        for &element in elements {
            let index = element as usize;
            if mesh.section(index) != &expected {
                return Err(beam_error(format!(
                    "element {element} does not have the section whose stress the region \
                     recovers"
                )));
            }
            let poisson = mesh.material(index).poisson();
            if (poisson - section.poisson()).abs() > POISSON_MATCH {
                return Err(beam_error(format!(
                    "element {element} has Poisson's ratio {poisson}, but the section's shear \
                     functions were solved for {}",
                    section.poisson()
                )));
            }
        }

        let axes = section_axes(mesh, first as usize);
        let origin = mesh.ends(first as usize)[0];
        let axial = |point: [f64; 3]| dot(sub(point, origin), axes[0]);
        let mut ordered: Vec<(f64, f64, u32)> = elements
            .iter()
            .map(|&element| {
                let [start, end] = mesh.ends(element as usize);
                (axial(start), axial(end), element)
            })
            .collect();
        ordered.sort_by(|lhs, rhs| lhs.0.total_cmp(&rhs.0));
        let start = ordered[0].0;
        let length = ordered.iter().map(|entry| entry.1).fold(f64::MIN, f64::max) - start;
        let slack = ALIGNMENT * length.abs();
        for &element in elements {
            let index = element as usize;
            let own = section_axes(mesh, index);
            let turned = (0..3).any(|axis| {
                let difference = sub(own[axis], axes[axis]);
                dot(difference, difference).sqrt() > ALIGNMENT
            });
            if turned {
                return Err(beam_error(format!(
                    "element {element} does not run along the region's axis with its section \
                     oriented as element {first}'s"
                )));
            }
            for end in mesh.ends(index) {
                let off_axis = cross(sub(end, origin), axes[0]);
                if dot(off_axis, off_axis).sqrt() > slack {
                    return Err(beam_error(format!(
                        "element {element} lies off the region's axis"
                    )));
                }
            }
        }
        for pair in ordered.windows(2) {
            let ((_, end, before), (next_start, _, after)) = (pair[0], pair[1]);
            if (next_start - end).abs() > slack {
                let what = if next_start > end {
                    "a gap"
                } else {
                    "an overlap"
                };
                return Err(beam_error(format!(
                    "the region has {what} of {} between elements {before} and {after}",
                    (next_start - end).abs()
                )));
            }
        }

        let shifted = |value: f64| value - start;
        let mut stations: Vec<f64> = ordered.iter().map(|entry| shifted(entry.0)).collect();
        stations.push(length);
        Ok(Self {
            section,
            origin: std::array::from_fn(|k| origin[k] + start * axes[0][k]),
            axes,
            elements: ordered.iter().map(|entry| entry.2).collect(),
            stations,
            volume: section.properties().area * length,
        })
    }

    /// The region's length along its axis.
    #[must_use]
    pub fn length(&self) -> f64 {
        self.stations[self.stations.len() - 1]
    }

    /// The beam's volume, area times length: the weight its display field
    /// carries in the volume statistics ([`display_volume_shares`]).
    #[must_use]
    pub fn volume(&self) -> f64 {
        self.volume
    }

    /// The stress at each vertex of the region's display tessellation
    /// (`positions`, x, y, z per vertex), from the section forces at both
    /// ends of every element of the mesh ([`crate::beam::beam_section_forces`]).
    /// A vertex within `tolerance` (a length) beyond an end or beside the
    /// section takes the stress at the nearest point of the beam.
    ///
    /// # Errors
    /// [`FemError::Beam`] for positions not in triples, `forces` not one pair
    /// per element of the mesh, or a vertex further than `tolerance` outside
    /// the beam, naming the vertex; as [`SectionStress::stress_at`] for
    /// values that are not finite.
    pub fn surface_stress(
        &self,
        forces: &[[SectionForces; 2]],
        positions: &[f64],
        tolerance: f64,
    ) -> Result<Vec<SurfacePoint>, FemError> {
        if !positions.len().is_multiple_of(3) {
            return Err(beam_error(format!(
                "{} vertex coordinates, which is not a multiple of 3",
                positions.len()
            )));
        }
        if let Some(&missing) = self
            .elements
            .iter()
            .find(|&&element| element as usize >= forces.len())
        {
            return Err(beam_error(format!(
                "section forces for {} elements, but the region has element {missing}",
                forces.len()
            )));
        }
        positions
            .as_chunks::<3>()
            .0
            .iter()
            .enumerate()
            .map(|(vertex, &position)| self.vertex_stress(forces, vertex, position, tolerance))
            .collect()
    }

    fn vertex_stress(
        &self,
        forces: &[[SectionForces; 2]],
        vertex: usize,
        position: [f64; 3],
        tolerance: f64,
    ) -> Result<SurfacePoint, FemError> {
        if let Some(&value) = position.iter().find(|value| !value.is_finite()) {
            return Err(FemError::NonFinite {
                what: "a display tessellation vertex coordinate",
                value,
            });
        }
        let offset = sub(position, self.origin);
        let [axial, along_y, along_z] = self.axes.map(|axis| dot(offset, axis));
        let length = self.length();
        if !(axial >= -tolerance && axial <= length + tolerance) {
            return Err(beam_error(format!(
                "vertex {vertex} at {position:?} lies outside the beam: {axial} along its axis, \
                 which runs from 0 to {length} (tolerance {tolerance})"
            )));
        }
        let station = axial.clamp(0.0, length);
        let slot = self
            .stations
            .partition_point(|&start| start <= station)
            .clamp(1, self.elements.len())
            - 1;
        let [from, to] = [self.stations[slot], self.stations[slot + 1]];
        let fraction = (station - from) / (to - from);
        let [start, end] = forces[self.elements[slot] as usize];
        let here = start.interpolate(end, fraction);
        let stress = self
            .section
            .stress_at(&here, [along_y, along_z], tolerance)
            .map_err(|error| match error {
                FemError::Beam { reason } => beam_error(format!("vertex {vertex}: {reason}")),
                other => other,
            })?;
        Ok(SurfacePoint {
            axial,
            section: [along_y, along_z],
            stress,
        })
    }
}

/// Each display vertex's share of a beam region's `volume`, for the volume
/// statistics of a field drawn on the display tessellation
/// ([`crate::weighted_percentiles`]): the volume is spread over the surface
/// by area, a triangle's share split equally among its corners. The beam's
/// stress peaks on its surface, where the vertices lie, so the surface
/// stands for the volume behind it.
///
/// # Errors
/// [`FemError::Beam`] for positions or triangles not in triples, a triangle
/// on a vertex that does not exist, a non-finite coordinate, a volume that
/// is not positive, or a tessellation without area.
pub fn display_volume_shares(
    positions: &[f64],
    triangles: &[u32],
    volume: f64,
) -> Result<Vec<f64>, FemError> {
    if !positions.len().is_multiple_of(3) || !triangles.len().is_multiple_of(3) {
        return Err(beam_error(format!(
            "{} coordinates and {} triangle indices, which are not triples",
            positions.len(),
            triangles.len()
        )));
    }
    if !(volume.is_finite() && volume > 0.0) {
        return Err(beam_error(format!(
            "the beam's volume must be positive, got {volume}"
        )));
    }
    if let Some(&value) = positions.iter().find(|value| !value.is_finite()) {
        return Err(FemError::NonFinite {
            what: "a display tessellation vertex coordinate",
            value,
        });
    }
    let vertices = positions.as_chunks::<3>().0;
    if let Some(&vertex) = triangles
        .iter()
        .find(|&&vertex| vertex as usize >= vertices.len())
    {
        return Err(beam_error(format!(
            "a display triangle names vertex {vertex}, but there are {} vertices",
            vertices.len()
        )));
    }
    let mut shares = vec![0.0; vertices.len()];
    let mut total = 0.0;
    for triangle in triangles.as_chunks::<3>().0 {
        let [first, second, third] = triangle.map(|vertex| vertices[vertex as usize]);
        let normal = cross(sub(second, first), sub(third, first));
        let area = 0.5 * dot(normal, normal).sqrt();
        total += area;
        for &vertex in triangle {
            shares[vertex as usize] += area / 3.0;
        }
    }
    if total <= 0.0 {
        return Err(beam_error(
            "the display tessellation has no area to spread the beam's volume over".to_owned(),
        ));
    }
    let scale = volume / total;
    for share in &mut shares {
        *share *= scale;
    }
    Ok(shares)
}
