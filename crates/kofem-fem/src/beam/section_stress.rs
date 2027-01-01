// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The stress at a point (y, z) of a beam section from the section forces
//! there, on the section's triangle mesh.
//!
//! * Normal stress, linear over the section: σx = N/A + a·y + b·z with a, b
//!   from My = ∫z σ dA and Mz = −∫y σ dA about the centroid,
//!   a = −(Mz·Iy + My·Iyz)/D and b = (My·Iz + Mz·Iyz)/D, D = Iy·Iz − Iyz².
//!   It is the bending formula about the principal axes written in (y, z),
//!   so it holds for unsymmetric sections too (Euler–Bernoulli beam theory;
//!   C. A. Felippa, *Introduction to Finite Element Methods*, University of
//!   Colorado, <https://www.colorado.edu/engineering/CAS/courses.d/IFEM.d/>).
//! * Shear stress from the torque, Saint-Venant torsion with the section's
//!   warping function ω: τxy = (T/J)(∂ω/∂y − z), τxz = (T/J)(∂ω/∂z + y).
//! * Shear stress from the shear forces, with Pilkey's shear functions Ψ and
//!   Φ: τ = Vy/Δs·(∇Ψ − ν/2·d) + Vz/Δs·(∇Φ − ν/2·h), Δs = 2(1 + ν)·D.
//!
//! The shear-force stresses are those of a force through the shear centre,
//! while the section forces act about the centroid (the beam axis), so the
//! torsion term takes the torque about the shear centre:
//! Ts = T + (yc − ys)·Vz − (zc − zs)·Vy, and the stresses integrate back to
//! the section forces about the centroid.
//!
//! Both shear formulas are those of R. van Leeuwen's *sectionproperties*
//! (MIT licence), theory pages
//! <https://sectionproperties.readthedocs.io/en/stable/user_guide/theory.html>
//! ("Cross-Section Stresses") and `analysis/fea.py` of version 3.10.2,
//! <https://github.com/robbievanleeuwen/section-properties>, with its x, y
//! as this module's y, z.
//! * von Mises: σv = √(σx² + 3(τxy² + τxz²)), the uniaxial stress plus pure
//!   shear case of the solid's von Mises stress, so beams and solids share
//!   one scale.

use crate::beam::cross_section::{
    cross_section_properties, point, shape, CrossSectionProperties, Pilkey, MAX_NODES, RULE,
};
use crate::beam::element::beam_error;
use crate::beam::section_forces::SectionForces;
use crate::beam::section_mesh::CrossSectionMesh;
use crate::beam::SecondMoments;
use crate::cg::CgSettings;
use crate::count::{count_as_f64, floor_index, index_as_u32};
use crate::error::FemError;
use crate::mesh::ElementOrder;

/// The stress at a point of a beam: σx along the beam axis and the shear
/// stresses τxy, τxz in the section, in megapascals.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PointStress {
    pub normal: f64,
    /// τxy, τxz.
    pub shear: [f64; 2],
    pub von_mises: f64,
}

/// A section's triangle mesh with its properties, ready to give the stress
/// at any point of the section.
#[derive(Debug, Clone)]
pub struct SectionStress {
    mesh: CrossSectionMesh,
    properties: CrossSectionProperties,
    poisson: f64,
    grid: Grid,
}

impl SectionStress {
    /// Solve the section's properties ([`cross_section_properties`]) for a
    /// material of Poisson's ratio `poisson`; the stress then uses the same
    /// ratio, so the shear functions and their loads match.
    ///
    /// # Errors
    /// As [`cross_section_properties`].
    pub fn new(
        mesh: CrossSectionMesh,
        poisson: f64,
        settings: CgSettings,
    ) -> Result<Self, FemError> {
        let properties = cross_section_properties(&mesh, poisson, settings)?;
        let grid = Grid::new(&mesh);
        Ok(Self {
            mesh,
            properties,
            poisson,
            grid,
        })
    }

    #[must_use]
    pub fn properties(&self) -> &CrossSectionProperties {
        &self.properties
    }

    /// The Poisson's ratio the properties were solved for.
    #[must_use]
    pub fn poisson(&self) -> f64 {
        self.poisson
    }

    pub(crate) fn mesh(&self) -> &CrossSectionMesh {
        &self.mesh
    }

    /// The nodal forces ∫ N·(σx, τxy, τxz) dA of the stress under `forces`,
    /// per node of the section's mesh, with the shape functions N of
    /// `orders[t]` on triangle t: linear ones load its corners only. The
    /// stress is at most quadratic on a triangle, so the integration rule is
    /// exact.
    pub(crate) fn nodal_forces(
        &self,
        forces: &SectionForces,
        orders: &[ElementOrder],
    ) -> Vec<[f64; 3]> {
        let mut nodal = vec![[0.0; 3]; self.mesh.node_count()];
        for (triangle, &order) in orders.iter().enumerate() {
            let [first, second, third] = self.corners(triangle);
            let area = 0.5
                * ((second[0] - first[0]) * (third[1] - first[1])
                    - (second[1] - first[1]) * (third[0] - first[0]))
                    .abs();
            for (area_coordinates, weight) in RULE {
                let stress = self.stress_in(
                    forces,
                    Located {
                        triangle,
                        area_coordinates,
                    },
                );
                let traction = [stress.normal, stress.shear[0], stress.shear[1]];
                let (count, values, _) = shape(order, area_coordinates);
                for (&node, value) in self
                    .mesh
                    .element_nodes(triangle)
                    .iter()
                    .zip(values)
                    .take(count)
                {
                    for (sum, component) in nodal[node as usize].iter_mut().zip(traction) {
                        *sum += area * weight * value * component;
                    }
                }
            }
        }
        nodal
    }

    /// The stress under `forces` at `at`, (y, z) from the centroid in the
    /// section's axes. A point within `tolerance` (a length, ≥ 0) of the
    /// section's mesh is evaluated at the nearest point of the mesh: a
    /// curved edge drawn by other chords than the mesh's lies that close.
    ///
    /// # Errors
    /// [`FemError::NonFinite`] for a coordinate, force or tolerance that is
    /// not finite; [`FemError::Beam`] for a negative tolerance or a point
    /// further than `tolerance` outside the section.
    pub fn stress_at(
        &self,
        forces: &SectionForces,
        at: [f64; 2],
        tolerance: f64,
    ) -> Result<PointStress, FemError> {
        check_finite(forces, at, tolerance)?;
        let [y0, z0] = self.properties.centroid;
        let target = [at[0] + y0, at[1] + z0];
        let found = self.nearest(target, tolerance);
        if found.is_empty() {
            return Err(beam_error(format!(
                "the point (y, z) = ({}, {}) lies outside the section, further than {tolerance} \
                 from it",
                at[0], at[1]
            )));
        }
        // The gradients of the warping and shear functions jump between
        // triangles, so on an edge or vertex they share, each gives its own
        // shear stress; their mean makes the stress there one value.
        let share = 1.0 / count_as_f64(found.len());
        let mut mean = PointStress {
            normal: 0.0,
            shear: [0.0; 2],
            von_mises: 0.0,
        };
        for located in found {
            let stress = self.stress_in(forces, located);
            mean.normal += share * stress.normal;
            mean.shear[0] += share * stress.shear[0];
            mean.shear[1] += share * stress.shear[1];
        }
        mean.von_mises = von_mises(mean.normal, mean.shear);
        Ok(mean)
    }

    /// The triangles nearest `target` (mesh coordinates), within `tolerance`
    /// and within round-off of each other, each with the area coordinates of
    /// its point nearest `target`.
    fn nearest(&self, target: [f64; 2], tolerance: f64) -> Vec<Located> {
        let measured: Vec<(f64, Located)> = self
            .grid
            .candidates(target, tolerance)
            .into_iter()
            .map(|triangle| {
                let (distance, area_coordinates) =
                    nearest_in_triangle(self.corners(triangle as usize), target);
                (
                    distance,
                    Located {
                        triangle: triangle as usize,
                        area_coordinates,
                    },
                )
            })
            .filter(|(distance, _)| *distance <= tolerance)
            .collect();
        let least = measured
            .iter()
            .map(|(distance, _)| *distance)
            .fold(f64::INFINITY, f64::min);
        let tie = least + ROUND_OFF * self.grid.span;
        measured
            .into_iter()
            .filter(|(distance, _)| *distance <= tie)
            .map(|(_, located)| located)
            .collect()
    }

    fn corners(&self, triangle: usize) -> [[f64; 2]; 3] {
        let nodes = self.mesh.element_nodes(triangle);
        [0, 1, 2].map(|corner| self.mesh.node_coordinates()[nodes[corner] as usize])
    }

    fn stress_in(&self, forces: &SectionForces, found: Located) -> PointStress {
        let properties = &self.properties;
        let nodes = self.mesh.element_nodes(found.triangle);
        let mut coordinates = [[0.0; 2]; MAX_NODES];
        for (slot, &node) in coordinates.iter_mut().zip(nodes) {
            *slot = self.mesh.node_coordinates()[node as usize];
        }
        let sample = point(self.mesh.order(), &coordinates, found.area_coordinates, 1.0);
        let gradient = |values: &[f64]| {
            let mut sum = [0.0; 2];
            for (local, &node) in nodes.iter().enumerate() {
                sum[0] += sample.gradient[local][0] * values[node as usize];
                sum[1] += sample.gradient[local][1] * values[node as usize];
            }
            sum
        };
        let [y0, z0] = properties.centroid;
        let position = [sample.position[0] - y0, sample.position[1] - z0];
        let [along_y, along_z] = position;

        let SecondMoments { iy, iz, iyz } = properties.second_moments;
        let determinant = iy * iz - iyz * iyz;
        let slope_y = -(forces.moment_z * iy + forces.moment_y * iyz) / determinant;
        let slope_z = (forces.moment_y * iz + forces.moment_z * iyz) / determinant;
        let normal = forces.axial / properties.area + slope_y * along_y + slope_z * along_z;

        // The shear functions carry a shear force through the shear centre,
        // but the section forces act about the centroid: the shear force's
        // moment about the shear centre adds to the torque that twists it.
        let [shear_centre_y, shear_centre_z] = properties.shear_centre;
        let torque_about_shear_centre = forces.torque + (y0 - shear_centre_y) * forces.shear_z
            - (z0 - shear_centre_z) * forces.shear_y;
        let twist = torque_about_shear_centre / properties.torsion_constant;
        let warping = gradient(&properties.warping);
        let mut shear = [
            twist * (warping[0] - along_z),
            twist * (warping[1] + along_y),
        ];

        let pilkey = Pilkey::new(properties.second_moments, self.poisson);
        let delta = pilkey.two_one_plus_nu * determinant;
        // Ψ for a shear force along y, Φ along z, each with its Pilkey term.
        let functions = [
            (
                forces.shear_y,
                gradient(&properties.shear_function_y),
                pilkey.psi_term(position),
            ),
            (
                forces.shear_z,
                gradient(&properties.shear_function_z),
                pilkey.phi_term(position),
            ),
        ];
        for (force, function_gradient, term) in functions {
            for axis in 0..2 {
                shear[axis] +=
                    force * (function_gradient[axis] - pilkey.half_nu * term[axis]) / delta;
            }
        }
        PointStress {
            normal,
            shear,
            von_mises: von_mises(normal, shear),
        }
    }
}

fn von_mises(normal: f64, shear: [f64; 2]) -> f64 {
    (normal * normal + 3.0 * (shear[0] * shear[0] + shear[1] * shear[1])).sqrt()
}

/// Relative to the section's extent: distances to triangles closer than
/// this differ by round-off only, so the point lies on all of them.
const ROUND_OFF: f64 = 1e-9;

fn check_finite(forces: &SectionForces, at: [f64; 2], tolerance: f64) -> Result<(), FemError> {
    let values = [
        forces.axial,
        forces.shear_y,
        forces.shear_z,
        forces.torque,
        forces.moment_y,
        forces.moment_z,
        at[0],
        at[1],
        tolerance,
    ];
    if let Some(&value) = values.iter().find(|value| !value.is_finite()) {
        return Err(FemError::NonFinite {
            what: "a section force, section point or tolerance",
            value,
        });
    }
    if tolerance < 0.0 {
        return Err(beam_error(format!(
            "the tolerance must not be negative, got {tolerance}"
        )));
    }
    Ok(())
}

/// A triangle of the section and area coordinates in it.
#[derive(Debug, Clone, Copy)]
struct Located {
    triangle: usize,
    area_coordinates: [f64; 3],
}

/// The distance from `target` to the triangle with `corners`, and the area
/// coordinates of the triangle's point nearest it (`target` itself inside).
fn nearest_in_triangle(corners: [[f64; 2]; 3], target: [f64; 2]) -> (f64, [f64; 3]) {
    let [first, second, third] = corners;
    let edge_1 = [second[0] - first[0], second[1] - first[1]];
    let edge_2 = [third[0] - first[0], third[1] - first[1]];
    let offset = [target[0] - first[0], target[1] - first[1]];
    let determinant = edge_1[0] * edge_2[1] - edge_1[1] * edge_2[0];
    let l2 = (offset[0] * edge_2[1] - offset[1] * edge_2[0]) / determinant;
    let l3 = (edge_1[0] * offset[1] - edge_1[1] * offset[0]) / determinant;
    let l1 = 1.0 - l2 - l3;
    if l1 >= 0.0 && l2 >= 0.0 && l3 >= 0.0 {
        return (0.0, [l1, l2, l3]);
    }
    // Outside: the nearest point lies on an edge, a share of the way
    // from an edge's first corner to its second.
    let mut best = (f64::INFINITY, [0.0; 3]);
    for (first_corner, second_corner) in [(0, 1), (1, 2), (2, 0)] {
        let [from, to] = [corners[first_corner], corners[second_corner]];
        let along = [to[0] - from[0], to[1] - from[1]];
        let to_target = [target[0] - from[0], target[1] - from[1]];
        let share = ((along[0] * to_target[0] + along[1] * to_target[1])
            / (along[0] * along[0] + along[1] * along[1]))
            .clamp(0.0, 1.0);
        let gap = [
            to_target[0] - share * along[0],
            to_target[1] - share * along[1],
        ];
        let distance = gap[0].hypot(gap[1]);
        if distance < best.0 {
            let mut area_coordinates = [0.0; 3];
            area_coordinates[first_corner] = 1.0 - share;
            area_coordinates[second_corner] = share;
            best = (distance, area_coordinates);
        }
    }
    best
}

/// Buckets of a uniform grid over the section, each listing the triangles
/// whose bounding box overlaps it, so a point is looked up among its
/// neighbours instead of among every triangle.
#[derive(Debug, Clone)]
struct Grid {
    origin: [f64; 2],
    /// The larger side of the section's bounding box.
    span: f64,
    /// Bucket size along y and z.
    cell: [f64; 2],
    /// Buckets along each axis.
    side: usize,
    buckets: Vec<Vec<u32>>,
}

impl Grid {
    fn new(mesh: &CrossSectionMesh) -> Self {
        let vertices = &mesh.node_coordinates()[..mesh.vertex_count()];
        let mut low = [f64::INFINITY; 2];
        let mut high = [f64::NEG_INFINITY; 2];
        for vertex in vertices {
            for axis in 0..2 {
                low[axis] = low[axis].min(vertex[axis]);
                high[axis] = high[axis].max(vertex[axis]);
            }
        }
        // About one triangle per bucket. The triangles have area, so the
        // section extends along both axes.
        let side = mesh.triangle_count().isqrt() + 1;
        let cell = [0, 1].map(|axis| (high[axis] - low[axis]) / count_as_f64(side));
        let mut grid = Self {
            origin: low,
            span: (high[0] - low[0]).max(high[1] - low[1]),
            cell,
            side,
            buckets: vec![Vec::new(); side * side],
        };
        for triangle in 0..mesh.triangle_count() {
            let nodes = mesh.element_nodes(triangle);
            let corners = [0, 1, 2].map(|corner| mesh.node_coordinates()[nodes[corner] as usize]);
            let bound = |pick: fn(f64, f64) -> f64, start: f64| {
                [0, 1].map(|axis| corners.iter().map(|corner| corner[axis]).fold(start, pick))
            };
            let lower = bound(f64::min, f64::INFINITY);
            let upper = bound(f64::max, f64::NEG_INFINITY);
            for bucket in grid.buckets_over(lower, upper) {
                grid.buckets[bucket].push(index_as_u32(triangle));
            }
        }
        grid
    }

    /// The bucket along `axis` that holds `value`, the nearest edge bucket
    /// for a value off the grid.
    fn index(&self, value: f64, axis: usize) -> usize {
        floor_index((value - self.origin[axis]) / self.cell[axis], self.side - 1)
    }

    /// The buckets that the box from `lower` to `upper` overlaps, limited to
    /// the grid.
    fn buckets_over(&self, lower: [f64; 2], upper: [f64; 2]) -> Vec<usize> {
        let columns = self.index(lower[0], 0)..=self.index(upper[0], 0);
        let rows = self.index(lower[1], 1)..=self.index(upper[1], 1);
        rows.flat_map(|row| columns.clone().map(move |column| row * self.side + column))
            .collect()
    }

    /// The triangles whose bounding box may lie within `tolerance` of
    /// `target`, each once.
    fn candidates(&self, target: [f64; 2], tolerance: f64) -> Vec<u32> {
        let lower = [target[0] - tolerance, target[1] - tolerance];
        let upper = [target[0] + tolerance, target[1] + tolerance];
        let mut found: Vec<u32> = self
            .buckets_over(lower, upper)
            .into_iter()
            .flat_map(|bucket| self.buckets[bucket].iter().copied())
            .collect();
        found.sort_unstable();
        found.dedup();
        found
    }
}
