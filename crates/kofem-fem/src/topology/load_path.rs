// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Whether a design's material carries every load to a support (KOF-249), in
//! both shapes that are shown of it.
//!
//! **By its elements.** A projected SIMP design is nearly black and white, and on
//! a mesh only a few elements across its members can come out held together by
//! elements that touch only at an edge or a corner. Linear elements pass force
//! through such a shared node, so the compliance stays low, but the part such a
//! design describes falls apart at those points. Two elements are joined when
//! they share a whole face (three corners of a tet, four of a hexahedron, two of
//! a triangle) or, across a tet and a facet, an edge; a coupling joins every
//! element at any of its nodes.
//!
//! **By its smooth shape.** That one is where the mean density of the elements at
//! each node, linear along the mesh, is at least the cut (`nodalDensity` and
//! `buildSmoothDensitySurface` in web/src/lib/densityField.ts). A member about
//! one element thick has void around most of its nodes and fades away there,
//! though its elements share whole faces. For a field that is linear on each
//! simplex, two nodes at or above the cut are in one piece of that region exactly
//! when a chain of edges joins them through such nodes.

use std::collections::HashMap;

use super::level_set::KUHN_TETS;

/// The parts of a design domain the check reads, in the model's node
/// numbering.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ElementTopology {
    /// Each element's corner nodes: 3 for a triangle, 4 for a tet, 8 for a
    /// hexahedron. Midside nodes are left out.
    pub corners: Vec<Vec<usize>>,
    /// Each element's volume, or area times thickness: what its density counts
    /// for in the mean at its nodes.
    pub measures: Vec<f64>,
    /// Node groups a coupling joins: its reference node and its patch.
    pub links: Vec<Vec<usize>>,
    /// Per node: an applied load acts there.
    pub loaded: Vec<bool>,
    /// Per node: a support holds a DOF there.
    pub held: Vec<bool>,
}

/// The corners two elements must share to be joined: a face of the element
/// with the smaller faces.
fn face_corners(corner_count: usize) -> usize {
    match corner_count {
        8 => 4,
        count => count.saturating_sub(1).max(1),
    }
}

struct UnionFind {
    parent: Vec<usize>,
}

impl UnionFind {
    fn new(count: usize) -> Self {
        Self {
            parent: (0..count).collect(),
        }
    }

    fn find(&mut self, mut item: usize) -> usize {
        while self.parent[item] != item {
            self.parent[item] = self.parent[self.parent[item]];
            item = self.parent[item];
        }
        item
    }

    fn join(&mut self, lhs: usize, rhs: usize) {
        let (lhs, rhs) = (self.find(lhs), self.find(rhs));
        if lhs != rhs {
            self.parent[lhs] = rhs;
        }
    }
}

/// Every node an applied load acts on lies on material (`ρ_e ≥ cut`), or on
/// a coupling whose patch does, joined to material at a support, both through
/// shared faces and couplings and in the smooth shape. `density` holds one entry
/// per element of `topology`.
#[must_use]
pub fn load_path_joined(topology: &ElementTopology, density: &[f64], cut: f64) -> bool {
    let material: Vec<bool> = density.iter().map(|&rho| rho >= cut).collect();
    let mut at_node: Vec<Vec<usize>> = vec![Vec::new(); topology.loaded.len()];
    for (element, corners) in topology.corners.iter().enumerate() {
        if material[element] {
            for &node in corners {
                at_node[node].push(element);
            }
        }
    }
    joined_by_elements(topology, &material, &at_node)
        && joined_in_smooth_shape(topology, density, cut, &at_node)
}

/// `at_node` holds the material elements at each node.
fn joined_by_elements(
    topology: &ElementTopology,
    material: &[bool],
    at_node: &[Vec<usize>],
) -> bool {
    let mut parts = UnionFind::new(material.len() + topology.links.len());
    let mut shared: HashMap<usize, usize> = HashMap::new();
    for (element, corners) in topology.corners.iter().enumerate() {
        if !material[element] {
            continue;
        }
        shared.clear();
        for &node in corners {
            for &other in &at_node[node] {
                if other > element {
                    *shared.entry(other).or_insert(0) += 1;
                }
            }
        }
        let own = face_corners(corners.len());
        for (&other, &count) in &shared {
            if count >= own.min(face_corners(topology.corners[other].len())) {
                parts.join(element, other);
            }
        }
    }
    loads_reach_supports(topology, parts, material.len(), at_node)
}

/// As [`joined_by_elements`], of the region where the mean density at the nodes
/// is at least `cut`.
fn joined_in_smooth_shape(
    topology: &ElementTopology,
    density: &[f64],
    cut: f64,
    at_node: &[Vec<usize>],
) -> bool {
    let node_count = at_node.len();
    let mut sum = vec![0.0; node_count];
    let mut weight = vec![0.0; node_count];
    for (element, corners) in topology.corners.iter().enumerate() {
        let measure = topology.measures[element];
        for &node in corners {
            sum[node] += measure * density[element];
            weight[node] += measure;
        }
    }
    // No element touches a coupling's reference node, which has no material.
    let shown: Vec<bool> = sum
        .iter()
        .zip(&weight)
        .map(|(&sum, &weight)| weight > 0.0 && sum >= cut * weight)
        .collect();

    let mut parts = UnionFind::new(node_count + topology.links.len());
    let mut join_simplex = |nodes: &[usize]| {
        let mut shown = nodes.iter().copied().filter(|&node| shown[node]);
        if let Some(first) = shown.next() {
            shown.for_each(|node| parts.join(first, node));
        }
    };
    for corners in &topology.corners {
        if corners.len() == 8 {
            for tet in KUHN_TETS {
                join_simplex(&tet.map(|corner| corners[corner]));
            }
        } else {
            join_simplex(corners);
        }
    }

    // A node at the edge of the material can be below the cut. What is there is
    // then the shape of the material elements it belongs to.
    let shown_at: Vec<Vec<usize>> = (0..node_count)
        .map(|node| {
            if shown[node] {
                return vec![node];
            }
            at_node[node]
                .iter()
                .flat_map(|&element| &topology.corners[element])
                .copied()
                .filter(|&corner| shown[corner])
                .collect()
        })
        .collect();
    loads_reach_supports(topology, parts, node_count, &shown_at)
}

/// Whether a part with a support is at every loaded node. The first `link_base`
/// items of `parts` are pieces of the design, `items_at` holds those at each node,
/// and one item per coupling follows them.
fn loads_reach_supports(
    topology: &ElementTopology,
    mut parts: UnionFind,
    link_base: usize,
    items_at: &[Vec<usize>],
) -> bool {
    let node_count = items_at.len();
    // The coupling each node belongs to, if any, for loads and supports at a
    // reference node that no element touches.
    let mut link_of: Vec<Vec<usize>> = vec![Vec::new(); node_count];
    for (link, nodes) in topology.links.iter().enumerate() {
        let entry = link_base + link;
        for &node in nodes {
            link_of[node].push(entry);
            for &item in &items_at[node] {
                parts.join(entry, item);
            }
        }
    }

    let parts_at = |parts: &mut UnionFind, node: usize| -> Vec<usize> {
        items_at[node]
            .iter()
            .chain(&link_of[node])
            .map(|&item| parts.find(item))
            .collect()
    };
    let mut supported = vec![false; link_base + topology.links.len()];
    for node in (0..node_count).filter(|&node| topology.held[node]) {
        for part in parts_at(&mut parts, node) {
            supported[part] = true;
        }
    }
    (0..node_count)
        .filter(|&node| topology.loaded[node])
        .all(|node| {
            parts_at(&mut parts, node)
                .into_iter()
                .any(|part| supported[part])
        })
}
