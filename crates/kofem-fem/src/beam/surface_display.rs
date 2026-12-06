// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A beam region drawn as its own shape (KOF-552): its section mesh swept
//! along the axis, with the displacement and the stress tensor at each
//! vertex, from a solved beam.
//!
//! The CAD display tessellation of a prism has vertices only on the edges
//! of its faces, so its side faces would interpolate between the extreme
//! fibres and never show the neutral axis. The sweep puts a vertex at every
//! boundary vertex of the section mesh at every axis node, where the
//! section forces the drawing interpolates are the element's own.
//!
//! The stress is the section stress under the section forces at the
//! vertex's axial position ([`BeamRegion::surface_stress`]): σx and the
//! shear stresses τxy, τxz in the beam's axes, the other components zero,
//! turned into global axes. The displacement moves the section rigidly with
//! the axis, u + θ × r for the vertex's offset r from the axis, with u and θ
//! linear between the axis nodes; the beam element's own deflection between
//! its nodes is left out of the drawing.

use std::collections::HashMap;

use crate::beam::element::beam_error;
use crate::beam::face_section::planar_section;
use crate::beam::mesh::BeamMesh;
use crate::beam::section_forces::beam_section_forces;
use crate::beam::section_stress::SectionStress;
use crate::beam::solve::BEAM_NODE_DOFS;
use crate::beam::surface_stress::BeamRegion;
use crate::beam::BeamSection;
use crate::cg::CgSettings;
use crate::count::index_as_u32;
use crate::error::FemError;
use crate::material::Isotropic;
use crate::mesh::{cross, dot, sub};

/// One straight beam region and its solution.
#[derive(Debug, Clone, Copy)]
pub struct SolvedBeam<'a> {
    /// x,y,z of its axis nodes, from one end to the other.
    pub axis_points: &'a [f64],
    /// The mesh of an end face (x,y,z per vertex, three indices per triangle).
    pub section_vertices: &'a [f64],
    pub section_triangles: &'a [u32],
    pub young: f64,
    pub poisson: f64,
    /// u, v, w, θx, θy, θz per axis node.
    pub dofs: &'a [f64],
}

/// What a vertex of the region's shape shows.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SurfaceDisplay {
    pub displacement: [f64; 3],
    /// σxx, σyy, σzz, τxy, τyz, τzx in global axes.
    pub stress: [f64; 6],
}

/// The drawn shape of a beam region: x,y,z per vertex, three vertex indices
/// per triangle wound outward, and what each vertex shows.
#[derive(Debug, Clone, PartialEq)]
pub struct BeamShape {
    pub positions: Vec<f64>,
    pub triangles: Vec<u32>,
    pub points: Vec<SurfaceDisplay>,
}

/// How far a swept vertex may lie outside the section, as a share of the
/// section's size: it sits on a section mesh vertex up to rounding.
const SWEEP_TOLERANCE: f64 = 1e-9;

/// The beam's section swept along its axis, closed by the end faces, with
/// the displacement and stress at each vertex.
///
/// # Errors
/// [`FemError::Beam`] for fewer than two axis nodes or dofs that are not six
/// per axis node; the errors of the section mesh, the section properties and
/// the beam mesh.
pub fn beam_shape(input: &SolvedBeam, settings: CgSettings) -> Result<BeamShape, FemError> {
    let AxisBeam {
        points,
        first,
        axis,
        length,
        axes: beam_axes,
        origin,
        section,
        mesh,
        stations,
    } = axis_beam(input, settings)?;
    let count = points.len() - 1;
    let forces = beam_section_forces(&mesh, input.dofs)?;
    let all: Vec<u32> = (0..count).map(index_as_u32).collect();
    let region = BeamRegion::new(&mesh, &all, &section)?;
    let (positions, triangles) = sweep(
        input.section_vertices,
        input.section_triangles,
        first,
        axis,
        &stations,
    );
    let size = input
        .section_vertices
        .as_chunks::<3>()
        .0
        .iter()
        .map(|&vertex| {
            let offset = sub(vertex, origin);
            dot(offset, offset).sqrt()
        })
        .fold(0.0, f64::max);
    let surface = region.surface_stress(&forces, &positions, SWEEP_TOLERANCE * size)?;
    let nodes = input.dofs.as_chunks::<BEAM_NODE_DOFS>().0;
    let points = surface
        .iter()
        .zip(positions.as_chunks::<3>().0)
        .map(|(point, &position)| {
            let axial = point.axial.clamp(0.0, length);
            let slot = stations
                .partition_point(|&start| start <= axial)
                .clamp(1, count)
                - 1;
            let fraction = (axial - stations[slot]) / (stations[slot + 1] - stations[slot]);
            let [before, after] = [nodes[slot], nodes[slot + 1]];
            let lerp = |k: usize| before[k] + fraction * (after[k] - before[k]);
            let on_axis: [f64; 3] = std::array::from_fn(|k| first[k] + axial * axis[k]);
            let offset = sub(position, on_axis);
            let turn = cross([lerp(3), lerp(4), lerp(5)], offset);
            SurfaceDisplay {
                displacement: std::array::from_fn(|k| lerp(k) + turn[k]),
                stress: global_stress(beam_axes, point.stress.normal, point.stress.shear),
            }
        })
        .collect();
    Ok(BeamShape {
        positions,
        triangles,
        points,
    })
}

/// A solved beam region as one beam mesh of its axis nodes, in the axes of
/// its section face.
pub(crate) struct AxisBeam<'a> {
    pub points: &'a [[f64; 3]],
    pub first: [f64; 3],
    /// Unit, from the first axis node to the last.
    pub axis: [f64; 3],
    pub length: f64,
    /// The axis, the section's y and z, as rows.
    pub axes: [[f64; 3]; 3],
    /// A point of the section face.
    pub origin: [f64; 3],
    pub section: SectionStress,
    pub mesh: BeamMesh,
    /// Each axis node's distance along `axis` from the first.
    pub stations: Vec<f64>,
}

/// `input` checked and built into its beam mesh.
///
/// # Errors
/// As [`beam_shape`].
pub(crate) fn axis_beam<'a>(
    input: &SolvedBeam<'a>,
    settings: CgSettings,
) -> Result<AxisBeam<'a>, FemError> {
    let (points, rest) = input.axis_points.as_chunks::<3>();
    if !rest.is_empty() || points.len() < 2 {
        return Err(beam_error(format!(
            "a beam axis needs at least two x,y,z nodes, got {} values",
            input.axis_points.len()
        )));
    }
    if input.dofs.len() != BEAM_NODE_DOFS * points.len() {
        return Err(beam_error(format!(
            "{} displacements for {} axis nodes, expected {} per node",
            input.dofs.len(),
            points.len(),
            BEAM_NODE_DOFS
        )));
    }
    let first = points[0];
    let span = sub(points[points.len() - 1], first);
    let length = dot(span, span).sqrt();
    if !(length.is_finite() && length > 0.0) {
        return Err(beam_error("the beam axis has no length".to_owned()));
    }
    let axis = span.map(|value| value / length);

    let planar = planar_section(input.section_vertices, input.section_triangles, axis)?;
    let section = SectionStress::new(planar.mesh, input.poisson, settings)?;
    let beam_section = BeamSection::from_properties(0, section.properties())?;
    let count = points.len() - 1;
    let elements: Vec<u32> = (0..count)
        .flat_map(|element| [index_as_u32(element), index_as_u32(element + 1)])
        .collect();
    let mesh = BeamMesh::new(
        input.axis_points,
        &elements,
        &planar.section_y.repeat(count),
        &vec![0; count],
        vec![beam_section],
        &vec![0; count],
        vec![Isotropic::new(0, input.young, input.poisson)?],
    )?;
    let stations = points
        .iter()
        .map(|&point| dot(sub(point, first), axis))
        .collect();
    Ok(AxisBeam {
        points,
        first,
        axis,
        length,
        axes: [axis, planar.section_y, planar.section_z],
        origin: planar.origin,
        section,
        mesh,
        stations,
    })
}

/// The face meshed by `section_triangles` swept along the unit `axis` from
/// `start` through `stations` (distances along it): a strip per boundary
/// edge of the mesh, each with its own vertices so a corner of the section
/// stays sharp in the shading, and the face itself at both ends.
fn sweep(
    section_vertices: &[f64],
    section_triangles: &[u32],
    start: [f64; 3],
    axis: [f64; 3],
    stations: &[f64],
) -> (Vec<f64>, Vec<u32>) {
    let vertices = section_vertices.as_chunks::<3>().0;
    let triangles = section_triangles.as_chunks::<3>().0;
    let at = |vertex: u32, station: f64| -> [f64; 3] {
        let point = vertices[vertex as usize];
        let shift = station - dot(sub(point, start), axis);
        std::array::from_fn(|k| point[k] + shift * axis[k])
    };
    let corner = |vertex: u32| vertices[vertex as usize];
    let edges = |triangle: [u32; 3]| {
        (0..3).map(move |side| {
            (
                [triangle[side], triangle[(side + 1) % 3]],
                triangle[(side + 2) % 3],
            )
        })
    };
    let key = |[from, to]: [u32; 2]| [from.min(to), from.max(to)];
    let mut uses = HashMap::<[u32; 2], usize>::new();
    for &triangle in triangles {
        for (edge, _) in edges(triangle) {
            *uses.entry(key(edge)).or_default() += 1;
        }
    }

    let mut positions = Vec::new();
    let mut indices = Vec::new();
    for &triangle in triangles {
        for (edge, opposite) in edges(triangle) {
            if uses[&key(edge)] != 1 {
                continue;
            }
            // Outward is away from the triangle's third vertex.
            let [from, to] = edge;
            let along = sub(corner(to), corner(from));
            let inward = sub(corner(opposite), corner(from));
            let [from, to] = if dot(cross(along, axis), inward) > 0.0 {
                [to, from]
            } else {
                [from, to]
            };
            let base = index_as_u32(positions.len() / 3);
            for &station in stations {
                positions.extend(at(from, station));
                positions.extend(at(to, station));
            }
            for slot in 0..stations.len() - 1 {
                let near = base + index_as_u32(2 * slot);
                let [low_from, low_to, high_from, high_to] = [near, near + 1, near + 2, near + 3];
                indices.extend([low_from, low_to, high_to, low_from, high_to, high_from]);
            }
        }
    }
    let ends = [(stations[0], -1.0), (stations[stations.len() - 1], 1.0)];
    for (station, facing) in ends {
        let base = index_as_u32(positions.len() / 3);
        for vertex in 0..vertices.len() {
            positions.extend(at(index_as_u32(vertex), station));
        }
        for &[first, second, third] in triangles {
            let normal = cross(
                sub(corner(second), corner(first)),
                sub(corner(third), corner(first)),
            );
            let [second, third] = if dot(normal, axis) * facing > 0.0 {
                [second, third]
            } else {
                [third, second]
            };
            indices.extend([base + first, base + second, base + third]);
        }
    }
    (positions, indices)
}

/// The tensor with σx = `normal` and τxy, τxz = `shear` in the beam axes
/// (rows of `axes`), in global axes: σ = Aᵀ S A.
fn global_stress(axes: [[f64; 3]; 3], normal: f64, shear: [f64; 2]) -> [f64; 6] {
    let local = [
        [normal, shear[0], shear[1]],
        [shear[0], 0.0, 0.0],
        [shear[1], 0.0, 0.0],
    ];
    let component = |i: usize, j: usize| {
        let mut sum = 0.0;
        for (row_axis, row) in axes.iter().zip(local) {
            for (column_axis, value) in axes.iter().zip(row) {
                sum += row_axis[i] * value * column_axis[j];
            }
        }
        sum
    };
    [
        component(0, 0),
        component(1, 1),
        component(2, 2),
        component(0, 1),
        component(1, 2),
        component(2, 0),
    ]
}
