// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The joint of a beam end to the face it is cut from: the beam's section
//! forces enter the face as the stresses they cause inside a beam.
//!
//! A section force has many tractions with the same resultant. The even one
//! of a distributing coupling (RBE3) is right for an axial force and close
//! for a solid section, but a torque or a shear force spread evenly over a
//! thin-walled face pushes the walls across their thickness. They fold, and
//! the joint gives far more than the tube it stands for, by an amount no
//! finer mesh removes. Inside a beam the same forces run along the walls:
//! Saint-Venant's torsion and Pilkey's shear stresses, which
//! [`SectionStress`] has for any section.
//!
//! So the joint gives node i of the face the force
//! `f_ki = ∫ Nᵢ tₖ dA` for a unit force or moment k at the beam's end, tₖ
//! being the stress vector of that section force. The beam's end follows by
//! the transpose: its DOF k is `Σᵢ f_ki · uᵢ`, the face's motion weighted by
//! the stress k does its work through. Forces and motions then do the same
//! work on both sides. Equating that work is the idea of the
//! mixed-dimensional couplings of R. W. `McCune`, C. G. Armstrong and
//! D. J. Robinson, "Mixed-dimensional coupling in finite element models",
//! IJNME 49 (2000) 725–750, a closed paper that no formula here is taken
//! from: the stresses are [`SectionStress`]'s, whose sources are open.
//!
//! The tractions have the resultant k exactly: the section's
//! functions are solved on the face's own triangles, and linear functions
//! are among the test functions of those solves. So a rigid motion of the
//! face is the same rigid motion of the beam's end.
//!
//! The face warps freely, as the beam element's section does: an open
//! section, whose held warping makes it stiffer in torsion, stays too soft.
//! The stresses are those far from any disturbance, so the section must end
//! where the solid beside it carries them too: a face on a thin plate, or one
//! close to a load or support that distorts a thin-walled section, does not.

use std::collections::HashMap;

use crate::beam::face_section::planar_section;
use crate::beam::section_forces::SectionForces;
use crate::beam::section_stress::SectionStress;
use crate::cg::{CgSettings, StoppingRule};
use crate::count::index_as_u32;
use crate::coupling::DOFS_PER_NODE;
use crate::error::FemError;
use crate::mesh::{cross, dot, sub, ElementOrder};

/// The section's functions are solved to round-off: the joint's resultants
/// are as exact as they are.
const SECTION_SETTINGS: CgSettings = CgSettings {
    relative_tolerance: 1e-12,
    max_iterations: 100_000,
    stopping: StoppingRule::ResidualNorm,
};

/// One triangle of the face: its corners, and on a quadratic mesh the nodes
/// on its edges 0–1, 1–2 and 2–0.
#[derive(Debug, Clone, Copy)]
pub(crate) struct JointTriangle {
    pub corners: [u32; 3],
    pub edge_nodes: Option<[u32; 3]>,
}

/// The joint's nodes and, for each, the force on it for every unit force and
/// moment at the beam's end.
#[derive(Debug, Clone)]
pub(crate) struct SectionJoint {
    pub nodes: Vec<usize>,
    /// Per node and unit load k (three forces, three moments), the force's
    /// components: `forces[node][k][c]`.
    pub forces: Vec<[[f64; 3]; DOFS_PER_NODE]>,
    /// The face's centroid.
    pub centroid: [f64; 3],
}

/// The joint of a beam along the unit `axis`, of Poisson's ratio `poisson`,
/// whose end lies at `end`, to the face made of `triangles` over `points`.
///
/// # Errors
/// [`FemError::CrossSection`] for a face that does not lie in one plane
/// across the axis or is not one region; the errors of the section's solves.
pub(crate) fn section_joint(
    points: &[[f64; 3]],
    triangles: &[JointTriangle],
    axis: [f64; 3],
    end: [f64; 3],
    poisson: f64,
) -> Result<SectionJoint, FemError> {
    let mut local = HashMap::new();
    let mut vertices = Vec::new();
    let mut corners = Vec::with_capacity(3 * triangles.len());
    for triangle in triangles {
        for corner in triangle.corners {
            corners.push(*local.entry(corner).or_insert_with(|| {
                vertices.extend(points[corner as usize]);
                index_as_u32(vertices.len() / 3 - 1)
            }));
        }
    }
    let planar = planar_section(&vertices, &corners, axis)?;
    let orders: Vec<ElementOrder> = triangles
        .iter()
        .map(|triangle| match triangle.edge_nodes {
            None => ElementOrder::Linear,
            Some(_) => ElementOrder::Quadratic,
        })
        .collect();
    let stress = SectionStress::new(planar.mesh, poisson, SECTION_SETTINGS)?;
    let frame = [axis, planar.section_y, planar.section_z];
    let [centroid_y, centroid_z] = stress.properties().centroid;
    let centroid: [f64; 3] = std::array::from_fn(|k| {
        planar.origin[k] + centroid_y * planar.section_y[k] + centroid_z * planar.section_z[k]
    });

    // The section's nodes in the model: the corners, then each triangle's
    // edge nodes where the model has them.
    let mut node_of = vec![None; stress.mesh().node_count()];
    for (index, triangle) in triangles.iter().enumerate() {
        let nodes = stress.mesh().element_nodes(index);
        let edge_nodes = triangle.edge_nodes.into_iter().flatten();
        for (&node, model) in nodes
            .iter()
            .zip(triangle.corners.into_iter().chain(edge_nodes))
        {
            node_of[node as usize] = Some(model as usize);
        }
    }
    let mut on_nodes = vec![[[0.0; 3]; DOFS_PER_NODE]; node_of.len()];
    for load in 0..DOFS_PER_NODE {
        let mut force = [0.0; 3];
        let mut moment = [0.0; 3];
        if load < 3 {
            // A force at the beam's end, which may lie off the centroid of a
            // curved section's straight-sided mesh.
            force[load] = 1.0;
            moment = cross(sub(end, centroid), force);
        } else {
            moment[load - 3] = 1.0;
        }
        let [axial, shear_y, shear_z] = frame.map(|direction| dot(direction, force));
        let [torque, moment_y, moment_z] = frame.map(|direction| dot(direction, moment));
        let shares = stress.nodal_forces(
            &SectionForces {
                axial,
                shear_y,
                shear_z,
                torque,
                moment_y,
                moment_z,
            },
            &orders,
        );
        for (node, share) in on_nodes.iter_mut().zip(shares) {
            node[load] = std::array::from_fn(|component| {
                (0..3).map(|k| share[k] * frame[k][component]).sum()
            });
        }
    }
    let (nodes, forces) = node_of
        .into_iter()
        .zip(on_nodes)
        .filter_map(|(node, forces)| node.map(|node| (node, forces)))
        .unzip();
    Ok(SectionJoint {
        nodes,
        forces,
        centroid,
    })
}
