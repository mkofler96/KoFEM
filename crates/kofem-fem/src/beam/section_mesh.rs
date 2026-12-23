// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The triangle mesh of a beam's cross-section in its (y, z) plane.
//!
//! The triangles are given by their three corners. A quadratic mesh adds one
//! node at the midpoint of each edge, numbered after the vertices in the
//! order the edges first appear (triangle by triangle, edges 0–1, 1–2,
//! 2–0), as the 2D path numbers its order-2 nodes.

use std::collections::HashMap;

use crate::count::index_as_u32;
use crate::error::FemError;
use crate::mesh::ElementOrder;

/// A triangle whose doubled area is below this share of its longest edge
/// squared has collinear corners.
const DEGENERATE: f64 = 1e-12;

/// Local corner pairs of a triangle's edges, in the order their midpoints
/// are numbered.
const TRIANGLE_EDGES: [[usize; 2]; 3] = [[0, 1], [1, 2], [2, 0]];

/// A validated cross-section mesh: one region, connected through the edges
/// of its triangles.
#[derive(Debug, Clone)]
pub struct CrossSectionMesh {
    vertex_count: usize,
    /// (y, z) of every node: the vertices, then a quadratic mesh's midpoints.
    nodes: Vec<[f64; 2]>,
    /// The nodes of every triangle: its corners, then (quadratic) the
    /// midpoints of edges 0–1, 1–2 and 2–0.
    elements: Vec<u32>,
    order: ElementOrder,
}

impl CrossSectionMesh {
    /// `points`: y, z per vertex. `triangles`: three vertex indices each.
    ///
    /// # Errors
    /// [`FemError::CrossSection`] for an odd or non-finite coordinate array,
    /// a section without triangles, a vertex no triangle uses or a section
    /// in several pieces; [`FemError::TriangleArrayLength`],
    /// [`FemError::TriangleVertexOutOfRange`] and
    /// [`FemError::DegenerateTriangle`] for malformed triangles.
    pub fn new(points: &[f64], triangles: &[u32], order: ElementOrder) -> Result<Self, FemError> {
        let vertices = vertices(points)?;
        let corners = corners(triangles, vertices.len())?;
        check_shapes(&vertices, corners)?;
        check_used(corners, vertices.len())?;
        check_connected(corners)?;
        let vertex_count = vertices.len();
        let mut nodes = vertices;
        let elements = match order {
            ElementOrder::Linear => triangles.to_vec(),
            ElementOrder::Quadratic => add_midpoints(corners, &mut nodes),
        };
        Ok(Self {
            vertex_count,
            nodes,
            elements,
            order,
        })
    }

    #[must_use]
    pub fn triangle_count(&self) -> usize {
        self.elements.len() / self.nodes_per_element()
    }

    /// The given vertices; they come first among the nodes.
    #[must_use]
    pub fn vertex_count(&self) -> usize {
        self.vertex_count
    }

    #[must_use]
    pub fn node_count(&self) -> usize {
        self.nodes.len()
    }

    /// (y, z) of every node, vertices first.
    #[must_use]
    pub fn node_coordinates(&self) -> &[[f64; 2]] {
        &self.nodes
    }

    /// The nodes of one triangle: corners, then a quadratic mesh's midpoints.
    #[must_use]
    pub fn element_nodes(&self, triangle: usize) -> &[u32] {
        let per = self.nodes_per_element();
        &self.elements[per * triangle..per * (triangle + 1)]
    }

    #[must_use]
    pub fn order(&self) -> ElementOrder {
        self.order
    }

    fn nodes_per_element(&self) -> usize {
        match self.order {
            ElementOrder::Linear => 3,
            ElementOrder::Quadratic => 6,
        }
    }
}

fn refuse(reason: String) -> FemError {
    FemError::CrossSection { reason }
}

/// The (y, z) pairs, refusing an odd or non-finite array.
fn vertices(points: &[f64]) -> Result<Vec<[f64; 2]>, FemError> {
    let (pairs, rest) = points.as_chunks::<2>();
    if !rest.is_empty() {
        return Err(refuse(format!(
            "the coordinate array has {} values; it needs y and z for every vertex",
            points.len()
        )));
    }
    if let Some(vertex) = pairs
        .iter()
        .position(|pair| !pair.iter().all(|value| value.is_finite()))
    {
        return Err(refuse(format!(
            "vertex {vertex} has a coordinate that is not a finite number"
        )));
    }
    Ok(pairs.to_vec())
}

/// The corner triples, refusing a malformed array and indices out of range.
fn corners(triangles: &[u32], vertex_count: usize) -> Result<&[[u32; 3]], FemError> {
    let (corners, rest) = triangles.as_chunks::<3>();
    if !rest.is_empty() {
        return Err(FemError::TriangleArrayLength {
            len: triangles.len(),
        });
    }
    if corners.is_empty() {
        return Err(refuse("the section has no triangles".to_owned()));
    }
    for (triangle, corner) in corners.iter().enumerate() {
        if let Some(&vertex) = corner
            .iter()
            .find(|&&vertex| vertex as usize >= vertex_count)
        {
            return Err(FemError::TriangleVertexOutOfRange {
                triangle,
                vertex,
                count: vertex_count,
            });
        }
    }
    Ok(corners)
}

/// Refuse a triangle whose corners are collinear or coincide.
fn check_shapes(points: &[[f64; 2]], corners: &[[u32; 3]]) -> Result<(), FemError> {
    for (triangle, corner) in corners.iter().enumerate() {
        let [first, second, third] = corner.map(|vertex| points[vertex as usize]);
        let doubled = ((second[0] - first[0]) * (third[1] - first[1])
            - (third[0] - first[0]) * (second[1] - first[1]))
            .abs();
        let longest = [(first, second), (second, third), (third, first)]
            .iter()
            .map(|(from, to)| (to[0] - from[0]).powi(2) + (to[1] - from[1]).powi(2))
            .fold(0.0_f64, f64::max);
        if longest == 0.0 || doubled <= DEGENERATE * longest {
            return Err(FemError::DegenerateTriangle { triangle });
        }
    }
    Ok(())
}

/// Refuse a vertex no triangle uses: it has no area, so the warping problem
/// has no equation to fix its value.
fn check_used(corners: &[[u32; 3]], vertex_count: usize) -> Result<(), FemError> {
    let mut used = vec![false; vertex_count];
    for &vertex in corners.as_flattened() {
        used[vertex as usize] = true;
    }
    match used.iter().position(|&seen| !seen) {
        Some(vertex) => Err(refuse(format!("vertex {vertex} belongs to no triangle"))),
        None => Ok(()),
    }
}

/// Refuse a section whose triangles fall into groups that share no edge. A
/// beam has one cross-section; pieces apart from each other, or touching at
/// a single point, would each warp on their own.
fn check_connected(corners: &[[u32; 3]]) -> Result<(), FemError> {
    let mut by_edge: HashMap<(u32, u32), Vec<usize>> = HashMap::new();
    for (triangle, corner) in corners.iter().enumerate() {
        for [from, to] in TRIANGLE_EDGES {
            by_edge
                .entry(edge_key(corner[from], corner[to]))
                .or_default()
                .push(triangle);
        }
    }
    let mut reached = vec![false; corners.len()];
    reached[0] = true;
    let mut pending = vec![0];
    while let Some(triangle) = pending.pop() {
        let corner = corners[triangle];
        for [from, to] in TRIANGLE_EDGES {
            for &next in &by_edge[&edge_key(corner[from], corner[to])] {
                if !reached[next] {
                    reached[next] = true;
                    pending.push(next);
                }
            }
        }
    }
    match reached.iter().position(|&seen| !seen) {
        Some(apart) => Err(refuse(format!(
            "triangles 0 and {apart} are not connected through shared edges: a beam's \
             cross-section must be one region"
        ))),
        None => Ok(()),
    }
}

/// The sorted key of the edge between two vertices.
fn edge_key(first: u32, second: u32) -> (u32, u32) {
    (first.min(second), first.max(second))
}

/// Six nodes per triangle, appending each edge's midpoint to `nodes` the
/// first time the edge appears.
fn add_midpoints(corners: &[[u32; 3]], nodes: &mut Vec<[f64; 2]>) -> Vec<u32> {
    let mut midpoint_of: HashMap<(u32, u32), u32> = HashMap::new();
    let mut elements = Vec::with_capacity(6 * corners.len());
    for corner in corners {
        elements.extend_from_slice(corner);
        for [from, to] in TRIANGLE_EDGES {
            let key = edge_key(corner[from], corner[to]);
            let midpoint = *midpoint_of.entry(key).or_insert_with(|| {
                let [first, second] = [key.0, key.1].map(|vertex| nodes[vertex as usize]);
                nodes.push([
                    f64::midpoint(first[0], second[0]),
                    f64::midpoint(first[1], second[1]),
                ]);
                index_as_u32(nodes.len() - 1)
            });
            elements.push(midpoint);
        }
    }
    elements
}
