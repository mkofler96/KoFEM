// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The load of a body's own weight and inertia. Seen from a body that moves,
//! each part of its material is pulled by ρ·b with b = g − a: gravity less the
//! acceleration of that point (d'Alembert). For a rigid motion `b` is linear
//! in the position, so a value at the origin and a gradient give all of it.
//! The equivalent nodal forces are
//!
//! ```text
//! f_a = ∫ N_a·ρ·b dV
//! ```
//!
//! They add to the mechanical load vector.

use crate::element::degree_three_points;
use crate::error::FemError;
use crate::mesh::TetMesh;
use crate::piece::{PieceGeometry, PiecePoint, PieceRef};

/// What the material of a rigidly moving body feels: `b(x) = at_origin +
/// gradient·x`, the gradient row by row.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RigidAcceleration {
    pub at_origin: [f64; 3],
    pub gradient: [f64; 9],
}

impl RigidAcceleration {
    fn at(&self, point: &[f64; 3]) -> [f64; 3] {
        std::array::from_fn(|row| {
            self.at_origin[row]
                + (0..3)
                    .map(|column| self.gradient[3 * row + column] * point[column])
                    .sum::<f64>()
        })
    }
}

/// Points and weights (times the volume scale) that integrate a shape
/// function times a linear field: of degree three on a quadratic tetrahedron,
/// and within the stiffness rule on a hexahedron.
fn load_points(piece: &PieceRef<'_>) -> Vec<(PiecePoint, f64)> {
    match piece.geometry {
        PieceGeometry::Tetrahedron(_) => {
            let volume = piece.volume();
            degree_three_points()
                .into_iter()
                .map(|(local, fraction)| (PiecePoint::Tetrahedron(local), fraction * volume))
                .collect()
        }
        PieceGeometry::Hexahedron(_) => piece
            .stiffness_points()
            .into_iter()
            .map(|(point, _, weight)| (point, weight))
            .collect(),
    }
}

/// Equivalent nodal forces of the bodies' own weight and inertia, 3 per node
/// like a force vector. `density` is given per element, tets first, then
/// hexes.
///
/// # Errors
/// [`FemError::DensityCount`] unless `density` has one value per element, and
/// [`FemError::NonFinite`] for a value that is not finite.
pub fn body_load(
    mesh: &TetMesh,
    density: &[f64],
    acceleration: &RigidAcceleration,
) -> Result<Vec<f64>, FemError> {
    if density.len() != mesh.element_count() {
        return Err(FemError::DensityCount {
            count: density.len(),
            elements: mesh.element_count(),
        });
    }
    for (what, values) in [
        ("a density", density),
        ("an acceleration", &acceleration.at_origin[..]),
        ("an acceleration gradient", &acceleration.gradient[..]),
    ] {
        if let Some(&value) = values.iter().find(|value| !value.is_finite()) {
            return Err(FemError::NonFinite { what, value });
        }
    }
    // Linear in the position, so the shape functions carry it exactly.
    let field: Vec<f64> = mesh
        .node_coordinates()
        .iter()
        .flat_map(|point| acceleration.at(point))
        .collect();
    let mut forces = vec![0.0; mesh.dof_count()];
    for (element, &density) in density.iter().enumerate() {
        for piece in mesh.pieces(element) {
            let local = piece.local_values(&field, 3);
            let mut piece_forces = vec![0.0; 3 * piece.nodes.len()];
            for (point, weight) in load_points(&piece) {
                let shape = piece.shape_values(point);
                let mut pull = [0.0; 3];
                for (value, nodal) in shape.iter().zip(local.as_chunks::<3>().0) {
                    for axis in 0..3 {
                        pull[axis] += value * nodal[axis];
                    }
                }
                for (value, force) in shape.iter().zip(piece_forces.as_chunks_mut::<3>().0) {
                    for axis in 0..3 {
                        force[axis] += density * weight * value * pull[axis];
                    }
                }
            }
            piece.fold_rows(&mut piece_forces, 3);
            for (&node, force) in piece.nodes.iter().zip(piece_forces.as_chunks::<3>().0) {
                for (axis, component) in force.iter().enumerate() {
                    forces[3 * node as usize + axis] += component;
                }
            }
        }
    }
    Ok(forces)
}
