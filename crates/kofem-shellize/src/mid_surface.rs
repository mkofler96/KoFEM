// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Collapse the detected thin walls to Kirchhoff shell mid-surface facets, one
//! thickness per wall, welded where walls meet. A planar wall moves its kept
//! face t/2 along the face normal; a curved wall (KOF-448) moves each node of
//! its kept face t/2 along that node's own normal.

use kofem_fem::extremum::largest;
use std::collections::{BTreeSet, HashMap, HashSet, VecDeque};

use crate::corner::{
    corner_walls, find_corners, split_triangle, weld_corners, Corner, CornerLine, NodeWalls,
};
use crate::curved_walls::{curved_walls, CurvedWall};
use crate::error::ShellizeError;
use crate::geometry::{
    add, cross, dot, norm, scale, sub, tet_face, triangle_key, OrderedMap, ShellizeMesh, Vec3,
    TET_FACES,
};
use crate::junction::{clearance, imprint, Imprint};
use crate::walls::{
    detect_walls, face_adjacency, face_props, FaceProp, PairedWall, Wall, MAX_WALL,
};

/// The shell mid-surface of one body: facets over their own local node
/// numbering, one thickness and one source CAD face per facet.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct ShellExtraction {
    pub walls: Vec<Wall>,
    /// The shelled body, `None` when no thin wall was found.
    pub shell_body: Option<i32>,
    pub vertices: Vec<Vec3>,
    pub triangles: Vec<[usize; 3]>,
    pub thicknesses: Vec<f64>,
    /// Source CAD face per shell node (for a welded fold node, one of them).
    pub node_source: Vec<i32>,
    /// Source CAD face per shell triangle — unambiguous, so a BC on a folded
    /// face reaches every node of its facets.
    pub triangle_source: Vec<i32>,
}

/// Options of [`extract_thin_wall_shells`].
#[derive(Debug, Clone)]
pub struct ExtractOptions {
    /// Thickest gap still treated as a wall. For bodies the user marked Shell
    /// it is raised to [`SHELL_BODY_WALL_SHARE`] of the largest such body's
    /// size ([`shell_max_wall`]).
    pub max_wall: f64,
    /// Bodies the user marked Shell; `None` lets the largest wall's body win.
    pub shell_body_ids: Option<Vec<i32>>,
}

impl Default for ExtractOptions {
    fn default() -> Self {
        Self {
            max_wall: MAX_WALL,
            shell_body_ids: None,
        }
    }
}

/// Share of a Shell body's size (its bounding-box diagonal) up to which a wall
/// counts as thin. The absolute `max_wall` suits machined parts in mm; a
/// pressure vessel or a dome the user marked Shell has walls of 25 or 40 mm
/// that are thin for its metres of size (t/L well below 0.1).
pub const SHELL_BODY_WALL_SHARE: f64 = 0.1;

/// The thickest wall treated as thin: `max_wall`, raised for an explicit
/// Shell choice to [`SHELL_BODY_WALL_SHARE`] of the largest requested body's
/// bounding-box diagonal.
#[must_use]
pub fn shell_max_wall(mesh: &ShellizeMesh, options: &ExtractOptions) -> f64 {
    let Some(ids) = options.shell_body_ids.as_ref() else {
        return options.max_wall;
    };
    let mut bounds: HashMap<i32, (Vec3, Vec3)> = HashMap::new();
    for (tet, &body) in mesh.tets.iter().zip(&mesh.body) {
        if !ids.contains(&body) {
            continue;
        }
        for &vertex in tet {
            let point = mesh.vertices[vertex];
            let (low, high) = bounds.entry(body).or_insert((point, point));
            for axis in 0..3 {
                low[axis] = low[axis].min(point[axis]);
                high[axis] = high[axis].max(point[axis]);
            }
        }
    }
    largest(
        options.max_wall,
        bounds
            .values()
            .map(|&(low, high)| SHELL_BODY_WALL_SHARE * norm(sub(high, low))),
    )
}

/// A base wall's facets, and the junction nodes and segments to imprint there.
type Junction = (Vec<[usize; 3]>, Vec<usize>, Vec<[usize; 2]>);

/// One plane a mid-surface node must reach: `normal · Δ = target`.
#[derive(Debug, Clone, Copy)]
struct Constraint {
    normal: Vec3,
    target: f64,
}

/// Where a node lies on ONE wall the mid-surface is that wall's face offset t/2
/// along −n. A node on the CAD edge where two walls meet lies on both, and must
/// land on the LINE where the two mid-planes cross (three walls ⇒ the corner
/// point). Solving `n_w·Δ = −t_w/2` for every wall `w` the node belongs to gives
/// that point; the walls are applied in face order, each along the direction
/// the earlier ones leave free, so every accepted constraint holds exactly.
///
/// Offsetting along a single wall's normal instead leaves the node up to t/2
/// off the other wall's mid-plane, so the wall tets there are not found within
/// t/2 of the mid-surface and survive as floating slivers (KOF-191).
///
/// A node on the edge where a wall stands on another wall's inner face (a
/// T-junction) gets that other wall's mid-plane as a further constraint, so the
/// standing wall reaches the mid-plane it is welded into.
fn mid_surface_offset(constraints: &[Constraint]) -> Vec3 {
    let mut delta: Vec3 = [0.0; 3];
    let mut basis: Vec<Vec3> = Vec::new();
    for constraint in constraints {
        let mut residual = constraint.normal;
        for used in &basis {
            let projection = dot(residual, *used);
            for axis in 0..3 {
                residual[axis] -= projection * used[axis];
            }
        }
        let length = norm(residual);
        // Nothing left to move along ⇒ this wall's mid-plane is (near) parallel
        // to one already enforced, so it already holds to within t/2·sin(angle).
        if length < 0.2 {
            continue;
        }
        let direction = scale(residual, 1.0 / length);
        let along = dot(constraint.normal, delta);
        let step = (constraint.target - along) / dot(constraint.normal, direction);
        delta = add(delta, scale(direction, step));
        basis.push(direction);
    }
    delta
}

/// Union–find root with path halving.
fn find(representative: &mut [usize], mut node: usize) -> usize {
    while representative[node] != node {
        representative[node] = representative[representative[node]];
        node = representative[node];
    }
    node
}

/// Signed distance of `point` from a wall's mid-plane (the kept face's plane
/// moved t/2 into the material).
fn from_mid_plane(point: Vec3, wall: &Wall, kept: &FaceProp) -> f64 {
    dot(wall.normal, sub(point, kept.centroid)) + wall.thickness / 2.0
}

/// Collapse the kept wall faces to mid-surface facets and weld mid-surface
/// nodes that came from the SAME original mesh node. Where two walls meet at a
/// CAD edge they share Netgen's edge nodes, so joining by original id fuses the
/// walls exactly — independent of mesh resolution.
///
/// Where a wall stands on another wall's inner face (a T-junction: an I-beam
/// web on a flange) no node is shared: the standing wall's edge nodes are moved
/// onto the other wall's mid-plane and imprinted into its facets
/// ([`crate::junction`]).
fn collapse_walls_to_mid_surface(
    mesh: &ShellizeMesh,
    walls: &[PairedWall],
    faces: &[FaceProp],
    normals: &NodeNormals,
) -> Result<ShellExtraction, ShellizeError> {
    let keep: HashMap<i32, Wall> = walls
        .iter()
        .map(|paired| (paired.wall.keep, paired.wall))
        .collect();
    let face_of: HashMap<i32, &FaceProp> = faces.iter().map(|face| (face.id, face)).collect();
    let placement = wall_nodes(mesh, walls, &keep, &face_of, normals)?;

    let mut raw = RawShell::default();
    let mut node_of: HashMap<(i32, usize), usize> = HashMap::new();
    for (triangle, tri) in mesh.surf_tris.iter().enumerate() {
        let Some(wall) = keep.get(&mesh.surf_face[triangle]) else {
            continue;
        };
        let mut nodes = [0usize; 3];
        for (corner, &original) in tri.iter().enumerate() {
            nodes[corner] = if let Some(&existing) = node_of.get(&(wall.keep, original)) {
                existing
            } else {
                // Every node of a kept face was given an offset above.
                let delta = placement
                    .offset_of_node
                    .get(&original)
                    .copied()
                    .ok_or(ShellizeError::UnknownWallFace { face: wall.keep })?;
                let id = raw.vertices.len();
                node_of.insert((wall.keep, original), id);
                raw.vertices.push(add(mesh.vertices[original], delta));
                raw.source.push(wall.keep);
                raw.original.push(original);
                id
            };
        }
        // A curved wall's facets are wound along its kept face's outward
        // normal, so a pressure on either face of the wall knows its side.
        if wall.curved {
            let [first, second, third] = tri.map(|vertex| mesh.vertices[vertex]);
            let winding = cross(sub(second, first), sub(third, first));
            let outward = tri.iter().try_fold([0.0; 3], |sum, &vertex| {
                normals.at(wall.keep, vertex).map(|normal| add(sum, normal))
            })?;
            if dot(winding, outward) < 0.0 {
                nodes.swap(1, 2);
            }
        }
        raw.triangles.push(nodes);
        raw.thickness.push(wall.thickness);
        raw.triangle_source.push(wall.keep);
    }

    let mut merged = weld_l_corners(&mut raw, &placement.corners);
    merged.extend(weld_t_junctions(
        &mut raw,
        &Junctions {
            mesh,
            keep: &keep,
            face_of: &face_of,
            nodes: &placement,
        },
    )?);

    let mut representative: Vec<usize> = (0..raw.vertices.len()).collect();
    let union = |representative: &mut Vec<usize>, first: usize, second: usize| {
        let root_a = find(representative, first);
        let root_b = find(representative, second);
        if root_a != root_b {
            representative[root_a.max(root_b)] = root_a.min(root_b);
        }
    };
    for (point, onto) in merged {
        union(&mut representative, point, onto);
    }
    for group in raw.by_original().values() {
        for &member in &group[1..] {
            union(&mut representative, group[0], member);
        }
    }

    let mut extraction = ShellExtraction::default();
    let mut compact: HashMap<usize, usize> = HashMap::new();
    for (triangle, nodes) in raw.triangles.iter().enumerate() {
        // Every corner gets its compact id before the degeneracy check, as in
        // the TS pipeline, so the node numbering matches it exactly.
        let mut ids = [0usize; 3];
        for (corner, &node) in nodes.iter().enumerate() {
            let root = find(&mut representative, node);
            ids[corner] = *compact.entry(root).or_insert_with(|| {
                extraction.vertices.push(raw.vertices[root]);
                extraction.node_source.push(raw.source[root]);
                extraction.vertices.len() - 1
            });
        }
        if ids[0] == ids[1] || ids[1] == ids[2] || ids[0] == ids[2] {
            continue;
        }
        extraction.triangles.push(ids);
        extraction.thicknesses.push(raw.thickness[triangle]);
        extraction
            .triangle_source
            .push(raw.triangle_source[triangle]);
    }
    Ok(extraction)
}

/// Which walls each original node lies on, and where it moves.
struct WallNodes {
    /// Every kept wall the node lies on — a junction node belongs to several.
    walls_of_node: OrderedMap<usize, BTreeSet<i32>>,
    /// Every wall whose inner (partner) face the node lies on.
    inner_walls_of_node: HashMap<usize, BTreeSet<i32>>,
    /// Offset onto the node's kept walls' mid-planes.
    offset_of_node: HashMap<usize, Vec3>,
    /// For a node that also lies on another wall's inner face, the offset
    /// with that wall's mid-plane added: its place if it is a T-junction.
    junction_offset: HashMap<usize, Vec3>,
    /// L-corners ([`crate::corner`]), with the original nodes of each wall
    /// whose offset reaches the corner line.
    corners: Vec<Corner>,
}

fn wall_nodes(
    mesh: &ShellizeMesh,
    walls: &[PairedWall],
    keep: &HashMap<i32, Wall>,
    face_of: &HashMap<i32, &FaceProp>,
    normals: &NodeNormals,
) -> Result<WallNodes, ShellizeError> {
    let wall = |face: i32| {
        keep.get(&face)
            .ok_or(ShellizeError::UnknownWallFace { face })
    };
    refuse_curved_t_junctions(mesh, walls, keep)?;
    // Inner (partner) face → the PLANAR wall it belongs to: only a planar wall
    // takes a T-junction (one on a curved wall is refused above).
    let partner_wall: HashMap<i32, i32> = walls
        .iter()
        .filter(|paired| !paired.wall.curved)
        .flat_map(|paired| {
            paired
                .partners
                .iter()
                .map(move |&partner| (partner, paired.wall.keep))
        })
        .collect();
    let mut walls_of_node: OrderedMap<usize, BTreeSet<i32>> = OrderedMap::new();
    let mut inner_walls_of_node: HashMap<usize, BTreeSet<i32>> = HashMap::new();
    for (triangle, tri) in mesh.surf_tris.iter().enumerate() {
        let face = mesh.surf_face[triangle];
        if keep.contains_key(&face) {
            for &vertex in tri {
                walls_of_node
                    .get_or_insert_with(vertex, BTreeSet::new)
                    .insert(face);
            }
        } else if let Some(&owner) = partner_wall.get(&face) {
            for &vertex in tri {
                inner_walls_of_node.entry(vertex).or_default().insert(owner);
            }
        }
    }
    let mut corners = find_corners(
        &mesh.vertices,
        &NodeWalls {
            walls_of_node: &walls_of_node,
            inner_walls_of_node: &inner_walls_of_node,
        },
        keep,
        face_of,
    );
    let mut offset_of_node: HashMap<usize, Vec3> = HashMap::with_capacity(walls_of_node.len());
    let mut junction_offset: HashMap<usize, Vec3> = HashMap::new();
    for (&vertex, node_walls) in walls_of_node.iter() {
        let joint = joint_normals(mesh, normals, keep, node_walls, vertex)?;
        let mut constraints = Vec::with_capacity(node_walls.len());
        for &face in node_walls {
            let kept = wall(face)?;
            let normal = if kept.curved {
                match joint.get(&face) {
                    Some(&shared) => shared,
                    None => normals.at(face, vertex)?,
                }
            } else {
                kept.normal
            };
            constraints.push(Constraint {
                normal,
                target: -kept.thickness / 2.0,
            });
        }
        // A node that reaches an L-corner's line takes the other wall's
        // mid-plane too ([`crate::corner`]).
        let point = add(mesh.vertices[vertex], mid_surface_offset(&constraints));
        let mut cornered: BTreeSet<i32> = BTreeSet::new();
        for &face in node_walls {
            cornered.extend(corner_walls(&mut corners, face, vertex, point));
        }
        for &face in cornered.difference(node_walls) {
            constraints.push(mid_plane_constraint(mesh, face_of, wall(face)?, vertex)?);
        }
        offset_of_node.insert(vertex, mid_surface_offset(&constraints));
        let kept_only = constraints.len();
        for &face in inner_walls_of_node.get(&vertex).into_iter().flatten() {
            if node_walls.contains(&face) || cornered.contains(&face) {
                continue;
            }
            constraints.push(mid_plane_constraint(mesh, face_of, wall(face)?, vertex)?);
        }
        if constraints.len() > kept_only {
            junction_offset.insert(vertex, mid_surface_offset(&constraints));
        }
    }
    Ok(WallNodes {
        walls_of_node,
        inner_walls_of_node,
        offset_of_node,
        junction_offset,
        corners,
    })
}

/// The constraint that moves `vertex` onto planar wall `base`'s mid-plane.
fn mid_plane_constraint(
    mesh: &ShellizeMesh,
    face_of: &HashMap<i32, &FaceProp>,
    base: &Wall,
    vertex: usize,
) -> Result<Constraint, ShellizeError> {
    let kept_face = face_of
        .get(&base.keep)
        .ok_or(ShellizeError::UnknownWallFace { face: base.keep })?;
    Ok(Constraint {
        normal: base.normal,
        target: -from_mid_plane(mesh.vertices[vertex], base, kept_face),
    })
}

/// The normal each curved wall takes at a node it shares with another curved
/// wall: one normal for walls that meet tangentially, each wall's own where
/// they fold. Empty for a node on fewer than two curved walls.
///
/// One-sided normals ([`NodeNormals::at`]) lean O(h) towards their own wall,
/// so each wall's normal comes from a [`Jet`] (O(h²)).
///
/// Tangent or fold: the normal turns by `|H_i·p|` over a tangent step `p`
/// (`H_i` the jet's Hessian), so wall i's one-sided normal, a mean over its
/// fan, lies within `θ_i = max |H_i·p|` over the fan's nodes of the true one.
/// Tangent walls' one-sided normals are thus at most `θ_a + θ_b` apart; a
/// larger angle is a fold. Walls joined by tangent links share the mean of
/// their jet normals.
fn joint_normals(
    mesh: &ShellizeMesh,
    normals: &NodeNormals,
    keep: &HashMap<i32, Wall>,
    node_walls: &BTreeSet<i32>,
    vertex: usize,
) -> Result<HashMap<i32, Vec3>, ShellizeError> {
    let curved: Vec<i32> = node_walls
        .iter()
        .copied()
        .filter(|face| keep.get(face).is_some_and(|wall| wall.curved))
        .collect();
    if curved.len() < 2 {
        return Ok(HashMap::new());
    }
    let jets = curved
        .iter()
        .map(|&face| normals.jet(mesh, face, vertex))
        .collect::<Result<Vec<Jet>, ShellizeError>>()?;
    let mut sheet: Vec<usize> = (0..curved.len()).collect();
    for first in 0..curved.len() {
        for second in first + 1..curved.len() {
            let (left, right) = (&jets[first], &jets[second]);
            let angle = dot(left.one_sided, right.one_sided).clamp(-1.0, 1.0).acos();
            if angle <= left.fan_turn + right.fan_turn {
                let root_a = find(&mut sheet, first);
                let root_b = find(&mut sheet, second);
                sheet[root_a.max(root_b)] = root_a.min(root_b);
            }
        }
    }
    let mut shared: Vec<Vec3> = vec![[0.0; 3]; curved.len()];
    for (index, jet) in jets.iter().enumerate() {
        let root = find(&mut sheet, index);
        shared[root] = add(shared[root], jet.normal);
    }
    Ok(curved
        .iter()
        .enumerate()
        .map(|(index, &face)| (face, unit(shared[find(&mut sheet, index)])))
        .collect())
}

/// A second-order estimate of one curved kept face at one of its nodes: the
/// least-squares quadratic z = a·x + b·y + ½c·x² + d·x·y + ½e·y² through the
/// node, in a frame along the one-sided normal, fitted to the face's nodes
/// within two rings of it (the osculating jet of degree 2 of Cazals and
/// Pouget, "Estimating differential quantities using polynomial fitting of
/// osculating jets", SGP 2003, <https://hal.science/hal-00103047>). The fit
/// uses one face only, which is smooth up to its edge, so a node on the edge
/// between two faces gets each face's own normal with error O(h²) and its
/// curvature with error O(h), the paper's rates for a degree-2 fit.
struct Jet {
    /// The fitted unit normal, outward like the one-sided one.
    normal: Vec3,
    /// The one-sided normal ([`NodeNormals::at`]) the frame was built on.
    one_sided: Vec3,
    /// The most the fitted normal turns (rad) from the node to a node of its
    /// one-ring on this face: the fan the one-sided normal averages over.
    fan_turn: f64,
}

/// Unknowns of the quadratic jet.
const JET_TERMS: usize = 5;

/// Solve the symmetric positive definite `matrix · solution = rhs` by
/// Cholesky; `None` when the matrix is singular to rounding.
fn solve_spd(
    matrix: &[[f64; JET_TERMS]; JET_TERMS],
    rhs: [f64; JET_TERMS],
) -> Option<[f64; JET_TERMS]> {
    // A pivot below rounding of the trace: the samples do not determine every
    // term.
    let floor = f64::EPSILON * (0..JET_TERMS).map(|row| matrix[row][row]).sum::<f64>();
    let mut lower = [[0.0; JET_TERMS]; JET_TERMS];
    for column in 0..JET_TERMS {
        let done: f64 = lower[column][..column]
            .iter()
            .map(|value| value * value)
            .sum();
        let pivot = matrix[column][column] - done;
        if pivot.is_nan() || pivot <= floor {
            return None;
        }
        let root = pivot.sqrt();
        lower[column][column] = root;
        let pivot_row = lower[column];
        for (target, source) in lower.iter_mut().zip(matrix).skip(column + 1) {
            let partial: f64 = target[..column]
                .iter()
                .zip(&pivot_row[..column])
                .map(|(left, right)| left * right)
                .sum();
            target[column] = (source[column] - partial) / root;
        }
    }
    let mut solution = [0.0; JET_TERMS];
    for (row, values) in lower.iter().enumerate() {
        let partial: f64 = values[..row]
            .iter()
            .zip(&solution[..row])
            .map(|(left, right)| left * right)
            .sum();
        solution[row] = (rhs[row] - partial) / values[row];
    }
    for row in (0..JET_TERMS).rev() {
        let partial: f64 = (row + 1..JET_TERMS)
            .map(|later| lower[later][row] * solution[later])
            .sum();
        solution[row] = (solution[row] - partial) / lower[row][row];
    }
    Some(solution)
}

/// Each curved wall's kept-face nodes' own outward normals: the area-weighted
/// mean of the normals of the face's surface triangles at the node, pointing
/// out of the material (away from the tet each triangle bounds; the winding
/// is not trusted).
#[derive(Default)]
struct NodeNormals {
    node: HashMap<(i32, usize), Vec3>,
    /// The nodes joined to a node by an edge of the same face's triangles.
    neighbours: HashMap<(i32, usize), BTreeSet<usize>>,
    /// Per face, the mean outward normal (zero for a closed face).
    mean: HashMap<i32, Vec3>,
}

fn unit(vector: Vec3) -> Vec3 {
    let length = norm(vector);
    if length > 0.0 {
        scale(vector, 1.0 / length)
    } else {
        vector
    }
}

impl NodeNormals {
    fn of(mesh: &ShellizeMesh, faces: &HashSet<i32>) -> Self {
        let mut normals = Self::default();
        if faces.is_empty() {
            return normals;
        }
        let on_faces = || {
            mesh.surf_tris
                .iter()
                .zip(&mesh.surf_face)
                .filter(|(_, face)| faces.contains(face))
        };
        let wanted: HashSet<[usize; 3]> = on_faces().map(|(&tri, _)| triangle_key(tri)).collect();
        let mut fourth: HashMap<[usize; 3], usize> = HashMap::with_capacity(wanted.len());
        for &tet in &mesh.tets {
            for face in TET_FACES {
                let key = tet_face(tet, face).1;
                if wanted.contains(&key) {
                    // Corners are 0..=3, so the one a face leaves out is 6 − Σ face.
                    fourth.insert(key, tet[6 - face.iter().sum::<usize>()]);
                }
            }
        }
        let mut sums: HashMap<(i32, usize), Vec3> = HashMap::new();
        for (&tri, &face) in on_faces() {
            for (corner, &vertex) in tri.iter().enumerate() {
                let ring = normals.neighbours.entry((face, vertex)).or_default();
                ring.insert(tri[(corner + 1) % 3]);
                ring.insert(tri[(corner + 2) % 3]);
            }
            let Some(&opposite) = fourth.get(&triangle_key(tri)) else {
                continue;
            };
            let [first, second, third] = tri.map(|vertex| mesh.vertices[vertex]);
            let raw = cross(sub(second, first), sub(third, first));
            let outward = if dot(raw, sub(mesh.vertices[opposite], first)) > 0.0 {
                scale(raw, -1.0)
            } else {
                raw
            };
            for vertex in tri {
                let sum = sums.entry((face, vertex)).or_insert([0.0; 3]);
                *sum = add(*sum, outward);
            }
            let mean = normals.mean.entry(face).or_insert([0.0; 3]);
            *mean = add(*mean, outward);
        }
        normals.node = sums
            .into_iter()
            .map(|(key, sum)| (key, unit(sum)))
            .collect();
        for mean in normals.mean.values_mut() {
            *mean = unit(*mean);
        }
        normals
    }

    /// The outward normal of `vertex` on curved kept face `face`.
    fn at(&self, face: i32, vertex: usize) -> Result<Vec3, ShellizeError> {
        self.node
            .get(&(face, vertex))
            .copied()
            .filter(|normal| norm(*normal) > 0.0)
            .ok_or(ShellizeError::UnknownWallFace { face })
    }

    /// The [`Jet`] of curved kept face `face` at `vertex`.
    fn jet(&self, mesh: &ShellizeMesh, face: i32, vertex: usize) -> Result<Jet, ShellizeError> {
        let one_sided = self.at(face, vertex)?;
        let ring = self
            .neighbours
            .get(&(face, vertex))
            .ok_or(ShellizeError::UnknownWallFace { face })?;
        let mut sample = ring.clone();
        for &near in ring {
            sample.extend(self.neighbours.get(&(face, near)).into_iter().flatten());
        }
        sample.remove(&vertex);
        // A tangent pair completing a right-handed frame with the normal, built
        // on the axis least aligned with it.
        let mut helper = [0.0; 3];
        let least = [1, 2].into_iter().fold(0, |best, axis| {
            if one_sided[axis].abs() < one_sided[best].abs() {
                axis
            } else {
                best
            }
        });
        helper[least] = 1.0;
        let first = unit(cross(one_sided, helper));
        let second = cross(one_sided, first);
        let origin = mesh.vertices[vertex];
        let local = |node: usize| {
            let offset = sub(mesh.vertices[node], origin);
            [
                dot(offset, first),
                dot(offset, second),
                dot(offset, one_sided),
            ]
        };
        let reach = largest(
            0.0,
            sample.iter().map(|&node| {
                let [along_first, along_second, _] = local(node);
                along_first.hypot(along_second)
            }),
        );
        if reach <= 0.0 {
            return Err(ShellizeError::CoarseCurvedJoint { face });
        }
        // Coordinates over the sample's reach keep the normal equations
        // well conditioned at any mesh size.
        let mut matrix = [[0.0; JET_TERMS]; JET_TERMS];
        let mut rhs = [0.0; JET_TERMS];
        for &node in &sample {
            let [along_first, along_second, height] = local(node).map(|value| value / reach);
            let terms = [
                along_first,
                along_second,
                along_first * along_first / 2.0,
                along_first * along_second,
                along_second * along_second / 2.0,
            ];
            for ((matrix_row, rhs_entry), &term) in matrix.iter_mut().zip(&mut rhs).zip(&terms) {
                *rhs_entry += term * height;
                for (entry, &other) in matrix_row.iter_mut().zip(&terms) {
                    *entry += term * other;
                }
            }
        }
        let [slope_x, slope_y, xx, xy, yy] =
            solve_spd(&matrix, rhs).ok_or(ShellizeError::CoarseCurvedJoint { face })?;
        let normal = unit(sub(
            one_sided,
            add(scale(first, slope_x), scale(second, slope_y)),
        ));
        // The Hessian is [[xx, xy], [xy, yy]] / reach; the step to a one-ring
        // node is in mm, so |H·p| is the normal's turn in radians.
        let fan_turn = largest(
            0.0,
            ring.iter().map(|&node| {
                let [along_first, along_second, _] = local(node);
                (xx * along_first + xy * along_second).hypot(xy * along_first + yy * along_second)
                    / reach
            }),
        );
        Ok(Jet {
            normal,
            one_sided,
            fan_turn,
        })
    }
}

/// A wall standing on the inside (the partner face) of a curved wall would
/// need a T-junction weld into the curved mid-surface, which only planar walls
/// get. Its nodes would stay where they are, t/2 off the curved shell, and the
/// two would be solved as loose pieces: refuse instead.
fn refuse_curved_t_junctions(
    mesh: &ShellizeMesh,
    walls: &[PairedWall],
    keep: &HashMap<i32, Wall>,
) -> Result<(), ShellizeError> {
    let curved_partner: HashMap<i32, &Wall> = walls
        .iter()
        .filter(|paired| paired.wall.curved)
        .flat_map(|paired| {
            paired
                .partners
                .iter()
                .map(move |&partner| (partner, &paired.wall))
        })
        .collect();
    if curved_partner.is_empty() {
        return Ok(());
    }
    let mut kept_of_node: HashMap<usize, BTreeSet<i32>> = HashMap::new();
    for (tri, face) in mesh.surf_tris.iter().zip(&mesh.surf_face) {
        if keep.contains_key(face) {
            for &vertex in tri {
                kept_of_node.entry(vertex).or_default().insert(*face);
            }
        }
    }
    for (tri, face) in mesh.surf_tris.iter().zip(&mesh.surf_face) {
        let Some(curved) = curved_partner.get(face) else {
            continue;
        };
        let standing = tri.iter().any(|vertex| {
            kept_of_node
                .get(vertex)
                .is_some_and(|kept| !kept.contains(&curved.keep))
        });
        if standing {
            return Err(ShellizeError::CurvedWallJunction {
                body: curved.body,
                face: *face,
            });
        }
    }
    Ok(())
}

/// How far the area of a curved wall's partner face may lie outside the range
/// from the measured face's own area to the one it has when offset by the
/// wall's thickness ([`offset_area`]), as for a planar pair. Offset faces
/// differ by their curvature alone: t over the outer radius for a cylinder,
/// which is half for a square tube's corner bent about a radius of one wall.
/// Where blends trim one of them (a boss around a bore) the partner lies
/// nearer the measured face's own area. A bore facing a flat side face (a hole
/// near a plate's edge) differs by far more than either.
const MAX_AREA_RATIO: f64 = 0.4;

/// The area `face` has once each of its nodes moves `distance` into the
/// material along its own normal: that of the wall's opposite face, if the two
/// are offset surfaces.
fn offset_area(
    mesh: &ShellizeMesh,
    normals: &NodeNormals,
    face: i32,
    distance: f64,
) -> Result<f64, ShellizeError> {
    let mut area = 0.0;
    for (tri, _) in mesh
        .surf_tris
        .iter()
        .zip(&mesh.surf_face)
        .filter(|&(_, &id)| id == face)
    {
        let mut corners = [[0.0; 3]; 3];
        for (corner, &vertex) in corners.iter_mut().zip(tri) {
            let inward = scale(normals.at(face, vertex)?, -distance);
            *corner = add(mesh.vertices[vertex], inward);
        }
        let [first, second, third] = corners;
        area += 0.5 * norm(cross(sub(second, first), sub(third, first)));
    }
    Ok(area)
}

/// The curved walls that collapse, as walls with their partner face: faces
/// whose areas fit an offset of each other, neither already part of another
/// wall, and not two edges of one plate.
///
/// The larger (convex) face is kept until [`keep_one_side`] decides.
fn collapsible_curved_walls(
    mesh: &ShellizeMesh,
    faces: &[FaceProp],
    planar: &[PairedWall],
    curved: &[CurvedWall],
    touches: impl Fn(i32, i32) -> bool,
) -> Result<Vec<PairedWall>, ShellizeError> {
    if curved.is_empty() {
        return Ok(Vec::new());
    }
    let measured = curved
        .iter()
        .flat_map(|wall| [wall.face, wall.partner])
        .collect();
    let normals = NodeNormals::of(mesh, &measured);
    // How far `opposite` lies outside the areas `face` has from where it is to
    // `thickness` into the material. Asked of both faces: a tight bend's outer
    // face may have two elements around it, whose node normals say little of
    // its curvature, where its inner face is meshed finely.
    let mismatch = |own: f64, opposite: f64, face: i32, thickness: f64| {
        offset_area(mesh, &normals, face, thickness).map(|offset| {
            let expected = opposite.clamp(own.min(offset), own.max(offset));
            (expected - opposite).abs() / expected.max(opposite)
        })
    };
    let area: HashMap<i32, f64> = faces.iter().map(|face| (face.id, face.area)).collect();
    let mut used: HashSet<i32> = planar
        .iter()
        .flat_map(|paired| std::iter::once(paired.wall.keep).chain(paired.partners.iter().copied()))
        .collect();
    // A face that both faces of one planar wall meet runs through that wall's
    // thickness: an edge of a plate (its bore, a rounded end). Two such edges
    // facing each other across the plate (a hole near a rounded end) are part
    // of the plate, never a wall of their own. (One curved face met by both
    // faces of a planar wall is a wall that one stands on: a T-junction.)
    let plate_edge = |face: i32| {
        planar.iter().any(|paired| {
            touches(face, paired.wall.keep)
                && paired
                    .partners
                    .iter()
                    .any(|&partner| touches(face, partner))
        })
    };
    let mut walls = Vec::new();
    for wall in curved {
        let (Some(&own), Some(&partner_area)) = (area.get(&wall.face), area.get(&wall.partner))
        else {
            continue;
        };
        if mismatch(own, partner_area, wall.face, wall.thickness)?.min(mismatch(
            partner_area,
            own,
            wall.partner,
            wall.thickness,
        )?) > MAX_AREA_RATIO
            || used.contains(&wall.face)
            || used.contains(&wall.partner)
            || (plate_edge(wall.face) && plate_edge(wall.partner))
        {
            continue;
        }
        used.insert(wall.face);
        used.insert(wall.partner);
        walls.push(PairedWall {
            wall: Wall {
                keep: wall.face,
                normal: [0.0; 3],
                thickness: wall.thickness,
                body: wall.body,
                curved: true,
                partner: wall.partner,
            },
            partners: vec![wall.partner],
        });
    }
    Ok(walls)
}

/// Keep the walls that a curved wall joins on one side, so they share their
/// kept faces' edge nodes. Each pass keeps the larger face of a wall, which
/// says nothing about its neighbours': tangent curved walls of opposite
/// curvature (a knuckle running into a dished end, an S-bend) have their larger
/// faces on opposite sides, and the two faces of a flat wall are often equally
/// large (every side of a square tube), so that rounding picks one.
///
/// Walks from wall to wall and turns each one that continues a decided wall on
/// the other side: its partner meets the decided wall's kept face and its kept
/// face meets the decided wall's partner. It starts at the walls with several
/// partner faces, which cannot be turned, then at the largest flat wall left.
/// Two flat walls that meet directly may be kept on different sides
/// ([`crate::corner`]).
fn keep_one_side(walls: &mut [PairedWall], faces: &[FaceProp], touches: impl Fn(i32, i32) -> bool) {
    let normal: HashMap<i32, Vec3> = faces.iter().map(|face| (face.id, face.normal)).collect();
    let meets = |face: i32, others: &[i32]| others.iter().any(|&other| touches(face, other));
    let mut decided: Vec<bool> = walls.iter().map(|wall| wall.partners.len() > 1).collect();
    let mut queue: VecDeque<usize> = (0..walls.len()).filter(|&wall| decided[wall]).collect();
    for root in 0..walls.len() {
        while let Some(current) = queue.pop_front() {
            for next in 0..walls.len() {
                let (from, to) = (&walls[current], &walls[next]);
                if decided[next]
                    || from.wall.body != to.wall.body
                    || !(from.wall.curved || to.wall.curved)
                {
                    continue;
                }
                let continues = touches(from.wall.keep, to.wall.keep)
                    || from.partners.iter().any(|&face| meets(face, &to.partners));
                let crossed =
                    meets(from.wall.keep, &to.partners) && meets(to.wall.keep, &from.partners);
                if !continues && !crossed {
                    continue;
                }
                if !continues {
                    let turned = &mut walls[next];
                    let (keep, partner) = (turned.wall.partner, turned.wall.keep);
                    turned.wall.keep = keep;
                    turned.wall.partner = partner;
                    turned.partners = vec![partner];
                    if let (false, Some(&outward)) = (turned.wall.curved, normal.get(&keep)) {
                        turned.wall.normal = outward;
                    }
                }
                decided[next] = true;
                queue.push_back(next);
            }
        }
        if !decided[root] {
            decided[root] = true;
            queue.push_back(root);
        }
    }
}

/// The collapsed walls before welding: one node per (wall, original node).
#[derive(Default)]
struct RawShell {
    vertices: Vec<Vec3>,
    /// Kept face (wall) per node.
    source: Vec<i32>,
    /// Original mesh node per node.
    original: Vec<usize>,
    triangles: Vec<[usize; 3]>,
    thickness: Vec<f64>,
    triangle_source: Vec<i32>,
}

impl RawShell {
    /// Nodes per original mesh node, in first-seen order.
    fn by_original(&self) -> OrderedMap<usize, Vec<usize>> {
        let mut groups: OrderedMap<usize, Vec<usize>> = OrderedMap::new();
        for (node, &original) in self.original.iter().enumerate() {
            groups.get_or_insert_with(original, Vec::new).push(node);
        }
        groups
    }

    /// The facets of one wall.
    fn wall_triangles(&self, wall: i32) -> Vec<[usize; 3]> {
        self.triangles
            .iter()
            .zip(&self.triangle_source)
            .filter(|&(_, &source)| source == wall)
            .map(|(&tri, _)| tri)
            .collect()
    }
}

/// Join the two walls' node chains along every L-corner line
/// ([`crate::corner`]), and split the facets the other chain's nodes land on.
/// Returns the node pairs to weld.
fn weld_l_corners(raw: &mut RawShell, corners: &[Corner]) -> Vec<(usize, usize)> {
    if corners.is_empty() {
        return Vec::new();
    }
    let raw_of: HashMap<(i32, usize), usize> = (0..raw.vertices.len())
        .map(|node| ((raw.source[node], raw.original[node]), node))
        .collect();
    let lines: Vec<CornerLine> = corners
        .iter()
        .map(|corner| CornerLine {
            walls: corner.walls,
            normals: corner.normals,
            nodes: [0, 1].map(|index| {
                corner.members[index]
                    .iter()
                    .filter_map(|&original| raw_of.get(&(corner.walls[index], original)).copied())
                    .collect()
            }),
        })
        .collect();
    // Only welded line nodes ask, a handful per corner: a scan is cheap.
    let copies = |node: usize| {
        (0..raw.original.len())
            .filter(|&copy| raw.original[copy] == raw.original[node])
            .collect()
    };
    let mut vertices = std::mem::take(&mut raw.vertices);
    let weld = weld_corners(
        &mut vertices,
        &copies,
        &raw.triangles,
        &raw.triangle_source,
        &lines,
    );
    raw.vertices = vertices;
    let mut triangles = Vec::with_capacity(raw.triangles.len());
    let mut thickness = Vec::with_capacity(raw.triangles.len());
    let mut source = Vec::with_capacity(raw.triangles.len());
    for (index, &tri) in raw.triangles.iter().enumerate() {
        if weld.dropped.contains(&index) {
            continue;
        }
        for piece in split_triangle(tri, &weld.splits) {
            triangles.push(piece);
            thickness.push(raw.thickness[index]);
            source.push(raw.triangle_source[index]);
        }
    }
    raw.triangles = triangles;
    raw.thickness = thickness;
    raw.triangle_source = source;
    weld.merged
}

/// What the T-junction weld reads about the walls.
struct Junctions<'walls> {
    mesh: &'walls ShellizeMesh,
    keep: &'walls HashMap<i32, Wall>,
    face_of: &'walls HashMap<i32, &'walls FaceProp>,
    nodes: &'walls WallNodes,
}

impl Junctions<'_> {
    fn wall(&self, face: i32) -> Result<&Wall, ShellizeError> {
        self.keep
            .get(&face)
            .ok_or(ShellizeError::UnknownWallFace { face })
    }

    fn kept_face(&self, wall: &Wall) -> Result<&FaceProp, ShellizeError> {
        self.face_of
            .get(&wall.keep)
            .copied()
            .ok_or(ShellizeError::UnknownWallFace { face: wall.keep })
    }
}

/// T-junctions: a standing wall's node on a base wall's inner face reaches
/// the base wall's mid-plane and is imprinted into the base wall's facets —
/// where the standing wall's edge runs through the base wall's mid-surface,
/// clear of its outline by a quarter of its thickness. Along the base's own
/// outline (a wall standing on the face that was KEPT, say) the walls already
/// meet at shared nodes, and the node stays put. Returns the junction nodes
/// welded onto base nodes, to be joined with them.
fn weld_t_junctions(
    raw: &mut RawShell,
    walls: &Junctions<'_>,
) -> Result<Vec<(usize, usize)>, ShellizeError> {
    let junctions = junction_candidates(raw, walls)?;
    if junctions.is_empty() {
        return Ok(Vec::new());
    }

    // Move the accepted junction nodes — every copy of their original node,
    // so the copies still weld — onto the base walls' mid-planes.
    let by_original = raw.by_original();
    for (_, points, _) in junctions.values() {
        for &node in points {
            let original = raw.original[node];
            let Some(&delta) = walls.nodes.junction_offset.get(&original) else {
                continue;
            };
            for &copy in by_original.get(&original).into_iter().flatten() {
                raw.vertices[copy] = add(walls.mesh.vertices[original], delta);
            }
        }
    }

    let mut merged = Vec::new();
    let mut splits: Vec<([usize; 2], Vec<usize>)> = Vec::new();
    let mut rebuilt: HashMap<i32, Vec<[usize; 3]>> = HashMap::new();
    for (&base, (base_triangles, points, segments)) in junctions.iter() {
        let wall = walls.wall(base)?;
        // A base node no other wall touches may be nudged in its plane.
        let movable = |node: usize| {
            let original = raw.original[node];
            raw.source[node] == base
                && walls
                    .nodes
                    .walls_of_node
                    .get(&original)
                    .is_some_and(|kept| kept.len() == 1)
                && !walls.nodes.inner_walls_of_node.contains_key(&original)
        };
        let mut vertices = std::mem::take(&mut raw.vertices);
        let imprinted = imprint(
            &mut vertices,
            &Imprint {
                normal: wall.normal,
                triangles: base_triangles,
                points,
                segments,
            },
            &movable,
        );
        raw.vertices = vertices;
        let imprinted = imprinted?;
        merged.extend(imprinted.merged);
        splits.extend(imprinted.splits);
        rebuilt.insert(base, imprinted.triangles);
    }

    swap_imprinted(raw, &mut rebuilt, &splits);
    Ok(merged)
}

/// Each base wall's junction: the standing walls' nodes that reach its
/// mid-plane, and their facet edges that run through its mid-surface.
fn junction_candidates(
    raw: &RawShell,
    walls: &Junctions<'_>,
) -> Result<OrderedMap<i32, Junction>, ShellizeError> {
    let mut candidates: OrderedMap<i32, HashMap<usize, Vec3>> = OrderedMap::new();
    for (node, &original) in raw.original.iter().enumerate() {
        let Some(&delta) = walls.nodes.junction_offset.get(&original) else {
            continue;
        };
        let position = add(walls.mesh.vertices[original], delta);
        for &base in walls
            .nodes
            .inner_walls_of_node
            .get(&original)
            .into_iter()
            .flatten()
        {
            let wall = walls.wall(base)?;
            let reach = 1e-6 * wall.thickness.max(1.0);
            if base != raw.source[node]
                && from_mid_plane(position, wall, walls.kept_face(wall)?).abs() <= reach
            {
                candidates
                    .get_or_insert_with(base, HashMap::new)
                    .insert(node, position);
            }
        }
    }
    let mut junctions: OrderedMap<i32, Junction> = OrderedMap::new();
    for (&base, on_base) in candidates.iter() {
        let wall = walls.wall(base)?;
        let base_triangles = raw.wall_triangles(base);
        let inside = |point: Vec3| clearance(&raw.vertices, &base_triangles, wall.normal, point);
        // The standing walls' facet edges that run along the junction.
        let mut segments: Vec<[usize; 2]> = Vec::new();
        let mut seen: HashSet<(usize, usize)> = HashSet::new();
        for tri in &raw.triangles {
            for corner in 0..3 {
                let edge = [tri[corner], tri[(corner + 1) % 3]];
                let (Some(&start), Some(&end)) = (on_base.get(&edge[0]), on_base.get(&edge[1]))
                else {
                    continue;
                };
                if !seen.insert((edge[0].min(edge[1]), edge[0].max(edge[1]))) {
                    continue;
                }
                let through = inside(scale(add(start, end), 0.5))
                    .is_some_and(|depth| depth > 0.25 * wall.thickness);
                if through && inside(start).is_some() && inside(end).is_some() {
                    segments.push(edge);
                }
            }
        }
        let mut points: Vec<usize> = segments.iter().flatten().copied().collect();
        points.sort_unstable();
        points.dedup();
        if !points.is_empty() {
            junctions.insert(base, (base_triangles, points, segments));
        }
    }
    Ok(junctions)
}

/// Swap each base wall's facets for its imprinted ones, in place of its first
/// facet, so the facet order stays wall by wall; and split each standing-wall
/// facet on a junction edge that base nodes lie on.
fn swap_imprinted(
    raw: &mut RawShell,
    rebuilt: &mut HashMap<i32, Vec<[usize; 3]>>,
    splits: &[([usize; 2], Vec<usize>)],
) {
    let split_of: HashMap<(usize, usize), &Vec<usize>> = splits
        .iter()
        .flat_map(|([start, end], between)| [((*start, *end), between), ((*end, *start), between)])
        .collect();
    let mut triangles = Vec::with_capacity(raw.triangles.len());
    let mut thickness = Vec::with_capacity(raw.triangles.len());
    let mut source = Vec::with_capacity(raw.triangles.len());
    for (index, &tri) in raw.triangles.iter().enumerate() {
        let face = raw.triangle_source[index];
        let pieces: Vec<[usize; 3]> = if let Some(replacement) = rebuilt.get_mut(&face) {
            std::mem::take(replacement)
        } else {
            split_facet(tri, &split_of, splits)
        };
        for piece in pieces {
            triangles.push(piece);
            thickness.push(raw.thickness[index]);
            source.push(face);
        }
    }
    raw.triangles = triangles;
    raw.thickness = thickness;
    raw.triangle_source = source;
}

/// Fan-split a facet whose edge carries base nodes (`split_of`, keyed by the
/// edge in either direction); a facet with no such edge comes back whole.
fn split_facet(
    tri: [usize; 3],
    split_of: &HashMap<(usize, usize), &Vec<usize>>,
    splits: &[([usize; 2], Vec<usize>)],
) -> Vec<[usize; 3]> {
    for corner in 0..3 {
        let (start, end) = (tri[corner], tri[(corner + 1) % 3]);
        let Some(between) = split_of.get(&(start, end)) else {
            continue;
        };
        // `between` runs from the segment's start; walk it along this edge.
        let forward = splits
            .iter()
            .any(|(segment, nodes)| *segment == [start, end] && nodes == *between);
        let mut chain = vec![start];
        if forward {
            chain.extend(between.iter().copied());
        } else {
            chain.extend(between.iter().rev().copied());
        }
        chain.push(end);
        let apex = tri[(corner + 2) % 3];
        return chain
            .windows(2)
            .map(|piece| [piece[0], piece[1], apex])
            .collect();
    }
    vec![tri]
}

/// Detect thin walls — opposite planar CAD-face pairs, and curved walls of
/// steady thickness (a cylinder, sphere, cone, torus or bend) — and collapse
/// each to mid-surface facets with its wall thickness; weld walls at their
/// junctions. Returns an empty extraction (`shell_body` = `None`) when no thin
/// wall is found, so the caller can decide what that means.
///
/// Only ONE body is shelled — among the requested bodies the one carrying the
/// largest planar thin wall, or with none the largest curved one — and only
/// that body's walls are collapsed: detection pairs opposite faces on any
/// body, and collapsing a wall of a body that stays solid would lay shell
/// facets over solid tets.
///
/// # Errors
/// [`ShellizeError::CurvedWallJunction`] for a wall standing on the inside of
/// a curved wall, or an internal inconsistency in the wall bookkeeping.
pub fn extract_thin_wall_shells(
    mesh: &ShellizeMesh,
    options: &ExtractOptions,
) -> Result<ShellExtraction, ShellizeError> {
    if options
        .shell_body_ids
        .as_ref()
        .is_some_and(std::vec::Vec::is_empty)
    {
        return Ok(ShellExtraction::default()); // the user chose all-solid
    }
    let requested = |body: i32| {
        options
            .shell_body_ids
            .as_ref()
            .is_none_or(|ids| ids.contains(&body))
    };
    let faces = face_props(mesh);
    let max_wall = shell_max_wall(mesh, options);
    let planar = detect_walls(mesh, &faces, max_wall);
    let adjacency = face_adjacency(mesh);
    let touches = |first: i32, second: i32| {
        adjacency
            .get(&first)
            .is_some_and(|neighbours| neighbours.contains(&second))
    };
    let curved = collapsible_curved_walls(
        mesh,
        &faces,
        &planar,
        &curved_walls(mesh, &faces, &planar, max_wall),
        touches,
    )?;
    let mut walls: Vec<PairedWall> = planar
        .into_iter()
        .chain(curved)
        .filter(|paired| requested(paired.wall.body))
        .collect();
    let Some(shell_body) = walls.first().map(|paired| paired.wall.body) else {
        return Ok(ShellExtraction::default());
    };
    walls.retain(|paired| paired.wall.body == shell_body);
    keep_one_side(&mut walls, &faces, touches);
    let curved_faces: HashSet<i32> = walls
        .iter()
        .filter(|paired| paired.wall.curved)
        .map(|paired| paired.wall.keep)
        .collect();
    let normals = NodeNormals::of(mesh, &curved_faces);
    for paired in walls.iter_mut().filter(|paired| paired.wall.curved) {
        if let Some(&mean) = normals.mean.get(&paired.wall.keep) {
            paired.wall.normal = mean;
        }
    }
    let collapsed = collapse_walls_to_mid_surface(mesh, &walls, &faces, &normals)?;
    Ok(ShellExtraction {
        walls: walls.into_iter().map(|paired| paired.wall).collect(),
        shell_body: Some(shell_body),
        ..collapsed
    })
}

impl ShellExtraction {
    /// Rebuild an extraction handed back from JS: flat facets over its own
    /// nodes, one thickness and source face per facet, one source face per
    /// node, and the walls it was collapsed from.
    ///
    /// # Errors
    /// The first malformed array or out-of-range index.
    #[allow(
        clippy::too_many_arguments,
        reason = "one argument per field of the flat wire form"
    )]
    pub fn from_parts(
        shell_body: Option<i32>,
        walls: Vec<Wall>,
        vertices: &[f64],
        triangles: &[u32],
        thicknesses: &[f64],
        node_source: &[i32],
        triangle_source: &[i32],
    ) -> Result<Self, ShellizeError> {
        if !vertices.len().is_multiple_of(3) {
            return Err(ShellizeError::ArrayLength {
                what: "shell vertex array",
                len: vertices.len(),
                stride: 3,
            });
        }
        if let Some(&value) = vertices
            .iter()
            .chain(thicknesses)
            .find(|value| !value.is_finite())
        {
            return Err(ShellizeError::NonFinite {
                what: "a shell vertex coordinate or thickness",
                value,
            });
        }
        let points: Vec<Vec3> = vertices.as_chunks::<3>().0.to_vec();
        let triangles =
            crate::geometry::checked_groups::<3>(triangles, points.len(), "shell triangle array")?;
        for (what, len, expected) in [
            ("shell thickness array", thicknesses.len(), triangles.len()),
            (
                "shell facet source array",
                triangle_source.len(),
                triangles.len(),
            ),
            ("shell node source array", node_source.len(), points.len()),
        ] {
            if len != expected {
                return Err(ShellizeError::ArrayCount {
                    what,
                    len,
                    expected,
                });
            }
        }
        Ok(Self {
            walls,
            shell_body,
            vertices: points,
            triangles,
            thicknesses: thicknesses.to_vec(),
            node_source: node_source.to_vec(),
            triangle_source: triangle_source.to_vec(),
        })
    }
}
