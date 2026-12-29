// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Finding the CAD faces something round sits on: a joint, which a page around
//! `KoFEM` knows by a point and an axis, and a bolt, known by its ends and its
//! thread. Both are matched to the exact cylinders and cones of the CAD
//! geometry, never to a tessellation.
//!
//! A bolt holds a body at the hole it fits. Every body it goes through is
//! either held or named ([`BoltHoles::loose`]), so none is left out unsaid.

use crate::error::FemError;
use crate::mesh::dot;

type Point = [f64; 3];

/// How far a face may be off the line asked for (mm): the caller and the CAD
/// file round their numbers.
const OFF: f64 = 0.01;
/// The cosine of the angle it may be off by.
const ALIGNED: f64 = 1.0 - 1e-6;

/// The holes a bolt fits, as a share of its radius: from the core hole of its
/// thread, D − 1.0825 P, which is at least 0.76 D for the coarse pitches from
/// M1.6 (<https://en.wikipedia.org/wiki/ISO_metric_screw_thread>), to a coarse
/// clearance hole, 10 mm for M8 (ISO 273 in
/// <https://www.albanycountyfasteners.com/media/6b/b8/g0/1764944339/clearance-hole-chart.pdf>).
const FITS: std::ops::RangeInclusive<f64> = 0.75..=1.25;
/// The widest the bolt's head reaches: the sharp edge of a countersunk one is
/// 2.24 times the thread, 17.92 mm for M8 (ISO 10642 in
/// <https://eshop-cz.boellhoff.com/out/media/pdf/ISO_10642_Stahl_8.8___en.pdf>).
/// Through anything wider the bolt goes without touching.
const HEAD: f64 = 2.4;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RoundKind {
    Cylinder,
    Cone,
}

/// A cylindrical or conical CAD face.
#[derive(Debug, Clone, PartialEq)]
pub struct RoundFace {
    pub id: u32,
    pub kind: RoundKind,
    /// The points of its axis where it starts and ends (mm).
    pub from: Point,
    pub to: Point,
    /// Its radius at the two (mm).
    pub radii: [f64; 2],
    /// The material is around it: a hole.
    pub hollow: bool,
    /// The bodies it bounds; two where they share it.
    pub bodies: Vec<u32>,
}

impl RoundFace {
    fn narrow(&self) -> f64 {
        self.radii[0].min(self.radii[1])
    }

    fn wide(&self) -> f64 {
        self.radii[0].max(self.radii[1])
    }
}

/// A bolt from end to end (mm), and half its thread's nominal diameter.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Bolt {
    pub from: Point,
    pub to: Point,
    pub radius: f64,
}

/// A body a bolt goes through but does not hold, and the radius (mm) of the
/// hole it has there.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LooseBody {
    pub body: u32,
    pub radius: f64,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct BoltHoles {
    /// The faces that hold the bolt: its holes, and its countersunk head's seat.
    pub faces: Vec<u32>,
    pub loose: Vec<LooseBody>,
}

fn minus(lhs: Point, rhs: Point) -> Point {
    std::array::from_fn(|i| lhs[i] - rhs[i])
}

/// The line through `at` along the unit vector `along`.
struct Line {
    at: Point,
    along: Point,
}

/// A face whose axis is parallel to a line: where it is on it, and how far off.
struct Placed {
    start: f64,
    end: f64,
    off: f64,
}

impl Line {
    fn new(at: Point, axis: Point) -> Result<Self, FemError> {
        let length = dot(axis, axis).sqrt();
        if length > 0.0 && length.is_finite() {
            Ok(Self {
                at,
                along: axis.map(|value| value / length),
            })
        } else {
            Err(FemError::RoundFaceInput {
                reason: "the axis has no direction".to_owned(),
            })
        }
    }

    /// How far down the line a point is, and how far away from it.
    fn place(&self, point: Point) -> (f64, f64) {
        let from = minus(point, self.at);
        let down = dot(from, self.along);
        let away: Point = std::array::from_fn(|i| from[i] - down * self.along[i]);
        (down, dot(away, away).sqrt())
    }

    fn parallel(&self, face: &RoundFace) -> Option<Placed> {
        let axis = minus(face.to, face.from);
        if dot(axis, self.along).abs() < ALIGNED * dot(axis, axis).sqrt() {
            return None;
        }
        let (first, off_first) = self.place(face.from);
        let (last, off_last) = self.place(face.to);
        Some(Placed {
            start: first.min(last),
            end: first.max(last),
            off: off_first.max(off_last),
        })
    }
}

/// The CAD faces of the innermost cylinder around the axis through `at`, a bore
/// before the outside around it; empty when there is none.
///
/// # Errors
/// An axis without a direction.
pub fn faces_around(faces: &[RoundFace], at: Point, axis: Point) -> Result<Vec<u32>, FemError> {
    let line = Line::new(at, axis)?;
    let around: Vec<&RoundFace> = faces
        .iter()
        .filter(|face| face.kind == RoundKind::Cylinder)
        .filter(|face| line.parallel(face).is_some_and(|placed| placed.off <= OFF))
        .collect();
    let innermost = around
        .iter()
        .map(|face| face.wide())
        .fold(f64::INFINITY, f64::min);
    Ok(around
        .iter()
        .filter(|face| face.wide() - innermost <= OFF)
        .map(|face| face.id)
        .collect())
}

/// The holes `bolt` is held in, and the bodies it goes through without.
///
/// # Errors
/// A bolt without a length or a radius.
pub fn bolt_holes(faces: &[RoundFace], bolt: &Bolt) -> Result<BoltHoles, FemError> {
    let axis = minus(bolt.to, bolt.from);
    let line = Line::new(bolt.from, axis)?;
    let length = dot(axis, axis).sqrt();
    if !(bolt.radius > 0.0 && bolt.radius.is_finite()) {
        return Err(FemError::RoundFaceInput {
            reason: format!("the bolt's radius cannot be {}", bolt.radius),
        });
    }
    let fits = |face: &RoundFace| {
        FITS.contains(&(face.narrow() / bolt.radius)) && face.wide() <= HEAD * bolt.radius
    };

    let mut found = BoltHoles::default();
    let mut held: Vec<u32> = Vec::new();
    let mut passed: Vec<LooseBody> = Vec::new();
    for face in faces {
        // Two bodies that share a face leave no room for a bolt between them.
        let ([body], true) = (face.bodies.as_slice(), face.hollow) else {
            continue;
        };
        let Some(placed) = line.parallel(face) else {
            continue;
        };
        if placed.start > length - OFF || placed.end < OFF {
            continue;
        }
        let around = placed.off <= OFF;
        if around && fits(face) {
            found.faces.push(face.id);
            held.push(*body);
        } else if (around && face.narrow() <= HEAD * bolt.radius)
            || (fits(face) && placed.off < face.narrow())
        {
            passed.push(LooseBody {
                body: *body,
                radius: face.wide(),
            });
        }
    }
    for hole in passed {
        if held.contains(&hole.body) {
            continue;
        }
        match found.loose.iter_mut().find(|each| each.body == hole.body) {
            Some(known) => known.radius = known.radius.min(hole.radius),
            None => found.loose.push(hole),
        }
    }
    Ok(found)
}
