// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Stress recovery and reactions of a 2D solve. As on the solid path
//! ([`crate::stress`]), the stress is read from each element's own field at
//! its centre and at its corners, where a quadratic triangle's linear strain
//! reaches the boundary.

use crate::error::FemError;
use crate::mesh::ElementOrder;
use crate::plane::element::strain_at;
use crate::plane::frame::PlaneFrame;
use crate::plane::load_case::{AppliedCase, PlaneLoadCase};
use crate::plane::mesh::TRIANGLE_EDGES;
use crate::plane::mesh::{Idealisation, PlaneMesh};
use crate::plane::solve::PLANE_NODE_DOFS;
use crate::reactions::{nodal_residual, summarize_reactions, ReactionSummary};
use crate::sparse::CsrMatrix;

/// The stress state at one point of a 2D model, in the plane's frame, with
/// the out-of-plane component the idealisation implies: σzz under plane
/// strain (εzz = 0), εzz under plane stress (σzz = 0).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PlaneStress {
    pub sxx: f64,
    pub syy: f64,
    pub txy: f64,
    pub szz: f64,
    pub ezz: f64,
}

impl PlaneStress {
    /// Von Mises stress of the full 3D state, σzz included.
    #[must_use]
    pub fn von_mises(&self) -> f64 {
        let Self {
            sxx, syy, txy, szz, ..
        } = *self;
        (0.5 * ((sxx - syy).powi(2) + (syy - szz).powi(2) + (szz - sxx).powi(2)) + 3.0 * txy * txy)
            .sqrt()
    }

    /// The three principal stresses, largest first: the in-plane pair from
    /// Mohr's circle and σzz, which is principal since τxz = τyz = 0.
    #[must_use]
    pub fn principal(&self) -> [f64; 3] {
        let centre = f64::midpoint(self.sxx, self.syy);
        let radius = ((self.sxx - self.syy) / 2.0).hypot(self.txy);
        let mut values = [centre + radius, centre - radius, self.szz];
        values.sort_by(|left, right| right.total_cmp(left));
        values
    }

    /// The stress tensor in the 3D model's x, y, z axes, as the solid
    /// path's `[σxx, σyy, σzz, τxy, τyz, τzx]`: R·σ·Rᵀ with the columns of R
    /// the frame's u, v and normal.
    #[must_use]
    pub fn global_tensor(&self, frame: &PlaneFrame) -> [f64; 6] {
        let [along_u, along_v, normal] = frame.axes();
        let entry = |row: usize, col: usize| {
            self.sxx * along_u[row] * along_u[col]
                + self.syy * along_v[row] * along_v[col]
                + self.szz * normal[row] * normal[col]
                + self.txy * (along_u[row] * along_v[col] + along_v[row] * along_u[col])
        };
        [
            entry(0, 0),
            entry(1, 1),
            entry(2, 2),
            entry(0, 1),
            entry(1, 2),
            entry(2, 0),
        ]
    }
}

fn state_at(mesh: &PlaneMesh, triangle: usize, at: [f64; 3], displacements: &[f64]) -> PlaneStress {
    let strain = strain_at(mesh, triangle, at, displacements);
    let material = mesh.material(triangle);
    let elasticity = material.d_matrix(mesh.idealisation());
    let [sxx, syy, txy] =
        [0, 1, 2].map(|i| (0..3).map(|j| elasticity[i][j] * strain[j]).sum::<f64>());
    let poisson = material.poisson();
    let (szz, ezz) = match mesh.idealisation() {
        Idealisation::PlaneStrain => (poisson * (sxx + syy), 0.0),
        Idealisation::PlaneStress => (0.0, -poisson / material.young() * (sxx + syy)),
    };
    PlaneStress {
        sxx,
        syy,
        txy,
        szz,
        ezz,
    }
}

/// The stress state of every triangle at its centre.
///
/// # Errors
/// [`FemError::DisplacementLength`] when `displacements` is not two per node.
pub fn plane_stresses(
    mesh: &PlaneMesh,
    displacements: &[f64],
) -> Result<Vec<PlaneStress>, FemError> {
    mesh.check_length(displacements)?;
    Ok((0..mesh.triangle_count())
        .map(|triangle| state_at(mesh, triangle, [1.0 / 3.0; 3], displacements))
        .collect())
}

/// The stress state of every triangle at each of its three corners, in
/// node order, from the triangle's own field.
///
/// # Errors
/// [`FemError::DisplacementLength`] when `displacements` is not two per node.
pub fn plane_corner_stresses(
    mesh: &PlaneMesh,
    displacements: &[f64],
) -> Result<Vec<PlaneStress>, FemError> {
    mesh.check_length(displacements)?;
    Ok((0..mesh.triangle_count())
        .flat_map(|triangle| {
            [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]
                .map(|corner| state_at(mesh, triangle, corner, displacements))
        })
        .collect())
}

/// The support reactions K·u − f of a solution of `case`, summarised by
/// [`summarize_reactions`] as on the 3D paths: in the model's x, y, z,
/// totalled over the thickness. A quadratic edge's midpoint's reaction and
/// load are folded half onto each end; on a curved edge the midpoint lies
/// off the middle of the chord, so the fold also carries the couple of that
/// offset, as [`crate::reactions::fold_onto_vertices_at`] does for a solid,
/// and keeps both the sum and the moment. A support holds an in-plane component, which
/// is no global axis of a tilted plane, so each vertex enters once per
/// support that holds it, with that support's share of the reaction lifted
/// to x, y, z and owning all three axes. The load on held DOFs is summed
/// before the fold, so half of a free midpoint's load never counts as on a
/// support.
///
/// # Errors
/// As [`PlaneLoadCase::apply`], or a stiffness or solution that does not
/// fit `mesh`.
pub fn plane_reactions(
    mesh: &PlaneMesh,
    stiffness: &CsrMatrix,
    case: &PlaneLoadCase,
    displacements: &[f64],
) -> Result<ReactionSummary, FemError> {
    mesh.check_length(displacements)?;
    let applied_case = case.apply(mesh)?;
    let residual = nodal_residual(stiffness, displacements, &applied_case.forces)?;
    let frame = mesh.frame();
    let nodes = mesh.node_coordinates();
    let folded = fold_onto_vertices(mesh, &applied_case, &residual);

    let mut positions = Vec::new();
    let mut reactions = Vec::new();
    let mut forces = Vec::new();
    let mut owners = Vec::new();
    for (
        vertex,
        FoldedVertex {
            load,
            load_couple,
            held,
        },
    ) in folded.iter().enumerate()
    {
        let point = frame.point(nodes[vertex]);
        let entries: Vec<(i32, [f64; 2], f64)> = if held.is_empty() {
            vec![(-1, [0.0; 2], 0.0)]
        } else {
            held.iter()
                .map(|&(support, reaction, couple)| {
                    i32::try_from(support)
                        .map(|owner| (owner, reaction, couple))
                        .map_err(|_| FemError::ReactionInput {
                            reason: format!("support {support} does not fit an owner index"),
                        })
                })
                .collect::<Result<_, _>>()?
        };
        let normal = frame.axes()[2];
        let about_normal = |couple: f64| normal.map(|component| couple * component);
        for (entry, (owner, reaction, couple)) in entries.into_iter().enumerate() {
            positions.push(point);
            reactions.extend(frame.vector(reaction));
            reactions.extend(about_normal(couple));
            // The vertex's load enters once, with its first entry.
            if entry == 0 {
                forces.extend(frame.vector(*load));
                forces.extend(about_normal(*load_couple));
            } else {
                forces.extend([0.0; 6]);
            }
            owners.extend([owner; 3]);
            owners.extend([-1; 3]);
        }
    }
    let mut summary = summarize_reactions(
        &positions,
        &reactions,
        &forces,
        &owners,
        case.supports.len(),
    )?;
    summary.applied_on_supports = frame.vector(load_on_held_dofs(&applied_case));
    Ok(summary)
}

/// Σ of the nodal loads on held DOFs, in (u, v).
fn load_on_held_dofs(case: &AppliedCase) -> [f64; 2] {
    let mut total = [0.0; 2];
    for (dof, (&force, owner)) in case.forces.iter().zip(&case.owners).enumerate() {
        if owner.is_some() {
            total[dof % PLANE_NODE_DOFS] += force;
        }
    }
    total
}

/// A vertex's load (Fu, Fv) and couple about the normal, and the held
/// reaction (Fu, Fv) and couple of each support that holds it, in the order
/// they first hold it.
#[derive(Debug, Clone, Default)]
struct FoldedVertex {
    load: [f64; 2],
    load_couple: f64,
    held: Vec<(usize, [f64; 2], f64)>,
}

/// Every vertex's [`FoldedVertex`], with each quadratic edge midpoint's
/// split half onto each end, with half the couple of the midpoint's offset
/// from the middle of the chord.
fn fold_onto_vertices(mesh: &PlaneMesh, case: &AppliedCase, residual: &[f64]) -> Vec<FoldedVertex> {
    let points = mesh.node_coordinates();
    let mut folded = vec![FoldedVertex::default(); mesh.vertex_count()];
    let mut add = |vertex: usize, node: usize, share: f64, offset: [f64; 2]| {
        let FoldedVertex {
            load,
            load_couple,
            held,
        } = &mut folded[vertex];
        let couple = |force: [f64; 2]| offset[0] * force[1] - offset[1] * force[0];
        let at_node =
            |values: &[f64]| [0, 1].map(|component| values[PLANE_NODE_DOFS * node + component]);
        let node_load = at_node(&case.forces);
        let node_residual = at_node(residual);
        for component in 0..PLANE_NODE_DOFS {
            load[component] += share * node_load[component];
        }
        *load_couple += share * couple(node_load);
        let owners = [0, 1].map(|component| case.owners[PLANE_NODE_DOFS * node + component]);
        for (index, support) in owners.iter().enumerate() {
            let Some(support) = *support else { continue };
            if owners[..index].contains(&Some(support)) {
                continue;
            }
            // The part of the node's reaction this support holds.
            let force = [0, 1].map(|component| {
                if owners[component] == Some(support) {
                    node_residual[component]
                } else {
                    0.0
                }
            });
            let at = held
                .iter()
                .position(|&(owner, _, _)| owner == support)
                .unwrap_or_else(|| {
                    held.push((support, [0.0; 2], 0.0));
                    held.len() - 1
                });
            for component in 0..PLANE_NODE_DOFS {
                held[at].1[component] += share * force[component];
            }
            held[at].2 += share * couple(force);
        }
    };
    for vertex in 0..mesh.vertex_count() {
        add(vertex, vertex, 1.0, [0.0; 2]);
    }
    if mesh.order() == ElementOrder::Quadratic {
        let mut seen = vec![false; mesh.node_count()];
        for triangle in 0..mesh.triangle_count() {
            let element = mesh.element_nodes(triangle);
            for (edge, [first, second]) in TRIANGLE_EDGES.iter().enumerate() {
                let midpoint = element[3 + edge] as usize;
                if std::mem::replace(&mut seen[midpoint], true) {
                    continue;
                }
                let ends = [element[*first], element[*second]];
                let [start, end] = ends.map(|vertex| points[vertex as usize]);
                let offset = [0, 1]
                    .map(|axis| points[midpoint][axis] - f64::midpoint(start[axis], end[axis]));
                for vertex in ends {
                    add(vertex as usize, midpoint, 0.5, offset);
                }
            }
        }
    }
    folded
}
