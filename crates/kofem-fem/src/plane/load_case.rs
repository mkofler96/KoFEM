// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Edge loads and supports of a 2D model, turned into nodal forces and
//! prescribed DOFs.

use crate::constraints::Dirichlet;
use crate::count::index_as_u32;
use crate::error::FemError;
use crate::mesh::ElementOrder;
use crate::plane::mesh::PlaneMesh;

/// Boundary edges, each as a pair of vertex indices, that one load or
/// support acts on.
#[derive(Debug, Clone, PartialEq)]
pub struct EdgeGroup {
    pub edges: Vec<[u32; 2]>,
}

/// Holds ux, uy or both of every node on a group's edges at the given value
/// (0 for a fixed support); `None` leaves that component free.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct EdgeSupport {
    pub group: usize,
    pub ux: Option<f64>,
    pub uy: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum EdgeLoadKind {
    /// A total force (Fu, Fv) in newtons, spread over the group by edge length.
    Force([f64; 2]),
    /// A pressure in N/mm² normal to each edge, positive pushing into the part.
    Pressure(f64),
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct EdgeLoad {
    pub group: usize,
    pub kind: EdgeLoadKind,
}

/// The loads and supports of one 2D solve.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct PlaneLoadCase {
    pub groups: Vec<EdgeGroup>,
    pub supports: Vec<EdgeSupport>,
    pub loads: Vec<EdgeLoad>,
}

/// A load case checked against a mesh: the prescribed DOFs (2·node +
/// component, unused vertices held at zero), the support that first holds
/// each DOF, and the nodal forces.
#[derive(Debug, Clone)]
pub struct AppliedCase {
    pub constraints: Dirichlet,
    /// The support holding each DOF, by index; `None` for a free DOF.
    pub owners: Vec<Option<usize>>,
    pub forces: Vec<f64>,
}

fn refuse<T>(reason: String) -> Result<T, FemError> {
    Err(FemError::Plane { reason })
}

/// The nodes of a boundary edge and the share of a uniform edge load each
/// takes: half each on a 2-node edge; 1/6, 1/6 and 2/3 to the midpoint on a
/// 3-node edge.
fn edge_nodes(order: ElementOrder, edge: &BoundaryEdge) -> Vec<(u32, f64)> {
    let [first, second] = edge.ends;
    match (order, edge.midpoint) {
        (ElementOrder::Linear, _) => vec![(first, 0.5), (second, 0.5)],
        (ElementOrder::Quadratic, Some(midpoint)) => vec![
            (first, 1.0 / 6.0),
            (second, 1.0 / 6.0),
            (midpoint, 2.0 / 3.0),
        ],
        (ElementOrder::Quadratic, None) => {
            unreachable!("a quadratic mesh numbers a midpoint on every edge")
        }
    }
}

/// A boundary edge of a group: its two vertices, its midpoint on a
/// quadratic mesh, and the vertex opposite it in the triangle it bounds.
#[derive(Debug, Clone, Copy)]
struct BoundaryEdge {
    ends: [u32; 2],
    midpoint: Option<u32>,
    opposite: u32,
}

/// Prescribed DOFs and the support that first holds each.
struct Held {
    fixed_dofs: Vec<u32>,
    fixed_values: Vec<f64>,
    owners: Vec<Option<usize>>,
}

impl PlaneLoadCase {
    /// Check the load case against `mesh` and turn it into nodal terms.
    ///
    /// # Errors
    /// [`FemError::Plane`] when a group is empty or names an edge that is
    /// not a boundary edge of the mesh, a load or support names a group
    /// that does not exist, a support holds nothing, a value is not finite,
    /// the model has no support, or the supports leave a part free to
    /// translate or rotate in its plane; [`FemError::ConflictingConstraint`]
    /// when two supports hold one DOF at different values.
    pub fn apply(&self, mesh: &PlaneMesh) -> Result<AppliedCase, FemError> {
        let groups = self.boundary_groups(mesh)?;
        let held = self.held(mesh, &groups)?;
        let forces = self.forces(mesh, &groups)?;
        if self.supports.is_empty() {
            return refuse(
                "the model has no support; hold at least one edge so that it cannot move as a \
                 rigid body"
                    .to_owned(),
            );
        }
        check_held(mesh, &held.owners)?;
        let Held {
            mut fixed_dofs,
            mut fixed_values,
            owners,
        } = held;
        for vertex in (0..mesh.vertex_count()).filter(|&vertex| !mesh.is_used(vertex)) {
            for component in 0..2 {
                fixed_dofs.push(index_as_u32(2 * vertex + component));
                fixed_values.push(0.0);
            }
        }
        Ok(AppliedCase {
            constraints: Dirichlet::new(2 * mesh.node_count(), &fixed_dofs, &fixed_values)?,
            owners,
            forces,
        })
    }

    /// Every group's edges, each checked to be a boundary edge of `mesh`.
    fn boundary_groups(&self, mesh: &PlaneMesh) -> Result<Vec<Vec<BoundaryEdge>>, FemError> {
        self.groups
            .iter()
            .enumerate()
            .map(|(index, group)| {
                if group.edges.is_empty() {
                    return refuse(format!("edge group {index} has no edges"));
                }
                group
                    .edges
                    .iter()
                    .map(|&[first, second]| match mesh.edge(first, second) {
                        None => refuse(format!(
                            "edge group {index}: vertices {first} and {second} are not an edge \
                             of the mesh — a stale edge selection after a remesh?"
                        )),
                        Some(edge) if edge.triangles != 1 => refuse(format!(
                            "edge group {index}: the edge between vertices {first} and {second} \
                             is inside the mesh, not on its boundary, so no load or support can \
                             act on it"
                        )),
                        Some(edge) => Ok(BoundaryEdge {
                            ends: [first, second],
                            midpoint: edge.midpoint,
                            opposite: edge.opposite,
                        }),
                    })
                    .collect()
            })
            .collect()
    }

    /// The edges of group `index`, which `what` `item` acts on.
    fn group<'groups>(
        &self,
        groups: &'groups [Vec<BoundaryEdge>],
        what: &str,
        item: usize,
        index: usize,
    ) -> Result<&'groups [BoundaryEdge], FemError> {
        match groups.get(index) {
            Some(edges) => Ok(edges),
            None => refuse(format!(
                "{what} {item} acts on edge group {index}, but only {} groups are defined",
                self.groups.len()
            )),
        }
    }

    fn held(&self, mesh: &PlaneMesh, groups: &[Vec<BoundaryEdge>]) -> Result<Held, FemError> {
        let mut held = Held {
            fixed_dofs: Vec::new(),
            fixed_values: Vec::new(),
            owners: vec![None; 2 * mesh.node_count()],
        };
        for (index, support) in self.supports.iter().enumerate() {
            let edges = self.group(groups, "support", index, support.group)?;
            if support.ux.is_none() && support.uy.is_none() {
                return refuse(format!(
                    "support {index} holds neither ux nor uy; hold at least one"
                ));
            }
            for (component, value) in [support.ux, support.uy].into_iter().enumerate() {
                let Some(value) = value else { continue };
                if !value.is_finite() {
                    return Err(FemError::NonFinite {
                        what: "a prescribed displacement",
                        value,
                    });
                }
                for edge in edges {
                    for (node, _) in edge_nodes(mesh.order(), edge) {
                        let dof = 2 * node as usize + component;
                        held.owners[dof].get_or_insert(index);
                        held.fixed_dofs.push(index_as_u32(dof));
                        held.fixed_values.push(value);
                    }
                }
            }
        }
        Ok(held)
    }

    fn forces(&self, mesh: &PlaneMesh, groups: &[Vec<BoundaryEdge>]) -> Result<Vec<f64>, FemError> {
        let mut forces = vec![0.0; 2 * mesh.node_count()];
        let points = mesh.node_coordinates();
        let length = |[first, second]: [u32; 2]| {
            let (from, to) = (points[first as usize], points[second as usize]);
            (to[0] - from[0]).hypot(to[1] - from[1])
        };
        let mut spread = |edge: &BoundaryEdge, total: [f64; 2]| {
            for (node, weight) in edge_nodes(mesh.order(), edge) {
                for (component, value) in total.iter().enumerate() {
                    forces[2 * node as usize + component] += weight * value;
                }
            }
        };
        for (index, load) in self.loads.iter().enumerate() {
            let edges = self.group(groups, "load", index, load.group)?;
            match load.kind {
                EdgeLoadKind::Force(total) => {
                    if let Some(&value) = total.iter().find(|value| !value.is_finite()) {
                        return Err(FemError::NonFinite {
                            what: "an edge force",
                            value,
                        });
                    }
                    let group_length: f64 = edges.iter().map(|edge| length(edge.ends)).sum();
                    for edge in edges {
                        let share = length(edge.ends) / group_length;
                        spread(edge, total.map(|value| share * value));
                    }
                }
                EdgeLoadKind::Pressure(pressure) => {
                    if !pressure.is_finite() {
                        return Err(FemError::NonFinite {
                            what: "an edge pressure",
                            value: pressure,
                        });
                    }
                    for edge in edges {
                        let [from, to] = edge.ends.map(|vertex| points[vertex as usize]);
                        let inside = points[edge.opposite as usize];
                        // (dy, −dx) is normal to the edge and as long as it;
                        // flip it to point away from the opposite vertex.
                        let mut normal = [to[1] - from[1], from[0] - to[0]];
                        if normal[0] * (inside[0] - from[0]) + normal[1] * (inside[1] - from[1])
                            > 0.0
                        {
                            normal = normal.map(|value| -value);
                        }
                        let scale = -pressure * mesh.thickness();
                        spread(edge, normal.map(|value| scale * value));
                    }
                }
            }
        }
        Ok(forces)
    }
}

/// The representative of `node`'s set in a union–find forest.
fn root(parent: &mut [usize], mut node: usize) -> usize {
    while parent[node] != node {
        parent[node] = parent[parent[node]];
        node = parent[node];
    }
    node
}

/// A connected part of the mesh: its first vertex (to name it), its
/// bounding box, and the range of v over its held ux and of u over its held
/// uy.
struct Part {
    vertex: usize,
    lower: [f64; 2],
    upper: [f64; 2],
    held_u: Option<[f64; 2]>,
    held_v: Option<[f64; 2]>,
}

fn widen(range: &mut Option<[f64; 2]>, value: f64) {
    let [low, high] = range.get_or_insert([value, value]);
    *low = low.min(value);
    *high = high.max(value);
}

/// The connected parts of `mesh`, joined through shared vertices.
fn parts(mesh: &PlaneMesh, owners: &[Option<usize>]) -> Vec<Part> {
    let vertex_count = mesh.vertex_count();
    let mut parent: Vec<usize> = (0..vertex_count).collect();
    for triangle in 0..mesh.triangle_count() {
        for pair in mesh.element_nodes(triangle)[..3].windows(2) {
            let first = root(&mut parent, pair[0] as usize);
            let second = root(&mut parent, pair[1] as usize);
            parent[first] = second;
        }
    }
    let points = mesh.node_coordinates();
    let mut parts: Vec<Part> = Vec::new();
    let mut part_of_root: Vec<Option<usize>> = vec![None; vertex_count];
    for vertex in (0..vertex_count).filter(|&vertex| mesh.is_used(vertex)) {
        let top = root(&mut parent, vertex);
        let point = points[vertex];
        let index = *part_of_root[top].get_or_insert_with(|| {
            parts.push(Part {
                vertex,
                lower: point,
                upper: point,
                held_u: None,
                held_v: None,
            });
            parts.len() - 1
        });
        let part = &mut parts[index];
        for axis in 0..2 {
            part.lower[axis] = part.lower[axis].min(point[axis]);
            part.upper[axis] = part.upper[axis].max(point[axis]);
        }
        if owners[2 * vertex].is_some() {
            widen(&mut part.held_u, point[1]);
        }
        if owners[2 * vertex + 1].is_some() {
            widen(&mut part.held_v, point[0]);
        }
    }
    parts
}

/// Refuse supports that leave a connected part free to move in its plane.
/// A held ux at (x, y) stops the rigid motion (a, b, ω) — velocity
/// (a − ω·y, b + ω·x) — unless a = ω·y; a held uy unless b = −ω·x. So a part
/// translates freely along u when no ux is held, along v when no uy is, and
/// rotates when every held ux lies on one line v = c and every held uy on
/// one line u = c': the rotation about their crossing. Holding a whole edge
/// holds its midpoint with its ends, so the vertices decide.
fn check_held(mesh: &PlaneMesh, owners: &[Option<usize>]) -> Result<(), FemError> {
    for part in parts(mesh, owners) {
        let extent = (part.upper[0] - part.lower[0]).hypot(part.upper[1] - part.lower[1]);
        let tolerance = 1e-9 * extent;
        let mut free = Vec::new();
        if part.held_u.is_none() {
            free.push("translation in u".to_owned());
        }
        if part.held_v.is_none() {
            free.push("translation in v".to_owned());
        }
        if let (Some([v_low, v_high]), Some([u_low, u_high])) = (part.held_u, part.held_v) {
            if v_high - v_low <= tolerance && u_high - u_low <= tolerance {
                free.push(format!(
                    "rotation about (u, v) = ({}, {})",
                    f64::midpoint(u_low, u_high),
                    f64::midpoint(v_low, v_high)
                ));
            }
        }
        if !free.is_empty() {
            return refuse(format!(
                "the supports leave the part containing vertex {} free to move ({}); hold it so \
                 that it can neither translate nor rotate in its plane",
                part.vertex,
                free.join(", ")
            ));
        }
    }
    Ok(())
}
