// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Curved thin walls collapse to a mid-surface (KOF-448): a cylindrical panel,
//! a sphere segment, a cylinder joined tangentially to a spherical cap, and a
//! sheet-metal bend between two flat legs. Each node of the kept face moves
//! half the wall thickness along its own normal, so the shell lies on the mid
//! surface of the curved wall, not on a plane through it.

#![allow(
    clippy::expect_used,
    clippy::cast_precision_loss,
    reason = "test fixtures: a fixture that fails to build should abort the test, and grid \
              indices are small"
)]

use std::collections::{BTreeSet, HashMap};
use std::f64::consts::PI;

use kofem_shellize::geometry::{cross, dot, sub, tet_mesh_boundary, Vec3};
use kofem_shellize::{
    extract_thin_wall_shells, shell_body_tets, ExtractOptions, ShellExtraction, ShellizeError,
    ShellizeMesh, MAX_WALL,
};

/// Six tets per grid cell (Kuhn), corners numbered w + 2·u + 4·v.
const KUHN: [[usize; 4]; 6] = [
    [0, 1, 3, 7],
    [0, 3, 2, 7],
    [0, 2, 6, 7],
    [0, 6, 4, 7],
    [0, 4, 5, 7],
    [0, 5, 1, 7],
];

/// Grid indices of a vertex: through the wall (w), across (u), along (v).
type Index = [usize; 3];

/// A structured tet mesh over a mapped (w, u, v) grid of `cells`, body 1:
/// `present` picks the cells, `point` places each grid vertex (the map must
/// keep (w, u, v) right-handed) and `label` names the CAD face of each
/// boundary triangle from its corners' grid indices.
fn mapped_mesh(
    cells: Index,
    present: impl Fn(Index) -> bool,
    point: impl Fn(Index) -> Vec3,
    label: impl Fn([Index; 3]) -> i32,
) -> ShellizeMesh {
    let [nw, nu, nv] = cells;
    let id = |[layer, around, along]: Index| layer + (nw + 1) * (around + (nu + 1) * along);
    let mut indices = vec![[0; 3]; (nw + 1) * (nu + 1) * (nv + 1)];
    let mut vertices = vec![0.0; 3 * indices.len()];
    for along in 0..=nv {
        for around in 0..=nu {
            for layer in 0..=nw {
                let vertex = id([layer, around, along]);
                indices[vertex] = [layer, around, along];
                vertices[3 * vertex..3 * vertex + 3]
                    .copy_from_slice(&point([layer, around, along]));
            }
        }
    }
    let mut tets: Vec<[usize; 4]> = Vec::new();
    for along in 0..nv {
        for around in 0..nu {
            for layer in 0..nw {
                if !present([layer, around, along]) {
                    continue;
                }
                let corner =
                    |bits: usize| id([layer + bits % 2, around + (bits / 2) % 2, along + bits / 4]);
                tets.extend(KUHN.map(|tet| tet.map(corner)));
            }
        }
    }
    labelled_mesh(&vertices, &tets, |tri| {
        label(tri.map(|vertex| indices[vertex]))
    })
}

/// The mesh of `tets` as body 1, each boundary triangle wound outward, away
/// from its tet's fourth corner, as Netgen winds a surface mesh. `label` names
/// a triangle's CAD face.
fn labelled_mesh(
    vertices: &[f64],
    tets: &[[usize; 4]],
    label: impl Fn([usize; 3]) -> i32,
) -> ShellizeMesh {
    let point_of = |vertex: usize| -> Vec3 {
        [
            vertices[3 * vertex],
            vertices[3 * vertex + 1],
            vertices[3 * vertex + 2],
        ]
    };
    let mut fourth: HashMap<[usize; 3], usize> = HashMap::new();
    for tet in tets {
        for skip in 0..4 {
            let mut key: Vec<usize> = (0..4).filter(|&k| k != skip).map(|k| tet[k]).collect();
            key.sort_unstable();
            fourth.insert([key[0], key[1], key[2]], tet[skip]);
        }
    }
    let surface: Vec<[usize; 3]> = tet_mesh_boundary(tets)
        .into_iter()
        .map(|tri| {
            let mut key = tri;
            key.sort_unstable();
            let corners = tri.map(point_of);
            let normal = cross(sub(corners[1], corners[0]), sub(corners[2], corners[0]));
            let inward = sub(point_of(fourth[&key]), corners[0]);
            if dot(normal, inward) > 0.0 {
                [tri[0], tri[2], tri[1]]
            } else {
                tri
            }
        })
        .collect();
    let faces: Vec<i32> = surface.iter().map(|&tri| label(tri)).collect();
    let flat = |groups: Vec<u32>| groups;
    let to_u32 = |vertex: usize| u32::try_from(vertex).expect("small mesh");
    ShellizeMesh::new(
        vertices,
        &flat(tets.iter().flatten().copied().map(to_u32).collect()),
        &vec![1; tets.len()],
        &flat(surface.iter().flatten().copied().map(to_u32).collect()),
        &faces,
    )
    .expect("mapped mesh")
}

fn all(corners: [Index; 3], axis: usize, value: usize) -> bool {
    corners.iter().all(|corner| corner[axis] == value)
}

fn extract(mesh: &ShellizeMesh) -> Result<ShellExtraction, ShellizeError> {
    extract_thin_wall_shells(
        mesh,
        &ExtractOptions {
            max_wall: MAX_WALL,
            shell_body_ids: Some(vec![1]),
        },
    )
}

fn nodes_of_face(mesh: &ShellizeMesh, face: i32) -> BTreeSet<usize> {
    mesh.surface_triangles()
        .iter()
        .zip(mesh.surface_faces())
        .filter(|&(_, &id)| id == face)
        .flat_map(|(tri, _)| tri.iter().copied())
        .collect()
}

fn radius_xy(point: Vec3) -> f64 {
    point[0].hypot(point[1])
}

fn length(point: Vec3) -> f64 {
    (point[0] * point[0] + point[1] * point[1] + point[2] * point[2]).sqrt()
}

// ── Cylindrical panel ─────────────────────────────────────────────────────────

/// Faces of the cylindrical panel and the sphere segment.
const OUTER: i32 = 1;
const INNER: i32 = 2;
const SIDE_START: i32 = 3;

const MID_RADIUS: f64 = 1000.0;
const PANEL_THICKNESS: f64 = 10.0;

/// A 30° cylindrical panel about z, r = 995…1005 mm (t = 10 mm, mid radius
/// 1000 mm), 500 mm long: 2 layers through the wall, 12 cells around, 10 along.
/// Faces: 1 outer, 2 inner, 3 side θ = 0, 4 side θ = 30°, 5 end z = 0,
/// 6 end z = 500.
fn cylindrical_panel() -> ShellizeMesh {
    cylindrical_panel_of(PANEL_THICKNESS)
}

/// The cylindrical panel with a wall `thickness` thick about the same mid
/// radius.
fn cylindrical_panel_of(thickness: f64) -> ShellizeMesh {
    let cells = [2, 12, 10];
    mapped_mesh(
        cells,
        |_| true,
        |[layer, around, along]| {
            let radius = MID_RADIUS - thickness / 2.0 + thickness * layer as f64 / 2.0;
            let angle = PI / 6.0 * around as f64 / 12.0;
            [
                radius * angle.cos(),
                radius * angle.sin(),
                50.0 * along as f64,
            ]
        },
        |corners| {
            if all(corners, 2, 0) {
                5
            } else if all(corners, 2, cells[2]) {
                6
            } else if all(corners, 1, 0) {
                SIDE_START
            } else if all(corners, 1, cells[1]) {
                4
            } else if all(corners, 0, cells[0]) {
                OUTER
            } else {
                INNER
            }
        },
    )
}

/// Every shell node lies on the mid surface, r = 1000 mm, within 1 % of t.
#[test]
fn cylindrical_panel_collapses_to_its_mid_radius() {
    let shells = extract(&cylindrical_panel()).expect("extraction");
    assert_eq!(shells.shell_body, Some(1));
    assert_ne!(shells.vertices.len(), 0);
    for vertex in &shells.vertices {
        let off = (radius_xy(*vertex) - MID_RADIUS).abs();
        assert!(off < 0.01 * PANEL_THICKNESS, "{vertex:?} is {off} mm off");
    }
}

/// Every facet carries the wall thickness. The measuring rays run between the
/// curved surfaces, not their chords, which cut the surface by the sag: from
/// chord to chord this mesh read 2.4e-4 of t short.
#[test]
fn cylindrical_panel_facets_carry_the_wall_thickness() {
    let shells = extract(&cylindrical_panel()).expect("extraction");
    assert_ne!(shells.thicknesses.len(), 0);
    for &thickness in &shells.thicknesses {
        assert!(
            (thickness - PANEL_THICKNESS).abs() < 1e-4 * PANEL_THICKNESS,
            "{thickness}"
        );
    }
}

/// A wall thicker than the absolute limit (25 mm against 15 mm) is still thin
/// for a body the user marked Shell when it is thin for the body's size: here
/// a fortieth of the mid radius and a twentieth of the panel's diagonal.
#[test]
fn thick_wall_of_a_large_shell_body_collapses() {
    let thickness = 25.0;
    let shells = extract(&cylindrical_panel_of(thickness)).expect("extraction");
    assert_eq!(shells.shell_body, Some(1));
    assert_eq!(shells.walls.len(), 1, "{:?}", shells.walls);
    for &measured in &shells.thicknesses {
        assert!(
            (measured - thickness).abs() < 1e-3 * thickness,
            "{measured}"
        );
    }
}

/// The detection alone, with no Shell choice, keeps the absolute limit: the
/// 25 mm wall is no thin wall there.
#[test]
fn thick_wall_is_not_found_without_a_shell_choice() {
    let shells = extract_thin_wall_shells(
        &cylindrical_panel_of(25.0),
        &ExtractOptions {
            max_wall: MAX_WALL,
            shell_body_ids: None,
        },
    )
    .expect("extraction");
    assert_eq!(shells.shell_body, None);
}

/// One wall, kept on its outer (convex) face: one shell node per node of it.
#[test]
fn cylindrical_panel_keeps_one_node_per_outer_face_node() {
    let mesh = cylindrical_panel();
    let shells = extract(&mesh).expect("extraction");
    assert_eq!(shells.walls.len(), 1, "{:?}", shells.walls);
    assert_eq!(shells.walls[0].keep, OUTER);
    assert_eq!(shells.vertices.len(), nodes_of_face(&mesh, OUTER).len());
    assert!(shells.triangle_source.iter().all(|&face| face == OUTER));
}

/// A support on the side face θ = 0 reaches the shell's rim: every node of
/// that face is nearest to a shell node on the rim, and every rim node is hit.
#[test]
fn cylindrical_panel_side_face_maps_onto_the_rim() {
    let mesh = cylindrical_panel();
    let shells = extract(&mesh).expect("extraction");
    let mut hit: BTreeSet<usize> = BTreeSet::new();
    for node in nodes_of_face(&mesh, SIDE_START) {
        let point = mesh.vertices()[node];
        let nearest = (0..shells.vertices.len())
            .min_by(|&left, &right| {
                let distance = |index: usize| {
                    let shell: Vec3 = shells.vertices[index];
                    length([0, 1, 2].map(|axis| shell[axis] - point[axis]))
                };
                distance(left).total_cmp(&distance(right))
            })
            .expect("shell nodes");
        let rim = shells.vertices[nearest];
        // On the side plane y = 0 (θ = 0), to within 5 % of t.
        assert!(rim[1].abs() < 0.05 * PANEL_THICKNESS, "{rim:?}");
        hit.insert(nearest);
    }
    // The 11 rim nodes along z.
    assert_eq!(hit.len(), 11);
}

/// The wall names its partner face, and every facet is wound along the kept
/// face's outward normal (here: radially out), so a pressure on either face
/// can be put on the facets with the right sign — whichever way the surface
/// mesh is wound.
#[test]
fn cylindrical_panel_facets_face_out_of_the_kept_face() {
    let outward = cylindrical_panel();
    let inward = rewound(&outward);
    for mesh in [outward, inward] {
        let shells = extract(&mesh).expect("extraction");
        assert_eq!(shells.walls[0].partner, INNER);
        assert_facets_face_radially_out(&shells);
    }
}

/// `mesh` with every surface triangle wound the other way.
fn rewound(mesh: &ShellizeMesh) -> ShellizeMesh {
    let to_u32 = |vertex: usize| u32::try_from(vertex).expect("small mesh");
    let vertices: Vec<f64> = mesh.vertices().iter().flatten().copied().collect();
    let tets: Vec<u32> = mesh.tets().iter().flatten().copied().map(to_u32).collect();
    let triangles: Vec<u32> = mesh
        .surface_triangles()
        .iter()
        .flat_map(|tri| [tri[0], tri[2], tri[1]])
        .map(to_u32)
        .collect();
    ShellizeMesh::new(
        &vertices,
        &tets,
        mesh.body(),
        &triangles,
        mesh.surface_faces(),
    )
    .expect("rewound mesh")
}

fn assert_facets_face_radially_out(shells: &ShellExtraction) {
    for tri in &shells.triangles {
        let [first, second, third] = tri.map(|node| shells.vertices[node]);
        let normal = cross(sub(second, first), sub(third, first));
        let centroid = [0, 1, 2].map(|axis| (first[axis] + second[axis] + third[axis]) / 3.0);
        let radial = [centroid[0], centroid[1], 0.0];
        assert!(dot(normal, radial) > 0.0, "{tri:?} faces inward");
    }
}

/// The shells replace every tet of the panel: none is left uncovered.
#[test]
fn cylindrical_panel_is_fully_covered() {
    let mesh = cylindrical_panel();
    let shells = extract(&mesh).expect("extraction");
    let tets = shell_body_tets(&mesh, &shells).expect("fully covered");
    assert_eq!(tets.len(), mesh.tets().len());
}

// ── Sphere segment ────────────────────────────────────────────────────────────

/// A sphere segment about the origin, r = 995…1005 mm, polar angle 30°…60°,
/// azimuth 0…30°: 2 layers, 10 × 10 cells. Faces as the panel's: 1 outer,
/// 2 inner, 3…6 the four cut faces.
fn sphere_segment() -> ShellizeMesh {
    let cells = [2, 10, 10];
    mapped_mesh(
        cells,
        |_| true,
        |[layer, around, along]| {
            let radius = MID_RADIUS - PANEL_THICKNESS / 2.0 + PANEL_THICKNESS * layer as f64 / 2.0;
            let polar = PI / 6.0 + PI / 6.0 * around as f64 / 10.0;
            let azimuth = PI / 6.0 * along as f64 / 10.0;
            [
                radius * polar.sin() * azimuth.cos(),
                radius * polar.sin() * azimuth.sin(),
                radius * polar.cos(),
            ]
        },
        |corners| {
            if all(corners, 2, 0) {
                5
            } else if all(corners, 2, cells[2]) {
                6
            } else if all(corners, 1, 0) {
                SIDE_START
            } else if all(corners, 1, cells[1]) {
                4
            } else if all(corners, 0, cells[0]) {
                OUTER
            } else {
                INNER
            }
        },
    )
}

/// Every shell node of the sphere segment lies on the mid sphere, every facet
/// carries t, and the outer face's nodes are the shell's nodes.
#[test]
fn sphere_segment_collapses_to_its_mid_sphere() {
    let mesh = sphere_segment();
    let shells = extract(&mesh).expect("extraction");
    assert_eq!(shells.walls.len(), 1, "{:?}", shells.walls);
    assert_eq!(shells.walls[0].keep, OUTER);
    assert_eq!(shells.vertices.len(), nodes_of_face(&mesh, OUTER).len());
    for vertex in &shells.vertices {
        let off = (length(*vertex) - MID_RADIUS).abs();
        assert!(off < 0.01 * PANEL_THICKNESS, "{vertex:?} is {off} mm off");
    }
    for &thickness in &shells.thicknesses {
        assert!(
            (thickness - PANEL_THICKNESS).abs() < 0.01 * PANEL_THICKNESS,
            "{thickness}"
        );
    }
    let tets = shell_body_tets(&mesh, &shells).expect("fully covered");
    assert_eq!(tets.len(), mesh.tets().len());
}

// ── Cylinder with a tangent spherical cap ─────────────────────────────────────

/// A quarter cylinder (z = −300…0) running tangentially into a quarter sphere
/// cap (latitude 0…72°, an 18° polar hole), r = 995…1005 mm. v runs along the
/// meridian: 6 cells on the cylinder, 8 on the cap. Faces: 1 outer cylinder,
/// 2 outer cap, 3 inner cylinder, 4 inner cap, 5…8 the cuts and ends.
fn capsule() -> ShellizeMesh {
    let cells = [2, 9, 14];
    let on_cylinder = 6;
    mapped_mesh(
        cells,
        |_| true,
        |[layer, around, along]| {
            let radius = MID_RADIUS - PANEL_THICKNESS / 2.0 + PANEL_THICKNESS * layer as f64 / 2.0;
            // u runs around: azimuth 90° → 0, so (r, azimuth, meridian) stays
            // right-handed with v climbing the meridian.
            let azimuth = PI / 2.0 * (1.0 - around as f64 / 9.0);
            let (ring, height) = if along <= on_cylinder {
                (radius, -300.0 + 50.0 * along as f64)
            } else {
                let latitude = 0.4 * PI * (along - on_cylinder) as f64 / 8.0;
                (radius * latitude.cos(), radius * latitude.sin())
            };
            [ring * azimuth.cos(), ring * azimuth.sin(), height]
        },
        |corners| {
            let cap = corners.iter().any(|corner| corner[2] > on_cylinder);
            if all(corners, 2, 0) {
                5
            } else if all(corners, 2, cells[2]) {
                6
            } else if all(corners, 1, 0) {
                7
            } else if all(corners, 1, cells[1]) {
                8
            } else if all(corners, 0, cells[0]) {
                if cap {
                    2
                } else {
                    1
                }
            } else if cap {
                4
            } else {
                3
            }
        },
    )
}

/// The cylinder and the cap are two walls, both kept on their outer faces,
/// welded along the tangent ring into one sheet on the mid surface.
#[test]
fn tangent_cylinder_and_cap_weld_on_the_mid_surface() {
    let mesh = capsule();
    let shells = extract(&mesh).expect("extraction");
    let kept: BTreeSet<i32> = shells.walls.iter().map(|wall| wall.keep).collect();
    assert_eq!(kept, BTreeSet::from([1, 2]), "{:?}", shells.walls);
    let outer: BTreeSet<usize> = nodes_of_face(&mesh, 1)
        .union(&nodes_of_face(&mesh, 2))
        .copied()
        .collect();
    // The ring nodes are shared, not doubled.
    assert_eq!(shells.vertices.len(), outer.len());
    for vertex in &shells.vertices {
        let mid = if vertex[2] <= 1e-9 {
            radius_xy(*vertex)
        } else {
            length(*vertex)
        };
        let off = (mid - MID_RADIUS).abs();
        assert!(off < 0.01 * PANEL_THICKNESS, "{vertex:?} is {off} mm off");
    }
    // The ring nodes stay on the tangent ring and carry facets of both walls.
    // They are picked within half a 50 mm cell of it.
    let ring: Vec<usize> = (0..shells.vertices.len())
        .filter(|&node| shells.vertices[node][2].abs() < 25.0)
        .collect();
    assert_eq!(ring.len(), 10);
    for node in ring {
        let height = shells.vertices[node][2].abs();
        assert!(
            height < 0.01 * PANEL_THICKNESS,
            "ring node {node} is {height} mm off the ring"
        );
        let sources: BTreeSet<i32> = shells
            .triangles
            .iter()
            .zip(&shells.triangle_source)
            .filter(|(tri, _)| tri.contains(&node))
            .map(|(_, &source)| source)
            .collect();
        assert_eq!(sources, BTreeSet::from([1, 2]), "ring node {node}");
    }
}

// ── Sheet-metal bend between two flat legs ────────────────────────────────────

const BEND_INNER: f64 = 20.0;
const SHEET: f64 = 2.0;

/// An L-bracket of 2 mm sheet, 40 mm wide (y): a leg down along x = ρ, a
/// quarter bend about the y axis (ρ = 20…22 mm) and a leg along −x at z = ρ.
/// `slant` lengthens the inner side of each leg's end, so the flat legs'
/// inner faces are the larger ones. Faces: 1 leg-1 outer, 2 bend outer,
/// 3 leg-2 outer, 4 leg-1 inner, 5 bend inner, 6 leg-2 inner, 7 y = 0,
/// 8 y = 40, 9 leg-1 end, 10 leg-2 end.
fn bend(slant: f64) -> ShellizeMesh {
    bend_of(BEND_INNER, SHEET, slant, 6)
}

/// The bracket of `sheet` thick material bent about an `inner` radius, with
/// `arc` cells around the bend.
fn bend_of(inner: f64, sheet: f64, slant: f64, arc: usize) -> ShellizeMesh {
    let leg = 5;
    let cells = [1, 4, 2 * leg + arc];
    let flat = 30.0;
    mapped_mesh(
        cells,
        |_| true,
        |[layer, around, along]| {
            let rho = inner + sheet * layer as f64;
            let width = 10.0 * around as f64;
            let reach = flat + slant * (1 - layer) as f64;
            if along <= leg {
                // Leg 1, climbing towards the bend at z = 0.
                [rho, width, -reach * (1.0 - along as f64 / leg as f64)]
            } else if along <= leg + arc {
                let angle = PI / 2.0 * (along - leg) as f64 / arc as f64;
                [rho * angle.cos(), width, rho * angle.sin()]
            } else {
                [-reach * (along - leg - arc) as f64 / leg as f64, width, rho]
            }
        },
        |corners| {
            let max_v = corners.iter().map(|corner| corner[2]).max().unwrap_or(0);
            let min_v = corners.iter().map(|corner| corner[2]).min().unwrap_or(0);
            let region = if max_v <= leg {
                0
            } else if min_v >= leg + arc {
                2
            } else {
                1
            };
            if all(corners, 2, 0) {
                9
            } else if all(corners, 2, cells[2]) {
                10
            } else if all(corners, 1, 0) {
                7
            } else if all(corners, 1, cells[1]) {
                8
            } else if all(corners, 0, cells[0]) {
                1 + region
            } else {
                4 + region
            }
        },
    )
}

/// Each shell node of the bracket on the mid surface: x = 21 on leg 1,
/// z = 21 on leg 2, ρ = 21 in the bend.
fn assert_on_bracket_mid_surface(shells: &ShellExtraction) {
    assert_on_mid_surface_of(shells, BEND_INNER, SHEET);
}

fn assert_on_mid_surface_of(shells: &ShellExtraction, inner: f64, sheet: f64) {
    let mid = inner + sheet / 2.0;
    for vertex in &shells.vertices {
        let along = if vertex[2] < -1e-9 {
            vertex[0]
        } else if vertex[0] < -1e-9 {
            vertex[2]
        } else {
            vertex[0].hypot(vertex[2])
        };
        let off = (along - mid).abs();
        assert!(off < 0.01 * sheet, "{vertex:?} is {off} mm off");
    }
}

/// The two flat legs (planar walls) and the bend (a curved wall) are kept on
/// one side and welded where they meet: one sheet on the mid surface.
#[test]
fn bend_welds_to_its_flat_legs() {
    let mesh = bend(0.0);
    let shells = extract(&mesh).expect("extraction");
    assert_eq!(shells.walls.len(), 3, "{:?}", shells.walls);
    let kept: BTreeSet<i32> = shells.walls.iter().map(|wall| wall.keep).collect();
    let side: BTreeSet<usize> = kept
        .iter()
        .flat_map(|&face| nodes_of_face(&mesh, face))
        .collect();
    assert!(
        kept == BTreeSet::from([1, 2, 3]) || kept == BTreeSet::from([4, 5, 6]),
        "{kept:?}"
    );
    assert_eq!(shells.vertices.len(), side.len());
    assert_on_bracket_mid_surface(&shells);
    let tets = shell_body_tets(&mesh, &shells).expect("fully covered");
    assert_eq!(tets.len(), mesh.tets().len());
}

/// When the flat legs are kept on their inner faces, the bend follows them
/// onto its inner face, so the three walls still share their edge nodes.
#[test]
fn bend_keeps_the_side_its_flat_legs_keep() {
    let mesh = bend(10.0);
    let shells = extract(&mesh).expect("extraction");
    let kept: BTreeSet<i32> = shells.walls.iter().map(|wall| wall.keep).collect();
    let side: BTreeSet<usize> = kept
        .iter()
        .flat_map(|&face| nodes_of_face(&mesh, face))
        .collect();
    assert!(
        kept == BTreeSet::from([1, 2, 3]) || kept == BTreeSet::from([4, 5, 6]),
        "{kept:?}"
    );
    assert_eq!(shells.vertices.len(), side.len());
    assert_on_bracket_mid_surface(&shells);
}

/// The corner of a square steel tube: its inner radius is no larger than its
/// wall, so the bend's inner face has half the area of its outer one, or less.
/// The two are still one wall's offset faces, and the bend collapses, also
/// where a coarse mesh gives it three cells.
#[test]
fn tight_bend_welds_to_its_flat_legs() {
    for (inner, arc) in [(3.0, 6), (1.5, 6), (1.0, 3)] {
        let sheet = 3.0;
        let mesh = bend_of(inner, sheet, 0.0, arc);
        let shells = extract(&mesh).expect("extraction");
        assert_eq!(shells.walls.len(), 3, "r = {inner}: {:?}", shells.walls);
        assert_on_mid_surface_of(&shells, inner, sheet);
        let tets = shell_body_tets(&mesh, &shells).expect("fully covered");
        assert_eq!(tets.len(), mesh.tets().len());
    }
}

// ── A square tube ─────────────────────────────────────────────────────────────

const TUBE_WALL: f64 = 3.0;
const TUBE_INNER: f64 = 3.0;
/// Half the flat length of each side.
const TUBE_FLAT: f64 = 20.0;

/// A square tube about y, 40 mm long: four flat sides and four bends of inner
/// radius = wall = 3 mm, closed on itself. Sides 0 and 2 are chamfered at the
/// tube's end so that their inner faces are the larger ones, and sides 1 and 3
/// the other way round. Faces: 1…8 outer and 11…18 inner, side and bend in
/// turn, 9 and 19 the ends.
fn square_tube() -> ShellizeMesh {
    let (flat, arc, along) = (4, 6, 4);
    let around = 4 * (flat + arc);
    let mut points: Vec<f64> = Vec::new();
    let node =
        |layer: usize, turn: usize, step: usize| 2 * ((turn % around) + around * step) + layer;
    for step in 0..=along {
        for turn in 0..around {
            for layer in 0..2 {
                let rho = TUBE_INNER + TUBE_WALL * layer as f64;
                let (side, at) = (turn / (flat + arc), turn % (flat + arc));
                // Side 0 climbs along x = TUBE_FLAT + ρ; the bend follows it.
                let [across, height] = if at <= flat {
                    [
                        TUBE_FLAT + rho,
                        TUBE_FLAT * (2.0 * at as f64 / flat as f64 - 1.0),
                    ]
                } else {
                    let angle = PI / 2.0 * (at - flat) as f64 / arc as f64;
                    [TUBE_FLAT + rho * angle.cos(), TUBE_FLAT + rho * angle.sin()]
                };
                let [across, height] =
                    (0..side).fold([across, height], |[across, height], _| [-height, across]);
                let longer = usize::from(side % 2 == 1);
                let middle = at > 0 && at < flat;
                let slant = if step == along && middle && layer == longer {
                    2.0
                } else {
                    0.0
                };
                points.extend([across, 10.0 * step as f64 + slant, height]);
            }
        }
    }
    let mut tets: Vec<[usize; 4]> = Vec::new();
    for step in 0..along {
        for turn in 0..around {
            let corner = |bits: usize| node(bits % 2, turn + bits / 4, step + (bits / 2) % 2);
            tets.extend(KUHN.map(|tet| tet.map(corner)));
        }
    }
    labelled_mesh(&points, &tets, |tri| {
        if tri.iter().any(|vertex| vertex % 2 != tri[0] % 2) {
            let start = tri.iter().all(|&vertex| vertex / 2 < around);
            return if start { 9 } else { 19 };
        }
        // The cell a triangle lies in starts at its lowest turn, unless the
        // cell closes the ring.
        let mut turns = tri.map(|vertex| vertex / 2 % around);
        turns.sort_unstable();
        let [low, _, high] = turns;
        let cell = if high - low > 1 { high } else { low };
        let region = 2 * (cell / (flat + arc)) + usize::from(cell % (flat + arc) >= flat);
        let inner = if tri[0] % 2 == 0 { 11 } else { 1 };
        inner + i32::try_from(region).expect("eight regions")
    })
}

/// The sides of a tube have faces of one size, so each may be kept on the
/// inside or the outside. The bends join them all, so all are kept on one side
/// and the tube collapses to one closed sheet.
#[test]
fn square_tube_is_kept_on_one_side() {
    let mesh = square_tube();
    let shells = extract(&mesh).expect("extraction");
    let kept: BTreeSet<i32> = shells.walls.iter().map(|wall| wall.keep).collect();
    assert!(
        kept == (1..=8).collect() || kept == (11..=18).collect(),
        "{kept:?}"
    );
    let side: BTreeSet<usize> = kept
        .iter()
        .flat_map(|&face| nodes_of_face(&mesh, face))
        .collect();
    assert_eq!(shells.vertices.len(), side.len());
    let mid = TUBE_INNER + TUBE_WALL / 2.0;
    for vertex in &shells.vertices {
        let out = [vertex[0], vertex[2]].map(|value| (value.abs() - TUBE_FLAT).max(0.0));
        let off = (out[0].hypot(out[1]) - mid).abs();
        assert!(off < 0.01 * TUBE_WALL, "{vertex:?} is {off} mm off");
    }
    let tets = shell_body_tets(&mesh, &shells).expect("fully covered");
    assert_eq!(tets.len(), mesh.tets().len());
}

// ── An S-bend: two curved walls of opposite curvature ─────────────────────────

const S_RADIUS: f64 = 50.0;

/// Centre of the second arc of the S-bend, in the xz plane.
fn s_bend_second_centre() -> Vec3 {
    let joint = PI / 3.0;
    [
        2.0 * S_RADIUS * joint.cos(),
        0.0,
        2.0 * S_RADIUS * joint.sin(),
    ]
}

/// A 2 mm sheet, 40 mm wide (y), bent in an S in the xz plane: a 60° arc of
/// mid radius 50 mm about the y axis, then tangentially a 30° arc of the same
/// radius curving the other way, as a knuckle runs into a dished end. The
/// side w = 1 is the first arc's convex (larger) face but the second arc's
/// concave (smaller) one. Faces: 1 first arc w = 1, 2 second arc w = 1,
/// 3 first arc w = 0, 4 second arc w = 0, 5, 6 the ends, 7 y = 0, 8 y = 40.
fn s_bend() -> ShellizeMesh {
    let (first, second) = (12, 6);
    let cells = [2, 4, first + second];
    let centre = s_bend_second_centre();
    mapped_mesh(
        cells,
        |_| true,
        |[layer, around, along]| {
            let off = SHEET * (layer as f64 / 2.0 - 0.5);
            let width = 10.0 * around as f64;
            if along <= first {
                // About the y axis; w runs out of the arc's centre.
                let angle = PI / 3.0 * along as f64 / first as f64;
                let rho = S_RADIUS + off;
                [rho * angle.cos(), width, rho * angle.sin()]
            } else {
                // About the second centre; w runs into it.
                let angle = PI / 3.0 * (1.0 - 0.5 * (along - first) as f64 / second as f64);
                let rho = S_RADIUS - off;
                [
                    centre[0] - rho * angle.cos(),
                    width,
                    centre[2] - rho * angle.sin(),
                ]
            }
        },
        |corners| {
            let second_arc = corners.iter().any(|corner| corner[2] > first);
            if all(corners, 2, 0) {
                5
            } else if all(corners, 2, cells[2]) {
                6
            } else if all(corners, 1, 0) {
                7
            } else if all(corners, 1, cells[1]) {
                8
            } else if all(corners, 0, cells[0]) {
                if second_arc {
                    2
                } else {
                    1
                }
            } else if second_arc {
                4
            } else {
                3
            }
        },
    )
}

/// The second arc follows the first onto the side w = 1, though that is its
/// smaller face: the two walls share their edge nodes along the tangent line
/// and weld into one sheet on the mid surface.
#[test]
fn s_bend_keeps_one_side_across_the_inflection() {
    let mesh = s_bend();
    let shells = extract(&mesh).expect("extraction");
    let kept: BTreeSet<i32> = shells.walls.iter().map(|wall| wall.keep).collect();
    assert_eq!(kept, BTreeSet::from([1, 2]), "{:?}", shells.walls);
    let side: BTreeSet<usize> = nodes_of_face(&mesh, 1)
        .union(&nodes_of_face(&mesh, 2))
        .copied()
        .collect();
    assert_eq!(shells.vertices.len(), side.len());
    let centre = s_bend_second_centre();
    for vertex in &shells.vertices {
        let from_first = vertex[0].hypot(vertex[2]);
        let from_second = (vertex[0] - centre[0]).hypot(vertex[2] - centre[2]);
        // The first arc lies below the joint's line through both centres.
        let on_second = vertex[2] * centre[0] - vertex[0] * centre[2] > 1e-6;
        let mid = if on_second { from_second } else { from_first };
        let off = (mid - S_RADIUS).abs();
        assert!(off < 0.01 * SHEET, "{vertex:?} is {off} mm off");
    }
    let tets = shell_body_tets(&mesh, &shells).expect("fully covered");
    assert_eq!(tets.len(), mesh.tets().len());
}

// ── The edges of a flat plate ─────────────────────────────────────────────────

/// A quarter washer, 10 mm thick along z, r = 20…32 mm: a flat plate whose
/// bore and outer edge are cylinders 12 mm apart. Faces: 1 outer edge,
/// 2 bore, 3, 4 the cut edges, 5 bottom, 6 top.
fn quarter_washer() -> ShellizeMesh {
    let cells = [6, 12, 2];
    mapped_mesh(
        cells,
        |_| true,
        |[layer, around, along]| {
            let radius = 20.0 + 2.0 * layer as f64;
            let angle = PI / 2.0 * around as f64 / 12.0;
            [
                radius * angle.cos(),
                radius * angle.sin(),
                5.0 * along as f64,
            ]
        },
        |corners| {
            if all(corners, 2, 0) {
                5
            } else if all(corners, 2, cells[2]) {
                6
            } else if all(corners, 1, 0) {
                3
            } else if all(corners, 1, cells[1]) {
                4
            } else if all(corners, 0, cells[0]) {
                1
            } else {
                2
            }
        },
    )
}

/// The bore and the outer edge of a plate face each other across the plate,
/// but they are the plate's own edges — both faces of the plate's wall meet
/// each of them — not a wall: the plate collapses alone.
#[test]
fn plate_edges_are_no_curved_wall() {
    let mesh = quarter_washer();
    let shells = extract(&mesh).expect("extraction");
    assert_eq!(shells.walls.len(), 1, "{:?}", shells.walls);
    assert!(!shells.walls[0].curved);
    let tets = shell_body_tets(&mesh, &shells).expect("fully covered");
    assert_eq!(tets.len(), mesh.tets().len());
}

// ── A wall standing on a curved wall ──────────────────────────────────────────

/// The cylindrical panel with a 40 mm radial fin standing on its inner face
/// (a 0.1° wedge, about 1.7 mm thick, at θ = 15°). Faces: 1 outer, 2 inner,
/// 3, 4 sides, 5, 6 ends, 7, 8 the fin's sides, 9 the fin's edge.
fn finned_panel() -> ShellizeMesh {
    let cells = [4, 13, 10];
    let fin = 6;
    let radii = [955.0, 975.0, 995.0, 1000.0, 1005.0];
    mapped_mesh(
        cells,
        |[layer, around, _]| layer >= 2 || around == fin,
        |[layer, around, along]| {
            let degrees = if around <= fin {
                2.5 * around as f64
            } else {
                2.5 * (around - 1) as f64 + 0.1
            };
            let angle = degrees.to_radians();
            let radius = radii[layer];
            [
                radius * angle.cos(),
                radius * angle.sin(),
                50.0 * along as f64,
            ]
        },
        |corners| {
            if all(corners, 2, 0) {
                5
            } else if all(corners, 2, cells[2]) {
                6
            } else if all(corners, 1, 0) {
                3
            } else if all(corners, 1, cells[1]) {
                4
            } else if all(corners, 0, cells[0]) {
                1
            } else if all(corners, 0, 0) {
                9
            } else if all(corners, 1, fin) {
                7
            } else if all(corners, 1, fin + 1) {
                8
            } else {
                2
            }
        },
    )
}

/// A wall standing on the inside of a curved wall would need a T-junction
/// weld into the curved mid-surface, which the idealisation does not do: the
/// body is refused with that reason rather than shelled in two loose pieces.
#[test]
fn wall_standing_on_a_curved_wall_is_refused() {
    let error = extract(&finned_panel()).expect_err("refused");
    assert!(
        matches!(error, ShellizeError::CurvedWallJunction { .. }),
        "{error}"
    );
    assert!(error.to_string().contains("curved"), "{error}");
}

// ── A torus running tangentially into a sphere (NAFEMS LE8's joint D) ─────────

/// The NAFEMS LE8 meridian near D, in the (r, z) half-plane (mm): the knuckle
/// (a torus of mid radius 62.5 about K) runs tangentially at D into the dished
/// end (a sphere of mid radius 250 about S), curving the other way. The
/// geometry is `examples/validation/cases/nafems-le8.mjs`'s.
const LE8_KNUCKLE: f64 = 62.5;
const LE8_END: f64 = 250.0;
const LE8_THICKNESS: f64 = 10.0;
const LE8_K: [f64; 2] = [187.5, 500.0];
const LE8_S: [f64; 2] = [0.0, 750.0];
/// The mid-surface joint circle: r = 150 mm at z = 550 mm.
const LE8_D: [f64; 2] = [150.0, 550.0];
/// Azimuth span of the sector (rad).
const LE8_SECTOR: f64 = PI / 9.0;

/// A 20° sector of the LE8 wall around D, with cells of about 10/`refinement`
/// mm: the knuckle's last 36.87° (40 mm of meridian) up to D, then 40 mm of
/// the end past it, 4·`refinement` cells each, and 5·`refinement` cells round
/// the 52 mm arc of D. Two layers through the 10 mm wall; w runs out of the vessel, v
/// along the meridian towards the pole. Faces: 1 outer knuckle, 2 outer end,
/// 3 inner knuckle, 4 inner end, 5…8 the cuts.
fn le8_joint(refinement: usize) -> (ShellizeMesh, usize) {
    let meridian = 4 * refinement;
    let around = 5 * refinement;
    let cells = [2, around, 2 * meridian];
    // Angle of K→D from the +r axis, and the end's polar angle at D from −z.
    let knuckle_d = (0.8f64).atan2(-0.6);
    let end_d = (0.6f64).asin();
    let knuckle_span = 40.0 / LE8_KNUCKLE;
    let end_span = 40.0 / LE8_END;
    let mesh = mapped_mesh(
        cells,
        |_| true,
        |[layer, around_index, along]| {
            let off = LE8_THICKNESS * (layer as f64 / 2.0 - 0.5);
            let azimuth = LE8_SECTOR * (1.0 - around_index as f64 / around as f64);
            let (ring, height) = if along <= meridian {
                let angle = knuckle_d - knuckle_span * (1.0 - along as f64 / meridian as f64);
                let rho = LE8_KNUCKLE + off;
                (LE8_K[0] + rho * angle.cos(), LE8_K[1] + rho * angle.sin())
            } else {
                let polar = end_d - end_span * (along - meridian) as f64 / meridian as f64;
                let rho = LE8_END - off;
                (LE8_S[0] + rho * polar.sin(), LE8_S[1] - rho * polar.cos())
            };
            [ring * azimuth.cos(), ring * azimuth.sin(), height]
        },
        |corners| {
            let end = corners.iter().any(|corner| corner[2] > meridian);
            if all(corners, 2, 0) {
                5
            } else if all(corners, 2, cells[2]) {
                6
            } else if all(corners, 1, 0) {
                7
            } else if all(corners, 1, cells[1]) {
                8
            } else if all(corners, 0, cells[0]) {
                if end {
                    2
                } else {
                    1
                }
            } else if end {
                4
            } else {
                3
            }
        },
    );
    (mesh, around)
}

/// The largest distance of a shell joint node from the exact mid-surface
/// joint circle, over the `around + 1` joint nodes of the sector.
fn le8_joint_error(refinement: usize) -> f64 {
    let (mesh, around) = le8_joint(refinement);
    let shells = extract(&mesh).expect("extraction");
    let kept: BTreeSet<i32> = shells.walls.iter().map(|wall| wall.keep).collect();
    assert_eq!(kept, BTreeSet::from([1, 2]), "{:?}", shells.walls);
    (0..=around)
        .map(|index| {
            let azimuth = LE8_SECTOR * (1.0 - index as f64 / around as f64);
            let exact = [LE8_D[0] * azimuth.cos(), LE8_D[0] * azimuth.sin(), LE8_D[1]];
            shells
                .vertices
                .iter()
                .map(|vertex| length(sub(*vertex, exact)))
                .fold(f64::INFINITY, f64::min)
        })
        .fold(0.0, f64::max)
}

/// KOF-528: at a tangent joint the two walls share one normal, so the joint
/// node lands on the exact mid-surface joint, with an error that falls as h².
#[test]
fn tangent_torus_and_sphere_joint_lands_on_the_mid_surface_joint() {
    let refinements = [1, 2, 4];
    let errors = refinements.map(le8_joint_error);
    for (refinement, error) in refinements.iter().zip(errors) {
        let size = 10.0 / *refinement as f64;
        eprintln!(
            "h = {size} mm: joint node {error:.5} mm off, {:.5}·h",
            error / size
        );
    }
    for pair in errors.windows(2) {
        let order = (pair[0] / pair[1]).log2();
        eprintln!("observed order {order:.2}");
        assert!(order > 1.8, "joint error {errors:?} does not fall as h²");
    }
}

// ── A fold between two curved walls ───────────────────────────────────────────

/// A pointed arch of 2 mm sheet, 4 cells of `cell` mm wide (y): two 45° arcs
/// of mid radius 50 mm about centres (∓`offset`, 0) in the xz plane, mirror
/// images in x = 0, meeting at the apex in a fold of 2·asin(`offset`/50).
/// Faces: 1 right arc outer, 2 left arc outer, 3 right arc inner, 4 left arc
/// inner, 5, 6 the feet, 7 y = 0, 8 y = 4·`cell`.
fn pointed_arch(offset: f64, cell: f64) -> ShellizeMesh {
    let arc = 8;
    let cells = [2, 4, 2 * arc];
    mapped_mesh(
        cells,
        |_| true,
        |[layer, around, along]| {
            let rho = S_RADIUS + SHEET * (layer as f64 / 2.0 - 0.5);
            let width = cell * around as f64;
            // Each layer's arc ends where it crosses the mirror plane x = 0.
            let apex = (offset / rho).acos();
            if along <= arc {
                let angle = apex - PI / 4.0 * (1.0 - along as f64 / arc as f64);
                [-offset + rho * angle.cos(), width, rho * angle.sin()]
            } else {
                let angle = apex - PI / 4.0 * (along - arc) as f64 / arc as f64;
                [offset - rho * angle.cos(), width, rho * angle.sin()]
            }
        },
        |corners| {
            let left = corners.iter().any(|corner| corner[2] > arc);
            if all(corners, 2, 0) {
                5
            } else if all(corners, 2, cells[2]) {
                6
            } else if all(corners, 1, 0) {
                7
            } else if all(corners, 1, cells[1]) {
                8
            } else if all(corners, 0, cells[0]) {
                if left {
                    2
                } else {
                    1
                }
            } else if left {
                4
            } else {
                3
            }
        },
    )
}

/// The apex nodes of a pointed arch land where the two mid arcs cross,
/// x = 0, z = √(50² − `offset`²), within 5 % of the sheet.
fn assert_apex_on_both_mid_surfaces(offset: f64, cell: f64) {
    let mesh = pointed_arch(offset, cell);
    let shells = extract(&mesh).expect("extraction");
    let kept: BTreeSet<i32> = shells.walls.iter().map(|wall| wall.keep).collect();
    assert!(
        kept == BTreeSet::from([1, 2]) || kept == BTreeSet::from([3, 4]),
        "{:?}",
        shells.walls
    );
    let apex_height = (S_RADIUS * S_RADIUS - offset * offset).sqrt();
    let apex: Vec<&Vec3> = shells
        .vertices
        .iter()
        .filter(|vertex| vertex[0].abs() < SHEET)
        .collect();
    assert_eq!(apex.len(), 5, "{apex:?}");
    for vertex in apex {
        let off = vertex[0].hypot(vertex[2] - apex_height);
        eprintln!("apex node {vertex:?}: {off:.5} mm off");
        assert!(off < 0.05 * SHEET, "{vertex:?} is {off} mm off the fold");
    }
}

/// A genuine fold keeps both walls' own mid-surfaces: a 90° fold. One normal
/// shared by both walls would put the apex t/2·(1 − cos 45°) ≈ 0.29 mm off.
#[test]
fn fold_between_curved_walls_keeps_both_mid_surfaces() {
    assert_apex_on_both_mid_surfaces(50.0 * std::f64::consts::FRAC_1_SQRT_2, 10.0);
}

/// A 60° fold meshed with cells 40 mm long along the walls' straight
/// direction: a long fan there turns no normal, so it must not make the fold
/// look tangent.
#[test]
fn fold_between_curved_walls_with_long_cells_keeps_both_mid_surfaces() {
    assert_apex_on_both_mid_surfaces(25.0, 40.0);
}

/// A 2 mm wall about mid radius 50 mm, `height` mm tall, over the angle
/// `sweep`. Faces: outer 1 and inner 2 (from half way round 11 and 12 when
/// `halves`, as many STEP files split a cylinder), sides 3 and 4, ends 5 and 6.
fn ring_sector(height: f64, sweep: f64, halves: bool) -> ShellizeMesh {
    let cells = [2, 24, 2];
    mapped_mesh(
        cells,
        |_| true,
        |[layer, around, along]| {
            let radius = 49.0 + layer as f64;
            let angle = sweep * around as f64 / 24.0;
            [
                radius * angle.cos(),
                radius * angle.sin(),
                height * along as f64 / 2.0,
            ]
        },
        |corners| {
            let second = halves && corners.iter().all(|corner| corner[1] >= 12);
            if all(corners, 2, 0) {
                5
            } else if all(corners, 2, cells[2]) {
                6
            } else if all(corners, 1, 0) {
                SIDE_START
            } else if all(corners, 1, cells[1]) {
                4
            } else {
                let side = if all(corners, 0, cells[0]) {
                    OUTER
                } else {
                    INNER
                };
                if second {
                    side + 10
                } else {
                    side
                }
            }
        },
    )
}

/// A ring shorter than the thickest wall is a curved wall as thick as it is
/// radially, not a flat one as thick as it is tall: its flat ends are the
/// edges of the curved wall.
#[test]
fn short_ring_is_a_curved_wall() {
    for (height, halves) in [(8.0, false), (8.0, true), (3.0, true), (30.0, false)] {
        let mesh = ring_sector(height, PI, halves);
        let shells = extract(&mesh).expect("extraction");
        assert_eq!(shells.walls.len(), if halves { 2 } else { 1 });
        for wall in &shells.walls {
            assert!(wall.curved, "{height} mm tall: {wall:?}");
            assert!((wall.thickness - 2.0).abs() < 1e-3, "{wall:?}");
        }
        for vertex in &shells.vertices {
            assert!((radius_xy(*vertex) - 50.0).abs() < 0.02, "{vertex:?}");
        }
        assert_eq!(
            shell_body_tets(&mesh, &shells).expect("covered").len(),
            mesh.tets().len()
        );
    }
}

/// The same ring flatter than it is wide is a washer: one flat wall.
#[test]
fn ring_flatter_than_it_is_wide_is_a_flat_wall() {
    let shells = extract(&ring_sector(1.0, PI, false)).expect("extraction");
    assert_eq!(shells.walls.len(), 1);
    assert!(!shells.walls[0].curved);
    assert!((shells.walls[0].thickness - 1.0).abs() < 1e-9);
}
