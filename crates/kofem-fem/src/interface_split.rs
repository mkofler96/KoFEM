// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Removing the bond between two bodies of an imprinted assembly (KOF-541).
//!
//! On import the engine imprints touching solids, so a face two bodies share
//! exists once and the volume mesh is conforming across it: both bodies' tets
//! use the same nodes there, which is what bonds them. Removing an interface
//! undoes exactly that and nothing else: every node on the interface's faces
//! is given one copy per group of bodies that stay joined at it, and each
//! tetrahedron is renumbered onto its group's copy. The bodies then meet at
//! coincident but separate nodes and interact only through a tie or contact
//! the user adds.
//!
//! Which bodies stay joined at a node is decided by the bodies around it, not
//! by the face alone: two bodies around a node are joined there unless their
//! pair is one whose interface was removed, and joined bodies group
//! transitively. So a node where a removed pair also meets a third body that
//! is still bonded to both (the rim of the removed face running along that
//! body) keeps one copy for all three, and a node with no removed pair around
//! it is never touched.
//!
//! The surface triangles the mesher reports on a removed face (it reports a
//! face between two bodies once) come back once per side, each on its own
//! body's nodes, with the same CAD face id; every other surface triangle is
//! renumbered onto the nodes of the tetrahedron that owns it.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use thiserror::Error;

/// What can be wrong with a split request.
#[derive(Debug, Error, PartialEq, Eq)]
pub enum InterfaceSplitError {
    #[error("{what} has {len} values, which is not a multiple of {per}")]
    Length {
        what: &'static str,
        len: usize,
        per: usize,
    },
    #[error("{tets} tetrahedra but {bodies} body ids")]
    BodyCount { tets: usize, bodies: usize },
    #[error("{faces} CAD face ids for {triangles} surface triangles")]
    FaceCount { triangles: usize, faces: usize },
    #[error("{what} names node {node}, but the mesh has {count} nodes")]
    NodeOutOfRange {
        what: &'static str,
        node: u32,
        count: usize,
    },
    #[error("the mesh has {count} nodes, more than u32 node indices can number with copies")]
    TooManyNodes { count: usize },
    #[error("body pair {body} ↔ {body} is not two different bodies")]
    SameBody { body: u32 },
    #[error("CAD face {face} of a removed interface has no surface triangle in the mesh")]
    FaceNotMeshed { face: u32 },
    #[error(
        "surface triangle {triangle} on CAD face {face} of a removed interface lies between \
         {owners} tetrahedra, not between two bodies"
    )]
    NotBetweenTwo {
        triangle: usize,
        face: u32,
        owners: usize,
    },
    #[error(
        "surface triangle {triangle} on CAD face {face} lies between bodies {first} and \
         {second}, which is not a removed pair"
    )]
    PairNotRemoved {
        triangle: usize,
        face: u32,
        first: u32,
        second: u32,
    },
    #[error(
        "surface triangle {triangle} touches a node the split copies, but no tetrahedron owns \
         it, so its side is unknown"
    )]
    UnownedTriangle { triangle: usize },
}

/// A mesh with the removed interfaces opened.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InterfaceSplit {
    /// The node each new node copies, in order: new node `node_count + k`
    /// copies node `copied_from[k]`.
    pub copied_from: Vec<u32>,
    /// The tetrahedra, 4 corners each, on their own side's nodes.
    pub tets: Vec<u32>,
    /// The surface triangles, 3 corners each, a removed face's once per side.
    pub surface_triangles: Vec<u32>,
    /// The CAD face of each surface triangle.
    pub surface_faces: Vec<u32>,
}

const TET_FACES: [[usize; 3]; 4] = [[0, 1, 2], [0, 1, 3], [0, 2, 3], [1, 2, 3]];

type BodyPair = (u32, u32);

/// The copy a node moves to on one body's side, by (node, body).
type Moved = HashMap<(u32, u32), u32>;

fn sorted(mut corners: [u32; 3]) -> [u32; 3] {
    corners.sort_unstable();
    corners
}

fn pair(first: u32, second: u32) -> BodyPair {
    (first.min(second), first.max(second))
}

fn check_length(what: &'static str, values: &[u32], per: usize) -> Result<(), InterfaceSplitError> {
    if values.len().is_multiple_of(per) {
        Ok(())
    } else {
        Err(InterfaceSplitError::Length {
            what,
            len: values.len(),
            per,
        })
    }
}

fn check_nodes(
    what: &'static str,
    values: &[u32],
    count: usize,
) -> Result<(), InterfaceSplitError> {
    match values.iter().find(|&&node| node as usize >= count) {
        Some(&node) => Err(InterfaceSplitError::NodeOutOfRange { what, node, count }),
        None => Ok(()),
    }
}

/// The request's arrays, checked to be whole elements that match.
struct Mesh<'mesh> {
    node_count: usize,
    tets: &'mesh [[u32; 4]],
    tet_bodies: &'mesh [u32],
    triangles: &'mesh [[u32; 3]],
    faces: &'mesh [u32],
}

impl<'mesh> Mesh<'mesh> {
    fn new(
        node_count: usize,
        tets: &'mesh [u32],
        tet_bodies: &'mesh [u32],
        surface_triangles: &'mesh [u32],
        surface_faces: &'mesh [u32],
    ) -> Result<Self, InterfaceSplitError> {
        check_length("tetrahedron array", tets, 4)?;
        check_length("surface triangle array", surface_triangles, 3)?;
        let tets = tets.as_chunks::<4>().0;
        let triangles = surface_triangles.as_chunks::<3>().0;
        if tet_bodies.len() != tets.len() {
            return Err(InterfaceSplitError::BodyCount {
                tets: tets.len(),
                bodies: tet_bodies.len(),
            });
        }
        if surface_faces.len() != triangles.len() {
            return Err(InterfaceSplitError::FaceCount {
                triangles: triangles.len(),
                faces: surface_faces.len(),
            });
        }
        check_nodes("a tetrahedron", tets.as_flattened(), node_count)?;
        check_nodes("a surface triangle", surface_triangles, node_count)?;
        Ok(Self {
            node_count,
            tets,
            tet_bodies,
            triangles,
            faces: surface_faces,
        })
    }

    /// The tetrahedra each surface triangle is a face of: one on the outside,
    /// two on a face between bodies.
    fn owners(&self) -> Vec<Vec<usize>> {
        let triangle_of: HashMap<[u32; 3], usize> = self
            .triangles
            .iter()
            .enumerate()
            .map(|(index, &corners)| (sorted(corners), index))
            .collect();
        let mut owners = vec![Vec::new(); self.triangles.len()];
        for (tet, corners) in self.tets.iter().enumerate() {
            for face in TET_FACES {
                let key = sorted(face.map(|local| corners[local]));
                if let Some(&index) = triangle_of.get(&key) {
                    owners[index].push(tet);
                }
            }
        }
        owners
    }
}

fn cut_pairs(removed_pairs: &[u32]) -> Result<HashSet<BodyPair>, InterfaceSplitError> {
    check_length("removed pair array", removed_pairs, 2)?;
    removed_pairs
        .as_chunks::<2>()
        .0
        .iter()
        .map(|&[first, second]| {
            if first == second {
                Err(InterfaceSplitError::SameBody { body: first })
            } else {
                Ok(pair(first, second))
            }
        })
        .collect()
}

/// The nodes on the removed faces, each checked to lie on a triangle between
/// the bodies of a removed pair.
fn candidate_nodes(
    mesh: &Mesh,
    owners: &[Vec<usize>],
    cut: &HashSet<BodyPair>,
    removed_faces: &[u32],
) -> Result<BTreeSet<u32>, InterfaceSplitError> {
    let removed: BTreeSet<u32> = removed_faces.iter().copied().collect();
    let mut candidates = BTreeSet::new();
    let mut meshed = BTreeSet::new();
    for (triangle, (corners, &face)) in mesh.triangles.iter().zip(mesh.faces).enumerate() {
        if !removed.contains(&face) {
            continue;
        }
        meshed.insert(face);
        let [above, below] = owners[triangle][..] else {
            return Err(InterfaceSplitError::NotBetweenTwo {
                triangle,
                face,
                owners: owners[triangle].len(),
            });
        };
        let (first, second) = pair(mesh.tet_bodies[above], mesh.tet_bodies[below]);
        if !cut.contains(&(first, second)) {
            return Err(InterfaceSplitError::PairNotRemoved {
                triangle,
                face,
                first,
                second,
            });
        }
        candidates.extend(corners);
    }
    match removed.difference(&meshed).next() {
        Some(&face) => Err(InterfaceSplitError::FaceNotMeshed { face }),
        None => Ok(candidates),
    }
}

/// The bodies around each candidate node.
fn bodies_around(mesh: &Mesh, candidates: &BTreeSet<u32>) -> BTreeMap<u32, Vec<u32>> {
    let mut around: BTreeMap<u32, BTreeSet<u32>> = candidates
        .iter()
        .map(|&node| (node, BTreeSet::new()))
        .collect();
    for (corners, &body) in mesh.tets.iter().zip(mesh.tet_bodies) {
        for node in corners {
            if let Some(bodies) = around.get_mut(node) {
                bodies.insert(body);
            }
        }
    }
    around
        .into_iter()
        .map(|(node, bodies)| (node, bodies.into_iter().collect()))
        .collect()
}

/// Root of `at` in a union–find forest, compressing as it goes.
fn root(parent: &mut [usize], mut at: usize) -> usize {
    while parent[at] != at {
        parent[at] = parent[parent[at]];
        at = parent[at];
    }
    at
}

/// For each of `bodies` (ascending), the group of bodies joined to it at one
/// node: the index of the group's smallest body.
fn joined_groups(bodies: &[u32], cut: &HashSet<BodyPair>) -> Vec<usize> {
    let mut parent: Vec<usize> = (0..bodies.len()).collect();
    for (first, &body) in bodies.iter().enumerate() {
        for (second, &other) in bodies.iter().enumerate().skip(first + 1) {
            if !cut.contains(&pair(body, other)) {
                let (one, two) = (root(&mut parent, first), root(&mut parent, second));
                parent[one.max(two)] = one.min(two);
            }
        }
    }
    (0..bodies.len()).map(|at| root(&mut parent, at)).collect()
}

/// The copies of the candidate nodes: which node each copies, and the copy a
/// (node, body) moves to. The group of the smallest body keeps the node.
fn copies(
    node_count: usize,
    around: &BTreeMap<u32, Vec<u32>>,
    cut: &HashSet<BodyPair>,
) -> Result<(Vec<u32>, Moved), InterfaceSplitError> {
    let mut copied_from = Vec::new();
    let mut moved = HashMap::new();
    for (&node, bodies) in around {
        let mut copy_of_group: BTreeMap<usize, u32> = BTreeMap::new();
        for (&body, group) in bodies.iter().zip(joined_groups(bodies, cut)) {
            if group == 0 {
                continue;
            }
            let copy = if let Some(&copy) = copy_of_group.get(&group) {
                copy
            } else {
                let copy = u32::try_from(node_count + copied_from.len())
                    .map_err(|_| InterfaceSplitError::TooManyNodes { count: node_count })?;
                copied_from.push(node);
                copy_of_group.insert(group, copy);
                copy
            };
            moved.insert((node, body), copy);
        }
    }
    Ok((copied_from, moved))
}

/// Open the interfaces between the body pairs `removed_pairs` (two body ids
/// each) whose shared CAD faces are `removed_faces`.
///
/// `tets` holds 4 node indices per tetrahedron (below `node_count`),
/// `tet_bodies` the body of each, and `surface_triangles` / `surface_faces`
/// the mesher's surface triangles (3 node indices each) and their CAD faces.
/// Every triangle of a removed face must lie between two tetrahedra of a
/// removed pair: anything else means the request does not describe this
/// mesh, and is refused rather than guessed.
///
/// # Errors
/// Arrays that are not whole elements or do not match, node indices out of
/// range, and removed faces that are not between the bodies of a removed pair.
pub fn split_interfaces(
    node_count: usize,
    tets: &[u32],
    tet_bodies: &[u32],
    surface_triangles: &[u32],
    surface_faces: &[u32],
    removed_pairs: &[u32],
    removed_faces: &[u32],
) -> Result<InterfaceSplit, InterfaceSplitError> {
    let mesh = Mesh::new(
        node_count,
        tets,
        tet_bodies,
        surface_triangles,
        surface_faces,
    )?;
    let cut = cut_pairs(removed_pairs)?;
    let owners = mesh.owners();
    let candidates = candidate_nodes(&mesh, &owners, &cut, removed_faces)?;
    let around = bodies_around(&mesh, &candidates);
    let (copied_from, moved) = copies(mesh.node_count, &around, &cut)?;
    let on_side = |node: u32, body: u32| moved.get(&(node, body)).copied().unwrap_or(node);

    let split_tets = mesh
        .tets
        .iter()
        .zip(mesh.tet_bodies)
        .flat_map(|(corners, &body)| corners.map(|node| on_side(node, body)))
        .collect();

    let mut split_triangles = Vec::with_capacity(surface_triangles.len());
    let mut split_faces = Vec::with_capacity(surface_faces.len());
    for (triangle, (&corners, &face)) in mesh.triangles.iter().zip(mesh.faces).enumerate() {
        let mut sides: Vec<[u32; 3]> = Vec::with_capacity(2);
        if owners[triangle].is_empty() {
            if corners.iter().any(|node| around.contains_key(node)) {
                return Err(InterfaceSplitError::UnownedTriangle { triangle });
            }
            sides.push(corners);
        }
        for &tet in &owners[triangle] {
            let side = corners.map(|node| on_side(node, mesh.tet_bodies[tet]));
            if !sides.contains(&side) {
                sides.push(side);
            }
        }
        for side in sides {
            split_triangles.extend(side);
            split_faces.push(face);
        }
    }

    Ok(InterfaceSplit {
        copied_from,
        tets: split_tets,
        surface_triangles: split_triangles,
        surface_faces: split_faces,
    })
}
