// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The mortar integrals of [`crate::mortar`] on the deformed geometry, with
//! their exact derivatives with respect to every node coordinate: the
//! linearisation finite-deformation contact needs ([`crate::finite_contact`]),
//! where D, M, the nodal normals and the weighted gaps move with the nodes in
//! every Newton iteration (Faraji et al. 2022, §4.3.2: the integrals are taken
//! on the deformed surfaces).
//!
//! The integrals are taken as [`crate::mortar_integrals`] takes them for
//! triangular faces: each master triangle is projected along the slave
//! triangle's normal into its plane, the two are clipped
//! (Sutherland–Hodgman), and the clipped polygon is split into a fan of
//! triangles, each integrated with Dunavant's degree-5 rule.
//!
//! The dual basis of a slave face is biorthogonal over the part of it the
//! master surface covers, ∫ ψⱼ Nᵢ = δⱼᵢ ∫ Nⱼ there: ψⱼ = Σᵢ Aⱼᵢ Nᵢ with
//! A = D·E⁻¹, E the face's mass matrix and D = diag(∫ Nⱼ) over that part
//! ([`Covered`]). Over a whole face that is ψⱼ = 3Nⱼ − Nₖ − Nₗ, the basis of
//! [`crate::mortar`]. On a face the master covers only in part, that basis
//! is biorthogonal over the whole face but integrated over part of it, so
//! even a gap that is linear over the face is not its nodal value times Dⱼⱼ:
//! where a body's edge rests on another's face across slave faces the edge
//! cuts, a closed node sat several micrometres inside the other body
//! (KOF-597). Biorthogonal over the covered part, the weighted gap of a
//! linear gap is the gap at the node times Dⱼⱼ = ∫ Nⱼ there, which is never
//! negative. That restriction to the covered part is derived here from the
//! biorthogonality condition (Faraji et al. 2022, eq. 56); A. Popp, A.
//! Seitz, M. W. Gee, W. A. Wall, CMAME 264 (2013), and M. Cichosz, M.
//! Bischoff, CMAME 200 (2011), construct the same basis for faces
//! that project only in part, and are not openly available.
//!
//! Every step is a smooth function of the 18 coordinates of the slave and
//! master triangle as long as the segmentation keeps its shape — which edges of
//! the two triangles cross. The steps therefore run once more on dual numbers
//! ([`Dual`]) that carry the derivative with respect to those 18 coordinates:
//! forward-mode automatic differentiation. That is the exact linearisation of
//! the clipped polygon's vertices, the quadrature points moving with them, the
//! projection and the normals — what the literature derives by hand (Pinto
//! Carvalho et al. 2022, §7.1, for a rigid master) — taken from the same code
//! that computes the values. Where the segmentation changes shape the integrals
//! are continuous and their derivatives jump, as with any segmentation. Only
//! the triangle pairs that overlap run the dual pass; the others are found by a
//! pass on plain numbers through the same code.
//!
//! The selection rules are [`crate::mortar`]'s: a master face takes part only
//! where its normal opposes the slave face's (cos > −0.3 is not facing), a
//! quadrature point only within the nearest facing master's distance plus
//! the two faces' sizes. They are decisions on values and carry no
//! derivative. Unlike [`crate::mortar`]'s, a slave node has integrals
//! wherever the master surface covers any of its multiplier support: its
//! gap g̃ⱼ/Dⱼⱼ is its own however small that part, and a threshold on it
//! would make the set of conditions jump as a node slides past the master's
//! edge.
//!
//! References: M. Faraji, A. Seitz, C. Meier, W. A. Wall, "A mortar finite
//! element formulation for large deformation lubricated contact problems with
//! smooth transition between mixed, elasto-hydrodynamic and full hydrodynamic
//! lubrication", preprint (2022), <https://arxiv.org/abs/2201.01095>; R. Pinto
//! Carvalho, A. M. Couto Carneiro, F. M. Andrade Pires, A. Popp, "An efficient
//! contact algorithm for rigid/deformable interaction based on the dual mortar
//! method", Comput. Mech. (2022), <https://arxiv.org/abs/2201.01165> (§7.1, a
//! linearisation by hand); M. Mayr, A. Popp, "Scalable computational kernels
//! for mortar finite element methods", preprint (2022),
//! <https://arxiv.org/abs/2202.03933> (§2.3, Algorithm 1, the segmentation); M.
//! A. Puso, T. A. Laursen, CMAME 193 (2004) 601–629 (the segmentation); B. I.
//! Wohlmuth, SIAM J. Numer. Anal. 38 (2000) 989–1012 (the dual basis); L. B.
//! Rall, *Automatic Differentiation: Techniques and Applications*, LNCS 120
//! (1981), for forward mode with dual numbers; D. A. Dunavant, IJNME 21 (1985)
//! 1129–1148 (the quadrature rule).

use std::collections::{BTreeMap, BTreeSet};
use std::ops::{Add, Div, Mul, Neg, Sub};

use crate::error::FemError;
use crate::grid::SpatialGrid;

/// A master face whose normal is less opposed than this to the slave face's
/// does not face it (as in [`crate::mortar`]).
const FACING: f64 = -0.3;

/// Coordinates a slave/master triangle pair depends on: 3 nodes × 3 axes
/// each.
const PAIR: usize = 18;

/// Coordinates of one triangle.
const FACE: usize = 9;

/// A value with its derivative with respect to node coordinates: dof
/// 3·node + axis, sorted, each once.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Linear {
    pub value: f64,
    pub gradient: Vec<(usize, f64)>,
}

impl Linear {
    /// ∂value/∂x at coordinate `dof` (zero where it does not depend on it).
    #[must_use]
    pub fn derivative(&self, dof: usize) -> f64 {
        self.gradient
            .binary_search_by_key(&dof, |&(at, _)| at)
            .map_or(0.0, |index| self.gradient[index].1)
    }

    fn from_parts(value: f64, gradient: BTreeMap<usize, f64>) -> Self {
        Self {
            value,
            gradient: gradient.into_iter().collect(),
        }
    }
}

/// The mortar integrals of one slave node on the deformed geometry, each
/// with its derivative: Dⱼⱼ, Mⱼₖ, the unit nodal normal nⱼ and the weighted
/// gap g̃ⱼ = nⱼ · (Σₖ Mⱼₖ xₖ − Dⱼⱼ xⱼ), positive where the surfaces are apart
/// (see [`crate::SlaveIntegrals`]).
#[derive(Debug, Clone)]
pub struct LinearisedSlave {
    pub slave: usize,
    pub diagonal: Linear,
    /// The master nodes, sorted.
    pub masters: Vec<usize>,
    /// Mⱼₖ for each of `masters`.
    pub coupling: Vec<Linear>,
    pub normal: [Linear; 3],
    pub weighted_gap: Linear,
    /// How much of the node's multiplier support the master covers.
    pub coverage: f64,
}

/// A number with its derivative with respect to `N` inputs (forward-mode
/// automatic differentiation).
#[derive(Debug, Clone, Copy)]
pub struct Dual<const N: usize> {
    pub value: f64,
    pub derivative: [f64; N],
}

impl<const N: usize> Dual<N> {
    /// Input `index` of the N, at `value`.
    #[must_use]
    pub fn input(value: f64, index: usize) -> Self {
        let mut derivative = [0.0; N];
        derivative[index] = 1.0;
        Self { value, derivative }
    }
}

/// What the integrals are computed in: plain numbers for the values, dual
/// numbers for values with derivatives.
pub trait Scalar:
    Copy
    + Add<Output = Self>
    + Sub<Output = Self>
    + Mul<Output = Self>
    + Div<Output = Self>
    + Neg<Output = Self>
    + Mul<f64, Output = Self>
{
    fn constant(value: f64) -> Self;
    fn value(self) -> f64;
    #[must_use]
    fn sqrt(self) -> Self;
}

impl Scalar for f64 {
    fn constant(value: f64) -> Self {
        value
    }

    fn value(self) -> f64 {
        self
    }

    fn sqrt(self) -> Self {
        f64::sqrt(self)
    }
}

impl<const N: usize> Scalar for Dual<N> {
    fn constant(value: f64) -> Self {
        Self {
            value,
            derivative: [0.0; N],
        }
    }

    fn value(self) -> f64 {
        self.value
    }

    fn sqrt(self) -> Self {
        let root = self.value.sqrt();
        let factor = 0.5 / root;
        Self {
            value: root,
            derivative: self.derivative.map(|value| factor * value),
        }
    }
}

impl<const N: usize> Add for Dual<N> {
    type Output = Self;
    fn add(self, other: Self) -> Self {
        Self {
            value: self.value + other.value,
            derivative: std::array::from_fn(|index| {
                self.derivative[index] + other.derivative[index]
            }),
        }
    }
}

impl<const N: usize> Sub for Dual<N> {
    type Output = Self;
    fn sub(self, other: Self) -> Self {
        Self {
            value: self.value - other.value,
            derivative: std::array::from_fn(|index| {
                self.derivative[index] - other.derivative[index]
            }),
        }
    }
}

/// d(ab) = a·db + b·da.
fn product<const N: usize>(lhs: Dual<N>, rhs: Dual<N>) -> Dual<N> {
    Dual {
        value: lhs.value * rhs.value,
        derivative: std::array::from_fn(|index| {
            lhs.derivative[index] * rhs.value + lhs.value * rhs.derivative[index]
        }),
    }
}

/// d(a/b) = (da − (a/b)·db) / b.
fn quotient<const N: usize>(lhs: Dual<N>, rhs: Dual<N>) -> Dual<N> {
    let value = lhs.value / rhs.value;
    Dual {
        value,
        derivative: std::array::from_fn(|index| {
            (lhs.derivative[index] - value * rhs.derivative[index]) / rhs.value
        }),
    }
}

impl<const N: usize> Mul for Dual<N> {
    type Output = Self;
    fn mul(self, other: Self) -> Self {
        product(self, other)
    }
}

impl<const N: usize> Div for Dual<N> {
    type Output = Self;
    fn div(self, other: Self) -> Self {
        quotient(self, other)
    }
}

impl<const N: usize> Neg for Dual<N> {
    type Output = Self;
    fn neg(self) -> Self {
        Self {
            value: -self.value,
            derivative: self.derivative.map(|value| -value),
        }
    }
}

impl<const N: usize> Mul<f64> for Dual<N> {
    type Output = Self;
    fn mul(self, factor: f64) -> Self {
        Self {
            value: self.value * factor,
            derivative: self.derivative.map(|value| value * factor),
        }
    }
}

type Point<S> = [S; 3];
type Planar<S> = [S; 2];

fn sub<S: Scalar>(lhs: Point<S>, rhs: Point<S>) -> Point<S> {
    [lhs[0] - rhs[0], lhs[1] - rhs[1], lhs[2] - rhs[2]]
}

fn dot<S: Scalar>(lhs: Point<S>, rhs: Point<S>) -> S {
    lhs[0] * rhs[0] + lhs[1] * rhs[1] + lhs[2] * rhs[2]
}

fn cross<S: Scalar>(lhs: Point<S>, rhs: Point<S>) -> Point<S> {
    [
        lhs[1] * rhs[2] - lhs[2] * rhs[1],
        lhs[2] * rhs[0] - lhs[0] * rhs[2],
        lhs[0] * rhs[1] - lhs[1] * rhs[0],
    ]
}

fn scale<S: Scalar>(vector: Point<S>, factor: S) -> Point<S> {
    vector.map(|component| component * factor)
}

fn unit<S: Scalar>(vector: Point<S>) -> Point<S> {
    let length = dot(vector, vector).sqrt();
    vector.map(|component| component / length)
}

/// Twice the signed area of a planar polygon.
fn twice_area<S: Scalar>(polygon: &[Planar<S>]) -> S {
    let mut twice = S::constant(0.0);
    for (index, point) in polygon.iter().enumerate() {
        let next = polygon[(index + 1) % polygon.len()];
        twice = twice + point[0] * next[1] - next[0] * point[1];
    }
    twice
}

/// Barycentric coordinates of `point` in the triangle `corners`, as
/// [`crate::mortar`] evaluates them.
fn barycentric<S: Scalar>(corners: &[Planar<S>; 3], point: Planar<S>) -> [S; 3] {
    let [p0, p1, p2] = *corners;
    let det = (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p2[0] - p0[0]) * (p1[1] - p0[1]);
    let first = ((point[0] - p0[0]) * (p2[1] - p0[1]) - (p2[0] - p0[0]) * (point[1] - p0[1])) / det;
    let second =
        ((p1[0] - p0[0]) * (point[1] - p0[1]) - (point[0] - p0[0]) * (p1[1] - p0[1])) / det;
    [S::constant(1.0) - first - second, first, second]
}

/// Sutherland–Hodgman: `subject` clipped by the convex, counter-clockwise
/// `clip`, as [`crate::mortar`] clips, with one difference that keeps the
/// derivatives finite: a vertex within 10⁻¹⁰ `scale` of a clip edge's
/// line lies on it — inside, and its own crossing. Edges of two bodies with
/// flush sides lie on each other in projection, up to round-off; a crossing
/// of two such edges would be placed by round-off, and its derivative, which
/// divides by the difference of two round-off distances, would be
/// meaningless and huge. Which side a vertex is on is decided on values.
fn clip_polygon<S: Scalar>(
    subject: &[Planar<S>],
    clip: &[Planar<S>],
    scale: f64,
) -> Vec<Planar<S>> {
    let mut output = subject.to_vec();
    for index in 0..clip.len() {
        if output.is_empty() {
            break;
        }
        let from_edge = clip[index];
        let to_edge = clip[(index + 1) % clip.len()];
        let length = (to_edge[0].value() - from_edge[0].value())
            .hypot(to_edge[1].value() - from_edge[1].value());
        // A distance d from the line gives a side value of d times the
        // edge's length.
        let on_line = 1e-10 * scale * length;
        let side = |point: Planar<S>| {
            (to_edge[0] - from_edge[0]) * (point[1] - from_edge[1])
                - (to_edge[1] - from_edge[1]) * (point[0] - from_edge[0])
        };
        let crossing = |from: Planar<S>, to: Planar<S>| {
            let side_from = side(from);
            let along = side_from / (side_from - side(to));
            [
                from[0] + along * (to[0] - from[0]),
                from[1] + along * (to[1] - from[1]),
            ]
        };
        let input = std::mem::take(&mut output);
        for (position, &current) in input.iter().enumerate() {
            let previous = input[(position + input.len() - 1) % input.len()];
            let (now, before) = (side(current).value(), side(previous).value());
            if now >= -on_line {
                if before < -on_line && now > on_line {
                    output.push(crossing(previous, current));
                }
                output.push(current);
            } else if before > on_line {
                output.push(crossing(previous, current));
            }
        }
    }
    output
}

/// Dunavant's 7-point rule on a triangle (degree 5), as in [`crate::mortar`].
const DUNAVANT_7: [[f64; 4]; 7] = {
    const A1: f64 = 0.059_715_871_789_769_8;
    const B1: f64 = 0.470_142_064_105_115_1;
    const A2: f64 = 0.797_426_985_353_087_3;
    const B2: f64 = 0.101_286_507_323_456_3;
    const W1: f64 = 0.132_394_152_788_506_2;
    const W2: f64 = 0.125_939_180_544_827_1;
    [
        [1.0 / 3.0, 1.0 / 3.0, 1.0 / 3.0, 0.225],
        [A1, B1, B1, W1],
        [B1, A1, B1, W1],
        [B1, B1, A1, W1],
        [A2, B2, B2, W2],
        [B2, A2, B2, W2],
        [B2, B2, A2, W2],
    ]
};

/// The integrals of a slave triangle's shape functions Nⱼ over its overlap
/// with a master triangle, at the quadrature points within `gap_limit`
/// across: their part of the face's dual basis and of its coupling to the
/// master ([`Covered`]).
struct PairIntegrals<S> {
    /// ∫ Nⱼ N̂ₖ, row j per slave corner and column k per master corner.
    coupling: [[S; 3]; 3],
    /// ∫ Nⱼ Nᵢ.
    mass: [[S; 3]; 3],
    /// ∫ Nⱼ.
    integral: [S; 3],
}

/// The [`PairIntegrals`] of a slave and a master triangle, slave and master
/// corners in their given order; `None` where they do not overlap. The
/// slave triangle is wound so its normal points out of its body;
/// `slave_radius` is its largest corner distance from its centroid.
fn pair_integrals<S: Scalar>(
    slave: [Point<S>; 3],
    master: [Point<S>; 3],
    slave_radius: f64,
    gap_limit: f64,
) -> Option<PairIntegrals<S>> {
    let third = 1.0 / 3.0;
    let centroid: Point<S> =
        std::array::from_fn(|axis| (slave[0][axis] + slave[1][axis] + slave[2][axis]) * third);
    let normal = unit(cross(sub(slave[1], slave[0]), sub(slave[2], slave[0])));
    let edge = sub(slave[1], slave[0]);
    let axis_u = unit(sub(edge, scale(normal, dot(edge, normal))));
    let axis_v = cross(normal, axis_u);
    let in_plane = |point: Point<S>| -> Planar<S> {
        let offset = sub(point, centroid);
        [dot(offset, axis_u), dot(offset, axis_v)]
    };
    // Counter-clockwise in the slave frame, as the clipping needs; `order`
    // maps a position back to the given corner.
    let mut order = [0, 1, 2];
    let mut corners: [Planar<S>; 3] = slave.map(in_plane);
    if twice_area(&corners).value() < 0.0 {
        order = [2, 1, 0];
        corners = order.map(|corner| in_plane(slave[corner]));
    }
    let master_corners: [Planar<S>; 3] = master.map(in_plane);
    let mut clip = master_corners.to_vec();
    if twice_area(&clip).value() < 0.0 {
        clip.reverse();
    }
    let overlap = clip_polygon(&corners, &clip, slave_radius);
    if overlap.len() < 3 || twice_area(&overlap).value().abs() / 2.0 < 1e-14 * slave_radius.powi(2)
    {
        return None;
    }
    let zero = S::constant(0.0);
    let mut integrals = PairIntegrals {
        coupling: [[zero; 3]; 3],
        mass: [[zero; 3]; 3],
        integral: [zero; 3],
    };
    for corner in 1..overlap.len() - 1 {
        let [p0, p1, p2] = [overlap[0], overlap[corner], overlap[corner + 1]];
        let doubled = twice_area(&[p0, p1, p2]);
        let area = if doubled.value() < 0.0 {
            -doubled * 0.5
        } else {
            doubled * 0.5
        };
        for [l0, l1, l2, weight] in DUNAVANT_7 {
            let point: Planar<S> =
                std::array::from_fn(|axis| p0[axis] * l0 + p1[axis] * l1 + p2[axis] * l2);
            let slave_shape = barycentric(&corners, point);
            let master_shape = barycentric(&master_corners, point);
            let on_slave: [f64; 3] = std::array::from_fn(|axis| {
                (0..3)
                    .map(|position| {
                        slave_shape[position].value() * slave[order[position]][axis].value()
                    })
                    .sum()
            });
            let on_master: [f64; 3] = std::array::from_fn(|axis| {
                (0..3)
                    .map(|corner| master_shape[corner].value() * master[corner][axis].value())
                    .sum()
            });
            let apart: f64 = (0..3)
                .map(|axis| (on_master[axis] - on_slave[axis]).powi(2))
                .sum::<f64>()
                .sqrt();
            if apart > gap_limit {
                continue;
            }
            let measure = area * weight;
            for (position, &shape) in slave_shape.iter().enumerate() {
                let row = order[position];
                let weighted = measure * shape;
                integrals.integral[row] = integrals.integral[row] + weighted;
                for (value, &other) in integrals.coupling[row].iter_mut().zip(&master_shape) {
                    *value = *value + weighted * other;
                }
                for (column, &other) in order.iter().zip(&slave_shape) {
                    integrals.mass[row][*column] = integrals.mass[row][*column] + weighted * other;
                }
            }
        }
    }
    Some(integrals)
}

/// A face with its outward normal, centroid and size, on values.
struct Frame {
    centroid: [f64; 3],
    normal: [f64; 3],
    radius: f64,
}

fn frame(points: [[f64; 3]; 3], nodes: [usize; 3]) -> Result<Frame, FemError> {
    let centroid: [f64; 3] =
        std::array::from_fn(|axis| (points[0][axis] + points[1][axis] + points[2][axis]) / 3.0);
    let normal = cross(sub(points[1], points[0]), sub(points[2], points[0]));
    let length = dot(normal, normal).sqrt();
    if !(length.is_finite() && length > 0.0) {
        return Err(FemError::Contact {
            reason: format!(
                "the contact face of nodes {nodes:?} has zero area in the deformed state"
            ),
        });
    }
    let radius = points
        .iter()
        .map(|&point| {
            let offset = sub(point, centroid);
            dot(offset, offset).sqrt()
        })
        .fold(0.0, f64::max);
    Ok(Frame {
        centroid,
        normal: normal.map(|value| value / length),
        radius,
    })
}

/// The master faces binned by centroid, for the ring search of
/// [`crate::mortar`]: the facing masters near the nearest one.
struct MasterGrid {
    frames: Vec<Frame>,
    cell: f64,
    grid: SpatialGrid,
    max_radius: f64,
    max_ring: i64,
}

impl MasterGrid {
    fn new(frames: Vec<Frame>, extent: f64) -> Result<Self, FemError> {
        let max_radius = frames.iter().map(|frame| frame.radius).fold(0.0, f64::max);
        let cell = 2.0 * max_radius;
        let grid = SpatialGrid::new(0..frames.len(), |index| frames[index].centroid, cell)
            .map_err(|error| FemError::Contact {
                reason: error.to_string(),
            })?;
        #[allow(
            clippy::cast_possible_truncation,
            reason = "the ring count of a finite model fits in i64"
        )]
        let max_ring = (extent / cell).ceil() as i64 + 2;
        Ok(Self {
            frames,
            cell,
            grid,
            max_radius,
            max_ring,
        })
    }

    /// The facing master faces near enough to overlap `slave`, and the gap
    /// beyond which a quadrature point does not count.
    fn nearby(&self, slave: &Frame) -> (Vec<usize>, f64) {
        let mut found = Vec::new();
        let mut nearest = f64::INFINITY;
        for ring in 0..=self.max_ring {
            for index in self.grid.candidates(slave.centroid, ring, ring) {
                let master = &self.frames[index];
                if dot(master.normal, slave.normal) > FACING {
                    continue;
                }
                let offset = sub(master.centroid, slave.centroid);
                nearest = nearest.min(dot(offset, offset).sqrt());
                found.push(index);
            }
            #[allow(
                clippy::cast_precision_loss,
                reason = "rings follow the surfaces' extent; a search scans far fewer than 2^53"
            )]
            let scanned = ring as f64 * self.cell - self.max_radius;
            if scanned > nearest + 2.0 * (slave.radius + self.max_radius) {
                break;
            }
        }
        (found, nearest + slave.radius + self.max_radius)
    }
}

/// The integrals of a slave face's shape functions over the part of it the
/// master surface covers, with their derivatives, summed over its master
/// faces.
#[derive(Default)]
struct Covered {
    /// ∫ Nⱼ Nᵢ: the face's mass matrix over that part.
    mass: [[f64; 3]; 3],
    /// ∫ Nⱼ.
    integral: [f64; 3],
    mass_gradient: BTreeMap<usize, [[f64; 3]; 3]>,
    integral_gradient: BTreeMap<usize, [f64; 3]>,
}

/// The coefficients A of a slave face's dual basis ψⱼ = Σᵢ Aⱼᵢ Nᵢ, with
/// their derivative by coordinate.
struct DualBasis {
    value: [[f64; 3]; 3],
    gradient: Vec<(usize, [[f64; 3]; 3])>,
}

impl Covered {
    fn add(&mut self, integrals: &PairIntegrals<Dual<PAIR>>, dofs: &[usize; PAIR]) {
        for row in 0..3 {
            self.integral[row] += integrals.integral[row].value;
            for (input, &dof) in dofs.iter().enumerate() {
                self.integral_gradient.entry(dof).or_default()[row] +=
                    integrals.integral[row].derivative[input];
            }
            for column in 0..3 {
                let entry = integrals.mass[row][column];
                self.mass[row][column] += entry.value;
                for (input, &dof) in dofs.iter().enumerate() {
                    self.mass_gradient.entry(dof).or_default()[row][column] +=
                        entry.derivative[input];
                }
            }
        }
    }

    /// The dual basis biorthogonal over the covered part,
    /// ∫ ψⱼ Nᵢ = δⱼᵢ ∫ Nⱼ there: A = D·E⁻¹ with E the mass matrix and
    /// D = diag(∫ Nⱼ) over that part, and dA = (dD − A·dE)·E⁻¹. Over a whole
    /// face it is the textbook ψⱼ = 3Nⱼ − Nₖ − Nₗ. `None` where the part is
    /// one rounding cannot tell from a segment or a point (E singular to
    /// round-off): it carries no three independent multipliers, and its
    /// integrals vanish with its area.
    fn dual_basis(&self) -> Option<DualBasis> {
        let inverse = symmetric_inverse(&self.mass)?;
        let value: [[f64; 3]; 3] = std::array::from_fn(|row| {
            std::array::from_fn(|column| self.integral[row] * inverse[row][column])
        });
        let mut dofs: BTreeSet<usize> = self.mass_gradient.keys().copied().collect();
        dofs.extend(self.integral_gradient.keys().copied());
        let gradient = dofs
            .into_iter()
            .map(|dof| {
                let integral = self
                    .integral_gradient
                    .get(&dof)
                    .copied()
                    .unwrap_or_default();
                let mass = self.mass_gradient.get(&dof).copied().unwrap_or_default();
                let inner: [[f64; 3]; 3] = std::array::from_fn(|row| {
                    std::array::from_fn(|column| {
                        let diagonal = if row == column { integral[row] } else { 0.0 };
                        diagonal - (0..3).map(|k| value[row][k] * mass[k][column]).sum::<f64>()
                    })
                });
                let derivative = std::array::from_fn(|row| {
                    std::array::from_fn(|column| {
                        (0..3)
                            .map(|k| inner[row][k] * inverse[k][column])
                            .sum::<f64>()
                    })
                });
                (dof, derivative)
            })
            .collect();
        Some(DualBasis { value, gradient })
    }
}

/// The inverse of a symmetric positive semi-definite 3 × 3 matrix by its
/// cofactors; `None` where its determinant is below the round-off of the
/// product of its diagonal, which bounds it (Hadamard's inequality).
fn symmetric_inverse(matrix: &[[f64; 3]; 3]) -> Option<[[f64; 3]; 3]> {
    let cofactor = |row: usize, column: usize| {
        let [r0, r1] = [(row + 1) % 3, (row + 2) % 3];
        let [c0, c1] = [(column + 1) % 3, (column + 2) % 3];
        matrix[r0][c0] * matrix[r1][c1] - matrix[r0][c1] * matrix[r1][c0]
    };
    let determinant: f64 = (0..3)
        .map(|column| matrix[0][column] * cofactor(0, column))
        .sum();
    let bound = matrix[0][0] * matrix[1][1] * matrix[2][2];
    // Not above it, NaN included.
    if determinant.partial_cmp(&(f64::EPSILON * bound)) != Some(std::cmp::Ordering::Greater) {
        return None;
    }
    Some(std::array::from_fn(|row| {
        std::array::from_fn(|column| cofactor(column, row) / determinant)
    }))
}

/// A running sum of values and of their derivatives, by coordinate.
type Summed = (f64, BTreeMap<usize, f64>);

/// Running sums per slave node: Mⱼₖ with its derivative, ∫Nⱼ over the slave
/// faces, and the area-weighted face normals with their derivative.
#[derive(Default)]
struct Sums {
    coupling: BTreeMap<usize, BTreeMap<usize, Summed>>,
    integral_of: BTreeMap<usize, f64>,
    normal_of: BTreeMap<usize, [Summed; 3]>,
}

fn accumulate<const N: usize>(target: &mut Summed, value: Dual<N>, dofs: &[usize; N]) {
    target.0 += value.value;
    for (&dof, &derivative) in dofs.iter().zip(&value.derivative) {
        if derivative != 0.0 {
            *target.1.entry(dof).or_default() += derivative;
        }
    }
}

/// The coordinates of `nodes` (3 per node) as one dual number per input.
fn dual_points<const N: usize>(
    nodes: &[usize],
    positions: &[[f64; 3]],
    first_input: usize,
) -> Vec<Point<Dual<N>>> {
    nodes
        .iter()
        .enumerate()
        .map(|(corner, &node)| {
            std::array::from_fn(|axis| {
                Dual::input(positions[node][axis], first_input + 3 * corner + axis)
            })
        })
        .collect()
}

fn dofs_of<const N: usize>(nodes: &[usize]) -> [usize; N] {
    std::array::from_fn(|input| 3 * nodes[input / 3] + input % 3)
}

/// The mortar integrals with their derivatives ([`LinearisedSlave`]) of
/// every slave node on `slave_faces` over `master_faces`, at the node
/// positions `positions` (indexed by node), sorted by slave node. Each face
/// is a triangle wound so that its normal points out of its body. A node the
/// master surface covers none of gets none.
///
/// # Errors
/// [`FemError::Contact`] for no master face, a face node outside
/// `positions`, or a face of zero area.
pub fn linearised_mortar(
    slave_faces: &[[usize; 3]],
    master_faces: &[[usize; 3]],
    positions: &[[f64; 3]],
) -> Result<Vec<LinearisedSlave>, FemError> {
    if let Some(&node) = slave_faces
        .iter()
        .chain(master_faces)
        .flatten()
        .find(|&&node| node >= positions.len())
    {
        return Err(FemError::Contact {
            reason: format!(
                "contact face node {node} is outside the model ({} nodes)",
                positions.len()
            ),
        });
    }
    if master_faces.is_empty() {
        return Err(FemError::Contact {
            reason: String::from("the master surface of a contact has no faces"),
        });
    }
    let corners_of = |face: &[usize; 3]| face.map(|node| positions[node]);
    // Every master face has a positive size (zero-area faces are refused
    // here), so the search grid's cells do too.
    let master_frames = master_faces
        .iter()
        .map(|face| frame(corners_of(face), *face))
        .collect::<Result<Vec<_>, _>>()?;
    let mut low = [f64::INFINITY; 3];
    let mut high = [f64::NEG_INFINITY; 3];
    for &node in slave_faces.iter().chain(master_faces).flatten() {
        for axis in 0..3 {
            low[axis] = low[axis].min(positions[node][axis]);
            high[axis] = high[axis].max(positions[node][axis]);
        }
    }
    let extent = dot(sub(high, low), sub(high, low)).sqrt();
    let grid = MasterGrid::new(master_frames, extent)?;
    let mut sums = Sums::default();
    for slave_face in slave_faces {
        let slave_frame = frame(corners_of(slave_face), *slave_face)?;
        let slave_points = corners_of(slave_face);
        let slave_dofs: [usize; FACE] = dofs_of(slave_face);
        // ∫Nⱼ nⱼ over the face = (1/6)·(edge × edge), with its derivative.
        let duals = dual_points::<FACE>(slave_face, positions, 0);
        let weighted_normal = scale(
            cross(sub(duals[1], duals[0]), sub(duals[2], duals[0])),
            Dual::constant(1.0 / 6.0),
        );
        let doubled_area = dot(
            weighted_normal.map(Scalar::value),
            weighted_normal.map(Scalar::value),
        )
        .sqrt()
            * 6.0;
        for &node in slave_face {
            *sums.integral_of.entry(node).or_default() += doubled_area / 6.0;
            let normal = sums.normal_of.entry(node).or_default();
            for axis in 0..3 {
                accumulate(&mut normal[axis], weighted_normal[axis], &slave_dofs);
            }
        }
        let (nearby, gap_limit) = grid.nearby(&slave_frame);
        let mut covered = Covered::default();
        let mut pairs = Vec::new();
        for index in nearby {
            let master_face = &master_faces[index];
            let master_points = corners_of(master_face);
            if pair_integrals(slave_points, master_points, slave_frame.radius, gap_limit).is_none()
            {
                continue;
            }
            let nodes = [slave_face.as_slice(), master_face.as_slice()].concat();
            let duals = dual_points::<PAIR>(&nodes, positions, 0);
            let Some(integrals) = pair_integrals(
                [duals[0], duals[1], duals[2]],
                [duals[3], duals[4], duals[5]],
                slave_frame.radius,
                gap_limit,
            ) else {
                continue;
            };
            let pair_dofs: [usize; PAIR] = dofs_of(&nodes);
            covered.add(&integrals, &pair_dofs);
            pairs.push((master_face, pair_dofs, integrals.coupling));
        }
        let Some(basis) = covered.dual_basis() else {
            continue;
        };
        for (master_face, pair_dofs, coupling) in pairs {
            add_coupling(
                &mut sums,
                (slave_face, master_face),
                &pair_dofs,
                &coupling,
                &basis,
            );
        }
    }
    into_slaves(sums, positions)
}

/// Mⱼₖ += Σᵢ Aⱼᵢ ∫ Nᵢ N̂ₖ for one slave/master triangle pair, with its
/// derivative Σᵢ dAⱼᵢ ∫ Nᵢ N̂ₖ + Aⱼᵢ d∫ Nᵢ N̂ₖ.
fn add_coupling(
    sums: &mut Sums,
    (slave_face, master_face): (&[usize; 3], &[usize; 3]),
    pair_dofs: &[usize; PAIR],
    coupling: &[[Dual<PAIR>; 3]; 3],
    basis: &DualBasis,
) {
    for (row, &slave_node) in slave_face.iter().enumerate() {
        let entries = sums.coupling.entry(slave_node).or_default();
        for (column, &master_node) in master_face.iter().enumerate() {
            let target = entries.entry(master_node).or_default();
            let value = (0..3).fold(Dual::constant(0.0), |sum, inner| {
                sum + coupling[inner][column] * basis.value[row][inner]
            });
            accumulate(target, value, pair_dofs);
            for (dof, derivative) in &basis.gradient {
                let change: f64 = (0..3)
                    .map(|inner| derivative[row][inner] * coupling[inner][column].value)
                    .sum();
                if change != 0.0 {
                    *target.1.entry(*dof).or_default() += change;
                }
            }
        }
    }
}

fn into_slaves(sums: Sums, positions: &[[f64; 3]]) -> Result<Vec<LinearisedSlave>, FemError> {
    let mut nodes = Vec::with_capacity(sums.coupling.len());
    for (slave, row) in sums.coupling {
        let mut diagonal = (0.0, BTreeMap::new());
        for (value, gradient) in row.values() {
            diagonal.0 += value;
            for (&dof, &derivative) in gradient {
                *diagonal.1.entry(dof).or_default() += derivative;
            }
        }
        let full = sums.integral_of.get(&slave).copied().unwrap_or(0.0);
        if !(full > 0.0 && diagonal.0.is_finite()) {
            return Err(FemError::Contact {
                reason: format!(
                    "the mortar integrals of node {slave} are not finite — a degenerate face on \
                     the contact surface?"
                ),
            });
        }
        let coverage = diagonal.0 / full;
        if coverage <= 0.0 {
            continue;
        }
        let Some(summed) = sums.normal_of.get(&slave) else {
            continue;
        };
        let normal = unit_normal(summed);
        let (masters, coupling): (Vec<usize>, Vec<Linear>) = row
            .into_iter()
            .map(|(master, (value, gradient))| (master, Linear::from_parts(value, gradient)))
            .unzip();
        let diagonal = Linear::from_parts(diagonal.0, diagonal.1);
        let weighted_gap = weighted_gap(slave, &diagonal, &masters, &coupling, &normal, positions);
        nodes.push(LinearisedSlave {
            slave,
            diagonal,
            masters,
            coupling,
            normal,
            weighted_gap,
            coverage,
        });
    }
    Ok(nodes)
}

/// n = v/|v| with dn = (I − n⊗n)·dv/|v|.
fn unit_normal(summed: &[Summed; 3]) -> [Linear; 3] {
    let vector = summed.each_ref().map(|(value, _)| *value);
    let length = dot(vector, vector).sqrt();
    let normal = vector.map(|value| value / length);
    std::array::from_fn(|row| {
        let mut gradient: BTreeMap<usize, f64> = BTreeMap::new();
        for (column, (_, component)) in summed.iter().enumerate() {
            let projector = (if row == column { 1.0 } else { 0.0 }) - normal[row] * normal[column];
            if projector == 0.0 {
                continue;
            }
            for (&dof, &derivative) in component {
                *gradient.entry(dof).or_default() += projector * derivative / length;
            }
        }
        Linear::from_parts(normal[row], gradient)
    })
}

/// g̃ = n · (Σₖ Mₖ xₖ − D xⱼ), with
/// dg̃ = dn · w + n · (Σₖ (dMₖ xₖ + Mₖ dxₖ) − dD xⱼ − D dxⱼ), w the bracket:
/// the weighted gap of slave node `slave` along `normal`, at `positions`.
pub(crate) fn weighted_gap(
    slave: usize,
    diagonal: &Linear,
    masters: &[usize],
    coupling: &[Linear],
    normal: &[Linear; 3],
    positions: &[[f64; 3]],
) -> Linear {
    let own = positions[slave];
    let mut followed: [f64; 3] = own.map(|value| -diagonal.value * value);
    for (&master, value) in masters.iter().zip(coupling) {
        for axis in 0..3 {
            followed[axis] += value.value * positions[master][axis];
        }
    }
    let direction = normal.each_ref().map(|component| component.value);
    let mut gradient: BTreeMap<usize, f64> = BTreeMap::new();
    for axis in 0..3 {
        for &(dof, derivative) in &normal[axis].gradient {
            *gradient.entry(dof).or_default() += derivative * followed[axis];
        }
    }
    let along = |point: [f64; 3]| dot(direction, point);
    for (&master, value) in masters.iter().zip(coupling) {
        let projected = along(positions[master]);
        for &(dof, derivative) in &value.gradient {
            *gradient.entry(dof).or_default() += derivative * projected;
        }
        for (axis, component) in direction.iter().enumerate() {
            *gradient.entry(3 * master + axis).or_default() += value.value * component;
        }
    }
    let projected = along(own);
    for &(dof, derivative) in &diagonal.gradient {
        *gradient.entry(dof).or_default() -= derivative * projected;
    }
    for (axis, component) in direction.iter().enumerate() {
        *gradient.entry(3 * slave + axis).or_default() -= diagonal.value * component;
    }
    Linear::from_parts(along(followed), gradient)
}
