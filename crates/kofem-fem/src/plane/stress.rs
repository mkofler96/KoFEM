// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Stress recovery and reactions of a 2D solve. As on the solid path
//! ([`crate::stress`]), the stress is read from each element's own field at
//! its centre and at its corners, where a quadratic triangle's linear strain
//! reaches the boundary.

use crate::count::count_as_f64;
use crate::error::FemError;
use crate::mesh::ElementOrder;
use crate::plane::element::strain_at;
use crate::plane::frame::PlaneFrame;
use crate::plane::load_case::{AppliedCase, PlaneLoadCase};
use crate::plane::mesh::TRIANGLE_EDGES;
use crate::plane::mesh::{Idealisation, PlaneMesh};
use crate::plane::solve::PLANE_NODE_DOFS;
use crate::reactions::{nodal_residual, NodalReaction, ReactionSummary, SupportReaction};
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

/// The support reactions K·u − f of a solution of `case`, summarised as the
/// app summarises a 3D solve's ([`crate::reactions`]): in the model's x, y,
/// z, totalled over the thickness. Each support's force sums the reactions
/// of the DOFs it holds, and its moment, along the plane's normal, is taken
/// about the centroid of the vertices it holds. A quadratic edge's midpoint
/// lies midway between its ends, so its reaction folded half onto each keeps
/// both the sum and the moment; the nodal reactions are per vertex, as the
/// app draws them. The load on held DOFs is summed before the fold, so half
/// of a free midpoint's load never counts as on a support.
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
    let owners = &applied_case.owners;
    let frame = mesh.frame();
    let nodes = mesh.node_coordinates();
    let (applied, applied_on_supports) = applied_loads(&applied_case);
    let totals = support_totals(nodes, owners, &residual, case.supports.len());
    let (centres, counts) = held_centres(mesh, owners, case.supports.len());
    let vertex_reaction = vertex_reactions(mesh, owners, &residual);
    let nodal = (0..mesh.vertex_count())
        .filter_map(|vertex| {
            let support = (0..PLANE_NODE_DOFS)
                .find_map(|component| owners[PLANE_NODE_DOFS * vertex + component])?;
            Some(NodalReaction {
                support,
                position: frame.point(nodes[vertex]),
                force: frame.vector(vertex_reaction[vertex]),
            })
        })
        .collect();
    let normal = frame.axes()[2];
    let supports = totals
        .iter()
        .zip(centres.iter().zip(&counts))
        .map(|(&(force, moment), (&centre, &count))| {
            // M about the centre = M about the origin − centre × F.
            let about_centre = moment - (centre[0] * force[1] - centre[1] * force[0]);
            SupportReaction {
                force: frame.vector(force),
                moment: normal.map(|axis| about_centre * axis),
                centroid: if count == 0 {
                    [0.0; 3]
                } else {
                    frame.point(centre)
                },
                vertices: count,
            }
        })
        .collect();
    Ok(ReactionSummary {
        supports,
        nodal,
        applied: frame.vector(applied),
        applied_on_supports: frame.vector(applied_on_supports),
    })
}

/// Σ of every nodal load, and of the loads on held DOFs, in (u, v).
fn applied_loads(case: &AppliedCase) -> ([f64; 2], [f64; 2]) {
    let mut applied = [0.0; 2];
    let mut on_supports = [0.0; 2];
    for (dof, (&force, owner)) in case.forces.iter().zip(&case.owners).enumerate() {
        applied[dof % PLANE_NODE_DOFS] += force;
        if owner.is_some() {
            on_supports[dof % PLANE_NODE_DOFS] += force;
        }
    }
    (applied, on_supports)
}

/// Each support's reaction force (Fu, Fv) and its moment about the frame's
/// origin, from every node it holds, a quadratic edge's midpoint included.
fn support_totals(
    nodes: &[[f64; 2]],
    owners: &[Option<usize>],
    residual: &[f64],
    supports: usize,
) -> Vec<([f64; 2], f64)> {
    let mut totals = vec![([0.0; 2], 0.0); supports];
    for (dof, owner) in owners.iter().enumerate() {
        let Some(support) = *owner else { continue };
        let point = nodes[dof / PLANE_NODE_DOFS];
        let value = residual[dof];
        let (force, moment) = &mut totals[support];
        if dof % PLANE_NODE_DOFS == 0 {
            force[0] += value;
            *moment -= point[1] * value;
        } else {
            force[1] += value;
            *moment += point[0] * value;
        }
    }
    totals
}

/// The mean (u, v) of the vertices each support holds in either component,
/// the origin for a support that holds none, and how many it holds.
fn held_centres(
    mesh: &PlaneMesh,
    owners: &[Option<usize>],
    supports: usize,
) -> (Vec<[f64; 2]>, Vec<usize>) {
    let nodes = mesh.node_coordinates();
    let mut sums = vec![[0.0; 2]; supports];
    let mut counts = vec![0usize; supports];
    for vertex in 0..mesh.vertex_count() {
        let mut seen: Vec<usize> = (0..PLANE_NODE_DOFS)
            .filter_map(|component| owners[PLANE_NODE_DOFS * vertex + component])
            .collect();
        seen.sort_unstable();
        seen.dedup();
        for support in seen {
            counts[support] += 1;
            sums[support][0] += nodes[vertex][0];
            sums[support][1] += nodes[vertex][1];
        }
    }
    let centres = sums
        .iter()
        .zip(&counts)
        .map(|(sum, &count)| {
            if count == 0 {
                [0.0; 2]
            } else {
                let share = 1.0 / count_as_f64(count);
                sum.map(|value| value * share)
            }
        })
        .collect();
    (centres, counts)
}

/// The held reaction (Fu, Fv) at each vertex, a quadratic edge midpoint's
/// split half onto each end.
fn vertex_reactions(mesh: &PlaneMesh, owners: &[Option<usize>], residual: &[f64]) -> Vec<[f64; 2]> {
    let held = |node: usize| -> [f64; 2] {
        std::array::from_fn(|component| {
            let dof = PLANE_NODE_DOFS * node + component;
            if owners[dof].is_some() {
                residual[dof]
            } else {
                0.0
            }
        })
    };
    let mut reactions: Vec<[f64; 2]> = (0..mesh.vertex_count()).map(held).collect();
    if mesh.order() == ElementOrder::Quadratic {
        let mut folded = vec![false; mesh.node_count()];
        for triangle in 0..mesh.triangle_count() {
            let element = mesh.element_nodes(triangle);
            for (edge, [first, second]) in TRIANGLE_EDGES.iter().enumerate() {
                let midpoint = element[3 + edge] as usize;
                if std::mem::replace(&mut folded[midpoint], true) {
                    continue;
                }
                let share = held(midpoint).map(|value| 0.5 * value);
                for end in [element[*first], element[*second]] {
                    let reaction = &mut reactions[end as usize];
                    reaction[0] += share[0];
                    reaction[1] += share[1];
                }
            }
        }
    }
    reactions
}
