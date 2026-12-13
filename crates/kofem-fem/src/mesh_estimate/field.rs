// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Netgen's mesh-size field, rebuilt from the display tessellation (KOF-630).
//!
//! Before it meshes a CAD part, Netgen sets a size field in a grading octree
//! (`OCCSetLocalMeshSize` in `libsrc/occ/occgenmesh.cpp`, `LocalH` in
//! `libsrc/meshing/localh.cpp` of Netgen,
//! <https://github.com/NGSolve/netgen>, LGPL-2.1): every CAD edge gets at
//! most its length over `segmentsperedge`, edges and faces get their radius
//! of curvature over `curvaturesafety`, a face with a size of its own gets
//! that size, nothing goes below the min size, and the octree lets the size
//! grow by at most `grading` per box size away from each of these. The
//! octree here is netgen-rs's port of `LocalH`
//! (<https://github.com/mkofler96/netgen-rs>, `crates/mesh/src/localh.rs`),
//! and the rules are its port of `OCCSetLocalMeshSize`
//! (`crates/meshing/src/occmeshsize.rs`, and the face size in
//! `crates/meshing/src/basegeom.rs`), fed from the tessellation instead of
//! the CAD curves and surfaces ([`super::edges`], [`super::curvature`]).
//!
//! On a part with short edges and small fillets this field, not the max
//! size, sets the element count: the bracket of `test_files/new_bracket_2.stp`
//! has 518 041 tetrahedra at a max size of 2.71 mm, where 6·V/h³ + 2·A/h²
//! gives 50 000.

use std::collections::{BTreeMap, HashMap};

use netgen_gprim::Point3;
use netgen_mesh::localh::BoxId;
use netgen_mesh::LocalH;

use super::curvature::face_curvatures;
use super::edges::{cad_edges, CadEdge};
use super::inside::{bodies_along, Locator};
use super::vector::{area, bounds, centroid, halves, norm, sub, Vector};
use super::{MeshingParameters, Triangle, TETS_PER_VOLUME_CELL, TRIANGLES_PER_AREA_CELL};

/// Below this curvature (1/mm) a face counts as flat (`RestrictHTriangle`).
const FLAT_CURVATURE: f64 = 1e-3;
/// How often `RestrictHTriangle` halves a triangle at most.
const CURVATURE_DEPTH: u32 = 10;
/// How often a surface triangle is halved at most while it is counted.
const COUNT_DEPTH: u32 = 16;
/// Points closer than this share of the part's diagonal are one.
const JOIN_TOLERANCE: f64 = 1e-7;

fn point(at: Vector) -> Point3 {
    Point3::new(at[0], at[1], at[2])
}

/// The size field over the bodies meshed as volumes.
struct Field<'a> {
    tree: LocalH,
    parameters: &'a MeshingParameters,
}

impl Field<'_> {
    /// `RestrictLocalH`: the size at `at` is at most `size`, never below the
    /// min size.
    fn restrict(&mut self, at: Vector, size: f64) {
        self.tree
            .set_h(point(at), size.max(self.parameters.min_size));
    }

    /// `ComputeH`: the size the curvature `kappa` asks for, at most `max`.
    fn curvature_size(&self, kappa: f64, max: f64) -> f64 {
        let kappa = kappa * self.parameters.elements_per_curve;
        let size = if max * kappa < 1.0 { max } else { 1.0 / kappa };
        size.max(self.parameters.min_size)
    }

    /// The size is at most `size` on the whole triangle: at its corners and
    /// centre, halved while a side is longer than `size`, at most `depth`
    /// times (`RestrictHTriangle`).
    fn restrict_triangle(&mut self, corners: &[Vector; 3], size: f64, depth: u32) {
        let (first, second, longest) = halves(corners);
        if size < longest && depth > 0 {
            self.restrict_triangle(&first, size, depth - 1);
            self.restrict_triangle(&second, size, depth - 1);
        } else {
            self.restrict(centroid(corners), size);
            for &corner in corners {
                self.restrict(corner, size);
            }
        }
    }

    /// Every edge divided into `segmentsperedge` pieces, and refined to its
    /// curvature.
    fn restrict_edge(&mut self, edge: &CadEdge, max: f64) {
        let parameters = self.parameters;
        let lengths = edge.segment_lengths();
        let length: f64 = lengths.iter().sum();
        let local = (length / parameters.elements_per_edge).max(parameters.min_size);
        if local < max {
            #[expect(
                clippy::cast_possible_truncation,
                clippy::cast_sign_loss,
                reason = "a positive count of points along the edge"
            )]
            let steps = (2.0 * (length / local).ceil()).max(2.0) as u32;
            for step in 0..=steps {
                let distance = length * f64::from(step) / f64::from(steps);
                self.restrict(edge.point_at(&lengths, distance), local);
            }
        }
        for (at, kappa) in edge.curvatures() {
            let size = self.curvature_size(kappa, max);
            if size < max {
                self.restrict(at, size);
            }
        }
    }

    fn get_h(&self, at: Vector) -> f64 {
        self.tree.get_h(point(at))
    }
}

/// The elements Netgen's size field adds over the max size of each body:
/// Σ 6·(1/h³ − 1/H³) over the volume and Σ 2·(1/h² − 1/H²) over the
/// surface, where h is the field and H the body's max size. `triangles` are
/// the surface of the bodies meshed as volumes, `points` their corners by
/// index, `sizes` the bodies' max sizes, and `face_sizes` the faces with a
/// size of their own.
pub(super) fn refinement(
    triangles: &[Triangle],
    points: &[Vector],
    sizes: &BTreeMap<u32, f64>,
    face_sizes: &BTreeMap<u32, f64>,
    parameters: &MeshingParameters,
) -> f64 {
    let (low, high) = bounds(triangles.iter().flat_map(|triangle| triangle.corners));
    let diameter = norm(sub(high, low));
    if !diameter.is_finite() || diameter == 0.0 {
        return 0.0;
    }
    // Netgen widens the geometry's box by a tenth of its diagonal.
    let margin = diameter / 10.0;
    let mut field = Field {
        tree: LocalH::new(
            point(low.map(|coordinate| coordinate - margin)),
            point(high.map(|coordinate| coordinate + margin)),
            parameters.grading,
            3,
        ),
        parameters,
    };
    for edge in cad_edges(triangles, points, diameter * JOIN_TOLERANCE) {
        if let Some(&max) = sizes.get(&edge.body) {
            field.restrict_edge(&edge, max);
        }
    }
    // Curved faces at their radius over `curvaturesafety`, and faces with a
    // size of their own at that size.
    for (triangle, kappa) in triangles.iter().zip(face_curvatures(triangles)) {
        let Some(&max) = sizes.get(&triangle.body) else {
            continue;
        };
        if kappa >= FLAT_CURVATURE {
            let size = field.curvature_size(kappa, max);
            if size < max {
                field.restrict_triangle(&triangle.corners, size, CURVATURE_DEPTH);
            }
        }
        if let Some(&size) = face_sizes.get(&triangle.face) {
            if size < max {
                field.restrict_triangle(&triangle.corners, size, u32::MAX);
            }
        }
    }
    volume_refinement(&field.tree, triangles, sizes) + surface_refinement(&field, triangles, sizes)
}

/// An octant of the tree that no child covers: its height, half edge and
/// size, on the vertical line through its centre.
type Octant = (f64, f64, f64);

/// The octants finer than the coarsest body, by the vertical line through
/// their centres. The part of a box its children do not cover has the box's
/// size, as `GetH` reads it.
fn uncovered_octants(tree: &LocalH, largest: f64) -> Vec<([u64; 2], Vec<Octant>)> {
    let mut lines: HashMap<[u64; 2], Vec<Octant>> = HashMap::new();
    let mut pending: Vec<BoxId> = vec![tree.root()];
    while let Some(id) = pending.pop() {
        let grading_box = tree.grading_box(id);
        let size = grading_box.hopt();
        let half = f64::from(grading_box.h2());
        let middle = grading_box.xmid().map(f64::from);
        for octant in 0..8 {
            if let Some(child) = grading_box.child(octant) {
                pending.push(child);
                continue;
            }
            if size >= largest {
                continue;
            }
            let centre: Vector = std::array::from_fn(|axis| {
                let above = octant & (1 << axis) != 0;
                middle[axis] + if above { 0.5 * half } else { -0.5 * half }
            });
            lines
                .entry([centre[0].to_bits(), centre[1].to_bits()])
                .or_default()
                .push((centre[2], half, size));
        }
    }
    // In a fixed order, so the sum comes out the same every time.
    let mut lines: Vec<([u64; 2], Vec<Octant>)> = lines.into_iter().collect();
    lines.sort_unstable_by_key(|(line, _)| *line);
    lines
}

/// Σ 6·(1/h³ − 1/H³)·V over the uncovered octants, each for the body its
/// centre lies in. The octree's centres line up, so the octants are placed a
/// vertical line, one ray, at a time.
fn volume_refinement(tree: &LocalH, triangles: &[Triangle], sizes: &BTreeMap<u32, f64>) -> f64 {
    let largest = sizes.values().copied().fold(0.0, f64::max);
    let locator = Locator::new(triangles);
    let mut elements = 0.0;
    for (line, mut octants) in uncovered_octants(tree, largest) {
        octants.sort_by(|first, second| second.0.total_cmp(&first.0));
        let crossings = locator.crossings([f64::from_bits(line[0]), f64::from_bits(line[1])]);
        let heights: Vec<f64> = octants.iter().map(|octant| octant.0).collect();
        for ((_, half, size), body) in octants.into_iter().zip(bodies_along(&crossings, &heights)) {
            let Some(&max) = body.and_then(|body| sizes.get(&body)) else {
                continue;
            };
            if size < max {
                elements += TETS_PER_VOLUME_CELL * half.powi(3) * (size.powi(-3) - max.powi(-3));
            }
        }
    }
    elements
}

/// Σ 2·(1/h² − 1/H²)·A over the surface, each triangle halved until its
/// sides are no longer than the size at its centre.
fn surface_refinement(field: &Field, triangles: &[Triangle], sizes: &BTreeMap<u32, f64>) -> f64 {
    fn over(field: &Field, corners: &[Vector; 3], max: f64, depth: u32) -> f64 {
        let size = field.get_h(centroid(corners)).min(max);
        let (first, second, longest) = halves(corners);
        if longest > size && depth > 0 {
            over(field, &first, max, depth - 1) + over(field, &second, max, depth - 1)
        } else if size < max {
            TRIANGLES_PER_AREA_CELL * area(corners) * (size.powi(-2) - max.powi(-2))
        } else {
            0.0
        }
    }
    triangles
        .iter()
        .filter_map(|triangle| {
            sizes
                .get(&triangle.body)
                .map(|&max| over(field, &triangle.corners, max, COUNT_DEPTH))
        })
        .sum()
}
