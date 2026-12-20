// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The CAD edges of a tessellation: the borders of its faces, chained into
//! polylines. The engine gives each face points of its own, so a border is
//! found from both of its faces, and the copies of a point are joined by
//! position. A chain breaks where three or more borders meet, or where the
//! faces on its sides change: there a CAD edge ends.

use std::collections::{BTreeMap, HashMap};

use super::vector::{add, angle, norm, scale, sub, Vector};
use super::Triangle;

/// A CAD edge as a polyline.
pub(super) struct CadEdge {
    pub(super) points: Vec<Vector>,
    /// The last point joins the first.
    pub(super) closed: bool,
    pub(super) body: u32,
}

impl CadEdge {
    /// The length of each segment, the closing one last.
    pub(super) fn segment_lengths(&self) -> Vec<f64> {
        let count = self.points.len();
        let segments = if self.closed { count } else { count - 1 };
        (0..segments)
            .map(|start| norm(sub(self.points[(start + 1) % count], self.points[start])))
            .collect()
    }

    /// The point `distance` along the polyline whose segments are `lengths`.
    pub(super) fn point_at(&self, lengths: &[f64], distance: f64) -> Vector {
        let count = self.points.len();
        let mut left = distance;
        for (start, &length) in lengths.iter().enumerate() {
            if left <= length || start + 1 == lengths.len() {
                let from = self.points[start];
                let to = self.points[(start + 1) % count];
                let fraction = if length > 0.0 {
                    (left / length).clamp(0.0, 1.0)
                } else {
                    0.0
                };
                return add(from, scale(sub(to, from), fraction));
            }
            left -= length;
        }
        self.points[0]
    }

    /// The curvature at each point with a segment on both sides: the turn
    /// between the segments over their mean length.
    pub(super) fn curvatures(&self) -> Vec<(Vector, f64)> {
        let count = self.points.len();
        let inner = if self.closed { 0..count } else { 1..count - 1 };
        inner
            .filter_map(|at| {
                let before = self.points[(at + count - 1) % count];
                let here = self.points[at];
                let after = self.points[(at + 1) % count];
                let (into, out) = (sub(here, before), sub(after, here));
                let mean = f64::midpoint(norm(into), norm(out));
                (mean > 0.0).then(|| (here, angle(into, out) / mean))
            })
            .collect()
    }
}

/// A border segment between two joined points.
struct Segment {
    ends: [usize; 2],
    /// The faces on its sides, sorted.
    faces: Vec<u32>,
    body: u32,
}

/// The points of a tessellation snapped to a grid of `tolerance`, so the
/// copies of a point that each face keeps become one.
struct JoinedPoints {
    tolerance: f64,
    ids: HashMap<[i64; 3], usize>,
    points: Vec<Vector>,
}

impl JoinedPoints {
    fn id(&mut self, point: Vector) -> usize {
        #[expect(
            clippy::cast_possible_truncation,
            reason = "a coordinate over the tolerance, rounded to the grid cell it lies in"
        )]
        let cell = point.map(|coordinate| (coordinate / self.tolerance).round() as i64);
        let next = self.points.len();
        let id = *self.ids.entry(cell).or_insert(next);
        if id == next {
            self.points.push(point);
        }
        id
    }
}

/// Each face border segment once, with the faces on its sides, and the
/// joined points.
fn border_segments(
    triangles: &[Triangle],
    points: &[Vector],
    tolerance: f64,
) -> (Vec<Segment>, Vec<Vector>) {
    // A side that only one triangle of its face has lies on the border.
    let mut sides: BTreeMap<(u32, u32, u32), (u32, u32)> = BTreeMap::new();
    for triangle in triangles {
        for corner in 0..3 {
            let first = triangle.points[corner];
            let second = triangle.points[(corner + 1) % 3];
            let key = (triangle.face, first.min(second), first.max(second));
            sides.entry(key).or_insert((0, triangle.body)).0 += 1;
        }
    }
    let mut joined = JoinedPoints {
        tolerance,
        ids: HashMap::new(),
        points: Vec::new(),
    };
    let mut segments: BTreeMap<[usize; 2], Segment> = BTreeMap::new();
    for (&(face, first, second), &(count, body)) in &sides {
        if count != 1 {
            continue;
        }
        let start = joined.id(points[first as usize]);
        let end = joined.id(points[second as usize]);
        if start == end {
            continue;
        }
        let ends = [start.min(end), start.max(end)];
        let segment = segments.entry(ends).or_insert_with(|| Segment {
            ends,
            faces: Vec::new(),
            body,
        });
        if let Err(at) = segment.faces.binary_search(&face) {
            segment.faces.insert(at, face);
        }
    }
    (segments.into_values().collect(), joined.points)
}

/// The CAD edges of `triangles`, whose corners are `points`; points closer
/// than `tolerance` are one.
pub(super) fn cad_edges(triangles: &[Triangle], points: &[Vector], tolerance: f64) -> Vec<CadEdge> {
    let (segments, joined) = border_segments(triangles, points, tolerance);
    let mut at_point: Vec<Vec<usize>> = vec![Vec::new(); joined.len()];
    for (index, segment) in segments.iter().enumerate() {
        for end in segment.ends {
            at_point[end].push(index);
        }
    }
    // A chain runs on through a point where just two segments meet, both
    // between the same faces.
    let runs_through = |point: usize| {
        let here = &at_point[point];
        here.len() == 2 && segments[here[0]].faces == segments[here[1]].faces
    };
    let walk = |first_segment: usize, first_point: usize, used: &mut [bool]| {
        let mut chain = vec![joined[first_point]];
        let (mut segment, mut point) = (first_segment, first_point);
        loop {
            used[segment] = true;
            let [start, end] = segments[segment].ends;
            point = if point == start { end } else { start };
            if !runs_through(point) {
                chain.push(joined[point]);
                return (chain, false);
            }
            let here = &at_point[point];
            let next = if here[0] == segment { here[1] } else { here[0] };
            if used[next] {
                return (chain, true);
            }
            chain.push(joined[point]);
            segment = next;
        }
    };
    let mut edges = Vec::new();
    // Open chains start where a CAD edge ends; what is left are loops.
    let starts = (0..joined.len())
        .filter(|&point| !runs_through(point))
        .flat_map(|point| at_point[point].iter().map(move |&segment| (segment, point)))
        .chain((0..segments.len()).map(|segment| (segment, segments[segment].ends[0])));
    let mut used = vec![false; segments.len()];
    for (segment, point) in starts {
        if !used[segment] {
            let (points, closed) = walk(segment, point, &mut used);
            edges.push(CadEdge {
                points,
                closed,
                body: segments[segment].body,
            });
        }
    }
    edges
}
