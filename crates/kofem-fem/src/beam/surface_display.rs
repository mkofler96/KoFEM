// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A beam region drawn as its own shape (KOF-552): the displacement and the
//! stress tensor at each vertex of its CAD shape, from a solved beam.
//!
//! The stress is the section stress under the section forces at the
//! vertex's axial position ([`BeamRegion::surface_stress`]): σx and the
//! shear stresses τxy, τxz in the beam's axes, the other components zero,
//! turned into global axes. The displacement moves the section rigidly with
//! the axis, u + θ × r for the vertex's offset r from the axis, with u and θ
//! linear between the axis nodes; the beam element's own deflection between
//! its nodes is left out of the drawing.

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
pub struct BeamSurfaceInput<'a> {
    /// x,y,z of its axis nodes, from one end to the other.
    pub axis_points: &'a [f64],
    /// The mesh of an end face (x,y,z per vertex, three indices per triangle).
    pub section_vertices: &'a [f64],
    pub section_triangles: &'a [u32],
    pub young: f64,
    pub poisson: f64,
    /// u, v, w, θx, θy, θz per axis node.
    pub dofs: &'a [f64],
    /// x,y,z of the vertices to evaluate.
    pub positions: &'a [f64],
    /// How far (a length) a vertex may lie outside the beam.
    pub tolerance: f64,
}

/// What a vertex of the region's shape shows.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SurfaceDisplay {
    pub displacement: [f64; 3],
    /// σxx, σyy, σzz, τxy, τyz, τzx in global axes.
    pub stress: [f64; 6],
}

/// The displacement and stress at each of `input.positions`.
///
/// # Errors
/// [`FemError::Beam`] for fewer than two axis nodes, dofs that are not six
/// per axis node, or a vertex outside the beam; the errors of the section
/// mesh, the section properties and the beam mesh.
pub fn beam_surface(
    input: &BeamSurfaceInput,
    settings: CgSettings,
) -> Result<Vec<SurfaceDisplay>, FemError> {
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
    let beam_axes = [axis, planar.section_y, planar.section_z];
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
    let forces = beam_section_forces(&mesh, input.dofs)?;
    let all: Vec<u32> = (0..count).map(index_as_u32).collect();
    let region = BeamRegion::new(&mesh, &all, &section)?;
    let surface = region.surface_stress(&forces, input.positions, input.tolerance)?;

    let stations: Vec<f64> = points
        .iter()
        .map(|&point| dot(sub(point, first), axis))
        .collect();
    let nodes = input.dofs.as_chunks::<BEAM_NODE_DOFS>().0;
    Ok(surface
        .iter()
        .zip(input.positions.as_chunks::<3>().0)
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
        .collect())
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
