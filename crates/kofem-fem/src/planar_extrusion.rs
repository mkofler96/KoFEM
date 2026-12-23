// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A planar triangle surface extruded through a thickness to a closed solid
//! (KOF-666): the shape a 2D plane stress or plane strain topology design
//! stands for, which its STL export writes. The surface comes as a triangle
//! soup, as the viewport draws it; corners at bit-equal coordinates are one
//! vertex, which is how the soup's triangles share their edges. The solid is
//! the surface moved to each face of the slab, plus a wall on every boundary
//! edge, wound so that every normal points out of the material: each edge of
//! the result is used once in each direction.

use std::collections::{HashMap, HashSet};

use crate::error::FemError;
use crate::mesh::{cross, dot, sub};

type Point = [f64; 3];

/// How far, as a sine, a triangle's normal may lean from the plane's: the
/// round-off of single-precision display coordinates, not a tilt.
const PARALLEL_SINE: f64 = 1e-3;

/// How far off the plane a corner may lie, per unit of the surface's
/// diagonal: single-precision round-off again.
const OFF_PLANE: f64 = 1e-5;

/// Twice a triangle's area, per squared longest edge, below which it is a
/// sliver with no area to extrude.
const SLIVER: f64 = 1e-12;

fn refuse(reason: impl Into<String>) -> FemError {
    FemError::ExtrusionInput {
        reason: reason.into(),
    }
}

fn length(vector: Point) -> f64 {
    dot(vector, vector).sqrt()
}

/// The surface's corners, one per distinct position, and its triangles as
/// three corners each.
struct Welded {
    corners: Vec<Point>,
    triangles: Vec<[u32; 3]>,
}

fn weld(triangles: &[[f64; 9]]) -> Result<Welded, FemError> {
    let mut corners: Vec<Point> = Vec::new();
    let mut index: HashMap<[u64; 3], u32> = HashMap::new();
    let mut corner = |raw: &[f64]| -> Result<u32, FemError> {
        // Adding 0.0 makes -0.0 the same corner as 0.0.
        let point: Point = [raw[0] + 0.0, raw[1] + 0.0, raw[2] + 0.0];
        let key = point.map(f64::to_bits);
        if let Some(&at) = index.get(&key) {
            return Ok(at);
        }
        let at = u32::try_from(corners.len())
            .map_err(|_| refuse("the surface has more corners than 32-bit indices reach"))?;
        corners.push(point);
        index.insert(key, at);
        Ok(at)
    };
    let mut welded = Vec::with_capacity(triangles.len());
    for triangle in triangles {
        welded.push([
            corner(&triangle[0..3])?,
            corner(&triangle[3..6])?,
            corner(&triangle[6..9])?,
        ]);
    }
    Ok(Welded {
        corners,
        triangles: welded,
    })
}

/// The triangles with area, each counter-clockwise about the unit normal
/// `unit`; refuses one that leaves the plane.
fn oriented_triangles(surface: &Welded, unit: Point) -> Result<Vec<[u32; 3]>, FemError> {
    let corners = &surface.corners;
    let mut low = [f64::INFINITY; 3];
    let mut high = [f64::NEG_INFINITY; 3];
    for point in corners {
        for axis in 0..3 {
            low[axis] = low[axis].min(point[axis]);
            high[axis] = high[axis].max(point[axis]);
        }
    }
    let tolerance = OFF_PLANE * length(sub(high, low));
    let level = corners.first().map_or(0.0, |&point| dot(point, unit));

    let mut oriented = Vec::with_capacity(surface.triangles.len());
    for (at, &[first, second, third]) in surface.triangles.iter().enumerate() {
        if first == second || second == third || third == first {
            continue;
        }
        let points = [first, second, third].map(|corner| corners[corner as usize]);
        let area_vector = cross(sub(points[1], points[0]), sub(points[2], points[0]));
        let twice_area = length(area_vector);
        let longest = (0..3)
            .map(|edge| length(sub(points[(edge + 1) % 3], points[edge])))
            .fold(0.0, f64::max);
        if twice_area <= SLIVER * longest * longest {
            continue;
        }
        if length(cross(area_vector, unit)) > PARALLEL_SINE * twice_area {
            return Err(refuse(format!(
                "triangle {at} does not lie in the plane across {unit:?}"
            )));
        }
        if let Some(off) = points
            .iter()
            .map(|&point| dot(point, unit) - level)
            .find(|off| off.abs() > tolerance)
        {
            return Err(refuse(format!(
                "triangle {at} lies {off} off the plane of the first corner"
            )));
        }
        oriented.push(if dot(area_vector, unit) > 0.0 {
            [first, second, third]
        } else {
            [first, third, second]
        });
    }
    if oriented.is_empty() {
        return Err(refuse("the surface has no triangle with area"));
    }
    Ok(oriented)
}

/// The closed solid swept by the planar surface `positions` (9 values per
/// triangle: three corners) between the offsets `from` and `to` along the
/// plane's `normal` (any length), measured from the surface: `from` = −t,
/// `to` = 0 puts a thickness t behind it, ±t/2 centres it. Triangles may be
/// wound either way about the normal; a triangle with no area, such as a
/// clipped polygon's sliver at a corner exactly on its cutoff, is left out.
/// Returns the solid as a triangle soup, outward-wound.
///
/// # Errors
/// [`FemError::ExtrusionInput`] for an array that is not whole triangles or
/// holds no triangle with area, a normal that is zero or not finite, offsets
/// that are not finite or do not give a positive thickness, a triangle that
/// does not lie in the plane, or two triangles that overlap along an edge.
pub fn extrude_planar_surface(
    positions: &[f64],
    normal: Point,
    from: f64,
    to: f64,
) -> Result<Vec<f64>, FemError> {
    let (triangles, rest) = positions.as_chunks::<9>();
    if !rest.is_empty() {
        return Err(refuse(format!(
            "the surface has {} coordinates, which is not whole triangles of 9",
            positions.len()
        )));
    }
    if let Some(bad) = positions.iter().find(|value| !value.is_finite()) {
        return Err(refuse(format!("the surface has the coordinate {bad}")));
    }
    let size = length(normal);
    if !(size.is_finite() && size > 0.0) {
        return Err(refuse(format!("the normal {normal:?} has no direction")));
    }
    let unit = normal.map(|component| component / size);
    if !(from.is_finite() && to.is_finite() && from < to) {
        return Err(refuse(format!(
            "the slab from {from} to {to} along the normal has no positive thickness"
        )));
    }

    let surface = weld(triangles)?;
    let oriented = oriented_triangles(&surface, unit)?;

    // A directed edge is on the boundary when no triangle runs it backwards.
    let mut directed: HashSet<(u32, u32)> = HashSet::new();
    for triangle in &oriented {
        for edge in 0..3 {
            let key = (triangle[edge], triangle[(edge + 1) % 3]);
            if !directed.insert(key) {
                return Err(refuse(format!(
                    "two triangles overlap along the edge {:?}–{:?}",
                    surface.corners[key.0 as usize], surface.corners[key.1 as usize]
                )));
            }
        }
    }

    let moved = |corner: u32, offset: f64| -> Point {
        let point = surface.corners[corner as usize];
        [
            point[0] + offset * unit[0],
            point[1] + offset * unit[1],
            point[2] + offset * unit[2],
        ]
    };
    let mut solid: Vec<f64> = Vec::with_capacity(oriented.len() * 2 * 9);
    let mut put = |points: [Point; 3]| {
        for point in points {
            solid.extend_from_slice(&point);
        }
    };
    for &[first, second, third] in &oriented {
        put([moved(first, to), moved(second, to), moved(third, to)]);
        put([moved(first, from), moved(third, from), moved(second, from)]);
    }
    // The material lies left of a boundary edge a→b seen from the normal, so
    // (b − a) × n points out of it; so does the wall (a0, b0, b1), (a0, b1, a1).
    for triangle in &oriented {
        for edge in 0..3 {
            let (start, end) = (triangle[edge], triangle[(edge + 1) % 3]);
            if directed.contains(&(end, start)) {
                continue;
            }
            put([moved(start, from), moved(end, from), moved(end, to)]);
            put([moved(start, from), moved(end, to), moved(start, to)]);
        }
    }
    Ok(solid)
}
