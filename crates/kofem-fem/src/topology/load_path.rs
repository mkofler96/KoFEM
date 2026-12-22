// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Whether a design's material carries every load to a support through
//! shared faces (KOF-249).
//!
//! A projected SIMP design is nearly black and white, and on a mesh only a few
//! elements across its members can come out held together by elements that
//! touch only at an edge or a corner. Linear elements pass force through such
//! a shared node, so the compliance stays low, but the part such a design
//! describes falls apart at those points. The check counts two elements
//! as joined when they share a whole face (three corners of a tet, four of a
//! hexahedron, two of a triangle) or, across a tet and a facet, an edge; a
//! coupling joins every element at any of its nodes.

use std::collections::HashMap;

/// The parts of a design domain the check reads, in the model's node
/// numbering.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ElementTopology {
    /// Each element's corner nodes: 3 for a triangle, 4 for a tet, 8 for a
    /// hexahedron. Midside nodes are left out.
    pub corners: Vec<Vec<usize>>,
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
/// a coupling whose patch does, joined through shared faces and couplings to
/// material at a support. `density` holds one entry per element of
/// `topology`.
#[must_use]
pub fn load_path_joined(topology: &ElementTopology, density: &[f64], cut: f64) -> bool {
    let element_count = topology.corners.len();
    let node_count = topology.loaded.len();
    let material: Vec<bool> = density.iter().map(|&rho| rho >= cut).collect();

    let mut at_node: Vec<Vec<usize>> = vec![Vec::new(); node_count];
    for (element, corners) in topology.corners.iter().enumerate() {
        if material[element] {
            for &node in corners {
                at_node[node].push(element);
            }
        }
    }

    // Elements first, then one entry per coupling.
    let mut parts = UnionFind::new(element_count + topology.links.len());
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

    // The coupling each node belongs to, if any, for loads and supports at a
    // reference node that no element touches.
    let mut link_of: Vec<Vec<usize>> = vec![Vec::new(); node_count];
    for (link, nodes) in topology.links.iter().enumerate() {
        let entry = element_count + link;
        for &node in nodes {
            link_of[node].push(entry);
            for &element in &at_node[node] {
                parts.join(entry, element);
            }
        }
    }

    // The parts each node sits on: its material elements and its couplings.
    let parts_at = |parts: &mut UnionFind, node: usize| -> Vec<usize> {
        at_node[node]
            .iter()
            .chain(&link_of[node])
            .map(|&item| parts.find(item))
            .collect()
    };
    let mut supported = vec![false; element_count + topology.links.len()];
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
