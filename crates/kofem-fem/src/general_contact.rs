// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! General contact between and within solid bodies, small sliding (KOF-502):
//! no surface is picked. Every exterior face of every solid body is a
//! candidate, and the search finds the faces that may meet — on two bodies or
//! on one — so that [`crate::contact::ContactCg::general`] solves them as
//! contact pairs. The solver does not care which body a face belongs to: a
//! pair is a list of slave faces and a list of master faces.
//!
//! Under small deformation two surfaces can only meet if they start within
//! about one displacement of each other, so the search runs once before the
//! solve, over the undeformed surfaces, and keeps the face pairs within a
//! limit ([`GeneralContact::limit`], by default 1 % of the model's bounding
//! box diagonal). Two faces are a candidate pair when
//!
//! * their outward normals oppose each other (at least 120° apart),
//! * each lies in front of the other, at most the limit away, measured
//!   between their centroids along the normals — two bodies may overlap by
//!   up to the limit, one body never overlaps itself,
//! * they lie over each other, within the sum of their sizes across the
//!   normal, and
//! * on one body, neither lies in the other's surface neighbourhood: the
//!   faces within [`NEIGHBOURHOOD`] face sizes of it, measured over the
//!   surface. Inside one body every face touches the faces next to it at
//!   zero distance; without this rule the bottom of a narrow slot or a
//!   V-groove would count as closed from the start.
//!
//! The mortar integrals of a patch take each slave face over every master
//! face of the patch, so the rule is applied once more per slave node: the
//! masters within its own surface neighbourhood ([`Surface::neighbourhood`])
//! are taken out of its weights, the rest scaled back to sum to one, and a
//! node left with less than a quarter of its weight gives up its condition.
//!
//! The candidate pairs are grouped into patches: two faces of a pair are on
//! opposite sides of a patch, and two faces of one body that share a corner
//! and are turned the same way (within 60°) are on the same side. The finer
//! side of each patch, by mean face area, is its slave. That covers pairs of
//! bodies and self-contact with one rule, and no face of a patch is both
//! slave and master; a pair that would make one so is left out. Never both
//! sides: two-pass dual mortar over-constrains the interface and makes the
//! system singular. A node in two patches keeps one condition, as the
//! contact solver settles any node two contacts share.
//!
//! Faces with a tied node, faces of a picked contact (which takes
//! precedence) and the faces between bodies that share nodes (a fused,
//! conforming interface is no boundary) are left out.
//!
//! After the active set has converged, [`Surface::penetrations`] searches the
//! deformed surfaces (x + u) for nodes that crossed a face they were in front
//! of, on another body or on their own (with the same neighbour rule), outside
//! the patches already solved. Their faces join the candidates, with every
//! pair now within the limit on the deformed surfaces, and the solve runs
//! again — at most [`GeneralContact::max_rounds`] times, after which it is
//! refused ([`FemError::ContactPenetration`]) rather than returned passing
//! through.
//!
//! References: A. Popp, M. W. Gee, W. A. Wall, "A finite deformation mortar
//! contact formulation using a primal–dual active set strategy", IJNME 79
//! (2009) 1354–1391, §4 (contact search between the slave and master
//! surfaces); M. A. Puso, T. A. Laursen, "A mortar segment-to-segment contact
//! method for large deformation solid mechanics", CMAME 193 (2004) 601–629
//! (opposing normals as the condition for two segments to meet).

use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet, BinaryHeap};

use crate::contact::{centroid, dot, mesh_components, model_size, newell};
use crate::count::count_as_f64;
use crate::error::FemError;
use crate::grid::SpatialGrid;
use crate::mesh::{cross, TetMesh};
use crate::mortar::MortarFace;
use crate::surface::BoundaryFaces;

/// Rounds of adding contact after a solve before the solve is refused.
pub const DEFAULT_ROUNDS: usize = 5;

/// The default candidate limit as a fraction of the model's bounding box
/// diagonal.
const DEFAULT_LIMIT: f64 = 0.01;

/// Faces whose normals are at least this far apart (cos 120°) face each
/// other.
const FACING: f64 = -0.5;

/// A face's surface neighbourhood, in sizes of the larger face of a pair,
/// measured over the surface.
pub const NEIGHBOURHOOD: f64 = 2.0;

/// Two faces of a body that share a corner and whose normals are at most
/// this far apart (cos 60°) are on the same side of a patch.
const SAME_SIDE: f64 = 0.5;

/// Distances below this fraction of the model size are round-off.
const TOLERANCE: f64 = 1e-6;

/// A point this far outside an edge of a face, as a fraction of the edge's
/// length, still lies over the face.
const EDGE_TOLERANCE: f64 = 1e-6;

/// A node behind a face by up to this many face sizes may have crossed it;
/// deeper, it is on the far side of the body, not through its surface.
const CROSSING_DEPTH: f64 = 2.0;

/// The settings of general contact: the candidate limit and the cap on
/// rounds of adding contact after a solve.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct GeneralContact {
    limit: f64,
    max_rounds: usize,
}

impl GeneralContact {
    /// Candidate faces within `limit` (a length) of each other, and at most
    /// `max_rounds` rounds of adding contact after a solve.
    ///
    /// # Errors
    /// [`FemError::Contact`] for a limit that is not positive and finite.
    pub fn new(limit: f64, max_rounds: usize) -> Result<Self, FemError> {
        if !(limit.is_finite() && limit > 0.0) {
            return Err(FemError::Contact {
                reason: format!(
                    "the general contact search limit must be a positive length, got {limit}"
                ),
            });
        }
        Ok(Self { limit, max_rounds })
    }

    /// The default limit of `mesh`: 1 % of its bounding box diagonal.
    #[must_use]
    pub fn default_limit(mesh: &TetMesh) -> f64 {
        DEFAULT_LIMIT * model_size(mesh.vertices())
    }

    #[must_use]
    pub fn limit(&self) -> f64 {
        self.limit
    }

    #[must_use]
    pub fn max_rounds(&self) -> usize {
        self.max_rounds
    }
}

/// Two bodies that overlap before loading: a node of each, near the deepest
/// overlap, and how deep it is.
#[derive(Debug, Clone, PartialEq)]
pub struct InitialOverlap {
    pub nodes: [usize; 2],
    pub depth: f64,
}

/// A gap narrower than the elements around it: a slave node at its
/// narrowest, the point in the middle of the gap there, its width and the
/// size of the slave faces around the node.
#[derive(Debug, Clone, PartialEq)]
pub struct NarrowGap {
    pub node: usize,
    pub point: [f64; 3],
    pub width: f64,
    pub element_size: f64,
}

/// What general contact found.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct GeneralReport {
    /// The candidate face pairs found, before the solve and after it.
    pub pairs: usize,
    /// The patches they form.
    pub patches: usize,
    /// Rounds that added contact after a solve.
    pub rounds: usize,
    /// Bodies that overlap before loading, one entry per pair of bodies.
    pub overlaps: Vec<InitialOverlap>,
    /// The narrowest gap of each patch narrower than its elements.
    pub narrow_gaps: Vec<NarrowGap>,
}

/// An exterior face that takes part in general contact.
struct SurfaceFace {
    face: MortarFace,
    /// Whether the corner order as given turns the face's normal inwards.
    inward: bool,
    /// The outward unit normal on the undeformed surface.
    normal: [f64; 3],
    centroid: [f64; 3],
    /// The longest distance between two corners.
    size: f64,
    area: f64,
    /// The piece of the mesh its elements hold together.
    body: usize,
}

/// A face at a set of positions, its corners wound counter-clockwise about
/// its outward normal.
struct Placed {
    corners: Vec<[f64; 3]>,
    centroid: [f64; 3],
    normal: [f64; 3],
}

/// A node that crossed a face during the solve, outside the patches: the
/// node, the face, how deep it is behind it, and the node's own faces turned
/// toward it.
#[derive(Debug, Clone)]
pub(crate) struct Penetration {
    pub(crate) node: usize,
    pub(crate) depth: f64,
    pub(crate) pairs: Vec<(usize, usize)>,
}

/// The exterior faces that take part in general contact.
pub(crate) struct Surface {
    faces: Vec<SurfaceFace>,
    /// The faces around each node, sorted.
    node_faces: BTreeMap<usize, Vec<usize>>,
    /// Each face corner's undeformed position.
    positions: BTreeMap<usize, [f64; 3]>,
    tolerance: f64,
    largest: f64,
}

/// A face pair, the smaller index first.
pub(crate) type FacePair = (usize, usize);

/// The faces of a patch, slave side first.
pub(crate) type Patch = [Vec<usize>; 2];

impl Surface {
    /// The exterior faces of `mesh` but those `left_out` names by their
    /// nodes.
    pub(crate) fn new(
        mesh: &TetMesh,
        boundary: &BoundaryFaces,
        left_out: impl Fn(&[usize]) -> bool,
    ) -> Self {
        let component = mesh_components(mesh);
        let faces: Vec<SurfaceFace> = boundary
            .mortar_faces(mesh, |_| true)
            .into_iter()
            .filter(|face| !left_out(&face.nodes))
            .map(|face| {
                let normal = newell(&face.points);
                let center = centroid(&face.points);
                let outward = dot(
                    normal,
                    std::array::from_fn(|axis| center[axis] - face.element_centroid[axis]),
                );
                let length = dot(normal, normal).sqrt();
                let sign = if outward < 0.0 { -1.0 } else { 1.0 };
                let mut size: f64 = 0.0;
                for first in &face.points {
                    for second in &face.points {
                        let gap: [f64; 3] = std::array::from_fn(|axis| first[axis] - second[axis]);
                        size = size.max(dot(gap, gap).sqrt());
                    }
                }
                SurfaceFace {
                    body: component[face.nodes[0]],
                    inward: outward < 0.0,
                    normal: normal.map(|value| sign * value / length),
                    centroid: center,
                    size,
                    area: length / 2.0,
                    face,
                }
            })
            .collect();
        let mut node_faces: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
        let mut positions = BTreeMap::new();
        for (index, face) in faces.iter().enumerate() {
            for (&node, &point) in face.face.nodes.iter().zip(&face.face.points) {
                node_faces.entry(node).or_default().push(index);
                positions.insert(node, point);
            }
        }
        let largest = faces.iter().map(|face| face.size).fold(0.0, f64::max);
        Self {
            faces,
            node_faces,
            positions,
            tolerance: TOLERANCE * model_size(mesh.vertices()),
            largest,
        }
    }

    pub(crate) fn face(&self, index: usize) -> &MortarFace {
        &self.faces[index].face
    }

    pub(crate) fn body(&self, index: usize) -> usize {
        self.faces[index].body
    }

    pub(crate) fn size(&self, index: usize) -> f64 {
        self.faces[index].size
    }

    pub(crate) fn tolerance(&self) -> f64 {
        self.tolerance
    }

    /// The faces around `node`.
    pub(crate) fn faces_of(&self, node: usize) -> &[usize] {
        self.node_faces.get(&node).map_or(&[], Vec::as_slice)
    }

    fn placed(&self, index: usize, at: &impl Fn(usize) -> [f64; 3]) -> Option<Placed> {
        let face = &self.faces[index];
        let mut corners: Vec<[f64; 3]> = face.face.nodes.iter().map(|&node| at(node)).collect();
        // Wound counter-clockwise about the outward normal, as `over` reads
        // the corners.
        if face.inward {
            corners.reverse();
        }
        let normal = newell(&corners);
        let length = dot(normal, normal).sqrt();
        if length == 0.0 {
            return None;
        }
        Some(Placed {
            centroid: centroid(&corners),
            normal: normal.map(|value| value / length),
            corners,
        })
    }

    /// The separation of two faces along their normals between their
    /// centroids, the mean of each measured from the other: positive where
    /// each is in front of the other.
    fn separation(first: &Placed, second: &Placed) -> f64 {
        let between: [f64; 3] =
            std::array::from_fn(|axis| second.centroid[axis] - first.centroid[axis]);
        (dot(first.normal, between) - dot(second.normal, between)) / 2.0
    }

    /// Every candidate pair (see the module notes) at the positions `at`,
    /// sorted: faces that face each other within `limit`. Two bodies may
    /// overlap by up to `limit` on the undeformed surfaces, one body never;
    /// at deformed positions, faces may have passed through each other by
    /// up to [`CROSSING_DEPTH`] face sizes.
    pub(crate) fn candidates(
        &self,
        at: &impl Fn(usize) -> [f64; 3],
        limit: f64,
    ) -> Result<BTreeSet<FacePair>, FemError> {
        let start = |node: usize| self.start_of(node);
        let placed: Vec<Option<Placed>> = (0..self.faces.len())
            .map(|index| self.placed(index, at))
            .collect();
        let initial: Vec<Option<Placed>> = (0..self.faces.len())
            .map(|index| self.placed(index, &start))
            .collect();
        let mut pairs = BTreeSet::new();
        if self.faces.is_empty() {
            return Ok(pairs);
        }
        let cell = self.largest + limit;
        let grid = SpatialGrid::new(
            (0..self.faces.len()).filter(|&index| placed[index].is_some()),
            |index| {
                placed[index]
                    .as_ref()
                    .map_or([0.0; 3], |face| face.centroid)
            },
            cell,
        )
        .map_err(|error| FemError::Contact {
            reason: error.to_string(),
        })?;
        for (first, own) in placed.iter().enumerate() {
            let Some(own) = own else { continue };
            for second in grid.candidates(own.centroid, 1, 0) {
                if second <= first {
                    continue;
                }
                let Some(other) = &placed[second] else {
                    continue;
                };
                if dot(own.normal, other.normal) > FACING {
                    continue;
                }
                let separation = Self::separation(own, other);
                if separation > limit {
                    continue;
                }
                let (Some(own_start), Some(other_start)) = (&initial[first], &initial[second])
                else {
                    continue;
                };
                let same_body = self.faces[first].body == self.faces[second].body;
                let before = Self::separation(own_start, other_start);
                let overlap_allowed = if same_body { self.tolerance } else { limit };
                if before < -overlap_allowed {
                    continue;
                }
                let sizes = self.faces[first].size + self.faces[second].size;
                if separation < -CROSSING_DEPTH * sizes {
                    continue;
                }
                let between: [f64; 3] =
                    std::array::from_fn(|axis| other.centroid[axis] - own.centroid[axis]);
                let along = dot(own.normal, between);
                let across: [f64; 3] =
                    std::array::from_fn(|axis| between[axis] - along * own.normal[axis]);
                if dot(across, across).sqrt() > sizes {
                    continue;
                }
                if same_body && self.neighbours(first, second) {
                    continue;
                }
                pairs.insert((first, second));
            }
        }
        Ok(pairs)
    }

    /// Where `node`, a corner of a surface face, is on the undeformed
    /// surface.
    fn start_of(&self, node: usize) -> [f64; 3] {
        self.positions[&node]
    }

    /// The nodes in the surface neighbourhood of `node`: within
    /// [`NEIGHBOURHOOD`] sizes of the largest face around it, measured over
    /// the surface along face edges. The node's own patch of surface; a
    /// slave node follows no master in it (see the module notes).
    pub(crate) fn neighbourhood(&self, node: usize) -> BTreeSet<usize> {
        let reach = NEIGHBOURHOOD
            * self
                .faces_of(node)
                .iter()
                .map(|&face| self.faces[face].size)
                .fold(0.0, f64::max);
        let mut best: BTreeMap<usize, f64> = BTreeMap::new();
        let mut queue = BinaryHeap::new();
        best.insert(node, 0.0);
        queue.push(Reverse((0_u64, node)));
        while let Some(Reverse((bits, current))) = queue.pop() {
            let distance = f64::from_bits(bits);
            if best.get(&current).is_some_and(|&known| known < distance) {
                continue;
            }
            let here = self.start_of(current);
            for &face in self.faces_of(current) {
                for &next in &self.faces[face].face.nodes {
                    let there = self.start_of(next);
                    let step: [f64; 3] = std::array::from_fn(|axis| there[axis] - here[axis]);
                    let total = distance + dot(step, step).sqrt();
                    if total > reach || best.get(&next).is_some_and(|&known| known <= total) {
                        continue;
                    }
                    best.insert(next, total);
                    // Non-negative floats order as their bits do.
                    queue.push(Reverse((total.to_bits(), next)));
                }
            }
        }
        best.into_keys().collect()
    }

    /// Whether `second` lies in the surface neighbourhood of `first`: within
    /// [`NEIGHBOURHOOD`] sizes of the larger of the two, measured over the
    /// surface from centroid to centroid across shared corners.
    pub(crate) fn neighbours(&self, first: usize, second: usize) -> bool {
        let reach = NEIGHBOURHOOD * self.faces[first].size.max(self.faces[second].size);
        let mut best: BTreeMap<usize, f64> = BTreeMap::new();
        let mut queue = BinaryHeap::new();
        best.insert(first, 0.0);
        queue.push(Reverse((0_u64, first)));
        while let Some(Reverse((bits, current))) = queue.pop() {
            let distance = f64::from_bits(bits);
            if current == second {
                return true;
            }
            if best.get(&current).is_some_and(|&known| known < distance) {
                continue;
            }
            let here = self.faces[current].centroid;
            for &node in &self.faces[current].face.nodes {
                for &next in self.faces_of(node) {
                    let there = self.faces[next].centroid;
                    let step: [f64; 3] = std::array::from_fn(|axis| there[axis] - here[axis]);
                    let total = distance + dot(step, step).sqrt();
                    if total > reach || best.get(&next).is_some_and(|&known| known <= total) {
                        continue;
                    }
                    best.insert(next, total);
                    // Non-negative floats order as their bits do.
                    queue.push(Reverse((total.to_bits(), next)));
                }
            }
        }
        false
    }

    /// The patches of `pairs` (see the module notes), slave side first, in
    /// the order of their first face.
    pub(crate) fn patches(&self, pairs: &BTreeSet<FacePair>) -> Vec<Patch> {
        let mut sets = ParitySets::default();
        for &(first, second) in pairs {
            sets.join(first, second, true);
        }
        let involved: Vec<usize> = sets.members();
        let member: BTreeSet<usize> = involved.iter().copied().collect();
        for &face in &involved {
            for &node in &self.faces[face].face.nodes {
                for &other in self.faces_of(node) {
                    if other > face
                        && member.contains(&other)
                        && self.faces[other].body == self.faces[face].body
                        && dot(self.faces[other].normal, self.faces[face].normal) >= SAME_SIDE
                    {
                        sets.join(face, other, false);
                    }
                }
            }
        }
        let mut groups: BTreeMap<usize, Patch> = BTreeMap::new();
        for &face in &involved {
            let (root, odd) = sets.find(face);
            groups.entry(root).or_default()[usize::from(odd)].push(face);
        }
        let mut patches: Vec<Patch> = groups
            .into_values()
            .filter(|[first, second]| !first.is_empty() && !second.is_empty())
            .map(|[first, second]| {
                let mean = |faces: &[usize]| {
                    faces.iter().map(|&face| self.faces[face].area).sum::<f64>()
                        / count_as_f64(faces.len())
                };
                let first_is_slave = match mean(&first).total_cmp(&mean(&second)) {
                    std::cmp::Ordering::Less => true,
                    std::cmp::Ordering::Greater => false,
                    // Equal sizes: the side with the first face, so the
                    // choice does not depend on the order of the search.
                    std::cmp::Ordering::Equal => first[0] < second[0],
                };
                if first_is_slave {
                    [first, second]
                } else {
                    [second, first]
                }
            })
            .collect();
        patches.sort_by_key(|[slave, master]| slave[0].min(master[0]));
        patches
    }

    /// The nodes that crossed a face during the solve (see the module
    /// notes), at the positions `at`, outside the patches `sides` (face →
    /// patch and side), with the pairs of each node's faces turned toward
    /// the face it crossed.
    pub(crate) fn penetrations(
        &self,
        at: &impl Fn(usize) -> [f64; 3],
        sides: &BTreeMap<usize, (usize, usize)>,
    ) -> Result<Vec<Penetration>, FemError> {
        let start = |node: usize| self.start_of(node);
        let placed: Vec<Option<Placed>> = (0..self.faces.len())
            .map(|index| self.placed(index, at))
            .collect();
        if self.faces.is_empty() {
            return Ok(Vec::new());
        }
        let grid = SpatialGrid::new(
            (0..self.faces.len()).filter(|&index| placed[index].is_some()),
            |index| {
                placed[index]
                    .as_ref()
                    .map_or([0.0; 3], |face| face.centroid)
            },
            CROSSING_DEPTH * self.largest,
        )
        .map_err(|error| FemError::Contact {
            reason: error.to_string(),
        })?;
        let mut found = Vec::new();
        for (&node, own_faces) in &self.node_faces {
            let point = at(node);
            let before = start(node);
            let mut deepest: Option<Penetration> = None;
            for face in grid.candidates(point, 1, 0) {
                let Some(placed_face) = &placed[face] else {
                    continue;
                };
                let surface = &self.faces[face];
                if surface.face.nodes.contains(&node) {
                    continue;
                }
                let offset: [f64; 3] =
                    std::array::from_fn(|axis| point[axis] - placed_face.centroid[axis]);
                let depth = -dot(placed_face.normal, offset);
                if depth <= self.tolerance || depth >= CROSSING_DEPTH * surface.size {
                    continue;
                }
                // In front of the face at the start: it crossed it during
                // the solve. Behind it from the start is the body's own
                // material, or an overlap the search before the solve saw.
                let start_offset: [f64; 3] =
                    std::array::from_fn(|axis| before[axis] - surface.centroid[axis]);
                if dot(surface.normal, start_offset) < -self.tolerance {
                    continue;
                }
                if !over(placed_face, point) {
                    continue;
                }
                let covered = sides.get(&face).is_some_and(|&(patch, side)| {
                    own_faces
                        .iter()
                        .any(|own| sides.get(own) == Some(&(patch, 1 - side)))
                });
                if covered {
                    continue;
                }
                let pairs: Vec<FacePair> = own_faces
                    .iter()
                    .copied()
                    .filter(|&own| {
                        placed[own].as_ref().is_some_and(|own_placed| {
                            dot(own_placed.normal, placed_face.normal) <= FACING
                        }) && (self.faces[own].body != surface.body || !self.neighbours(own, face))
                    })
                    .map(|own| (own.min(face), own.max(face)))
                    .collect();
                if pairs.is_empty() {
                    continue;
                }
                if deepest.as_ref().is_none_or(|known| depth > known.depth) {
                    deepest = Some(Penetration { node, depth, pairs });
                }
            }
            found.extend(deepest);
        }
        Ok(found)
    }
}

/// Whether `point` lies over the face, seen along its normal: on the inner
/// side of every edge, an edge itself included up to [`EDGE_TOLERANCE`].
fn over(face: &Placed, point: [f64; 3]) -> bool {
    let corners = &face.corners;
    (0..corners.len()).all(|index| {
        let start = corners[index];
        let end = corners[(index + 1) % corners.len()];
        let edge: [f64; 3] = std::array::from_fn(|axis| end[axis] - start[axis]);
        let to_point: [f64; 3] = std::array::from_fn(|axis| point[axis] - start[axis]);
        dot(cross(edge, to_point), face.normal) >= -EDGE_TOLERANCE * dot(edge, edge)
    })
}

/// Disjoint sets whose members also carry a side: joining two members on
/// opposite sides (`opposite`) or the same side, unless the sets they are in
/// already put them the other way, which leaves the sets as they are.
#[derive(Default)]
struct ParitySets {
    /// Each member's parent and its side relative to it.
    parent: BTreeMap<usize, (usize, bool)>,
}

impl ParitySets {
    fn find(&mut self, member: usize) -> (usize, bool) {
        let mut path = Vec::new();
        let mut current = member;
        let mut odd = false;
        loop {
            let (parent, flip) = *self.parent.entry(current).or_insert((current, false));
            if parent == current {
                break;
            }
            path.push((current, odd));
            odd ^= flip;
            current = parent;
        }
        // Point the path at the root, each with its side relative to it.
        for (node, before) in path {
            self.parent.insert(node, (current, odd ^ before));
        }
        (current, odd)
    }

    fn join(&mut self, first: usize, second: usize, opposite: bool) {
        let (first_root, first_odd) = self.find(first);
        let (second_root, second_odd) = self.find(second);
        if first_root == second_root {
            return;
        }
        let (child, parent) = if first_root < second_root {
            (second_root, first_root)
        } else {
            (first_root, second_root)
        };
        self.parent
            .insert(child, (parent, first_odd ^ second_odd ^ opposite));
    }

    fn members(&self) -> Vec<usize> {
        self.parent.keys().copied().collect()
    }
}

#[cfg(test)]
mod tests {
    use super::{over, Surface};
    use crate::material::Isotropic;
    use crate::mesh::TetMesh;
    use crate::surface::BoundaryFaces;

    /// A unit cube as six tetrahedra around its 0–7 diagonal: the boundary
    /// faces come wound both ways round.
    fn cube() -> TetMesh {
        let vertices: Vec<f64> = (0..8_u8)
            .flat_map(|bits| [bits & 1, (bits >> 1) & 1, bits >> 2].map(f64::from))
            .collect();
        let tets = [
            0, 1, 3, 7, 0, 3, 2, 7, 0, 2, 6, 7, 0, 6, 4, 7, 0, 4, 5, 7, 0, 5, 1, 7,
        ];
        let material = Isotropic::new(0, 210_000.0, 0.3).unwrap_or_else(|error| panic!("{error}"));
        TetMesh::new(&vertices, &tets, &[0; 6], vec![material])
            .unwrap_or_else(|error| panic!("{error}"))
    }

    /// Every face, at its own corners, lies over its own centroid, whichever
    /// way its corners are wound: the crossing check after the solve tests
    /// points against faces this way.
    #[test]
    fn a_face_lies_over_its_own_centroid_whichever_way_it_is_wound() {
        let mesh = cube();
        let surface = Surface::new(&mesh, &BoundaryFaces::new(&mesh), |_| false);
        let points = mesh.vertices();
        let at = |node: usize| points[node];
        assert_eq!(surface.faces.len(), 12);
        assert!(
            surface.faces.iter().any(|face| face.inward),
            "the cube has inward-wound faces"
        );
        for index in 0..surface.faces.len() {
            let Some(placed) = surface.placed(index, &at) else {
                panic!("face {index} is degenerate");
            };
            assert!(
                over(&placed, placed.centroid),
                "face {index} (inward-wound: {}) does not lie over its centroid",
                surface.faces[index].inward
            );
        }
    }
}
