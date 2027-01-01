// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Surface loads on the boundary of a solid mesh, turned into work-equivalent
//! nodal forces: `f_a = ∫_S N_a·t dS`, on the triangles of tetrahedra and the
//! quadrilaterals of hexahedra.
//!
//! For a constant traction t on a flat triangle of area A that is exactly t·A/3
//! per corner of a 3-node (linear) face. On a 6-node (quadratic) face the
//! corner shape functions integrate to zero and each mid-edge function to A/3,
//! so the corners get nothing and each edge node t·A/3.
//!
//! A quadrilateral is the bilinear patch through its four corners, and need not
//! be flat. Its 4 (bilinear) or 9 (biquadratic) shape functions are integrated
//! with the tensor Gauss–Legendre rule of order 2·order, 2² or 3² points (the
//! rule of MFEM's `VectorBoundaryLFIntegrator`, see `../NOTICE.md`), with the
//! pressure along the local normal at each point. On a flat
//! parallelogram that gives A/4 per corner, or A/36 per corner, A/9 per edge
//! node and 4A/9 at the centre.
//!
//! The semantics:
//!
//! * a selected face matches a boundary face by its (sorted) vertex triple or
//!   quadruple, and duplicates count once;
//! * a load with any selected face that matches no boundary face is refused
//!   (KOF-411): skipping it would spread a total force over a smaller area
//!   than the user picked;
//! * pressure p acts as the traction −p·n with n the outward unit normal;
//! * a total force F is spread as the uniform traction F / A over the matched
//!   area A, which must be positive (a quadrilateral's area integrated with
//!   the order-4 rule: 3² points);
//! * a moment M acts as the linear traction of [`crate::moment_load`], with
//!   the total moment M and zero net force over the matched faces;
//! * overlapping loads simply add up.

use std::collections::BTreeMap;

use crate::beam::section_joint::JointTriangle;
use crate::element::{quad_face_shape, square_rule};
use crate::error::FemError;
use crate::mesh::{
    cross, dot, local_edge, local_hex_edge, sub, ElementOrder, TetMesh, FACES_OF_HEX,
};
use crate::moment_load::{distribute_moment, triangle_samples, MomentSample};
use crate::mortar::MortarFace;

/// What one surface load applies.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum SurfaceLoadKind {
    /// Normal pressure, positive pushing into the body.
    Pressure(f64),
    /// Force per unit area, constant over the faces.
    Traction([f64; 3]),
    /// Total force, spread uniformly over the faces' area.
    Force([f64; 3]),
    /// Moment about the faces' area centroid (N·mm).
    Moment([f64; 3]),
}

/// How a load's face selection matched the mesh boundary.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SurfaceLoadReport {
    /// Distinct boundary faces the load acts on.
    pub matched: usize,
}

/// One boundary triangle: corners in the owning tet's order, outward
/// orientation not yet applied, and the tet's fourth vertex to orient it.
#[derive(Debug, Clone, Copy)]
struct TriangleFace {
    key: [u32; 3],
    corners: [u32; 3],
    opposite: u32,
    /// The nodes that carry the face's load: its corners on a linear mesh,
    /// its three edge nodes on a quadratic one (see the module notes).
    loaded: [u32; 3],
}

impl TriangleFace {
    fn with_edge_nodes(&self, mesh: &TetMesh) -> JointTriangle {
        JointTriangle {
            corners: self.corners,
            // `loaded` holds the edge nodes as (0, 1), (1, 2), (0, 2).
            edge_nodes: (mesh.order() == ElementOrder::Quadratic).then_some(self.loaded),
        }
    }
}

/// One boundary quadrilateral: corners in cyclic order, the owning hex's
/// centre to orient it, and the nodes its shape functions belong to.
#[derive(Debug, Clone, Copy)]
struct QuadFace {
    key: [u32; 4],
    corners: [u32; 4],
    inside: [f64; 3],
    /// Corners, then (quadratic) the edge nodes between consecutive corners
    /// and the face node — the order of `quad_face_shape`.
    nodes: [u32; 9],
}

/// The exterior faces of a solid mesh (faces used by exactly one element),
/// sorted by their vertices for lookup. Interfaces between bodies that share
/// nodes are interior. So is a hex face against two tet triangles, and both
/// triangles: the hex is a transition element joined to the tets
/// ([`crate::transition`]), so no load, tie or contact lands there.
#[derive(Debug, Clone)]
pub struct BoundaryFaces {
    triangles: Vec<TriangleFace>,
    quads: Vec<QuadFace>,
}

/// Local face k of a tet is the three corners other than k.
const FACES_OF_TET: [[usize; 3]; 4] = [[1, 2, 3], [0, 2, 3], [0, 1, 3], [0, 1, 2]];

fn sorted<const N: usize>(mut vertices: [u32; N]) -> [u32; N] {
    vertices.sort_unstable();
    vertices
}

/// The entries whose key occurs exactly once, sorted by key.
fn unique_by_key<T, K: Ord + Copy>(mut all: Vec<T>, key: impl Fn(&T) -> K) -> Vec<T> {
    all.sort_unstable_by_key(|entry| key(entry));
    let mut kept = Vec::new();
    let mut entries = all.into_iter().peekable();
    while let Some(entry) = entries.next() {
        let mut repeated = false;
        while entries.peek().is_some_and(|next| key(next) == key(&entry)) {
            entries.next();
            repeated = true;
        }
        if !repeated {
            kept.push(entry);
        }
    }
    kept
}

impl BoundaryFaces {
    #[must_use]
    pub fn new(mesh: &TetMesh) -> Self {
        let mut triangles = Vec::with_capacity(4 * mesh.tets().len());
        for (index, tet) in mesh.tets().iter().enumerate() {
            let nodes = mesh.element_nodes(index);
            for (opposite, local) in FACES_OF_TET.iter().enumerate() {
                let corners = local.map(|corner| tet[corner]);
                if mesh.is_interface_triangle(sorted(corners)) {
                    continue;
                }
                let loaded = match mesh.order() {
                    ElementOrder::Linear => corners,
                    ElementOrder::Quadratic => [[0, 1], [1, 2], [0, 2]]
                        .map(|[first, second]| nodes[4 + local_edge(local[first], local[second])]),
                };
                triangles.push(TriangleFace {
                    key: sorted(corners),
                    corners,
                    opposite: tet[opposite],
                    loaded,
                });
            }
        }
        let mut quads = Vec::with_capacity(6 * mesh.hexes().len());
        for (index, hex) in mesh.hexes().iter().enumerate() {
            let points = mesh.hex_corners(index);
            let inside =
                [0, 1, 2].map(|axis| points.iter().map(|point| point[axis]).sum::<f64>() / 8.0);
            for (face, local) in FACES_OF_HEX.iter().enumerate() {
                if mesh.is_interface_face(index, face) {
                    continue;
                }
                let corners = local.map(|corner| hex[corner]);
                let mut face_nodes = [0; 9];
                face_nodes[..4].copy_from_slice(&corners);
                if mesh.order() == ElementOrder::Quadratic {
                    for side in 0..4 {
                        let edge = local_hex_edge(local[side], local[(side + 1) % 4]);
                        face_nodes[4 + side] = mesh.hex_edge_node(index, edge);
                    }
                    face_nodes[8] = mesh.hex_face_node(index, face).unwrap_or_else(|| {
                        unreachable!("only an interface face, skipped above, has no node")
                    });
                }
                quads.push(QuadFace {
                    key: sorted(corners),
                    corners,
                    inside,
                    nodes: face_nodes,
                });
            }
        }
        Self {
            triangles: unique_by_key(triangles, |face| face.key),
            quads: unique_by_key(quads, |face| face.key),
        }
    }

    /// The boundary faces whose corners all lie on a surface (`on` says
    /// which vertices do), as mortar faces with the centroid of the element
    /// each bounds; on a quadratic mesh with their second-order nodes (a
    /// 6-node triangle, a 9-node quadrilateral).
    #[must_use]
    pub fn mortar_faces(&self, mesh: &TetMesh, on: impl Fn(u32) -> bool) -> Vec<MortarFace> {
        let points = mesh.vertices();
        let point = |vertex: u32| points[vertex as usize];
        let quadratic = mesh.order() == ElementOrder::Quadratic;
        let node_points = mesh.node_coordinates();
        let second_order = |nodes: &[u32]| -> (Vec<usize>, Vec<[f64; 3]>) {
            if !quadratic {
                return (Vec::new(), Vec::new());
            }
            nodes
                .iter()
                .map(|&node| (node as usize, node_points[node as usize]))
                .unzip()
        };
        let mut faces = Vec::new();
        for face in &self.triangles {
            if !face.corners.iter().all(|&corner| on(corner)) {
                continue;
            }
            let element = [
                face.corners[0],
                face.corners[1],
                face.corners[2],
                face.opposite,
            ];
            let element_centroid = [0, 1, 2].map(|axis| {
                element
                    .iter()
                    .map(|&vertex| point(vertex)[axis])
                    .sum::<f64>()
                    / 4.0
            });
            // `loaded` holds the edge nodes as (0, 1), (1, 2), (0, 2): edge
            // i from corner i to corner i + 1.
            let (second_order, second_order_points) = second_order(&face.loaded);
            faces.push(MortarFace {
                nodes: face.corners.iter().map(|&corner| corner as usize).collect(),
                points: face.corners.iter().map(|&corner| point(corner)).collect(),
                element_centroid,
                second_order,
                second_order_points,
            });
        }
        for face in &self.quads {
            if !face.corners.iter().all(|&corner| on(corner)) {
                continue;
            }
            let (second_order, second_order_points) = second_order(&face.nodes[4..]);
            faces.push(MortarFace {
                nodes: face.corners.iter().map(|&corner| corner as usize).collect(),
                points: face.corners.iter().map(|&corner| point(corner)).collect(),
                element_centroid: face.inside,
                second_order,
                second_order_points,
            });
        }
        faces
    }

    /// The unit outward normal of the boundary at each vertex of `mesh`: the
    /// sum of the outward area vectors of the boundary faces it is a corner
    /// of, normalised (an edge or corner vertex gets the mean direction of
    /// its faces); zero for a vertex on no boundary face.
    #[must_use]
    pub fn vertex_normals(&self, mesh: &TetMesh) -> Vec<[f64; 3]> {
        let mut sums = vec![[0.0; 3]; mesh.vertices().len()];
        self.each_outward(mesh, |corners, area| {
            for &corner in corners {
                add_to(&mut sums[corner as usize], area);
            }
        });
        sums.into_iter().map(unit_or_zero).collect()
    }

    /// The unit outward normal of the boundary faces each of `groups` groups
    /// of vertices covers (`group` says which group a vertex is in, if any):
    /// the sum of the outward area vectors of the faces whose corners are
    /// all in it, normalised; zero for a group that covers no face.
    #[must_use]
    pub fn group_normals(
        &self,
        mesh: &TetMesh,
        groups: usize,
        group: impl Fn(u32) -> Option<usize>,
    ) -> Vec<[f64; 3]> {
        let mut sums = vec![[0.0; 3]; groups];
        self.each_outward(mesh, |corners, area| {
            let Some(first) = group(corners[0]) else {
                return;
            };
            if first < groups && corners.iter().all(|&corner| group(corner) == Some(first)) {
                add_to(&mut sums[first], area);
            }
        });
        sums.into_iter().map(unit_or_zero).collect()
    }

    /// Each vertex's share of the area of the boundary faces of its group
    /// (`group` says which of `groups` groups a vertex is in, if any): a third
    /// of every triangle whose corners are all in one group, a quadrilateral
    /// split into two triangles. The share-weighted mean of a group's
    /// vertices is then the area centroid of its faces, exactly for flat
    /// faces (KOF-665). Zero at a vertex on no such face.
    #[must_use]
    pub fn group_vertex_areas(
        &self,
        mesh: &TetMesh,
        groups: usize,
        group: impl Fn(u32) -> Option<usize>,
    ) -> Vec<f64> {
        let points = mesh.vertices();
        let mut shares = vec![0.0; points.len()];
        let in_one_group = |corners: &[u32]| {
            group(corners[0]).is_some_and(|first| {
                first < groups && corners.iter().all(|&corner| group(corner) == Some(first))
            })
        };
        let mut add = |corners: [u32; 3]| {
            let [first, second, third] = corners.map(|vertex| points[vertex as usize]);
            let doubled = cross(sub(second, first), sub(third, first));
            let third_of_area = 0.5 * dot(doubled, doubled).sqrt() / 3.0;
            for vertex in corners {
                shares[vertex as usize] += third_of_area;
            }
        };
        for face in &self.triangles {
            if in_one_group(&face.corners) {
                add(face.corners);
            }
        }
        for face in &self.quads {
            if in_one_group(&face.corners) {
                let [first, second, third, fourth] = face.corners;
                add([first, second, third]);
                add([first, third, fourth]);
            }
        }
        shares
    }

    /// Visit every boundary face with its corners and its outward area
    /// vector (twice the area for a triangle; for a quadrilateral the cross
    /// product of its diagonals, also twice its area).
    fn each_outward(&self, mesh: &TetMesh, mut visit: impl FnMut(&[u32], [f64; 3])) {
        let points = mesh.vertices();
        let point = |vertex: u32| points[vertex as usize];
        let outward = |area: [f64; 3], from: [f64; 3], inside: [f64; 3]| {
            if dot(area, sub(inside, from)) > 0.0 {
                area.map(|value| -value)
            } else {
                area
            }
        };
        for face in &self.triangles {
            let [first, second, third] = face.corners.map(point);
            visit(
                &face.corners,
                outward(
                    cross(sub(second, first), sub(third, first)),
                    first,
                    point(face.opposite),
                ),
            );
        }
        for face in &self.quads {
            let [first, second, third, fourth] = face.corners.map(point);
            visit(
                &face.corners,
                outward(
                    cross(sub(third, first), sub(fourth, second)),
                    first,
                    face.inside,
                ),
            );
        }
    }

    /// Boundary triangles plus boundary quadrilaterals.
    #[must_use]
    pub fn len(&self) -> usize {
        self.triangles.len() + self.quads.len()
    }

    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.triangles.is_empty() && self.quads.is_empty()
    }

    /// Visit every higher-order node on the boundary of a quadratic mesh, once
    /// per boundary face it sits on, as `visit(face corners, node, between)`:
    /// each edge node of a face with the edge's two ends, and each hex face
    /// node with the face's four corners. `between` are the vertices whose
    /// mean the node lies at on a straight-sided face. Nothing on a linear
    /// mesh.
    pub(crate) fn for_each_higher_order_node(
        &self,
        mesh: &TetMesh,
        mut visit: impl FnMut(&[u32], u32, &[u32]),
    ) {
        if mesh.order() == ElementOrder::Linear {
            return;
        }
        for face in &self.triangles {
            let corners = face.corners;
            for (&node, [first, second]) in face.loaded.iter().zip([[0, 1], [1, 2], [0, 2]]) {
                visit(&corners, node, &[corners[first], corners[second]]);
            }
        }
        for face in &self.quads {
            let corners = face.corners;
            for side in 0..4 {
                let ends = [corners[side], corners[(side + 1) % 4]];
                visit(&corners, face.nodes[4 + side], &ends);
            }
            visit(&corners, face.nodes[8], &corners);
        }
    }

    fn find_triangle(&self, vertices: [u32; 3]) -> Option<usize> {
        let key = sorted(vertices);
        self.triangles
            .binary_search_by_key(&key, |face| face.key)
            .ok()
    }

    fn find_quad(&self, vertices: [u32; 4]) -> Option<usize> {
        let key = sorted(vertices);
        self.quads.binary_search_by_key(&key, |face| face.key).ok()
    }

    /// Outward area vector (normal × area) of boundary triangle `index`.
    fn area_vector(&self, mesh: &TetMesh, index: usize) -> [f64; 3] {
        let face = self.triangles[index];
        let points = mesh.vertices();
        let [first, second, third] = face.corners.map(|vertex| points[vertex as usize]);
        let doubled = cross(sub(second, first), sub(third, first));
        let inward = dot(doubled, sub(points[face.opposite as usize], first)) > 0.0;
        doubled.map(|component| if inward { -0.5 } else { 0.5 } * component)
    }

    /// The boundary triangles whose three corners all satisfy `grips`, with
    /// their edge nodes on a quadratic mesh.
    pub(crate) fn gripped_triangles(
        &self,
        mesh: &TetMesh,
        grips: impl Fn(u32) -> bool,
    ) -> Vec<JointTriangle> {
        self.triangles
            .iter()
            .filter(|face| face.corners.iter().all(|&corner| grips(corner)))
            .map(|face| face.with_edge_nodes(mesh))
            .collect()
    }

    /// The boundary triangles over these vertex triples, each once and in the
    /// boundary's order, or the first triple that is none.
    pub(crate) fn named_triangles(
        &self,
        mesh: &TetMesh,
        triples: &[[u32; 3]],
    ) -> Result<Vec<JointTriangle>, [u32; 3]> {
        let mut found = triples
            .iter()
            .map(|&triple| self.find_triangle(triple).ok_or(triple))
            .collect::<Result<Vec<usize>, _>>()?;
        found.sort_unstable();
        found.dedup();
        Ok(found
            .into_iter()
            .map(|index| self.triangles[index].with_edge_nodes(mesh))
            .collect())
    }

    /// Area of boundary quadrilateral `index`, integrated with the 3²-point
    /// rule, exact for the area of a bilinear patch.
    fn quad_area(&self, mesh: &TetMesh, index: usize) -> f64 {
        let patch = QuadPatch::new(mesh, &self.quads[index]);
        square_rule(3)
            .into_iter()
            .map(|(point, weight)| {
                let normal = patch.normal(point);
                weight * dot(normal, normal).sqrt()
            })
            .sum()
    }

    /// The boundary faces a load's selection names, sorted and distinct.
    ///
    /// # Errors
    /// [`FemError::SurfaceLoadUnmatched`] when any selected face is not on
    /// the boundary, or none is selected.
    fn matched(
        &self,
        load: usize,
        triangles: &[[u32; 3]],
        quadrilaterals: &[[u32; 4]],
    ) -> Result<(Vec<usize>, Vec<usize>), FemError> {
        let selected = triangles.len() + quadrilaterals.len();
        let mut matched_triangles: Vec<usize> = triangles
            .iter()
            .filter_map(|&vertices| self.find_triangle(vertices))
            .collect();
        let mut matched_quads: Vec<usize> = quadrilaterals
            .iter()
            .filter_map(|&vertices| self.find_quad(vertices))
            .collect();
        let unmatched = selected - matched_triangles.len() - matched_quads.len();
        // Also an empty selection: a load that would apply nothing.
        if unmatched > 0 || selected == 0 {
            return Err(FemError::SurfaceLoadUnmatched {
                load,
                unmatched,
                selected,
            });
        }
        matched_triangles.sort_unstable();
        matched_triangles.dedup();
        matched_quads.sort_unstable();
        matched_quads.dedup();
        Ok((matched_triangles, matched_quads))
    }

    /// Add the nodal forces of one surface load to `forces` (3 per node).
    /// `triangles` and `quadrilaterals` hold the selected faces as vertex
    /// triples and quadruples; `load` names the load in errors.
    ///
    /// # Errors
    /// [`FemError::SurfaceLoadUnmatched`] when any selected face is not on
    /// the boundary (the load is then not applied at all), [`FemError::SurfaceLoadArea`] for a total force over zero
    /// area, [`FemError::MomentLoad`] for a moment on faces along a line,
    /// [`FemError::NonFinite`] for a non-finite load value,
    /// [`FemError::ForceLength`] when `forces` does not fit the mesh.
    pub fn apply(
        &self,
        mesh: &TetMesh,
        load: usize,
        triangles: &[[u32; 3]],
        quadrilaterals: &[[u32; 4]],
        kind: SurfaceLoadKind,
        forces: &mut [f64],
    ) -> Result<SurfaceLoadReport, FemError> {
        let count = mesh.dof_count();
        if forces.len() != count {
            return Err(FemError::ForceLength {
                len: forces.len(),
                count,
            });
        }
        let values: &[f64] = match &kind {
            SurfaceLoadKind::Pressure(pressure) => std::slice::from_ref(pressure),
            SurfaceLoadKind::Traction(vector)
            | SurfaceLoadKind::Force(vector)
            | SurfaceLoadKind::Moment(vector) => vector,
        };
        if let Some(&value) = values.iter().find(|value| !value.is_finite()) {
            return Err(FemError::NonFinite {
                what: "a surface load value",
                value,
            });
        }
        let (matched_triangles, matched_quads) = self.matched(load, triangles, quadrilaterals)?;
        if let SurfaceLoadKind::Moment(moment) = kind {
            self.apply_moment(mesh, moment, &matched_triangles, &matched_quads, forces)?;
            return Ok(SurfaceLoadReport {
                matched: matched_triangles.len() + matched_quads.len(),
            });
        }
        let area_vectors: Vec<[f64; 3]> = matched_triangles
            .iter()
            .map(|&index| self.area_vector(mesh, index))
            .collect();
        let total_area: f64 = area_vectors
            .iter()
            .map(|vector| dot(*vector, *vector).sqrt())
            .sum::<f64>()
            + matched_quads
                .iter()
                .map(|&index| self.quad_area(mesh, index))
                .sum::<f64>();
        if matches!(kind, SurfaceLoadKind::Force(_)) && total_area <= 0.0 {
            return Err(FemError::SurfaceLoadArea {
                load,
                area: total_area,
            });
        }
        // The load on a patch with outward area vector `area_vector` (normal ×
        // area) and area `area`.
        let patch_force = |area_vector: [f64; 3], area: f64| -> [f64; 3] {
            match kind {
                // −p·n·A = −p·(outward area vector).
                SurfaceLoadKind::Pressure(pressure) => {
                    area_vector.map(|component| -pressure * component)
                }
                SurfaceLoadKind::Traction(traction) => traction.map(|component| component * area),
                SurfaceLoadKind::Force(force) => {
                    force.map(|component| component * area / total_area)
                }
                SurfaceLoadKind::Moment(_) => unreachable!("a moment returned above"),
            }
        };
        for (&index, area_vector) in matched_triangles.iter().zip(&area_vectors) {
            let area = dot(*area_vector, *area_vector).sqrt();
            // Force on the whole face, a third to each loaded node.
            let face_force = patch_force(*area_vector, area);
            for node in self.triangles[index].loaded {
                for axis in 0..3 {
                    forces[3 * node as usize + axis] += face_force[axis] / 3.0;
                }
            }
        }
        let quadratic = mesh.order() == ElementOrder::Quadratic;
        let rule = square_rule(if quadratic { 3 } else { 2 });
        for &index in &matched_quads {
            let face = &self.quads[index];
            let patch = QuadPatch::new(mesh, face);
            let nodes = if quadratic {
                &face.nodes[..]
            } else {
                &face.nodes[..4]
            };
            for &(point, weight) in &rule {
                // The area element of this point, as an outward area vector.
                let element = patch.normal(point).map(|component| component * weight);
                let density = patch_force(element, dot(element, element).sqrt());
                for (&node, shape) in nodes.iter().zip(quad_face_shape(quadratic, point)) {
                    for axis in 0..3 {
                        forces[3 * node as usize + axis] += shape * density[axis];
                    }
                }
            }
        }
        Ok(SurfaceLoadReport {
            matched: matched_triangles.len() + matched_quads.len(),
        })
    }

    /// Add the nodal forces of a moment on the matched boundary faces: the
    /// linear traction of [`crate::moment_load`], integrated with each face's
    /// own shape functions, at the edge (and face) nodes of a quadratic mesh
    /// too.
    fn apply_moment(
        &self,
        mesh: &TetMesh,
        moment: [f64; 3],
        triangles: &[usize],
        quads: &[usize],
        forces: &mut [f64],
    ) -> Result<(), FemError> {
        let quadratic = mesh.order() == ElementOrder::Quadratic;
        let mut samples = Vec::new();
        for &index in triangles {
            let face = &self.triangles[index];
            let vector = self.area_vector(mesh, index);
            samples.extend(triangle_samples(
                face.corners,
                quadratic.then_some(face.loaded),
                dot(vector, vector).sqrt(),
            ));
        }
        for &index in quads {
            let face = &self.quads[index];
            let patch = QuadPatch::new(mesh, face);
            let nodes = if quadratic {
                &face.nodes[..]
            } else {
                &face.nodes[..4]
            };
            for (point, weight) in square_rule(3) {
                let normal = patch.normal(point);
                samples.push(MomentSample {
                    weight: weight * dot(normal, normal).sqrt(),
                    shapes: nodes
                        .iter()
                        .copied()
                        .zip(quad_face_shape(quadratic, point))
                        .collect(),
                });
            }
        }
        let loads = distribute_moment(moment, &samples, mesh.node_coordinates())?;
        if loads
            .moments
            .iter()
            .any(|(_, nodal)| nodal.iter().any(|&value| value != 0.0))
        {
            return Err(FemError::MomentLoad {
                reason: "the selected solid faces lie along a line, and a solid's nodes have \
                         no rotations to take a twist about it",
            });
        }
        for (node, force) in loads.forces {
            for axis in 0..3 {
                forces[3 * node as usize + axis] += force[axis];
            }
        }
        Ok(())
    }
}

/// The bilinear patch of a boundary quadrilateral, oriented outward.
struct QuadPatch {
    corners: [[f64; 3]; 4],
    /// +1 when the corners' cyclic order already points outward, −1 if not.
    sign: f64,
}

impl QuadPatch {
    fn new(mesh: &TetMesh, face: &QuadFace) -> Self {
        let points = mesh.vertices();
        let corners = face.corners.map(|vertex| points[vertex as usize]);
        let mut patch = Self { corners, sign: 1.0 };
        let centre =
            [0, 1, 2].map(|axis| corners.iter().map(|point| point[axis]).sum::<f64>() / 4.0);
        if dot(patch.normal([0.5, 0.5]), sub(face.inside, centre)) > 0.0 {
            patch.sign = -1.0;
        }
        patch
    }

    /// Outward normal scaled by the area element, `x_s × x_t`, at `point` of the
    /// unit square (corners at (0,0), (1,0), (1,1), (0,1)).
    fn normal(&self, point: [f64; 2]) -> [f64; 3] {
        let [first, second, third, fourth] = self.corners;
        let [along_s, along_t] = point;
        let tangent_s: [f64; 3] = std::array::from_fn(|axis| {
            (1.0 - along_t) * (second[axis] - first[axis]) + along_t * (third[axis] - fourth[axis])
        });
        let tangent_t: [f64; 3] = std::array::from_fn(|axis| {
            (1.0 - along_s) * (fourth[axis] - first[axis]) + along_s * (third[axis] - second[axis])
        });
        cross(tangent_s, tangent_t).map(|component| self.sign * component)
    }
}

/// Each node's share of the area of the part of a triangulated surface that
/// lies between two planes: the points x with `depths[0] ≤ (x − origin)·â ≤
/// depths[1]`, â the unit `axis` — how a screw's engaged length grips the
/// wall of its hole. A facet the planes cut is clipped to the slab, and each
/// of its corners gets the clipped area `A_c` times its linear shape function
/// at the clipped region's centroid c, `A_c·λᵢ(c)`: the integral of the shape
/// function over the region, the consistent share of a uniform load, so a
/// facet inside the slab gives A/3 to each corner. The shares' total and
/// first moment are the region's exact area and first moment, whatever the
/// mesh's rings, so their weighted centroid is the region's. Summed per node,
/// sorted by node, zero shares left out.
///
/// # Errors
/// [`FemError::CouplingInput`] when the axis has no length, the depths are
/// not finite and increasing, a facet names a point out of range, or the
/// slab holds no area of the surface.
pub fn slab_area_shares(
    points: &[[f64; 3]],
    triangles: &[[u32; 3]],
    origin: [f64; 3],
    axis: [f64; 3],
    depths: [f64; 2],
) -> Result<Vec<(usize, f64)>, FemError> {
    let refuse = |reason: String| Err(FemError::CouplingInput { reason });
    let length = dot(axis, axis).sqrt();
    if !(length.is_finite() && length > 0.0) {
        return refuse(format!("the slab's axis {axis:?} has no direction"));
    }
    let unit = axis.map(|component| component / length);
    let [near, far] = depths;
    if !(near.is_finite() && far.is_finite() && near < far) {
        return refuse(format!(
            "the slab's depths {near} and {far} must be finite and increasing"
        ));
    }
    let mut shares: BTreeMap<usize, f64> = BTreeMap::new();
    for (index, triangle) in triangles.iter().enumerate() {
        let mut corners = [[0.0; 3]; 3];
        for (corner, &vertex) in corners.iter_mut().zip(triangle) {
            *corner = *points
                .get(vertex as usize)
                .ok_or_else(|| FemError::CouplingInput {
                    reason: format!(
                        "triangle {index} references point {vertex}, but there are {} points",
                        points.len()
                    ),
                })?;
        }
        let depth = |point: [f64; 3]| dot(sub(point, origin), unit);
        let mut region = corners.to_vec();
        region = clip(&region, |point| depth(point) - near);
        region = clip(&region, |point| far - depth(point));
        let Some((area, centroid)) = polygon_area_centroid(&region) else {
            continue;
        };
        let Some(weights) = barycentric(&corners, centroid) else {
            continue;
        };
        for (&vertex, weight) in triangle.iter().zip(weights) {
            *shares.entry(vertex as usize).or_insert(0.0) += area * weight;
        }
    }
    shares.retain(|_, share| *share > 0.0);
    if shares.is_empty() {
        return refuse(format!(
            "the slab from depth {near} to {far} along {axis:?} holds no area of the surface"
        ));
    }
    Ok(shares.into_iter().collect())
}

/// The part of a convex polygon where `side` ≥ 0 (Sutherland–Hodgman
/// against one plane; Sutherland & Hodgman, "Reentrant polygon clipping",
/// CACM 17(1), 1974).
fn clip(polygon: &[[f64; 3]], side: impl Fn([f64; 3]) -> f64) -> Vec<[f64; 3]> {
    let mut out = Vec::with_capacity(polygon.len() + 1);
    for (index, &current) in polygon.iter().enumerate() {
        let next = polygon[(index + 1) % polygon.len()];
        let (here, there) = (side(current), side(next));
        if here >= 0.0 {
            out.push(current);
        }
        if (here >= 0.0) != (there >= 0.0) {
            let along = here / (here - there);
            out.push([0, 1, 2].map(|axis| current[axis] + along * (next[axis] - current[axis])));
        }
    }
    out
}

/// Area and centroid of a flat convex polygon, by a fan of triangles from
/// its first corner; `None` when it has no area.
fn polygon_area_centroid(polygon: &[[f64; 3]]) -> Option<(f64, [f64; 3])> {
    let first = *polygon.first()?;
    let mut area = 0.0;
    let mut moment = [0.0; 3];
    for pair in polygon[1..].windows(2) {
        let doubled = cross(sub(pair[0], first), sub(pair[1], first));
        let part = 0.5 * dot(doubled, doubled).sqrt();
        area += part;
        for (axis, value) in moment.iter_mut().enumerate() {
            *value += part * (first[axis] + pair[0][axis] + pair[1][axis]) / 3.0;
        }
    }
    (area > 0.0).then(|| (area, moment.map(|value| value / area)))
}

/// The linear shape functions of a triangle at a point in its plane (its
/// barycentric coordinates); `None` for a triangle without area.
fn barycentric(corners: &[[f64; 3]; 3], point: [f64; 3]) -> Option<[f64; 3]> {
    let normal = cross(sub(corners[1], corners[0]), sub(corners[2], corners[0]));
    let doubled = dot(normal, normal);
    if doubled <= 0.0 {
        return None;
    }
    Some([0, 1, 2].map(|corner| {
        let (first, second) = (corners[(corner + 1) % 3], corners[(corner + 2) % 3]);
        dot(normal, cross(sub(first, point), sub(second, point))) / doubled
    }))
}

fn add_to(sum: &mut [f64; 3], value: [f64; 3]) {
    for axis in 0..3 {
        sum[axis] += value[axis];
    }
}

/// `vector` scaled to unit length, or zero where it has none.
fn unit_or_zero(vector: [f64; 3]) -> [f64; 3] {
    let length = dot(vector, vector).sqrt();
    if length > 0.0 {
        vector.map(|value| value / length)
    } else {
        [0.0; 3]
    }
}
