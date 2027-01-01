// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Whether a beam ends on a plate: on a solid too thin, behind the joint, for
//! the joint to be right.
//!
//! A beam's end stays plane. Where it stands on a plate, the plate bends
//! within the beam's outline, which the walls of a solid beam would hold, so
//! the model is too soft. How deep the solid must be for that not to matter
//! scales with the root of the section's area `A`: the give of a deep solid
//! under a force spread over `A` is that of a length of the beam in the order
//! of `√A`. `tests/beam_on_plate.rs` measures it: on a plate `√A` deep, tubes
//! and a solid bar are within 5 %; on a 3 mm plate, over 50 % too soft.
//!
//! The depth is measured along the beam's axis, by a ray from each triangle
//! of the face. Two cases are no plate however thin: the section going on as
//! its own shape for half its width, which holds itself flat, and a back held
//! along the axis, which cannot bend.

use crate::error::FemError;
use crate::mesh::{cross, dot, sub};

/// The share of the face that may have less than `√A` behind it: more than a
/// hole under the face takes, less than where a hollow part's wall carries
/// half of the beam's walls.
const SHALLOW_SHARE: f64 = 1.0 / 3.0;

/// A gap a ray passes, as a share of `√A`: round-off between elements, and
/// between a plate and the body it lies on.
const TOUCHING: f64 = 1e-3;

/// How far beside the face's outline the rays that look for the plate pass,
/// as a share of the outline edge: beyond a round side's facets, which stand
/// off by an eighth of their edge where six make the circle.
const BESIDE: f64 = 0.25;

/// The solid's face a beam ends on.
#[derive(Debug, Clone, Copy)]
pub struct JointFace<'a> {
    /// Three vertex indices per triangle.
    pub triangles: &'a [[u32; 3]],
    /// The beam's axis, from the beam into the solid.
    pub inward: [f64; 3],
    /// The section's largest dimension.
    pub section_size: f64,
}

/// A stretch of a ray inside one tetrahedron, and the corner opposite the
/// face it leaves through.
#[derive(Debug, Clone, Copy)]
struct Stretch {
    from: f64,
    to: f64,
    tet: [u32; 4],
    left_opposite: usize,
}

/// The tetrahedra a ray along `inward` from the face may meet.
struct Behind<'a> {
    points: &'a [[f64; 3]],
    tets: Vec<([u32; 4], Box3)>,
    inward: [f64; 3],
}

/// Bounds along the two axes across the beam, then along it.
type Box3 = [[f64; 2]; 3];

fn bounds(points: impl Iterator<Item = [f64; 3]>) -> Box3 {
    points.fold([[f64::INFINITY, f64::NEG_INFINITY]; 3], |bounds, point| {
        std::array::from_fn(|axis| {
            [
                bounds[axis][0].min(point[axis]),
                bounds[axis][1].max(point[axis]),
            ]
        })
    })
}

fn norm(vector: [f64; 3]) -> f64 {
    dot(vector, vector).sqrt()
}

fn along(point: [f64; 3], direction: [f64; 3], distance: f64) -> [f64; 3] {
    std::array::from_fn(|axis| point[axis] + distance * direction[axis])
}

/// The frame across `inward`, with it as the third axis.
fn frame(inward: [f64; 3]) -> [[f64; 3]; 3] {
    let smallest = (0..3)
        .min_by(|&first, &second| inward[first].abs().total_cmp(&inward[second].abs()))
        .unwrap_or(0);
    let across = cross(
        inward,
        std::array::from_fn(|axis| f64::from(u8::from(axis == smallest))),
    );
    let across = across.map(|component| component / norm(across));
    [across, cross(inward, across), inward]
}

impl<'a> Behind<'a> {
    /// Those within `reach` along the axis and `margin` beside the face.
    fn new(
        points: &'a [[f64; 3]],
        tets: &[[u32; 4]],
        face: JointFace<'_>,
        inward: [f64; 3],
        reach: f64,
        margin: f64,
    ) -> Self {
        let frame = frame(inward);
        let local = |vertex: &u32| frame.map(|axis| dot(axis, points[*vertex as usize]));
        let mut window = bounds(face.triangles.iter().flatten().map(local));
        for across in &mut window[..2] {
            *across = [across[0] - margin, across[1] + margin];
        }
        window[2][1] += reach;
        let tets = tets
            .iter()
            .map(|tet| (*tet, bounds(tet.iter().map(local))))
            .filter(|(_, tet)| {
                tet.iter()
                    .zip(window)
                    .all(|(tet, window)| tet[0] <= window[1] && tet[1] >= window[0])
            })
            .collect();
        Self {
            points,
            tets,
            inward,
        }
    }

    /// The ray's stretches through the solid, by where they begin.
    fn stretches(&self, origin: [f64; 3]) -> Vec<Stretch> {
        let frame = frame(self.inward);
        let [across, up] = [dot(frame[0], origin), dot(frame[1], origin)];
        let mut stretches: Vec<Stretch> = self
            .tets
            .iter()
            .filter(|(_, tet)| {
                tet[0][0] <= across && across <= tet[0][1] && tet[1][0] <= up && up <= tet[1][1]
            })
            .filter_map(|&(tet, _)| self.stretch(tet, origin))
            .collect();
        stretches.sort_by(|first, second| first.from.total_cmp(&second.from));
        stretches
    }

    /// Where the ray runs inside the tetrahedron: where its four barycentric
    /// coordinates, linear along the ray, are all positive.
    fn stretch(&self, tet: [u32; 4], origin: [f64; 3]) -> Option<Stretch> {
        /// What round-off leaves of a zero coordinate.
        const ZERO: f64 = 1e-9;
        let corners = tet.map(|vertex| self.points[vertex as usize]);
        let (mut from, mut to, mut left_opposite) = (0.0_f64, f64::INFINITY, 0);
        for opposite in 0..4 {
            let [first, second, third] = [1, 2, 3].map(|step| corners[(opposite + step) % 4]);
            let normal = cross(sub(second, first), sub(third, first));
            let height = dot(normal, sub(corners[opposite], first));
            let at_origin = dot(normal, sub(origin, first)) / height;
            let slope = dot(normal, self.inward) / height;
            let crossing = -at_origin / slope;
            if slope.abs() * norm(sub(corners[opposite], first)) < ZERO {
                if at_origin < -ZERO {
                    return None;
                }
            } else if slope > 0.0 {
                from = from.max(crossing);
            } else if crossing < to {
                (to, left_opposite) = (crossing, opposite);
            }
        }
        (to > from).then_some(Stretch {
            from,
            to,
            tet,
            left_opposite,
        })
    }

    /// How deep the solid is from `origin` on, and the face the ray leaves
    /// it through.
    fn depth(&self, origin: [f64; 3], gap: f64) -> Option<(f64, [u32; 3])> {
        let mut last: Option<Stretch> = None;
        for stretch in self.stretches(origin) {
            let reached = last.map_or(0.0, |last| last.to);
            if stretch.from > reached + gap {
                break;
            }
            if stretch.to > reached {
                last = Some(stretch);
            }
        }
        last.map(|last| {
            (
                last.to,
                [1, 2, 3].map(|step| last.tet[(last.left_opposite + step) % 4]),
            )
        })
    }
}

/// The midpoint and outward direction, as long as the edge, of each edge on
/// the face's outline, holes included.
fn outline(
    points: &[[f64; 3]],
    face: JointFace<'_>,
    inward: [f64; 3],
) -> Vec<([f64; 3], [f64; 3])> {
    let mut edges: Vec<([u32; 2], u32)> = face
        .triangles
        .iter()
        .flat_map(|&[first, second, third]| {
            [
                (first, second, third),
                (second, third, first),
                (third, first, second),
            ]
        })
        .map(|(from, to, opposite)| ([from.min(to), from.max(to)], opposite))
        .collect();
    edges.sort_unstable();
    edges
        .chunk_by(|first, second| first.0 == second.0)
        .filter(|sharing| sharing.len() == 1)
        .map(|sharing| {
            let (edge, opposite) = sharing[0];
            let [from, to] = edge.map(|vertex| points[vertex as usize]);
            let outward = cross(sub(to, from), inward);
            let inside = dot(outward, sub(points[opposite as usize], from)) > 0.0;
            (
                std::array::from_fn(|axis| f64::midpoint(from[axis], to[axis])),
                if inside {
                    outward.map(|component| -component)
                } else {
                    outward
                },
            )
        })
        .collect()
}

fn refuse<T>(reason: impl Into<String>) -> Result<T, FemError> {
    Err(FemError::PlateBehindInput {
        reason: reason.into(),
    })
}

/// How thick the plate is on which a beam ends, if it ends on one: the mean
/// depth of the solid `tets` behind `face`, where it is less than the root of
/// the section's area. `fixed_dofs` are the supports, three per vertex.
///
/// # Errors
/// A face without triangles or with no solid behind it, an index out of range,
/// a direction without length, or a section size that is not positive.
pub fn plate_behind_joint(
    points: &[[f64; 3]],
    tets: &[[u32; 4]],
    face: JointFace<'_>,
    fixed_dofs: &[u32],
) -> Result<Option<f64>, FemError> {
    let length = norm(face.inward);
    if !(length.is_finite() && length > 0.0) {
        return refuse("the beam's axis has no direction");
    }
    if !(face.section_size.is_finite() && face.section_size > 0.0) {
        return refuse(format!("a section size of {}", face.section_size));
    }
    if face.triangles.is_empty() {
        return refuse("the joint's face has no triangles");
    }
    let indices = face.triangles.iter().flatten().chain(tets.iter().flatten());
    if let Some(vertex) = indices
        .copied()
        .chain(fixed_dofs.iter().map(|dof| dof / 3))
        .find(|&vertex| vertex as usize >= points.len())
    {
        return refuse(format!("vertex {vertex} of {}", points.len()));
    }
    let inward = face.inward.map(|component| component / length);

    let areas: Vec<f64> = face
        .triangles
        .iter()
        .map(|triangle| {
            let [first, second, third] = triangle.map(|vertex| points[vertex as usize]);
            norm(cross(sub(second, first), sub(third, first))) / 2.0
        })
        .collect();
    let area: f64 = areas.iter().sum();
    let deep = area.sqrt();
    let gap = TOUCHING * deep;
    let own_length = face.section_size / 2.0;
    let behind = Behind::new(
        points,
        tets,
        face,
        inward,
        deep.max(own_length),
        face.section_size,
    );

    let held = held_along(points.len(), fixed_dofs, inward);
    let (mut shallow, mut volume) = (0.0, 0.0);
    for (triangle, part) in face.triangles.iter().zip(areas) {
        let corners = triangle.map(|vertex| points[vertex as usize]);
        let centre = std::array::from_fn(|axis| {
            corners.iter().map(|corner| corner[axis]).sum::<f64>() / 3.0
        });
        let Some((depth, back)) = behind.depth(centre, gap) else {
            return refuse("there is no solid behind the joint's face");
        };
        if depth < deep - gap && !back.iter().all(|&vertex| held[vertex as usize]) {
            shallow += part;
            volume += part * depth;
        }
    }
    if shallow <= SHALLOW_SHARE * area {
        return Ok(None);
    }
    // The section going on alone: nothing beside its outline.
    let plate_beside = outline(points, face, inward)
        .into_iter()
        .any(|(middle, outward)| {
            behind
                .stretches(along(middle, outward, BESIDE))
                .first()
                .is_some_and(|first| first.from < own_length - gap)
        });
    Ok(plate_beside.then(|| volume / shallow))
}

/// The vertices whose supports stop all motion along `inward`.
fn held_along(vertices: usize, fixed_dofs: &[u32], inward: [f64; 3]) -> Vec<bool> {
    /// A direction cosine that is only round-off.
    const ACROSS: f64 = 1e-6;
    let mut fixed = vec![inward.map(|component| component.abs() < ACROSS); vertices];
    for &dof in fixed_dofs {
        fixed[dof as usize / 3][dof as usize % 3] = true;
    }
    fixed.into_iter().map(|axes| axes == [true; 3]).collect()
}
