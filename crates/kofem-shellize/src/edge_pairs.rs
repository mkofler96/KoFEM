// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Flat pairs that are only the edges of a thinner wall.
//!
//! The long edge faces of a narrow plate are opposite, equal and as far apart
//! as the plate is wide, and the flat ends of a short ring as far as it is
//! tall. Both can be closer together than the thickest wall, and neither is a
//! wall: each face runs from one side of a thinner wall to the other.
//!
//! An edge face is recognised by its width, measured on the face itself from
//! its border with one side of the wall to its border with the other. Across
//! an edge that is the wall's thickness, at every node. So a pair is dropped
//! when every node of both its faces is less far across than the two faces
//! are apart. A plate with a narrow tongue stays a plate: near the tongue its
//! faces are narrow, elsewhere they are not.
//!
//! The engine's mid-surface mesher drops the same faces by another test: on the
//! exact geometry a face "spans" a wall when each of its corners lies on one of
//! the wall's two surfaces (`spans` in `engine/cpp/mid_surface.cpp`). A surface
//! mesh does not say which nodes are corners, and has only the chords of a
//! curved side. The width needs neither, and no tolerance for the chords' sag.

use std::collections::{BTreeSet, HashMap};

use crate::curved_walls::CurvedWall;
use crate::geometry::{add, dot, norm, scale, sub, ShellizeMesh, Vec3};
use crate::walls::{PairedWall, MAX_WALL_SLACK};

/// The two sides of a wall, each one face or several.
struct Sides {
    body: i32,
    faces: [Vec<i32>; 2],
}

/// The surface mesh by CAD face: each face's nodes, and the mesh edges along
/// which two faces meet.
struct Borders {
    nodes: HashMap<i32, BTreeSet<usize>>,
    shared: HashMap<(i32, i32), Vec<[usize; 2]>>,
}

impl Borders {
    fn of(mesh: &ShellizeMesh) -> Self {
        let mut nodes: HashMap<i32, BTreeSet<usize>> = HashMap::new();
        let mut faces_of_edge: HashMap<[usize; 2], BTreeSet<i32>> = HashMap::new();
        for (&[first, second, third], &face) in mesh.surf_tris.iter().zip(&mesh.surf_face) {
            nodes
                .entry(face)
                .or_default()
                .extend([first, second, third]);
            for (start, end) in [(first, second), (second, third), (third, first)] {
                faces_of_edge
                    .entry([start.min(end), start.max(end)])
                    .or_default()
                    .insert(face);
            }
        }
        let mut shared: HashMap<(i32, i32), Vec<[usize; 2]>> = HashMap::new();
        for (edge, faces) in faces_of_edge {
            for &face in &faces {
                for &other in faces.iter().filter(|&&other| other != face) {
                    shared.entry((face, other)).or_default().push(edge);
                }
            }
        }
        Self { nodes, shared }
    }

    /// The mesh edges along which `face` meets one `side` of a wall.
    fn along(&self, face: i32, side: &[i32]) -> Vec<[usize; 2]> {
        side.iter()
            .filter_map(|&other| self.shared.get(&(face, other)))
            .flatten()
            .copied()
            .collect()
    }

    /// Whether `face` is an edge of `walls`: every node less than `apart`
    /// across it, from one side of one of the walls to the other.
    fn is_edge(&self, mesh: &ShellizeMesh, face: i32, walls: &[&Sides], apart: f64) -> bool {
        let borders: Vec<[Vec<[usize; 2]>; 2]> = walls
            .iter()
            .map(|wall| [0, 1].map(|side| self.along(face, &wall.faces[side])))
            .filter(|sides| sides.iter().all(|side| !side.is_empty()))
            .collect();
        let across = |node: usize, sides: &[Vec<[usize; 2]>; 2]| -> f64 {
            sides
                .iter()
                .map(|side| {
                    side.iter()
                        .map(|&edge| distance(mesh, node, edge))
                        .fold(f64::INFINITY, f64::min)
                })
                .sum()
        };
        self.nodes.get(&face).is_some_and(|nodes| {
            nodes.iter().all(|&node| {
                borders
                    .iter()
                    .any(|sides| across(node, sides) * (1.0 + MAX_WALL_SLACK) < apart)
            })
        })
    }
}

/// Distance from a node to a mesh edge.
fn distance(mesh: &ShellizeMesh, node: usize, edge: [usize; 2]) -> f64 {
    let point: Vec3 = mesh.vertices[node];
    let [start, end] = edge.map(|vertex| mesh.vertices[vertex]);
    let along = sub(end, start);
    let length2 = dot(along, along);
    // An edge of no length is its start point.
    let share = if length2 > 0.0 {
        (dot(sub(point, start), along) / length2).clamp(0.0, 1.0)
    } else {
        0.0
    };
    norm(sub(point, add(start, scale(along, share))))
}

/// `planar` without the pairs that are only the edges of other walls of their
/// body, flat or `curved`.
pub(crate) fn without_edge_pairs(
    planar: Vec<PairedWall>,
    curved: &[CurvedWall],
    mesh: &ShellizeMesh,
) -> Vec<PairedWall> {
    if planar.is_empty() {
        return planar;
    }
    let borders = Borders::of(mesh);
    let walls: Vec<Sides> = planar
        .iter()
        .map(|paired| Sides {
            body: paired.wall.body,
            faces: [vec![paired.wall.keep], paired.partners.clone()],
        })
        .chain(curved.iter().map(|wall| Sides {
            body: wall.body,
            faces: [vec![wall.face], vec![wall.partner]],
        }))
        .collect();
    planar
        .into_iter()
        .filter(|paired| {
            let same_body: Vec<&Sides> = walls
                .iter()
                .filter(|wall| wall.body == paired.wall.body)
                .collect();
            !std::iter::once(&paired.wall.keep)
                .chain(&paired.partners)
                .all(|&face| borders.is_edge(mesh, face, &same_body, paired.wall.thickness))
        })
        .collect()
}
