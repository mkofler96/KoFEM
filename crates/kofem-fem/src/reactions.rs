// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Support reactions of a solved load case, summed per support (KOF-387).
//!
//! The reaction at a DOF is the force (or moment) the support applies there,
//! `K·u − f`: zero at a free DOF up to the solver tolerance. On a coupled,
//! tied or mixed solve the residual is taken through the coupling reduction
//! ([`crate::CoupledReduction::mixed_reactions`]), so a dependent DOF's share
//! reaches the DOF it follows. On a quadratic mesh the added nodes' values are
//! folded onto the vertices ([`fold_onto_vertices`]), so a support, which
//! names vertices, gets the reactions of the edge nodes it holds too.
//!
//! [`summarize_reactions`] sums the reactions of each support's DOFs: the
//! resultant force, and the resultant moment about the support's centroid
//! (the nodal moments plus the lever arm of each nodal force). Next to them
//! it sums the applied loads, so the caller can check that the reactions
//! balance them.
//!
//! A large-deformation solve balances its forces where they act, in the
//! deformed configuration: its moments are taken there
//! ([`summarize_reactions_at`]), and its added nodes are folded with the lever
//! arm the fold moves them by ([`fold_onto_vertices_at`]), as a curved edge's
//! node no longer lies midway between its ends.

use crate::count::{count_as_f64, index_as_u32};
use crate::coupling::DOFS_PER_NODE;
use std::collections::BTreeMap;

use crate::error::FemError;
use crate::mesh::{cross, sub, ElementOrder, TetMesh};
use crate::sparse::CsrMatrix;
use crate::surface::BoundaryFaces;

/// The resultant reaction of one support.
#[derive(Debug, Clone, PartialEq)]
pub struct SupportReaction {
    /// Σ of the support's nodal reaction forces.
    pub force: [f64; 3],
    /// Resultant moment about `centroid` where the forces act: the nodal
    /// reaction moments plus (x − that centroid) × nodal force. That is
    /// `centroid` itself except after a large deformation
    /// ([`summarize_reactions_at`]).
    pub moment: [f64; 3],
    /// The point the moment is taken about, undeformed: the mean of the
    /// vertices the support holds, or the area centroid of the faces it
    /// holds ([`summarize_solid_reactions`]); the origin when it holds none.
    pub centroid: [f64; 3],
    /// Vertices the support holds in this solve; 0 when none of its nodes
    /// reached it.
    pub vertices: usize,
    /// The unit outward normal of the body surface it holds, the mean of its
    /// vertices' ([`with_outward_normals`]); zero where it holds no body
    /// surface (a shell, a 2D section, a reference point), or before the
    /// normals are given.
    pub normal: [f64; 3],
}

/// The reaction force at one vertex a support holds, for drawing.
#[derive(Debug, Clone, PartialEq)]
pub struct NodalReaction {
    /// The support that holds the vertex's first held translation.
    pub support: usize,
    /// The vertex, in the numbering the summary was given.
    pub vertex: usize,
    pub position: [f64; 3],
    /// The reaction on the vertex's held translations; 0 on a free one.
    pub force: [f64; 3],
    /// The unit outward normal of the body surface at the vertex
    /// ([`with_outward_normals`]); zero inside a body, off one, or before
    /// the normals are given.
    pub normal: [f64; 3],
}

/// Every support's reaction, and the applied loads they should balance.
#[derive(Debug, Clone, PartialEq)]
pub struct ReactionSummary {
    pub supports: Vec<SupportReaction>,
    /// The reaction at each vertex a support holds in translation, in vertex
    /// order.
    pub nodal: Vec<NodalReaction>,
    /// Σ of every applied nodal force.
    pub applied: [f64; 3],
    /// Σ of the applied forces on DOFs a support holds: load that goes
    /// straight into the support without loading the structure.
    pub applied_on_supports: [f64; 3],
}

/// `K·u − f` for one stiffness matrix and a displacement and force vector
/// of its numbering: the nodal reactions of an uncoupled solve.
///
/// # Errors
/// [`FemError::ReactionInput`] when a vector does not fit the matrix.
pub fn nodal_residual(
    stiffness: &CsrMatrix,
    dofs: &[f64],
    forces: &[f64],
) -> Result<Vec<f64>, FemError> {
    let rows = stiffness.rows();
    if dofs.len() != rows || forces.len() != rows {
        return Err(FemError::ReactionInput {
            reason: format!(
                "{} displacements and {} forces for a stiffness of {rows} rows",
                dofs.len(),
                forces.len()
            ),
        });
    }
    let mut residual = vec![0.0; rows];
    stiffness.mul_vec(dofs, &mut residual);
    for (value, force) in residual.iter_mut().zip(forces) {
        *value -= force;
    }
    Ok(residual)
}

/// Three translations per node widened to six DOFs per node, the rotations
/// zero. A trailing partial triple is kept as far as it goes.
#[must_use]
pub fn widen_translations(values: &[f64]) -> Vec<f64> {
    let mut wide = vec![0.0; DOFS_PER_NODE * values.len().div_ceil(3)];
    for (dof, &value) in values.iter().enumerate() {
        wide[DOFS_PER_NODE * (dof / 3) + dof % 3] = value;
    }
    wide
}

/// The three translations of each of `node_count` nodes from six DOFs per
/// node (u, v, w, θx, θy, θz), the layout the solid solve returns.
///
/// # Errors
/// [`FemError::DisplacementLength`] when `dofs` is not 6 per node.
pub fn narrow_to_translations(node_count: usize, dofs: &[f64]) -> Result<Vec<f64>, FemError> {
    let count = DOFS_PER_NODE * node_count;
    if dofs.len() != count {
        return Err(FemError::DisplacementLength {
            len: dofs.len(),
            count,
        });
    }
    // The length check above leaves no remainder.
    Ok(dofs
        .as_chunks::<DOFS_PER_NODE>()
        .0
        .iter()
        .flat_map(|node| [node[0], node[1], node[2]])
        .collect())
}

/// Six values per node of `mesh` (vertices first, then any added nodes)
/// folded onto its vertices, six per vertex: each edge node's values split
/// equally between its two ends, each hex face node's among the face's four
/// corners, each hex centre's among the hex's eight corners. Every added node
/// sits at the mean of the corners it splits among, so the fold keeps both
/// the sum and the moment about any point. A node a transition element adds
/// splits among its hex's eight corners; it is free and inside the body, so
/// a solved residual vanishes there. A linear mesh's vertex values come back
/// unchanged.
///
/// # Errors
/// [`FemError::ReactionInput`] when `values` is not six per node.
pub fn fold_onto_vertices(mesh: &TetMesh, values: &[f64]) -> Result<Vec<f64>, FemError> {
    fold(mesh, values, None)
}

/// [`fold_onto_vertices`] for values that act at `positions` (one per node,
/// as after a large deformation), where an added node need not sit at the
/// mean of its corners. The force a node moves onto its corners keeps its
/// moment about any point: its offset from the mean of the corners, crossed
/// with the force, goes onto the corners' moments, shared as the force is.
///
/// # Errors
/// [`FemError::ReactionInput`] when `values` is not six per node or
/// `positions` not one per node.
pub fn fold_onto_vertices_at(
    mesh: &TetMesh,
    values: &[f64],
    positions: &[[f64; 3]],
) -> Result<Vec<f64>, FemError> {
    if positions.len() != mesh.node_count() {
        return Err(FemError::ReactionInput {
            reason: format!(
                "{} positions for {} nodes",
                positions.len(),
                mesh.node_count()
            ),
        });
    }
    fold(mesh, values, Some(positions))
}

fn fold(
    mesh: &TetMesh,
    values: &[f64],
    positions: Option<&[[f64; 3]]>,
) -> Result<Vec<f64>, FemError> {
    let expected = DOFS_PER_NODE * mesh.node_count();
    if values.len() != expected {
        return Err(FemError::ReactionInput {
            reason: format!(
                "{} values for {} nodes; expected {DOFS_PER_NODE} per node",
                values.len(),
                mesh.node_count()
            ),
        });
    }
    let vertex_count = mesh.vertex_count();
    let mut folded = values[..DOFS_PER_NODE * vertex_count].to_vec();
    let mut spread = |node: usize, corners: &[u32]| {
        let share = 1.0 / count_as_f64(corners.len());
        let row = &values[DOFS_PER_NODE * node..DOFS_PER_NODE * (node + 1)];
        let offset_moment = positions.map(|at| {
            let mean: [f64; 3] = std::array::from_fn(|axis| {
                corners
                    .iter()
                    .map(|&corner| at[corner as usize][axis])
                    .sum::<f64>()
                    * share
            });
            cross(sub(at[node], mean), [row[0], row[1], row[2]])
        });
        for &corner in corners {
            let base = DOFS_PER_NODE * corner as usize;
            for component in 0..DOFS_PER_NODE {
                folded[base + component] += share * row[component];
            }
            if let Some(moment) = offset_moment {
                for axis in 0..3 {
                    folded[base + 3 + axis] += share * moment[axis];
                }
            }
        }
    };
    let mut node = vertex_count;
    for edge in mesh.edges() {
        spread(node, edge);
        node += 1;
    }
    for face in mesh.faces() {
        spread(node, face);
        node += 1;
    }
    if mesh.order() == ElementOrder::Quadratic {
        for hex in mesh.hexes() {
            spread(node, hex);
            node += 1;
        }
    }
    // The nodes a transition element adds lie inside its hex.
    for (added, corners) in mesh.transition_nodes() {
        spread(added, corners);
    }
    Ok(folded)
}

/// Σ of the forces in `forces` (six per node of `mesh`, vertices first) that
/// act on a held translation, in the solve's own numbering: on a vertex, a
/// component its `owners` entry (six per vertex) gives to a support; on an
/// added node of a quadratic mesh, a component every corner it lies between
/// holds — the rule by which a support reaches the edge and face nodes of the
/// faces it holds; a hex centre node is never held. Folding the loads first would count half of a free edge
/// node's load as on a support whenever one of its ends is held.
///
/// # Errors
/// [`FemError::ReactionInput`] when `forces` is not six per node or `owners`
/// not six per vertex.
pub fn load_on_held_nodes(
    mesh: &TetMesh,
    forces: &[f64],
    owners: &[i32],
) -> Result<[f64; 3], FemError> {
    if forces.len() != DOFS_PER_NODE * mesh.node_count()
        || owners.len() != DOFS_PER_NODE * mesh.vertex_count()
    {
        return Err(FemError::ReactionInput {
            reason: format!(
                "{} forces and {} owners for {} nodes and {} vertices; expected \
                 {DOFS_PER_NODE} per node and per vertex",
                forces.len(),
                owners.len(),
                mesh.node_count(),
                mesh.vertex_count()
            ),
        });
    }
    let held =
        |vertex: u32, component: usize| owners[DOFS_PER_NODE * vertex as usize + component] >= 0;
    let mut total = [0.0; 3];
    let mut add = |node: usize, corners: &[u32]| {
        for (component, sum) in total.iter_mut().enumerate() {
            if corners.iter().all(|&corner| held(corner, component)) {
                *sum += forces[DOFS_PER_NODE * node + component];
            }
        }
    };
    for vertex in 0..mesh.vertex_count() {
        add(vertex, &[index_as_u32(vertex)]);
    }
    let mut node = mesh.vertex_count();
    for edge in mesh.edges() {
        add(node, edge);
        node += 1;
    }
    for face in mesh.faces() {
        add(node, face);
        node += 1;
    }
    // A hex centre is never held, nor a node a transition element adds: no
    // support reaches inside an element.
    Ok(total)
}

/// Sum the nodal reactions of each support. `reactions` and `forces` hold
/// six values per vertex of `vertices` (forces, then moments); `owners` six
/// per vertex too, the support (0..`supports`) that holds each DOF, or −1.
/// A rotation no support names but whose vertex a support holds in some
/// other DOF counts for that support: a solve can hold a rotation the user
/// did not name (a shell node clamped in its translations), and a free
/// rotation's reaction is zero anyway.
///
/// # Errors
/// [`FemError::ReactionInput`] for arrays that are not six per vertex, or an
/// owner outside −1..`supports`.
pub fn summarize_reactions(
    vertices: &[[f64; 3]],
    reactions: &[f64],
    forces: &[f64],
    owners: &[i32],
    supports: usize,
) -> Result<ReactionSummary, FemError> {
    summarize_reactions_at(vertices, vertices, reactions, forces, owners, supports)
}

/// [`summarize_reactions`] for forces that act at `acting_at` (one position
/// per vertex, as after a large deformation) rather than at `vertices`: each
/// support's moment is taken about the centroid of its held vertices there,
/// with the lever arms there. The centroids and nodal positions it reports
/// for drawing are still those of `vertices`.
///
/// # Errors
/// As [`summarize_reactions`], and `acting_at` not one per vertex.
pub fn summarize_reactions_at(
    vertices: &[[f64; 3]],
    acting_at: &[[f64; 3]],
    reactions: &[f64],
    forces: &[f64],
    owners: &[i32],
    supports: usize,
) -> Result<ReactionSummary, FemError> {
    summarize_weighted(
        vertices, acting_at, None, reactions, forces, owners, supports,
    )
}

/// [`summarize_reactions`] on a solid mesh, with each support's moment taken
/// about the area centroid of the boundary faces it holds
/// ([`BoundaryFaces::group_vertex_areas`]) and that centroid reported: a
/// point the user can check on the part, where the mean of the held
/// vertices moves with how the mesh is graded (KOF-665). A support that
/// holds no whole face (a point, an edge) has no area: its moment is taken
/// about the mean of the vertices it holds, as [`summarize_reactions`] does.
/// A vertex held by several supports counts for the area of the first.
///
/// # Errors
/// As [`summarize_reactions`].
pub fn summarize_solid_reactions(
    mesh: &TetMesh,
    reactions: &[f64],
    forces: &[f64],
    owners: &[i32],
    supports: usize,
) -> Result<ReactionSummary, FemError> {
    summarize_solid_reactions_at(mesh, mesh.vertices(), reactions, forces, owners, supports)
}

/// [`summarize_solid_reactions`] for forces that act at `acting_at`, as
/// [`summarize_reactions_at`]: the moment is taken about the area centroid
/// there, with the undeformed faces' areas as weights.
///
/// # Errors
/// As [`summarize_reactions_at`].
pub fn summarize_solid_reactions_at(
    mesh: &TetMesh,
    acting_at: &[[f64; 3]],
    reactions: &[f64],
    forces: &[f64],
    owners: &[i32],
    supports: usize,
) -> Result<ReactionSummary, FemError> {
    let vertices = mesh.vertices();
    if owners.len() != DOFS_PER_NODE * vertices.len() {
        return Err(FemError::ReactionInput {
            reason: format!(
                "{} owners for {} vertices; expected {DOFS_PER_NODE} per vertex",
                owners.len(),
                vertices.len()
            ),
        });
    }
    let owned = owner_table(owners, supports)?;
    let first_owner = |vertex: u32| owned[vertex as usize].iter().flatten().next().copied();
    let areas = BoundaryFaces::new(mesh).group_vertex_areas(mesh, supports, first_owner);
    let weights = Weights {
        areas: &areas,
        owned: &owned,
    };
    summarize_weighted(
        vertices,
        acting_at,
        Some(&weights),
        reactions,
        forces,
        owners,
        supports,
    )
}

/// Per-vertex weights of the points a support's moment is taken about: the
/// vertex's share of its first support's face area.
struct Weights<'a> {
    areas: &'a [f64],
    owned: &'a [[Option<usize>; DOFS_PER_NODE]],
}

impl Weights<'_> {
    fn of(&self, vertex: usize, support: usize) -> f64 {
        if self.owned[vertex].iter().flatten().next() == Some(&support) {
            self.areas[vertex]
        } else {
            0.0
        }
    }
}

fn summarize_weighted(
    vertices: &[[f64; 3]],
    acting_at: &[[f64; 3]],
    weights: Option<&Weights<'_>>,
    reactions: &[f64],
    forces: &[f64],
    owners: &[i32],
    supports: usize,
) -> Result<ReactionSummary, FemError> {
    if acting_at.len() != vertices.len() {
        return Err(FemError::ReactionInput {
            reason: format!(
                "{} acting positions for {} vertices",
                acting_at.len(),
                vertices.len()
            ),
        });
    }
    let expected = DOFS_PER_NODE * vertices.len();
    for (name, len) in [
        ("reactions", reactions.len()),
        ("forces", forces.len()),
        ("owners", owners.len()),
    ] {
        if len != expected {
            return Err(FemError::ReactionInput {
                reason: format!(
                    "{len} {name} for {} vertices; expected {DOFS_PER_NODE} per vertex",
                    vertices.len()
                ),
            });
        }
    }
    let owned = owner_table(owners, supports)?;

    let (centroids, counts) = held_means(&owned, vertices, weights, supports);
    // The point each support's moment is taken about.
    let (pivots, _) = held_means(&owned, acting_at, weights, supports);
    let mut result: Vec<SupportReaction> = centroids
        .into_iter()
        .zip(&counts)
        .map(|(centroid, &count)| SupportReaction {
            force: [0.0; 3],
            moment: [0.0; 3],
            centroid,
            vertices: count,
            normal: [0.0; 3],
        })
        .collect();

    let mut applied = [0.0; 3];
    let mut applied_on_supports = [0.0; 3];
    let mut nodal = Vec::new();
    for (vertex, row) in owned.iter().enumerate() {
        let at = DOFS_PER_NODE * vertex;
        if let Some(support) = row[..3].iter().flatten().next().copied() {
            let mut force = [0.0; 3];
            for (axis, owner) in row[..3].iter().enumerate() {
                if owner.is_some() {
                    force[axis] = reactions[at + axis];
                }
            }
            nodal.push(NodalReaction {
                support,
                vertex,
                position: vertices[vertex],
                force,
                normal: [0.0; 3],
            });
        }
        for axis in 0..3 {
            applied[axis] += forces[at + axis];
        }
        for (component, owner) in row.iter().enumerate() {
            let Some(support) = *owner else { continue };
            let value = reactions[at + component];
            let reaction = &mut result[support];
            if component < 3 {
                reaction.force[component] += value;
                let mut nodal = [0.0; 3];
                nodal[component] = value;
                let arm = cross(sub(acting_at[vertex], pivots[support]), nodal);
                for axis in 0..3 {
                    reaction.moment[axis] += arm[axis];
                }
                applied_on_supports[component] += forces[at + component];
            } else {
                reaction.moment[component - 3] += value;
            }
        }
    }
    Ok(ReactionSummary {
        supports: result,
        nodal,
        applied,
        applied_on_supports,
    })
}

/// The mean of `positions` over the vertices each support holds in any DOF,
/// the origin for a support that holds none, and how many it holds. With
/// `weights`, a support whose vertices carry area takes the area-weighted
/// mean instead.
fn held_means(
    owned: &[[Option<usize>; DOFS_PER_NODE]],
    positions: &[[f64; 3]],
    weights: Option<&Weights<'_>>,
    supports: usize,
) -> (Vec<[f64; 3]>, Vec<usize>) {
    let mut sums = vec![[0.0; 3]; supports];
    let mut weighted = vec![[0.0; 3]; supports];
    let mut totals = vec![0.0; supports];
    let mut counts = vec![0usize; supports];
    for (vertex, row) in owned.iter().enumerate() {
        let mut seen: Vec<usize> = row.iter().flatten().copied().collect();
        seen.sort_unstable();
        seen.dedup();
        for support in seen {
            counts[support] += 1;
            let weight = weights.map_or(0.0, |weights| weights.of(vertex, support));
            totals[support] += weight;
            for axis in 0..3 {
                sums[support][axis] += positions[vertex][axis];
                weighted[support][axis] += weight * positions[vertex][axis];
            }
        }
    }
    let means = (0..supports)
        .map(|support| {
            if totals[support] > 0.0 {
                weighted[support].map(|value| value / totals[support])
            } else if counts[support] == 0 {
                [0.0; 3]
            } else {
                sums[support].map(|value| value / count_as_f64(counts[support]))
            }
        })
        .collect();
    (means, counts)
}

/// Each vertex's DOF owners from the flat `owners` (6 per vertex, −1 for
/// none), with unnamed rotations going to the first support that holds the
/// vertex (see [`summarize_reactions`]).
fn owner_table(
    owners: &[i32],
    supports: usize,
) -> Result<Vec<[Option<usize>; DOFS_PER_NODE]>, FemError> {
    let owner_of = |dof: usize| -> Result<Option<usize>, FemError> {
        match usize::try_from(owners[dof]) {
            Ok(owner) if owner < supports => Ok(Some(owner)),
            Err(_) if owners[dof] == -1 => Ok(None),
            _ => Err(FemError::ReactionInput {
                reason: format!(
                    "DOF {dof} belongs to support {}, but there are {supports} supports",
                    owners[dof]
                ),
            }),
        }
    };
    let vertices = owners.len() / DOFS_PER_NODE;
    let mut owned = Vec::with_capacity(vertices);
    for vertex in 0..vertices {
        let mut row = [None; DOFS_PER_NODE];
        for (component, slot) in row.iter_mut().enumerate() {
            *slot = owner_of(DOFS_PER_NODE * vertex + component)?;
        }
        let first = row.iter().flatten().next().copied();
        for slot in &mut row[3..] {
            if slot.is_none() {
                *slot = first;
            }
        }
        owned.push(row);
    }
    Ok(owned)
}

/// `summary` with the outward normal of the body surface at each held
/// vertex ([`BoundaryFaces::vertex_normals`]), and at each support the
/// normal of the boundary faces its held vertices cover
/// ([`BoundaryFaces::group_normals`]), on `mesh`, whose vertices the
/// summary numbers: the view draws a reaction on the outer side of the
/// surface it acts on (KOF-627).
#[must_use]
pub fn with_outward_normals(mut summary: ReactionSummary, mesh: &TetMesh) -> ReactionSummary {
    let boundary = BoundaryFaces::new(mesh);
    let normals = boundary.vertex_normals(mesh);
    let support_of: BTreeMap<usize, usize> = summary
        .nodal
        .iter()
        .map(|nodal| (nodal.vertex, nodal.support))
        .collect();
    let support_normals = boundary.group_normals(mesh, summary.supports.len(), |vertex| {
        support_of.get(&(vertex as usize)).copied()
    });
    for nodal in &mut summary.nodal {
        if let Some(&normal) = normals.get(nodal.vertex) {
            nodal.normal = normal;
        }
    }
    for (support, normal) in summary.supports.iter_mut().zip(support_normals) {
        support.normal = normal;
    }
    summary
}
