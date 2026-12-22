// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

use std::collections::HashMap;

use crate::count::index_as_u32;
use crate::error::FemError;
use crate::mesh::ElementOrder;
use crate::plane::element::Geometry;
use crate::plane::frame::PlaneFrame;

/// The two 2D idealisations of a prismatic or thin part.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Idealisation {
    /// σzz = τxz = τyz = 0: a thin plate loaded in its own plane.
    PlaneStress,
    /// εzz = γxz = γyz = 0: a long prismatic part that cannot deform along
    /// its axis.
    PlaneStrain,
}

/// Points further from the plane than this share of the mesh's extent are
/// not on it: far above the round-off of a mesher, far below a modelling
/// mistake.
const OFF_PLANE: f64 = 1e-6;

/// A triangle whose doubled area is below this share of its longest edge
/// squared has collinear corners.
const DEGENERATE: f64 = 1e-12;

/// The settings that make a triangulation a 2D model: the idealisation,
/// the thickness t in mm, and the element order.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PlaneSection {
    pub idealisation: Idealisation,
    pub thickness: f64,
    pub order: ElementOrder,
}

/// An isotropic material, validated for the idealisation it is used under.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PlaneMaterial {
    young: f64,
    poisson: f64,
}

impl PlaneMaterial {
    /// # Errors
    /// [`FemError::YoungsModulus`] for E ≤ 0, [`FemError::Plane`] for ν
    /// outside (−1, 0.5] under plane stress or outside (−1, 0.5) under plane
    /// strain, where ν = 0.5 makes the material incompressible and D
    /// singular. `index` names the material in the error.
    pub fn new(
        index: usize,
        young: f64,
        poisson: f64,
        idealisation: Idealisation,
    ) -> Result<Self, FemError> {
        if !(young.is_finite() && young > 0.0) {
            return Err(FemError::YoungsModulus {
                index,
                value: young,
            });
        }
        let in_range = poisson.is_finite()
            && poisson > -1.0
            && match idealisation {
                Idealisation::PlaneStress => poisson <= 0.5,
                Idealisation::PlaneStrain => poisson < 0.5,
            };
        if in_range {
            return Ok(Self { young, poisson });
        }
        let reason = match idealisation {
            Idealisation::PlaneStrain if poisson >= 0.5 => format!(
                "material {index}: Poisson's ratio {poisson} is not allowed under plane strain: \
                 at 0.5 the material is incompressible and its plane-strain stiffness is \
                 singular, so ν must lie below 0.5"
            ),
            Idealisation::PlaneStrain => format!(
                "material {index}: Poisson's ratio must lie in (-1, 0.5) under plane strain, \
                 got {poisson}"
            ),
            Idealisation::PlaneStress => format!(
                "material {index}: Poisson's ratio must lie in (-1, 0.5] under plane stress, \
                 got {poisson}"
            ),
        };
        Err(FemError::Plane { reason })
    }

    #[must_use]
    pub fn young(&self) -> f64 {
        self.young
    }

    #[must_use]
    pub fn poisson(&self) -> f64 {
        self.poisson
    }

    /// The constitutive matrix D relating (σxx, σyy, τxy) to (εxx, εyy, γxy).
    #[must_use]
    pub fn d_matrix(&self, idealisation: Idealisation) -> [[f64; 3]; 3] {
        let (young, poisson) = (self.young, self.poisson);
        match idealisation {
            Idealisation::PlaneStress => {
                let scale = young / (1.0 - poisson * poisson);
                [
                    [scale, scale * poisson, 0.0],
                    [scale * poisson, scale, 0.0],
                    [0.0, 0.0, scale * (1.0 - poisson) / 2.0],
                ]
            }
            Idealisation::PlaneStrain => {
                let scale = young / ((1.0 + poisson) * (1.0 - 2.0 * poisson));
                [
                    [scale * (1.0 - poisson), scale * poisson, 0.0],
                    [scale * poisson, scale * (1.0 - poisson), 0.0],
                    [0.0, 0.0, scale * (1.0 - 2.0 * poisson) / 2.0],
                ]
            }
        }
    }
}

/// Where a quadratic mesh puts the midside node of the edge between two
/// vertices: a point of the CAD curve the edge lies on, x, y, z on the
/// model's plane. An edge without one takes the middle of its chord.
#[derive(Debug, Clone, PartialEq)]
pub struct EdgeMidpoint {
    pub ends: [u32; 2],
    pub point: [f64; 3],
}

/// One edge of the triangulation, keyed by its sorted vertex pair.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Edge {
    /// How many triangles share it: 1 on the boundary.
    pub(crate) triangles: usize,
    /// The vertex opposite the edge in a triangle using it.
    pub(crate) opposite: u32,
    /// The midpoint node of a quadratic mesh.
    pub(crate) midpoint: Option<u32>,
}

/// Every edge of a triangulation by its sorted vertex pair.
pub(crate) type EdgeMap = HashMap<(u32, u32), Edge>;

/// Which nodes each triangle has ([`connect`]): the vertices, and on a
/// quadratic mesh one midpoint node per edge, numbered after them.
pub(crate) struct Connection {
    /// The nodes of every triangle, as [`PlaneMesh`] stores them.
    pub(crate) elements: Vec<u32>,
    pub(crate) edges: EdgeMap,
    /// The two vertices of each midpoint node, node `vertex_count + k` being
    /// the midpoint of `midpoints[k]`.
    pub(crate) midpoints: Vec<[u32; 2]>,
}

/// A validated 2D triangulation in its plane's (u, v) frame. See the
/// module documentation for the node numbering.
#[derive(Debug, Clone)]
pub struct PlaneMesh {
    frame: PlaneFrame,
    vertex_count: usize,
    /// (u, v) of every node: the vertices, then a quadratic mesh's midpoints.
    nodes: Vec<[f64; 2]>,
    /// The nodes of every triangle: its corners, then (quadratic) the
    /// midpoints of edges 0–1, 1–2 and 2–0.
    elements: Vec<u32>,
    nodes_per_element: usize,
    material_of_triangle: Vec<u32>,
    materials: Vec<PlaneMaterial>,
    thickness: f64,
    idealisation: Idealisation,
    order: ElementOrder,
    edges: EdgeMap,
    used: Vec<bool>,
}

/// The sorted key of the edge between two vertices.
pub(crate) fn edge_key(first: u32, second: u32) -> (u32, u32) {
    (first.min(second), first.max(second))
}

/// Local corner pairs of a triangle's edges, in the order their midpoints
/// are numbered.
pub(crate) const TRIANGLE_EDGES: [[usize; 2]; 3] = [[0, 1], [1, 2], [2, 0]];

impl PlaneMesh {
    /// `vertices`: x, y, z per vertex, on the plane of `frame`. `triangles`:
    /// three vertex indices each. `edge_midpoints`: the points of the curves
    /// the edges on a curved CAD edge lie on, where a quadratic mesh puts
    /// their midside nodes, so its triangles follow the curve; a linear mesh
    /// checks them and adds no node. `material_of_triangle`: an index into
    /// `materials`, which holds (E, ν) pairs.
    ///
    /// # Errors
    /// A [`FemError`] naming the first malformed array, index, vertex or
    /// midpoint off the plane, midpoint of no edge or of one edge twice,
    /// degenerate triangle, triangle a midpoint turns inside out, material or
    /// thickness.
    pub fn new(
        vertices: &[f64],
        triangles: &[u32],
        edge_midpoints: &[EdgeMidpoint],
        material_of_triangle: &[u32],
        materials: &[[f64; 2]],
        frame: PlaneFrame,
        section: PlaneSection,
    ) -> Result<Self, FemError> {
        let PlaneSection {
            idealisation,
            thickness,
            order,
        } = section;
        if !(thickness.is_finite() && thickness > 0.0) {
            return Err(FemError::Plane {
                reason: format!(
                    "every 2D model needs a thickness t > 0 in mm (the plate thickness under \
                     plane stress, the depth under plane strain), got {thickness}"
                ),
            });
        }
        let materials = materials
            .iter()
            .enumerate()
            .map(|(index, &[young, poisson])| {
                PlaneMaterial::new(index, young, poisson, idealisation)
            })
            .collect::<Result<Vec<_>, _>>()?;
        check_arrays(vertices, triangles, material_of_triangle, materials.len())?;
        let corners = triangles.as_chunks::<3>().0;
        let extent = extent(vertices)?;
        let mut nodes = project(vertices, &frame, extent)?;
        check_shapes(&nodes, corners)?;
        let vertex_count = nodes.len();
        check_fans(corners, vertex_count)?;
        let on_curves = curve_points(edge_midpoints, &frame, extent)?;
        let Connection {
            elements,
            edges,
            midpoints,
        } = connect(corners, vertex_count, order)?;
        place_midpoints(&mut nodes, &midpoints, &on_curves);
        check_curved(&nodes, &elements, &edges, &on_curves, order)?;
        let mut used = vec![false; vertex_count];
        for &vertex in triangles {
            used[vertex as usize] = true;
        }
        Ok(Self {
            frame,
            vertex_count,
            nodes,
            elements,
            nodes_per_element: match order {
                ElementOrder::Linear => 3,
                ElementOrder::Quadratic => 6,
            },
            material_of_triangle: material_of_triangle.to_vec(),
            materials,
            thickness,
            idealisation,
            order,
            edges,
            used,
        })
    }

    #[must_use]
    pub fn frame(&self) -> &PlaneFrame {
        &self.frame
    }

    #[must_use]
    pub fn triangle_count(&self) -> usize {
        self.material_of_triangle.len()
    }

    #[must_use]
    pub fn vertex_count(&self) -> usize {
        self.vertex_count
    }

    /// Vertices and, when quadratic, edge midpoints.
    #[must_use]
    pub fn node_count(&self) -> usize {
        self.nodes.len()
    }

    /// (u, v) of every node, vertices first.
    #[must_use]
    pub fn node_coordinates(&self) -> &[[f64; 2]] {
        &self.nodes
    }

    /// x, y, z of every node, vertices first: where a quadratic mesh's
    /// midpoints lie in the 3D model.
    #[must_use]
    pub fn global_coordinates(&self) -> Vec<f64> {
        self.nodes
            .iter()
            .flat_map(|&point| self.frame.point(point))
            .collect()
    }

    /// The nodes of `triangle`: its corners, then (quadratic) its midpoints.
    #[must_use]
    pub fn element_nodes(&self, triangle: usize) -> &[u32] {
        &self.elements[self.nodes_per_element * triangle..][..self.nodes_per_element]
    }

    #[must_use]
    pub fn material(&self, triangle: usize) -> &PlaneMaterial {
        &self.materials[self.material_of_triangle[triangle] as usize]
    }

    #[must_use]
    pub fn thickness(&self) -> f64 {
        self.thickness
    }

    #[must_use]
    pub fn idealisation(&self) -> Idealisation {
        self.idealisation
    }

    #[must_use]
    pub fn order(&self) -> ElementOrder {
        self.order
    }

    /// Whether a triangle uses node `node`: a vertex the triangles do not
    /// list has no stiffness. Every midpoint belongs to a triangle.
    #[must_use]
    pub fn is_used(&self, node: usize) -> bool {
        node >= self.vertex_count || self.used[node]
    }

    /// Vertices no triangle lists.
    #[must_use]
    pub fn unused_vertex_count(&self) -> usize {
        self.used.iter().filter(|&&used| !used).count()
    }

    pub(crate) fn edge(&self, first: u32, second: u32) -> Option<&Edge> {
        self.edges.get(&edge_key(first, second))
    }

    /// The displacement of every node in 3D, x, y, z per node, from the
    /// 2D solution (ux, uy per node).
    ///
    /// # Errors
    /// [`FemError::DisplacementLength`] when `displacements` is not two per
    /// node.
    pub fn translations(&self, displacements: &[f64]) -> Result<Vec<f64>, FemError> {
        self.check_length(displacements)?;
        Ok(displacements
            .as_chunks::<2>()
            .0
            .iter()
            .flat_map(|&pair| self.frame.vector(pair))
            .collect())
    }

    pub(crate) fn check_length(&self, displacements: &[f64]) -> Result<(), FemError> {
        let count = 2 * self.nodes.len();
        if displacements.len() == count {
            Ok(())
        } else {
            Err(FemError::DisplacementLength {
                len: displacements.len(),
                count,
            })
        }
    }
}

/// Refuse arrays of the wrong length and indices out of range.
fn check_arrays(
    vertices: &[f64],
    triangles: &[u32],
    material_of_triangle: &[u32],
    material_count: usize,
) -> Result<(), FemError> {
    if !vertices.len().is_multiple_of(3) {
        return Err(FemError::VertexArrayLength {
            len: vertices.len(),
        });
    }
    if !triangles.len().is_multiple_of(3) {
        return Err(FemError::TriangleArrayLength {
            len: triangles.len(),
        });
    }
    if triangles.is_empty() {
        return Err(FemError::Plane {
            reason: "the mesh has no triangles".to_owned(),
        });
    }
    let triangle_count = triangles.len() / 3;
    if material_of_triangle.len() != triangle_count {
        return Err(FemError::Plane {
            reason: format!(
                "{} material ids given for {triangle_count} triangles",
                material_of_triangle.len()
            ),
        });
    }
    let vertex_count = vertices.len() / 3;
    for (triangle, nodes) in triangles.as_chunks::<3>().0.iter().enumerate() {
        if let Some(&vertex) = nodes
            .iter()
            .find(|&&vertex| vertex as usize >= vertex_count)
        {
            return Err(FemError::TriangleVertexOutOfRange {
                triangle,
                vertex,
                count: vertex_count,
            });
        }
        let material = material_of_triangle[triangle];
        if material as usize >= material_count {
            return Err(FemError::Plane {
                reason: format!(
                    "triangle {triangle} uses material {material}, but only {material_count} \
                     materials are defined"
                ),
            });
        }
    }
    Ok(())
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
        if doubled.is_nan() || doubled <= DEGENERATE * longest || longest == 0.0 {
            return Err(FemError::DegenerateTriangle { triangle });
        }
    }
    Ok(())
}

/// Refuse a vertex whose triangles fall into groups that share no edge: a
/// hinge, about which each group could rotate on its own, so the mesh is not
/// one region connected through its edges.
fn check_fans(corners: &[[u32; 3]], vertex_count: usize) -> Result<(), FemError> {
    let mut around: Vec<Vec<usize>> = vec![Vec::new(); vertex_count];
    for (triangle, corner) in corners.iter().enumerate() {
        for &vertex in corner {
            around[vertex as usize].push(triangle);
        }
    }
    for (vertex, triangles) in around.iter().enumerate() {
        // Walk from the first triangle across edges through `vertex`: two
        // triangles there share such an edge when they share a second vertex.
        let mut reached = vec![false; triangles.len()];
        let mut pending = Vec::new();
        if !triangles.is_empty() {
            reached[0] = true;
            pending.push(0);
        }
        while let Some(at) = pending.pop() {
            let from = corners[triangles[at]];
            for (next, &triangle) in triangles.iter().enumerate() {
                let shares_edge = corners[triangle]
                    .iter()
                    .any(|&other| other as usize != vertex && from.contains(&other));
                if !reached[next] && shares_edge {
                    reached[next] = true;
                    pending.push(next);
                }
            }
        }
        if let Some(apart) = reached.iter().position(|&seen| !seen) {
            return Err(FemError::Plane {
                reason: format!(
                    "triangles {} and {} meet only at vertex {vertex} and share no edge: a hinge, \
                     about which either side could rotate on its own; a 2D mesh must be one \
                     region connected through its edges",
                    triangles[0], triangles[apart]
                ),
            });
        }
    }
    Ok(())
}

/// Which nodes each triangle has, from its corners alone: for a quadratic
/// mesh, an edge's midpoint node is numbered the first time the edge appears.
pub(crate) fn connect(
    corners: &[[u32; 3]],
    vertex_count: usize,
    order: ElementOrder,
) -> Result<Connection, FemError> {
    let mut edges = EdgeMap::new();
    let mut elements = Vec::new();
    let mut midpoints = Vec::new();
    for corner in corners {
        elements.extend_from_slice(corner);
        for (local, [from, to]) in TRIANGLE_EDGES.iter().enumerate() {
            let (first, second) = (corner[*from], corner[*to]);
            let edge = edges.entry(edge_key(first, second)).or_insert(Edge {
                triangles: 0,
                opposite: corner[(local + 2) % 3],
                midpoint: None,
            });
            edge.triangles += 1;
            if order == ElementOrder::Quadratic {
                let midpoint = *edge.midpoint.get_or_insert_with(|| {
                    midpoints.push([first, second]);
                    index_as_u32(vertex_count + midpoints.len() - 1)
                });
                elements.push(midpoint);
            }
        }
    }
    if let Some((&(first, second), _)) = edges.iter().find(|(_, edge)| edge.triangles > 2) {
        return Err(FemError::Plane {
            reason: format!(
                "the edge between vertices {first} and {second} is shared by more than two \
                 triangles, so the mesh is not a planar region"
            ),
        });
    }
    Ok(Connection {
        elements,
        edges,
        midpoints,
    })
}

/// Appends each midpoint node of `midpoints` to `nodes`: its point on the
/// curve in `on_curves`, else the middle of its chord.
fn place_midpoints(
    nodes: &mut Vec<[f64; 2]>,
    midpoints: &[[u32; 2]],
    on_curves: &HashMap<(u32, u32), [f64; 2]>,
) {
    nodes.reserve(midpoints.len());
    for &[first, second] in midpoints {
        let (start, end) = (nodes[first as usize], nodes[second as usize]);
        nodes.push(
            on_curves
                .get(&edge_key(first, second))
                .copied()
                .unwrap_or_else(|| {
                    [
                        f64::midpoint(start[0], end[0]),
                        f64::midpoint(start[1], end[1]),
                    ]
                }),
        );
    }
}

/// Refuses a point of `on_curves` on no edge of the mesh, and (quadratic) a
/// triangle its curved edge turns inside out.
fn check_curved(
    nodes: &[[f64; 2]],
    elements: &[u32],
    edges: &EdgeMap,
    on_curves: &HashMap<(u32, u32), [f64; 2]>,
    order: ElementOrder,
) -> Result<(), FemError> {
    let mut unmatched: Vec<_> = on_curves
        .keys()
        .filter(|ends| !edges.contains_key(ends))
        .collect();
    unmatched.sort_unstable();
    if let Some((first, second)) = unmatched.first() {
        return Err(FemError::Plane {
            reason: format!(
                "a curve point is given for vertices {first} and {second}, but no edge of the \
                 mesh joins them"
            ),
        });
    }
    if order == ElementOrder::Quadratic {
        for (triangle, element) in elements.as_chunks::<6>().0.iter().enumerate() {
            let points = element.map(|node| nodes[node as usize]);
            if !Geometry::quadratic(points).keeps_orientation() {
                return Err(FemError::Plane {
                    reason: format!(
                        "triangle {triangle}: the midpoint of a curved edge turns it inside out; \
                         the curve bends further than the element is deep, so the mesh is too \
                         coarse for it"
                    ),
                });
            }
        }
    }
    Ok(())
}

/// The curve points of `edge_midpoints` in (u, v), by their edge's sorted
/// key, refusing one that is not finite, off the plane, or given twice.
fn curve_points(
    edge_midpoints: &[EdgeMidpoint],
    frame: &PlaneFrame,
    extent: f64,
) -> Result<HashMap<(u32, u32), [f64; 2]>, FemError> {
    let mut on_curves = HashMap::with_capacity(edge_midpoints.len());
    for EdgeMidpoint { ends, point } in edge_midpoints {
        let [first, second] = *ends;
        if let Some(value) = point.iter().find(|value| !value.is_finite()) {
            return Err(FemError::NonFinite {
                what: "an edge midpoint coordinate",
                value: *value,
            });
        }
        let at = on_plane(
            frame,
            *point,
            extent,
            &format!("the curve point of the edge between vertices {first} and {second}"),
        )?;
        if on_curves.insert(edge_key(first, second), at).is_some() {
            return Err(FemError::Plane {
                reason: format!(
                    "the edge between vertices {first} and {second} is given a curve point twice"
                ),
            });
        }
    }
    Ok(on_curves)
}

/// The diagonal of the vertices' bounding box: the scale [`OFF_PLANE`]
/// measures against. Refuses a coordinate that is not finite.
fn extent(vertices: &[f64]) -> Result<f64, FemError> {
    if let Some(value) = vertices.iter().find(|value| !value.is_finite()) {
        return Err(FemError::NonFinite {
            what: "a vertex coordinate",
            value: *value,
        });
    }
    let mut lower = [f64::INFINITY; 3];
    let mut upper = [f64::NEG_INFINITY; 3];
    for point in vertices.as_chunks::<3>().0 {
        for axis in 0..3 {
            lower[axis] = lower[axis].min(point[axis]);
            upper[axis] = upper[axis].max(point[axis]);
        }
    }
    Ok((0..3)
        .map(|axis| (upper[axis] - lower[axis]).powi(2))
        .sum::<f64>()
        .sqrt())
}

/// (u, v) of `point`, refusing it, as `what`, when it lies off the plane.
fn on_plane(
    frame: &PlaneFrame,
    point: [f64; 3],
    extent: f64,
    what: &str,
) -> Result<[f64; 2], FemError> {
    let (coordinates, distance) = frame.project(point);
    if distance.abs() > OFF_PLANE * extent {
        Err(FemError::Plane {
            reason: format!(
                "{what} lies {distance} mm off the model's plane; a 2D mesh must lie in its plane"
            ),
        })
    } else {
        Ok(coordinates)
    }
}

/// (u, v) of every vertex, refusing one that lies off the plane.
fn project(vertices: &[f64], frame: &PlaneFrame, extent: f64) -> Result<Vec<[f64; 2]>, FemError> {
    vertices
        .as_chunks::<3>()
        .0
        .iter()
        .enumerate()
        .map(|(vertex, &point)| on_plane(frame, point, extent, &format!("vertex {vertex}")))
        .collect()
}
