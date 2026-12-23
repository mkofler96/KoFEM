// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! How much too stiff a solved wall of linear tetrahedra is (KOF-665).
//!
//! A four-node tetrahedron has constant strain, so it cannot carry a strain
//! that varies through a wall's thickness: "the element tends to be too stiff
//! in bending, e.g. for slender beams or thin plates under bending" (G. Dhondt,
//! `CalculiX` `CrunchiX` USER'S MANUAL version 2.21, §6.2.6 "Four-node tetrahedral
//! element (C3D4 and F3D4)", p. 99, <http://www.dhondt.de/ccx_2.21.pdf>).
//! Stretching a wall in its plane, or shearing it, it carries exactly. So
//! whether a wall with few elements through it spoils the result depends on
//! how much it bends under the load, which only the solve tells.
//!
//! The estimate splits the strain on a wall's two faces into a membrane part
//! `ε_m`, their mean, and a bending part `ε_b`, half their difference. With
//! the strain linear through the thickness `t`, `ε(z) = ε_m + ε_b·2z/t`, the
//! plane-stress energy density `w` integrates to `t·w(ε_m)` per area for the
//! membrane and `(t/3)·w(ε_b)` for bending. A wall with `n` linear elements
//! through it bends `r(n)` as far as it should ([`linear_tet_bending_ratio`]);
//! the work of a load scales with its deflection, so the converged solve would
//! hold `U_b·(1 − r)/r` more bending energy than the `U_b` this one shows.
//! Against the model's strain energy plus that, it is how far the compliance
//! falls short. On the cantilever plate of `tests/wall_bending.rs` the
//! estimate is within 0.03 of the shortfall at three and four elements
//! through, and low at one or two, where it is still far over the bar the
//! thin-wall check warns at.

use crate::element::tet4_gradients;
use crate::error::FemError;
use crate::grid::SpatialGrid;
use crate::mesh::{cross, dot, sub};

/// The constant `c` of [`linear_tet_bending_ratio`], fitted to the
/// cantilever plate of `tests/wall_bending.rs`: Kuhn-split cubes, 1 to 6
/// through a 60×12×3 mm plate, against quadratic tetrahedra, fit within ±0.2.
pub const LINEAR_TET_LOCKING: f64 = 4.1;

/// How far a wall of linear tetrahedra, `elements_through` of them across its
/// thickness, bends under a load, as a share of the converged deflection:
/// `n² / (n² + c)`: a parasitic stiffness that falls with the square of the
/// elements through the wall, with `c` measured ([`LINEAR_TET_LOCKING`]).
#[must_use]
pub fn linear_tet_bending_ratio(elements_through: f64) -> f64 {
    let squared = elements_through * elements_through;
    squared / (squared + LINEAR_TET_LOCKING)
}

/// One wall: the surface triangles of its two opposite faces, how thick it
/// is, and its material.
pub struct WallFaces<'a> {
    pub face: &'a [[u32; 3]],
    pub partner: &'a [[u32; 3]],
    /// mm.
    pub thickness: f64,
    pub young: f64,
    pub poisson: f64,
}

/// What a solved wall holds and lacks.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct WallBending {
    /// Linear elements across the thickness: the thickness over the mean
    /// edge of the face's triangles.
    pub elements_through: f64,
    /// The wall's strain energy in bending, and in stretching and in-plane
    /// shear, from its face strains.
    pub bending_energy: f64,
    pub membrane_energy: f64,
    /// The bending energy the converged solve would hold beyond this one.
    pub missing_energy: f64,
}

fn wall_error(reason: impl Into<String>) -> FemError {
    FemError::WallBendingInput {
        reason: reason.into(),
    }
}

fn point(vertices: &[[f64; 3]], vertex: u32) -> Result<[f64; 3], FemError> {
    vertices
        .get(vertex as usize)
        .copied()
        .ok_or_else(|| wall_error(format!("vertex {vertex} is not in the mesh")))
}

fn displacement(displacements: &[f64], vertex: u32) -> [f64; 3] {
    let at = 3 * vertex as usize;
    [
        displacements[at],
        displacements[at + 1],
        displacements[at + 2],
    ]
}

type Tensor = [[f64; 3]; 3];

/// The strain of a triangle's own plane, its centroid and its area. The
/// displacement gradient along the surface is projected on the tangent plane
/// both sides, so the face's rotation and its normal stretch drop out.
fn surface_strain(
    vertices: &[[f64; 3]],
    displacements: &[f64],
    triangle: [u32; 3],
) -> Result<(Tensor, [f64; 3], f64), FemError> {
    let corners = [
        point(vertices, triangle[0])?,
        point(vertices, triangle[1])?,
        point(vertices, triangle[2])?,
    ];
    let normal = cross(sub(corners[1], corners[0]), sub(corners[2], corners[0]));
    let twice_area = dot(normal, normal).sqrt();
    if twice_area.partial_cmp(&0.0) != Some(std::cmp::Ordering::Greater) {
        return Err(wall_error(format!("triangle {triangle:?} has no area")));
    }
    let unit = normal.map(|component| component / twice_area);
    // ∇N_i = n × (x_k − x_j) / 2A over the corners (i, j, k) in turn.
    let mut gradient = [[0.0; 3]; 3];
    for (corner, &vertex) in triangle.iter().enumerate() {
        let (next, last) = ((corner + 1) % 3, (corner + 2) % 3);
        let shape =
            cross(unit, sub(corners[last], corners[next])).map(|component| component / twice_area);
        let moved = displacement(displacements, vertex);
        for (row, value) in gradient.iter_mut().zip(moved) {
            for (entry, slope) in row.iter_mut().zip(shape) {
                *entry += value * slope;
            }
        }
    }
    let tangent =
        |row: usize, column: usize| f64::from(u8::from(row == column)) - unit[row] * unit[column];
    let mut projected = [[0.0; 3]; 3];
    for (row, line) in projected.iter_mut().enumerate() {
        for (column, entry) in line.iter_mut().enumerate() {
            for (inner, gradient_row) in gradient.iter().enumerate() {
                for (outer, value) in gradient_row.iter().enumerate() {
                    *entry += tangent(row, inner) * value * tangent(outer, column);
                }
            }
        }
    }
    let strain = std::array::from_fn(|row| {
        std::array::from_fn(|column| f64::midpoint(projected[row][column], projected[column][row]))
    });
    let centroid =
        std::array::from_fn(|axis| (corners[0][axis] + corners[1][axis] + corners[2][axis]) / 3.0);
    Ok((strain, centroid, 0.5 * twice_area))
}

/// Plane-stress strain energy per volume of a surface strain:
/// `½·E/(1 − ν²)·((1 − ν)·ε:ε + ν·(tr ε)²)`.
fn plane_stress_density(strain: &Tensor, young: f64, poisson: f64) -> f64 {
    let contracted: f64 = strain.iter().flatten().map(|value| value * value).sum();
    let trace = strain[0][0] + strain[1][1] + strain[2][2];
    0.5 * young / (1.0 - poisson * poisson)
        * ((1.0 - poisson) * contracted + poisson * trace * trace)
}

fn squared_distance(from: [f64; 3], to: [f64; 3]) -> f64 {
    let gap = sub(to, from);
    dot(gap, gap)
}

/// The index of the centroid in `grid` (cell `cell`) nearest `point`.
fn nearest(
    grid: &SpatialGrid,
    centroids: &[[f64; 3]],
    cell: f64,
    point: [f64; 3],
) -> Option<usize> {
    let outermost = grid.outermost_ring(point)?;
    let mut best: Option<(usize, f64)> = None;
    for ring in 0..=outermost {
        // Every centroid in a farther ring is at least `ring` cells away.
        #[allow(
            clippy::cast_precision_loss,
            reason = "a ring count of a few cells is exact in f64"
        )]
        let reach = ring as f64 * cell;
        if best.is_some_and(|(_, distance)| distance <= reach * reach) {
            break;
        }
        for candidate in grid.candidates(point, ring, ring) {
            let distance = squared_distance(point, centroids[candidate]);
            if best.is_none_or(|(_, closest)| distance < closest) {
                best = Some((candidate, distance));
            }
        }
    }
    best.map(|(index, _)| index)
}

fn check_material(young: f64, poisson: f64) -> Result<(), FemError> {
    if young.is_finite() && young > 0.0 && poisson > -1.0 && poisson < 0.5 {
        return Ok(());
    }
    Err(wall_error(format!(
        "E = {young}, ν = {poisson} is not a valid material"
    )))
}

/// The bending and membrane energy of a solved wall, and the bending energy
/// its linear elements miss. Each triangle of the face is paired with the
/// nearest triangle of the partner face.
///
/// # Errors
/// A displacement array that is not three per vertex, a face without
/// triangles, a triangle with no area or outside the mesh, a thickness that
/// is not positive, or a material that is not valid.
pub fn wall_bending(
    vertices: &[[f64; 3]],
    displacements: &[f64],
    wall: &WallFaces<'_>,
) -> Result<WallBending, FemError> {
    if displacements.len() != 3 * vertices.len() {
        return Err(wall_error(format!(
            "{} displacement values for {} vertices",
            displacements.len(),
            vertices.len()
        )));
    }
    if !(wall.thickness.is_finite() && wall.thickness > 0.0) {
        return Err(wall_error(format!(
            "the wall thickness {} is not positive",
            wall.thickness
        )));
    }
    check_material(wall.young, wall.poisson)?;
    if wall.face.is_empty() || wall.partner.is_empty() {
        return Err(wall_error("a wall face has no triangles"));
    }
    let partner = wall
        .partner
        .iter()
        .map(|&triangle| surface_strain(vertices, displacements, triangle))
        .collect::<Result<Vec<_>, _>>()?;
    let centroids: Vec<[f64; 3]> = partner.iter().map(|(_, centroid, _)| *centroid).collect();
    let grid = SpatialGrid::new(0..centroids.len(), |index| centroids[index], wall.thickness)
        .map_err(|error| wall_error(error.to_string()))?;

    let mut edges = 0.0;
    let mut edge_count = 0.0;
    let (mut bending, mut membrane) = (0.0, 0.0);
    for &triangle in wall.face {
        for corner in 0..3 {
            let from = point(vertices, triangle[corner])?;
            let to = point(vertices, triangle[(corner + 1) % 3])?;
            edges += squared_distance(from, to).sqrt();
            edge_count += 1.0;
        }
        let (strain, centroid, area) = surface_strain(vertices, displacements, triangle)?;
        let opposite = nearest(&grid, &centroids, wall.thickness, centroid)
            .ok_or_else(|| wall_error("the partner face has no triangles"))?;
        let other = &partner[opposite].0;
        let mean: Tensor = std::array::from_fn(|row| {
            std::array::from_fn(|column| f64::midpoint(strain[row][column], other[row][column]))
        });
        let half_difference: Tensor = std::array::from_fn(|row| {
            std::array::from_fn(|column| 0.5 * (strain[row][column] - other[row][column]))
        });
        membrane += area * wall.thickness * plane_stress_density(&mean, wall.young, wall.poisson);
        bending += area * wall.thickness / 3.0
            * plane_stress_density(&half_difference, wall.young, wall.poisson);
    }
    let elements_through = wall.thickness / (edges / edge_count);
    let ratio = linear_tet_bending_ratio(elements_through);
    Ok(WallBending {
        elements_through,
        bending_energy: bending,
        membrane_energy: membrane,
        missing_energy: bending * (1.0 - ratio) / ratio,
    })
}

/// What a tetrahedron's strain energy depends on besides its strain.
#[derive(Debug, Clone, Copy)]
pub struct TetMaterial {
    pub young: f64,
    pub poisson: f64,
    /// The free thermal strain α·ΔT at the tetrahedron's centre; 0 without a
    /// temperature change.
    pub thermal_strain: f64,
}

/// The strain energy `½·∫ (ε − ε_th):C:(ε − ε_th) dV` of a displacement field
/// over linear tetrahedra, where `ε_th = α·ΔT·I` is the free thermal strain
/// the solve subtracts too ([`crate::thermal_load`]): free expansion stores
/// no energy.
///
/// # Errors
/// A displacement array that is not three per vertex, a material per
/// tetrahedron that does not match or is not valid, or a tetrahedron outside
/// the mesh.
pub fn solid_strain_energy(
    vertices: &[[f64; 3]],
    displacements: &[f64],
    tets: &[[u32; 4]],
    materials: &[TetMaterial],
) -> Result<f64, FemError> {
    if displacements.len() != 3 * vertices.len() {
        return Err(wall_error(format!(
            "{} displacement values for {} vertices",
            displacements.len(),
            vertices.len()
        )));
    }
    if materials.len() != tets.len() {
        return Err(wall_error(format!(
            "{} materials for {} tetrahedra",
            materials.len(),
            tets.len()
        )));
    }
    let mut energy = 0.0;
    for (tet, material) in tets.iter().zip(materials) {
        let &TetMaterial {
            young,
            poisson,
            thermal_strain,
        } = material;
        check_material(young, poisson)?;
        if !thermal_strain.is_finite() {
            return Err(wall_error(format!("a thermal strain of {thermal_strain}")));
        }
        let corners = [
            point(vertices, tet[0])?,
            point(vertices, tet[1])?,
            point(vertices, tet[2])?,
            point(vertices, tet[3])?,
        ];
        let (gradients, volume) = tet4_gradients(&corners);
        let mut gradient = [[0.0; 3]; 3];
        for (&vertex, shape) in tet.iter().zip(gradients) {
            let moved = displacement(displacements, vertex);
            for (row, value) in gradient.iter_mut().zip(moved) {
                for (entry, slope) in row.iter_mut().zip(shape) {
                    *entry += value * slope;
                }
            }
        }
        let mut strain: Tensor = std::array::from_fn(|row| {
            std::array::from_fn(|column| {
                f64::midpoint(gradient[row][column], gradient[column][row])
            })
        });
        for (axis, row) in strain.iter_mut().enumerate() {
            row[axis] -= thermal_strain;
        }
        let shear = young / (2.0 * (1.0 + poisson));
        let lame = young * poisson / ((1.0 + poisson) * (1.0 - 2.0 * poisson));
        let contracted: f64 = strain.iter().flatten().map(|value| value * value).sum();
        let trace = strain[0][0] + strain[1][1] + strain[2][2];
        energy += volume * (shear * contracted + 0.5 * lame * trace * trace);
    }
    Ok(energy)
}
