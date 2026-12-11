// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Dual mortar integrals between element faces, shared by constraint
//! ties and contact ([`mortar_integrals`]): the diagonal slave matrix D, the
//! coupling matrix M, nodal normals and weighted gaps. A tie's weights are
//! D⁻¹M ([`mortar_weights`], ported from the app's `tieMortar.ts`, PR #547);
//! contact ([`crate::contact`]) constrains the weighted gap.
//!
//! A node-to-surface tie makes each slave node follow the point of the
//! master surface it projects onto. That is exact at the slave nodes, but
//! between them the two faces interpolate differently, so the work a traction
//! does on one side is not the work it does on the other: a constant traction
//! does not cross the tie exactly, and the patch test fails wherever the
//! slave nodes fall inside master faces.
//!
//! The mortar method imposes the tie weakly instead, over the interface:
//!
//! ```text
//! ∫_Γ ψⱼ · (u_slave − u_master) dΓ = 0     for every slave node j,
//! ```
//!
//! with ψⱼ a multiplier basis on the slave surface. Choosing ψⱼ dual to the
//! slave shape functions Nᵢ — ∫ ψⱼ Nᵢ dΓ = δᵢⱼ ∫ Nⱼ dΓ (Wohlmuth 2000) —
//! makes the slave block diagonal, so each equation still solves for one
//! slave node,
//!
//! ```text
//! uⱼ = Σₖ wⱼₖ uₖ,   wⱼₖ = ∫ ψⱼ Nₖ(master) dΓ / ∫ ψⱼ dΓ,
//! ```
//!
//! and the master–slave elimination ([`crate::tie`]) is unchanged. Because
//! Σⱼ ψⱼ = 1, the sum of the equations is ∫ (`u_slave` − `u_master`) dΓ = 0: a
//! constant traction is transferred exactly. A linear displacement field
//! satisfies every equation, so the patch test is passed to round-off.
//!
//! Where the master surface covers a slave face only in part, the dual
//! basis is built over the part it covers, ∫ ψⱼ Ñᵢ = δᵢⱼ ∫ Ñⱼ there:
//! ψⱼ = Σᵢ Aⱼᵢ Ñᵢ with A = D·E⁻¹, E the face's mass matrix and
//! D = diag(∫ Ñⱼ) over that part ([`Covered`]). Over a whole face that is
//! the basis biorthogonal over the face. A basis biorthogonal over the
//! whole face but integrated over part of it does not reproduce even a
//! linear field at the node: where a body's edge rests across the faces of
//! another, the nodes it half covers measured the master at the wrong place
//! (KOF-597). Built over the covered part, a node measures the master at
//! its own place, and Dⱼⱼ is ∫ Ñⱼ there, never negative on a triangle.
//!
//! The integrals are taken over the overlap of each slave face with each
//! master face (segmentation, Puso & Laursen 2004): the master face is
//! projected along the slave face's normal into its plane, the two polygons
//! are clipped, and the clipped polygon is integrated with a degree-5
//! triangle rule. Without the clipping, the kinks of the master shape
//! functions inside a slave face would leave a small error.
//!
//! Faces are 3-node triangles (tetrahedra) or 4-node quadrilaterals
//! (hexahedra) with linear / bilinear shape functions, or their second-order
//! versions on a quadratic mesh: 6-node triangles (10-node tetrahedra) and
//! 9-node quadrilaterals (27-node hexahedra), straight-sided, with their
//! edge nodes at the edge midpoints (KOF-505). Either side may be of either
//! order.
//!
//! # Second-order slave faces
//!
//! The corner shape functions of a 6-node triangle integrate to zero over it,
//! so a dual basis with Σⱼ ψⱼ = 1 would need Dⱼⱼ = ∫ Nⱼ = 0 at the corners: no
//! condition there. The slave displacement basis is therefore transformed
//! first, edge by edge, and the dual basis made biorthogonal to the transformed
//! functions Ñ (Pinto Carvalho et al. 2022, §4.3, eq. 42):
//!
//! ```text
//! Ñ_c = N_c + α (N_e₁ + N_e₂)   at a corner c, e₁ and e₂ its two edges,
//! Ñ_e = (1 − 2α) N_e            at an edge node e,
//! ```
//!
//! and the dual basis is built over Ñ, biorthogonal to it. Σ Ñ = Σ N = 1,
//! so constants and linear fields pass as before, and with α = 1/4 every
//! node of a 6-node triangle gets ∫ Ñⱼ = A/6 > 0. The same displacement
//! field u = Σ Nᵢ uᵢ = Σ Ñᵢ ũᵢ is written in the transformed values
//!
//! ```text
//! ũ_c = u_c,   ũ_e = (u_e − α (u_a + u_b)) / (1 − 2α)   (a, b the ends of e),
//! ```
//!
//! so a slave node's condition is on ũⱼ ([`SlaveIntegrals::slave_basis`]):
//! an edge node follows the two corners of its edge besides its masters,
//! with the same diagonal D. That is still one condition per node, which
//! [`crate::coupled_static`] eliminates in the node's rotated basis; a
//! corner it follows may be under a condition itself. On a straight edge
//! the transformed position x̃ₑ is xₑ, so the gaps are unchanged.
//!
//! The 9-node quadrilateral's shape functions all integrate positively, so
//! it would not need the transformation; it takes it all the same, so that
//! an edge it shares with a 6-node triangle has one slave basis. Its centre
//! node keeps its own function. Master faces are never transformed.
//!
//! Why the transformation, not modified dual shape functions: the slave
//! side then stays a diagonal D in the transformed values, one condition per
//! node, which is what the active set and the rotated-basis elimination of
//! linear contact work on; nothing else in the solve changes. Why α = 1/4:
//! every α in (0, ½) gives positive weights and passes the patch test; 1/4
//! gives all six nodes of a triangle the same weight A/6, as a linear
//! triangle gives its three A/3, so no node's condition is weaker than
//! another's. The papers' own choice of α could not be checked: no openly
//! accessible copy was found.
//!
//! The overlap integrands reach degree 4 on linear and 6-node faces, which
//! the degree-5 triangle rule integrates exactly; a 9-node parallelogram's
//! biquadratic functions reach degree 8 and take a collapsed Gauss rule. A
//! 9-node face that is no parallelogram has a bilinear map, so its shape
//! functions are no polynomials over the plane and no fixed rule is exact:
//! its overlaps are split until the integrals agree to round-off
//! ([`adaptive`]), which keeps the patch test on distorted faces too.
//!
//! Ties ([`mortar_weights`]) keep linear faces: on quadratic elements they
//! use the node-to-surface projection ([`crate::tie`]) until their rows
//! follow the transformed basis (KOF-317, which can build on
//! [`mortar_integrals`] as contact does).
//!
//! References: B. I. Wohlmuth, "A mortar finite element method using dual
//! spaces for the Lagrange multiplier", SIAM J. Numer. Anal. 38 (2000)
//! 989–1012; M. A. Puso, "A 3D mortar method for solid mechanics", IJNME 59
//! (2004) 315–336; R. Pinto Carvalho, A. M. Couto Carneiro, F. M. Andrade
//! Pires, A. Popp, "An efficient contact algorithm for rigid/deformable
//! interaction based on the dual mortar method", Comput. Mech. (2022),
//! <https://arxiv.org/abs/2201.01165> (§4.3, the transformed basis; §5, the
//! averaged nodal normal); M. Mayr, A. Popp, "Scalable computational kernels
//! for mortar finite element methods", preprint (2022),
//! <https://arxiv.org/abs/2202.03933> (§2.2, the normal field on the slave
//! side); M. Faraji, A. Seitz, C. Meier, W. A. Wall, "A mortar finite
//! element formulation for large deformation lubricated contact problems
//! with smooth transition between mixed, elasto-hydrodynamic and full
//! hydrodynamic lubrication", preprint (2022),
//! <https://arxiv.org/abs/2201.01095> (eq. 56, the biorthogonality the basis
//! over the covered part is derived from). The coefficient α above and that
//! basis are derived here from the biorthogonality condition; A. Popp, A.
//! Seitz, M. W. Gee, W. A. Wall, CMAME 264 (2013), and M. Cichosz, M.
//! Bischoff, CMAME 200 (2011), construct the same basis for faces that
//! project only in part, and are not openly available.

use crate::extremum::largest;
use std::collections::{BTreeMap, HashMap};

use crate::count::count_as_f64;
use crate::error::FemError;
use crate::grid::SpatialGrid;

/// One element face on a tied or contact surface: its corner nodes in cyclic
/// order (3 or 4), their positions, and the centroid of the element it
/// bounds (to orient its normal outwards — the face lists of the elements
/// are not consistently wound). A second-order face adds the node of each
/// edge, edge i running from corner i to corner i + 1, then a
/// quadrilateral's centre node: a 6-node triangle or a 9-node
/// quadrilateral. Its edge nodes must lie at the edge midpoints and a
/// quadrilateral's centre node at the mean of its corners (straight-sided,
/// as [`crate::TetMesh::with_order`] places them).
#[derive(Debug, Clone)]
pub struct MortarFace {
    pub nodes: Vec<usize>,
    pub points: Vec<[f64; 3]>,
    pub element_centroid: [f64; 3],
    /// The second-order nodes, empty on a linear face.
    pub second_order: Vec<usize>,
    pub second_order_points: Vec<[f64; 3]>,
}

impl MortarFace {
    /// A linear face: corners only.
    #[must_use]
    pub fn linear(nodes: Vec<usize>, points: Vec<[f64; 3]>, element_centroid: [f64; 3]) -> Self {
        Self {
            nodes,
            points,
            element_centroid,
            second_order: Vec::new(),
            second_order_points: Vec::new(),
        }
    }
}

/// The weights of one slave node, and how much of its multiplier support the
/// master surface covers (1 = all of it).
#[derive(Debug, Clone, PartialEq)]
pub struct MortarRow {
    pub slave: usize,
    pub masters: Vec<usize>,
    pub weights: Vec<f64>,
    pub coverage: f64,
}

/// The mortar integrals of one slave node j over the master surface, with
/// ψⱼ its dual basis function and Nₖ the master shape functions:
///
/// ```text
/// Mⱼₖ = ∫ ψⱼ Nₖ dΓ,   Dⱼⱼ = Σₖ Mⱼₖ = ∫ ψⱼ dΓ,   g̃ⱼ = nⱼ · (Σₖ Mⱼₖ xₖ − Dⱼⱼ xⱼ),
/// ```
///
/// integrated over the part of the slave surface the master covers. The dual
/// basis is biorthogonal over that part, so D is diagonal, and Dⱼⱼ, the row
/// sum of M, is ∫ Ñⱼ over it: a rigid motion of both sides opens no gap. The
/// weighted gap g̃ⱼ measures the master surface from xⱼ along nⱼ, the average
/// of the normals of the slave faces around the node weighted by its share
/// of each (an averaged nodal normal, Pinto Carvalho et al. 2022, §5); it is
/// positive where the surfaces are apart.
#[derive(Debug, Clone, PartialEq)]
pub struct SlaveIntegrals {
    pub slave: usize,
    /// Dⱼⱼ.
    pub diagonal: f64,
    pub masters: Vec<usize>,
    /// Mⱼₖ for each of `masters`.
    pub coupling: Vec<f64>,
    /// How much of the node's multiplier support the master covers (1 = all
    /// of it).
    pub coverage: f64,
    /// Unit outward normal of the slave surface at the node.
    pub normal: [f64; 3],
    /// g̃ⱼ, with xⱼ the node's position in its slave basis,
    /// x̃ⱼ = Σᵢ τⱼᵢ xᵢ over [`SlaveIntegrals::slave_basis`].
    pub weighted_gap: f64,
    /// τⱼ: the slave displacement ψⱼ acts on, ũⱼ = Σᵢ τⱼᵢ uᵢ, the node itself
    /// first and the rest by node. Just (j, 1) on a linear face, at a corner
    /// and at a quadrilateral's centre node; an edge node e of
    /// a second-order face between corners a and b has
    /// `ũₑ = (uₑ − α (uₐ + u_b)) / (1 − 2α)` (see the module notes).
    pub slave_basis: Vec<(usize, f64)>,
    /// Column j of the inverse map u = Q ũ: how ũⱼ spreads onto the nodes,
    /// the node itself first. A nodal force r on the slave surface does the
    /// work r̃ⱼ = Σᵢ Qᵢⱼ rᵢ against ũⱼ, so the multiplier of node j is
    /// nⱼ · r̃ⱼ / Dⱼⱼ. Just (j, 1) on a linear face and at a centre node; at
    /// a corner c of second-order faces (c, 1) and (e, α) for every slave
    /// edge node e at c; at an edge node (e, 1 − 2α).
    pub slave_spread: Vec<(usize, f64)>,
}

/// Faces whose normals are less opposed than this are not treated as facing
/// each other across the tie (e.g. the far wall of a cylinder seen through
/// the bore).
const FACING: f64 = -0.3;

/// A slave node is tied, or held by linear contact, only where the master
/// surface covers at least this much of its multiplier support. Both
/// eliminate the node by its weights D⁻¹M, which carry the master from the
/// covered part of the node's faces to the node: from a sliver at the
/// ragged edge of a partial contact they would grow without bound.
const MIN_COVERAGE: f64 = 0.5;

type Point2 = [f64; 2];

/// A face with its outward normal and an orthonormal frame in its plane.
struct FaceFrame<'a> {
    face: &'a MortarFace,
    kind: FaceKind,
    /// The face's corners, then its second-order nodes, and their positions.
    nodes: Vec<usize>,
    points: Vec<[f64; 3]>,
    centroid: [f64; 3],
    normal: [f64; 3],
    axis_u: [f64; 3],
    axis_v: [f64; 3],
    radius: f64,
}

/// The shape-function set of a face.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum FaceKind {
    /// 3-node triangle, linear.
    Tri3,
    /// 4-node quadrilateral, bilinear.
    Quad4,
    /// 6-node triangle, quadratic.
    Tri6,
    /// 9-node quadrilateral, biquadratic.
    Quad9,
}

impl FaceKind {
    fn is_second_order(self) -> bool {
        matches!(self, Self::Tri6 | Self::Quad9)
    }

    fn of(face: &MortarFace) -> Result<Self, FemError> {
        let corners = face.points.len();
        let kind = match (corners, face.second_order.len()) {
            (3, 0) => Some(Self::Tri3),
            (4, 0) => Some(Self::Quad4),
            (3, 3) => Some(Self::Tri6),
            (4, 5) => Some(Self::Quad9),
            _ => None,
        };
        match kind {
            Some(kind)
                if face.nodes.len() == corners
                    && face.second_order_points.len() == face.second_order.len() =>
            {
                Ok(kind)
            }
            _ => Err(FemError::Tie {
                reason: format!(
                    "a mortar face needs 3 or 4 corners with as many points, and none or one \
                     second-order node per edge (and a quadrilateral's centre) with as many \
                     points; got {} corners, {} corner points, {} second-order nodes and {} \
                     second-order points",
                    face.nodes.len(),
                    corners,
                    face.second_order.len(),
                    face.second_order_points.len()
                ),
            }),
        }
    }
}

/// Refuse a second-order face that is not straight-sided: its edge nodes off
/// the edge midpoints, or a quadrilateral's centre node off the corners'
/// mean, by more than round-off of the face's size. Its integrals are taken
/// over the flat face its corners span.
fn check_straight(face: &MortarFace, radius: f64) -> Result<(), FemError> {
    let count = face.points.len();
    let expected = (0..count)
        .map(|edge| {
            let [first, second] = [face.points[edge], face.points[(edge + 1) % count]];
            scale(add(first, second), 0.5)
        })
        .chain((count == 4).then(|| average(&face.points)));
    for ((&node, &point), expected) in face
        .second_order
        .iter()
        .zip(&face.second_order_points)
        .zip(expected)
    {
        if norm(sub(point, expected)) > 1e-9 * radius {
            return Err(FemError::Tie {
                reason: format!(
                    "second-order node {node} of the face of corners {:?} is not where a \
                     straight-sided face has it: the mortar integrals take second-order faces \
                     straight, with their edge nodes at the edge midpoints",
                    face.nodes
                ),
            });
        }
    }
    Ok(())
}

fn frame_of(face: &MortarFace) -> Result<FaceFrame<'_>, FemError> {
    let kind = FaceKind::of(face)?;
    let count = face.points.len();
    let centroid = average(&face.points);
    // Newell's normal: robust for a slightly warped quadrilateral.
    let mut normal = [0.0; 3];
    for (index, point) in face.points.iter().enumerate() {
        let next = face.points[(index + 1) % count];
        normal[0] += (point[1] - next[1]) * (point[2] + next[2]);
        normal[1] += (point[2] - next[2]) * (point[0] + next[0]);
        normal[2] += (point[0] - next[0]) * (point[1] + next[1]);
    }
    let length = norm(normal);
    if !(length.is_finite() && length > 0.0) {
        return Err(FemError::Tie {
            reason: format!(
                "the face of nodes {:?} on a tied surface has zero area",
                face.nodes
            ),
        });
    }
    normal = scale(normal, 1.0 / length);
    if dot(normal, sub(centroid, face.element_centroid)) < 0.0 {
        normal = scale(normal, -1.0);
    }
    let edge = sub(face.points[1], face.points[0]);
    let axis_u = unit(sub(edge, scale(normal, dot(edge, normal))));
    let axis_v = cross(normal, axis_u);
    let radius = largest(
        0.0,
        face.points.iter().map(|&point| norm(sub(point, centroid))),
    );
    check_straight(face, radius)?;
    Ok(FaceFrame {
        face,
        kind,
        nodes: face
            .nodes
            .iter()
            .chain(&face.second_order)
            .copied()
            .collect(),
        points: face
            .points
            .iter()
            .chain(&face.second_order_points)
            .copied()
            .collect(),
        centroid,
        normal,
        axis_u,
        axis_v,
        radius,
    })
}

/// A point projected into a frame's plane, as 2-D coordinates.
fn in_plane(frame: &FaceFrame<'_>, point: [f64; 3]) -> Point2 {
    let offset = sub(point, frame.centroid);
    [dot(offset, frame.axis_u), dot(offset, frame.axis_v)]
}

fn signed_area(polygon: &[Point2]) -> f64 {
    let mut twice = 0.0;
    for (index, point) in polygon.iter().enumerate() {
        let next = polygon[(index + 1) % polygon.len()];
        twice += point[0] * next[1] - next[0] * point[1];
    }
    twice / 2.0
}

/// Barycentric coordinates of the point `point` in the triangle of 2-D
/// `corners`; a point outside is not an error (round-off at a clipped edge),
/// its coordinates just extrapolate.
fn triangle_coordinates(corners: &[Point2], point: Point2) -> [f64; 3] {
    let [p0, p1, p2] = [corners[0], corners[1], corners[2]];
    let det = (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p2[0] - p0[0]) * (p1[1] - p0[1]);
    let l1 = ((point[0] - p0[0]) * (p2[1] - p0[1]) - (p2[0] - p0[0]) * (point[1] - p0[1])) / det;
    let l2 = ((p1[0] - p0[0]) * (point[1] - p0[1]) - (point[0] - p0[0]) * (p1[1] - p0[1])) / det;
    [1.0 - l1 - l2, l1, l2]
}

/// The coordinates (s, t) ∈ [0, 1]² of the point `point` in the bilinear
/// quadrilateral of 2-D `corners`, by Newton's method on its map; a point
/// outside extrapolates.
fn square_coordinates(corners: &[Point2], point: Point2) -> (f64, f64) {
    let quad = [corners[0], corners[1], corners[2], corners[3]];
    let (mut along_s, mut along_t) = (0.5, 0.5);
    for _ in 0..30 {
        let shape = bilinear(along_s, along_t);
        let mapped: [f64; 2] = std::array::from_fn(|axis| {
            (0..4)
                .map(|corner| shape[corner] * quad[corner][axis])
                .sum()
        });
        let [xs, xt, ys, yt] = bilinear_jacobian(&quad, along_s, along_t);
        let det = xs * yt - xt * ys;
        let (rx, ry) = (point[0] - mapped[0], point[1] - mapped[1]);
        let step_s = (yt * rx - xt * ry) / det;
        let step_t = (-ys * rx + xs * ry) / det;
        along_s += step_s;
        along_t += step_t;
        if step_s.abs() + step_t.abs() < 1e-14 {
            break;
        }
    }
    (along_s, along_t)
}

/// Shape-function values of a face of `kind` with 2-D `corners` at the
/// point `point` of their plane, in the face's node order (corners, then
/// second-order nodes).
fn shape_at(kind: FaceKind, corners: &[Point2], point: Point2) -> Vec<f64> {
    match kind {
        FaceKind::Tri3 => triangle_coordinates(corners, point).to_vec(),
        FaceKind::Tri6 => quadratic_triangle(triangle_coordinates(corners, point)).to_vec(),
        FaceKind::Quad4 => {
            let (along_s, along_t) = square_coordinates(corners, point);
            bilinear(along_s, along_t).to_vec()
        }
        FaceKind::Quad9 => {
            let (along_s, along_t) = square_coordinates(corners, point);
            biquadratic(along_s, along_t).to_vec()
        }
    }
}

/// The 6-node triangle's shape functions at barycentric coordinates L:
/// Lᵢ(2Lᵢ − 1) at corner i, 4LᵢLᵢ₊₁ on edge i.
fn quadratic_triangle(coordinates: [f64; 3]) -> [f64; 6] {
    let [l0, l1, l2] = coordinates;
    [
        l0 * (2.0 * l0 - 1.0),
        l1 * (2.0 * l1 - 1.0),
        l2 * (2.0 * l2 - 1.0),
        4.0 * l0 * l1,
        4.0 * l1 * l2,
        4.0 * l2 * l0,
    ]
}

/// The 9-node quadrilateral's shape functions at (s, t) ∈ [0, 1]²: products
/// of the 1-D quadratics, corners as [`bilinear`], then the edge nodes at
/// (½, 0), (1, ½), (½, 1), (0, ½) and the centre.
fn biquadratic(along_s: f64, along_t: f64) -> [f64; 9] {
    let line = |along: f64| {
        [
            (1.0 - along) * (1.0 - 2.0 * along),
            along * (2.0 * along - 1.0),
            4.0 * along * (1.0 - along),
        ]
    };
    let [s0, s1, sm] = line(along_s);
    let [t0, t1, tm] = line(along_t);
    [
        s0 * t0,
        s1 * t0,
        s1 * t1,
        s0 * t1,
        sm * t0,
        s1 * tm,
        sm * t1,
        s0 * tm,
        sm * tm,
    ]
}

/// The transformation of the 6-node triangle's slave basis (see the module
/// notes): the share α of each edge function a corner takes.
const ALPHA: f64 = 0.25;

/// The slave basis Ñ of a second-order face with `corners` corners from its
/// shape functions N (corners, edge nodes, a quadrilateral's centre), as the
/// module notes give it; the centre's is unchanged.
fn transformed(shape: &[f64], corners: usize) -> Vec<f64> {
    let mut out = shape.to_vec();
    for edge in 0..corners {
        let value = shape[corners + edge];
        out[corners + edge] = (1.0 - 2.0 * ALPHA) * value;
        out[edge] += ALPHA * value;
        out[(edge + 1) % corners] += ALPHA * value;
    }
    out
}

/// The slave basis of a face of `kind` at `point`: its shape functions,
/// transformed on a second-order face.
fn slave_shape_at(kind: FaceKind, corners: &[Point2], point: Point2) -> Vec<f64> {
    let shape = shape_at(kind, corners, point);
    if kind.is_second_order() {
        transformed(&shape, corners.len())
    } else {
        shape
    }
}

fn bilinear(along_s: f64, along_t: f64) -> [f64; 4] {
    [
        (1.0 - along_s) * (1.0 - along_t),
        along_s * (1.0 - along_t),
        along_s * along_t,
        (1.0 - along_s) * along_t,
    ]
}

/// ∂x/∂s, ∂x/∂t, ∂y/∂s, ∂y/∂t of a bilinear map.
fn bilinear_jacobian(corners: &[Point2; 4], along_s: f64, along_t: f64) -> [f64; 4] {
    let [p0, p1, p2, p3] = *corners;
    [
        (1.0 - along_t) * (p1[0] - p0[0]) + along_t * (p2[0] - p3[0]),
        (1.0 - along_s) * (p3[0] - p0[0]) + along_s * (p2[0] - p1[0]),
        (1.0 - along_t) * (p1[1] - p0[1]) + along_t * (p2[1] - p3[1]),
        (1.0 - along_s) * (p3[1] - p0[1]) + along_s * (p2[1] - p1[1]),
    ]
}

/// Gauss–Legendre points on [0, 1], three per direction (degree 5): exact
/// for the mass matrix of a bilinear quadrilateral, and of a biquadratic one
/// (degree 4 per direction, times the bilinear map's degree-1 Jacobian).
fn gauss_01() -> [(f64, f64); 3] {
    let offset = 0.15_f64.sqrt();
    [
        (0.5 - offset, 5.0 / 18.0),
        (0.5, 8.0 / 18.0),
        (0.5 + offset, 5.0 / 18.0),
    ]
}

/// The inverse of a symmetric positive semi-definite matrix (Gauss–Jordan
/// with partial pivoting); `None` where its determinant, the product of the
/// pivots, is not above the round-off of the product of its diagonal, which
/// bounds it (Hadamard's inequality).
fn covered_inverse(matrix: &[Vec<f64>]) -> Option<Vec<Vec<f64>>> {
    let size = matrix.len();
    let bound: f64 = (0..size).map(|index| matrix[index][index]).product();
    let mut determinant = 1.0;
    let mut work: Vec<Vec<f64>> = matrix
        .iter()
        .enumerate()
        .map(|(row, values)| {
            let mut extended = values.clone();
            extended.extend((0..size).map(|column| if row == column { 1.0 } else { 0.0 }));
            extended
        })
        .collect();
    for column in 0..size {
        let pivot = (column..size)
            .max_by(|&first, &second| {
                work[first][column]
                    .abs()
                    .total_cmp(&work[second][column].abs())
            })
            .unwrap_or(column);
        if pivot != column {
            work.swap(column, pivot);
            determinant = -determinant;
        }
        let lead = work[column][column];
        determinant *= lead;
        if lead == 0.0 || !lead.is_finite() {
            return None;
        }
        for value in &mut work[column] {
            *value /= lead;
        }
        let pivot_row = work[column].clone();
        for (row, values) in work.iter_mut().enumerate() {
            if row == column {
                continue;
            }
            let factor = values[column];
            for (value, &lead_value) in values.iter_mut().zip(&pivot_row) {
                *value -= factor * lead_value;
            }
        }
    }
    // Not above it, NaN included.
    if determinant.partial_cmp(&(f64::EPSILON * bound)) != Some(std::cmp::Ordering::Greater) {
        return None;
    }
    Some(work.into_iter().map(|row| row[size..].to_vec()).collect())
}

/// ∫ Ñⱼ over a whole slave face of `kind` (Ñ its slave basis), in its node
/// order.
fn basis_integrals(kind: FaceKind, corners: &[Point2]) -> Vec<f64> {
    match kind {
        FaceKind::Tri3 => vec![signed_area(corners).abs() / 3.0; 3],
        // Degree 2 in the barycentric coordinates: the degree-5 rule is exact.
        FaceKind::Tri6 => {
            let area = signed_area(corners).abs();
            let mut integrals = vec![0.0; 6];
            for [l0, l1, l2, weight] in DUNAVANT_7 {
                let shape = transformed(&quadratic_triangle([l0, l1, l2]), 3);
                for (integral, value) in integrals.iter_mut().zip(shape) {
                    *integral += weight * area * value;
                }
            }
            integrals
        }
        FaceKind::Quad4 | FaceKind::Quad9 => {
            let quad = [corners[0], corners[1], corners[2], corners[3]];
            let mut integrals = vec![0.0; if kind == FaceKind::Quad4 { 4 } else { 9 }];
            for (along_s, weight_s) in gauss_01() {
                for (along_t, weight_t) in gauss_01() {
                    let [xs, xt, ys, yt] = bilinear_jacobian(&quad, along_s, along_t);
                    let measure = weight_s * weight_t * (xs * yt - xt * ys).abs();
                    let shape = if kind == FaceKind::Quad4 {
                        bilinear(along_s, along_t).to_vec()
                    } else {
                        transformed(&biquadratic(along_s, along_t), 4)
                    };
                    for (integral, value) in integrals.iter_mut().zip(shape) {
                        *integral += measure * value;
                    }
                }
            }
            integrals
        }
    }
}

/// Sutherland–Hodgman: `subject` clipped by the convex, counter-clockwise
/// polygon `clip`.
fn clip_polygon(subject: &[Point2], clip: &[Point2]) -> Vec<Point2> {
    let mut output = subject.to_vec();
    for index in 0..clip.len() {
        if output.is_empty() {
            break;
        }
        let from_edge = clip[index];
        let to_edge = clip[(index + 1) % clip.len()];
        // Signed distance (times |b − a|) of a point from the clip edge's
        // line: ≥ 0 inside. The crossing is interpolated from these values,
        // which stay well defined when an edge of the subject runs along the
        // clip edge.
        let side = |point: Point2| {
            (to_edge[0] - from_edge[0]) * (point[1] - from_edge[1])
                - (to_edge[1] - from_edge[1]) * (point[0] - from_edge[0])
        };
        let crossing = |from: Point2, to: Point2| {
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
            if side(current) >= 0.0 {
                if side(previous) < 0.0 {
                    output.push(crossing(previous, current));
                }
                output.push(current);
            } else if side(previous) >= 0.0 {
                output.push(crossing(previous, current));
            }
        }
    }
    output
}

/// Dunavant's 7-point rule on a triangle (degree 5): barycentric points and
/// weights summing to one.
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

/// Gauss–Legendre points and weights on [0, 1], five (degree 9): the
/// standard rule on [−1, 1], ±0.906 179 845 938 664 0, ±0.538 469 310 105 683 1
/// and 0 with weights 0.236 926 885 056 189 1, 0.478 628 670 499 366 5 and
/// 128/225, mapped and halved.
const GAUSS_5: [(f64, f64); 5] = [
    (0.046_910_077_030_668, 0.118_463_442_528_094_5),
    (0.230_765_344_947_158_5, 0.239_314_335_249_683_2),
    (0.5, 64.0 / 225.0),
    (0.769_234_655_052_841_5, 0.239_314_335_249_683_2),
    (0.953_089_922_969_332, 0.118_463_442_528_094_5),
];

/// The collapsed (Duffy) product rule on a triangle from [`GAUSS_5`]:
/// barycentric points (1 − u, u(1 − v), uv) with weights 2u·wᵤ·wᵥ summing to
/// one. Exact to degree 8: the overlap integrand of a 9-node face, a
/// biquadratic dual function times a biquadratic master function.
fn collapsed_rule() -> Vec<[f64; 4]> {
    let mut rule = Vec::with_capacity(GAUSS_5.len() * GAUSS_5.len());
    for (along_u, weight_u) in GAUSS_5 {
        for (along_v, weight_v) in GAUSS_5 {
            rule.push([
                1.0 - along_u,
                along_u * (1.0 - along_v),
                along_u * along_v,
                2.0 * along_u * weight_u * weight_v,
            ]);
        }
    }
    rule
}

/// Whether a face of `kind` with 2-D `corners` is a 9-node quadrilateral that
/// is no parallelogram: its bilinear map has a twist c₀ − c₁ + c₂ − c₃ beyond
/// round-off of `size`.
fn twisted(kind: FaceKind, corners: &[Point2], size: f64) -> bool {
    kind == FaceKind::Quad9
        && (0..2).any(|axis| {
            (corners[0][axis] - corners[1][axis] + corners[2][axis] - corners[3][axis]).abs()
                > 1e-12 * size
        })
}

/// The rounded operations in one term of [`sampled`]: the weight times the
/// area times Ñᵢ times a column's function, each a product of 1-D quadratics
/// at coordinates a Newton inversion of the bilinear map gives to a few ε.
const TERM_ROUNDINGS: f64 = 16.0;

/// Deepest split of an overlap triangle in [`adaptive`]: 4⁸ pieces.
const ADAPTIVE_DEPTH: usize = 8;

/// The slave basis Ñᵢ of `slave` and the shape functions of `master`
/// (corners `master_corners` in the slave's plane) at `point`, or None
/// where the faces are more than `gap_limit` apart there.
fn sample(
    slave: &SlaveFace,
    master: &FaceFrame<'_>,
    master_corners: &[Point2],
    gap_limit: f64,
    point: Point2,
) -> Option<Sample> {
    let shape = shape_at(slave.kind, &slave.corners, point);
    let slave_shape = if slave.kind.is_second_order() {
        slave_shape_at(slave.kind, &slave.corners, point)
    } else {
        shape.clone()
    };
    let master_shape = shape_at(master.kind, master_corners, point);
    let on_slave = combine(&slave.points, &shape);
    let on_master = combine(&master.points, &master_shape);
    if norm(sub(on_master, on_slave)) > gap_limit {
        return None;
    }
    Some(Sample {
        slave: slave_shape,
        master: master_shape,
    })
}

/// The slave basis and the master functions at one point of an overlap.
struct Sample {
    /// Ñᵢ for each slave node.
    slave: Vec<f64>,
    /// N̂ₖ for each master node.
    master: Vec<f64>,
}

impl Sample {
    /// The functions each Ñᵢ is integrated against: N̂ₖ for each master
    /// node, Ñₗ for each slave node, and 1.
    fn columns(&self) -> impl Iterator<Item = f64> + '_ {
        self.master
            .iter()
            .chain(&self.slave)
            .copied()
            .chain(std::iter::once(1.0))
    }

    /// The scale of each column's round-off, as [`Sample::columns`] orders
    /// them. A shape function taken at coordinates known to a few ε is
    /// known to a few ε of the face's functions there, Σ |Nₗ|, however
    /// small its own value.
    fn column_scales(&self) -> impl Iterator<Item = f64> + '_ {
        let master: f64 = self.master.iter().map(|value| value.abs()).sum();
        let slave = self.slave_scale();
        std::iter::repeat_n(master, self.master.len())
            .chain(std::iter::repeat_n(slave, self.slave.len()))
            .chain(std::iter::once(1.0))
    }

    /// Σ |Ñₗ|: the scale of each Ñᵢ's round-off (see
    /// [`Sample::column_scales`]).
    fn slave_scale(&self) -> f64 {
        self.slave.iter().map(|value| value.abs()).sum()
    }
}

/// ∫ Ñᵢ times each of [`Sample::columns`] over `triangle` of `area` by the
/// collapsed rule, row-major over the slave nodes, `width` columns a row,
/// into `values`, and the integral of the magnitudes of its terms into
/// `magnitudes` (the scale of its round-off); `at` samples the functions at
/// a point.
fn sampled(
    at: &impl Fn(Point2) -> Option<Sample>,
    (triangle, area): ([Point2; 3], f64),
    width: usize,
    values: &mut Vec<f64>,
    magnitudes: &mut Vec<f64>,
) {
    let [p0, p1, p2] = triangle;
    values.clear();
    magnitudes.clear();
    for [l0, l1, l2, weight] in collapsed_rule() {
        let point = [
            l0 * p0[0] + l1 * p1[0] + l2 * p2[0],
            l0 * p0[1] + l1 * p1[1] + l2 * p2[1],
        ];
        let Some(sample) = at(point) else {
            continue;
        };
        if values.is_empty() {
            values.resize(sample.slave.len() * width, 0.0);
            magnitudes.resize(sample.slave.len() * width, 0.0);
        }
        let measure = weight * area;
        let slave_scale = sample.slave_scale();
        for (row, &value) in sample.slave.iter().enumerate() {
            for (column, (other, scale)) in sample.columns().zip(sample.column_scales()).enumerate()
            {
                values[row * width + column] += measure * value * other;
                magnitudes[row * width + column] += measure * slave_scale * scale;
            }
        }
    }
}

/// Element-wise `sum += part`, growing `sum` to fit.
fn accumulate_into(sum: &mut Vec<f64>, part: &[f64]) {
    if sum.len() < part.len() {
        sum.resize(part.len(), 0.0);
    }
    for (total, value) in sum.iter_mut().zip(part) {
        *total += value;
    }
}

/// [`sampled`]'s integrals over `triangle` of `area` to round-off: the collapsed rule over
/// it and over its four midpoint children until every entry agrees to the
/// round-off of its sum, splitting where it does not. None when a piece
/// [`ADAPTIVE_DEPTH`] deep still disagrees. Each child has a quarter of the
/// area exactly; recomputed from a tiny piece's corners, the area would lose
/// digits to their coordinates and keep the halves from agreeing.
fn adaptive(
    at: &impl Fn(Point2) -> Option<Sample>,
    (triangle, area): ([Point2; 3], f64),
    width: usize,
    depth: usize,
) -> Option<Vec<f64>> {
    let [p0, p1, p2] = triangle;
    let mid = |first: Point2, second: Point2| {
        [
            f64::midpoint(first[0], second[0]),
            f64::midpoint(first[1], second[1]),
        ]
    };
    let [m01, m12, m20] = [mid(p0, p1), mid(p1, p2), mid(p2, p0)];
    let children = [
        [p0, m01, m20],
        [m01, p1, m12],
        [m20, m12, p2],
        [m01, m12, m20],
    ];
    let (mut whole, mut whole_magnitude) = (Vec::new(), Vec::new());
    sampled(
        at,
        (triangle, area),
        width,
        &mut whole,
        &mut whole_magnitude,
    );
    let (mut parts, mut magnitude) = (Vec::new(), Vec::new());
    let (mut piece, mut piece_magnitude) = (Vec::new(), Vec::new());
    for child in children {
        sampled(
            at,
            (child, area / 4.0),
            width,
            &mut piece,
            &mut piece_magnitude,
        );
        accumulate_into(&mut parts, &piece);
        accumulate_into(&mut magnitude, &piece_magnitude);
    }
    accumulate_into(&mut whole, &vec![0.0; parts.len()]);
    // A sum of n terms, each rounded TERM_ROUNDINGS times, carries up to
    // n·TERM_ROUNDINGS·ε of their magnitude in round-off.
    let terms = count_as_f64(4 * collapsed_rule().len());
    let agree = whole
        .iter()
        .zip(&parts)
        .zip(&magnitude)
        .all(|((first, second), scale)| {
            (first - second).abs() <= terms * TERM_ROUNDINGS * f64::EPSILON * scale
        });
    if agree {
        return Some(parts);
    }
    if depth == ADAPTIVE_DEPTH {
        return None;
    }
    let mut total: Vec<f64> = Vec::new();
    for child in children {
        accumulate_into(
            &mut total,
            &adaptive(at, (child, area / 4.0), width, depth + 1)?,
        );
    }
    Some(total)
}

/// The master faces with their frames, binned for the ring search around a
/// slave face.
struct MasterSurface<'a> {
    frames: Vec<FaceFrame<'a>>,
    grid: SpatialGrid,
    cell: f64,
    max_radius: f64,
    /// Rings needed to reach every master from anywhere near the surface.
    max_ring: i64,
}

impl<'a> MasterSurface<'a> {
    fn new(master_faces: &'a [MortarFace], slave_faces: &[MortarFace]) -> Result<Self, FemError> {
        let frames = master_faces
            .iter()
            .map(frame_of)
            .collect::<Result<Vec<_>, _>>()?;
        let max_radius = largest(0.0, frames.iter().map(|master| master.radius));
        let cell = (2.0 * max_radius).max(1e-9);
        let grid = SpatialGrid::new(0..frames.len(), |index| frames[index].centroid, cell)
            .map_err(|error| FemError::Contact {
                reason: error.to_string(),
            })?;
        let mut low = [f64::INFINITY; 3];
        let mut high = [f64::NEG_INFINITY; 3];
        for face in master_faces.iter().chain(slave_faces) {
            for point in &face.points {
                for axis in 0..3 {
                    low[axis] = low[axis].min(point[axis]);
                    high[axis] = high[axis].max(point[axis]);
                }
            }
        }
        #[allow(
            clippy::cast_possible_truncation,
            reason = "the ring count of a finite model fits in i64"
        )]
        let max_ring = if frames.is_empty() {
            -1
        } else {
            (norm(sub(high, low)) / cell).ceil() as i64 + 2
        };
        Ok(Self {
            frames,
            grid,
            cell,
            max_radius,
            max_ring,
        })
    }

    /// The master faces near enough to overlap `slave` — within the search
    /// reach, or for a full-surface tie (infinite `limit`) within one face
    /// size of the nearest — and the gap beyond which a quadrature point
    /// does not count.
    fn nearby(&self, slave: &FaceFrame<'_>, limit: f64) -> (Vec<usize>, f64) {
        let mut nearby: Vec<usize> = Vec::new();
        let mut nearest = f64::INFINITY;
        let reach = if limit.is_finite() {
            limit + slave.radius + self.max_radius
        } else {
            f64::INFINITY
        };
        for ring in 0..=self.max_ring {
            for index in self.grid.candidates(slave.centroid, ring, ring) {
                let master = &self.frames[index];
                if dot(master.normal, slave.normal) > FACING {
                    continue;
                }
                let gap = norm(sub(master.centroid, slave.centroid));
                if gap > reach {
                    continue;
                }
                nearby.push(index);
                nearest = nearest.min(gap);
            }
            // Every master not yet scanned is at least this far away.
            #[allow(
                clippy::cast_precision_loss,
                reason = "rings follow the surfaces' extent, not the mesh size; a search that ends scans far fewer than 2^53"
            )]
            let scanned = ring as f64 * self.cell - self.max_radius;
            if scanned > reach || scanned > nearest + 2.0 * (slave.radius + self.max_radius) {
                break;
            }
        }
        let gap_limit = if limit.is_finite() {
            limit
        } else {
            nearest + slave.radius + self.max_radius
        };
        (nearby, gap_limit)
    }
}

/// A slave face counter-clockwise in its own frame, which the clipping
/// relies on.
struct SlaveFace {
    kind: FaceKind,
    corners: Vec<Point2>,
    /// Corners, then second-order nodes.
    nodes: Vec<usize>,
    points: Vec<[f64; 3]>,
}

/// A slave face's integrals over the part of it the master surface covers:
/// E = ∫ Ñᵢ Ñₗ, ∫ Ñᵢ, and Sᵢₖ = ∫ Ñᵢ N̂ₖ for each master face that covers
/// some of it, with that face's nodes.
struct Covered {
    mass: Vec<Vec<f64>>,
    integral: Vec<f64>,
    couplings: Vec<(Vec<usize>, Vec<Vec<f64>>)>,
}

impl Covered {
    fn new(count: usize) -> Self {
        Self {
            mass: vec![vec![0.0; count]; count],
            integral: vec![0.0; count],
            couplings: Vec::new(),
        }
    }

    /// Add one master face's overlap, its integrals row-major as
    /// [`overlap_integrals`] gives them.
    fn add(&mut self, master_nodes: &[usize], values: &[f64]) {
        let count = self.integral.len();
        let width = master_nodes.len() + count + 1;
        let mut coupling = Vec::with_capacity(count);
        for (row, line) in values.chunks(width).enumerate() {
            coupling.push(line[..master_nodes.len()].to_vec());
            for (column, value) in line[master_nodes.len()..master_nodes.len() + count]
                .iter()
                .enumerate()
            {
                self.mass[row][column] += value;
            }
            self.integral[row] += line[width - 1];
        }
        self.couplings.push((master_nodes.to_vec(), coupling));
    }

    /// The dual basis ψⱼ = Σᵢ Aⱼᵢ Ñᵢ biorthogonal over the covered part,
    /// ∫ ψⱼ Ñᵢ = δⱼᵢ ∫ Ñⱼ there: A = D·E⁻¹ with D = diag(∫ Ñⱼ) over that
    /// part. Over a whole face it is the basis biorthogonal over the face,
    /// ψⱼ = 3Nⱼ − Nₖ − Nₗ on a linear triangle. `None` where the part is one
    /// rounding cannot tell from a segment or a point (E singular to
    /// round-off): it carries no multiplier per node, and its integrals
    /// vanish with its area.
    fn dual_basis(&self) -> Option<Vec<Vec<f64>>> {
        let inverse = covered_inverse(&self.mass)?;
        Some(
            inverse
                .iter()
                .zip(&self.integral)
                .map(|(row, &integral)| row.iter().map(|&value| integral * value).collect())
                .collect(),
        )
    }
}

/// ∫ Ñᵢ times each of [`Sample::columns`] over the overlap of `slave` with
/// `master`, both in the slave frame, at quadrature points within
/// `gap_limit` across: row-major, a row per slave node. `None` where they
/// do not overlap.
fn overlap_integrals(
    slave: &SlaveFace,
    slave_radius: f64,
    master: &FaceFrame<'_>,
    master_corners: &[Point2],
    gap_limit: f64,
) -> Result<Option<Vec<f64>>, FemError> {
    let mut clip = master_corners.to_vec();
    if signed_area(&clip) < 0.0 {
        clip.reverse();
    }
    let overlap = clip_polygon(&slave.corners, &clip);
    if overlap.len() < 3 || signed_area(&overlap).abs() < 1e-14 * slave_radius.powi(2) {
        return Ok(None);
    }
    let width = master.nodes.len() + slave.nodes.len() + 1;
    let at = |point: Point2| sample(slave, master, master_corners, gap_limit, point);
    // A 9-node face that is no parallelogram has a bilinear map, so its
    // shape functions are no polynomials over the plane and no fixed rule
    // integrates them exactly: those overlaps are integrated adaptively.
    if twisted(slave.kind, &slave.corners, slave_radius)
        || twisted(master.kind, master_corners, slave_radius)
    {
        let mut total = vec![0.0; slave.nodes.len() * width];
        for corner in 1..overlap.len() - 1 {
            let triangle = [overlap[0], overlap[corner], overlap[corner + 1]];
            let area = signed_area(&triangle).abs();
            let part = adaptive(&at, (triangle, area), width, 0).ok_or_else(|| FemError::Tie {
                reason: format!(
                    "the mortar integrals over the overlap of the slave face of nodes {:?} with \
                     the master face of nodes {:?} did not converge",
                    slave.nodes, master.nodes
                ),
            })?;
            for (sum, value) in total.iter_mut().zip(part) {
                *sum += value;
            }
        }
        return Ok(Some(total));
    }
    // Degree 5 holds the products of linear, bilinear and 6-node
    // functions (at most degree 4); a 9-node parallelogram's reach
    // degree 8.
    let collapsed;
    let rule: &[[f64; 4]] = if slave.kind == FaceKind::Quad9 || master.kind == FaceKind::Quad9 {
        collapsed = collapsed_rule();
        &collapsed
    } else {
        &DUNAVANT_7
    };
    let mut total = vec![0.0; slave.nodes.len() * width];
    for corner in 1..overlap.len() - 1 {
        let [p0, p1, p2] = [overlap[0], overlap[corner], overlap[corner + 1]];
        let area = signed_area(&[p0, p1, p2]).abs();
        for &[l0, l1, l2, weight] in rule {
            let quadrature = [
                l0 * p0[0] + l1 * p1[0] + l2 * p2[0],
                l0 * p0[1] + l1 * p1[1] + l2 * p2[1],
            ];
            let Some(sample) = at(quadrature) else {
                continue;
            };
            let measure = weight * area;
            for (row, &value) in sample.slave.iter().enumerate() {
                for (column, other) in sample.columns().enumerate() {
                    total[row * width + column] += measure * value * other;
                }
            }
        }
    }
    Ok(Some(total))
}

/// Running sums of the mortar integrals: ∫ ψⱼ Nₖ per slave node j and master
/// node k, ∫ Ñⱼ over the slave faces, the slave face normals weighted by
/// ∫ Ñⱼ, every node's position, and the slave basis τ and its inverse's
/// columns Q of every corner and edge node of a second-order slave face.
#[derive(Default)]
struct MortarSums {
    coupling: BTreeMap<usize, BTreeMap<usize, f64>>,
    integral_of: BTreeMap<usize, f64>,
    normal_of: BTreeMap<usize, [f64; 3]>,
    position_of: HashMap<usize, [f64; 3]>,
    basis_of: BTreeMap<usize, Vec<(usize, f64)>>,
    spread_of: BTreeMap<usize, BTreeMap<usize, f64>>,
}

impl MortarSums {
    /// Mⱼₖ += Σᵢ Aⱼᵢ Sᵢₖ over a slave face's `covered` part, `nodes` its
    /// nodes, A its dual basis there.
    fn add_covered(&mut self, nodes: &[usize], covered: &Covered) {
        let Some(basis) = covered.dual_basis() else {
            return;
        };
        for (masters, coupling) in &covered.couplings {
            for (coefficients, &slave_node) in basis.iter().zip(nodes) {
                let row = self.coupling.entry(slave_node).or_default();
                for (column, &master_node) in masters.iter().enumerate() {
                    let value: f64 = coefficients
                        .iter()
                        .zip(coupling)
                        .map(|(coefficient, line)| coefficient * line[column])
                        .sum();
                    *row.entry(master_node).or_default() += value;
                }
            }
        }
    }

    /// The slave basis of a second-order face's corner and edge nodes (see
    /// [`SlaveIntegrals::slave_basis`] and [`SlaveIntegrals::slave_spread`]):
    /// edge node i between corners i and i + 1.
    fn add_transformation(&mut self, corners: &[usize], edges: &[usize]) {
        let keep = 1.0 - 2.0 * ALPHA;
        for (index, &edge) in edges.iter().enumerate() {
            let mut ends = [corners[index], corners[(index + 1) % corners.len()]];
            ends.sort_unstable();
            self.basis_of.insert(
                edge,
                vec![
                    (edge, 1.0 / keep),
                    (ends[0], -ALPHA / keep),
                    (ends[1], -ALPHA / keep),
                ],
            );
            self.spread_of.entry(edge).or_default().insert(edge, keep);
            for end in ends {
                let spread = self.spread_of.entry(end).or_default();
                spread.insert(end, 1.0);
                spread.insert(edge, ALPHA);
            }
        }
    }

    /// The position of a node of a slave or master face in `positions`;
    /// every one was recorded before the integrals were summed.
    fn position(positions: &HashMap<usize, [f64; 3]>, node: usize) -> Result<[f64; 3], FemError> {
        positions.get(&node).copied().ok_or_else(|| FemError::Tie {
            reason: format!("node {node} of the mortar integrals has no position (internal error)"),
        })
    }

    /// The integrals of every slave node the master surface covers enough
    /// of.
    fn into_integrals(self) -> Result<Vec<SlaveIntegrals>, FemError> {
        let mut nodes = Vec::with_capacity(self.coupling.len());
        for (slave, row) in self.coupling {
            let diagonal: f64 = row.values().sum();
            let full = self.integral_of.get(&slave).copied().unwrap_or(0.0);
            if !(full > 0.0 && diagonal.is_finite()) {
                return Err(FemError::Tie {
                    reason: format!(
                        "the mortar integrals of node {slave} are not finite — a degenerate face \
                         on the tied surface?"
                    ),
                });
            }
            let coverage = diagonal / full;
            if coverage < MIN_COVERAGE {
                continue;
            }
            let normal = unit(self.normal_of.get(&slave).copied().unwrap_or_default());
            let slave_basis = self
                .basis_of
                .get(&slave)
                .cloned()
                .unwrap_or_else(|| vec![(slave, 1.0)]);
            let slave_spread = self.spread_of.get(&slave).map_or_else(
                || vec![(slave, 1.0)],
                |spread| {
                    let mut terms = vec![(slave, spread[&slave])];
                    terms.extend(
                        spread
                            .iter()
                            .filter(|&(&node, _)| node != slave)
                            .map(|(&node, &value)| (node, value)),
                    );
                    terms
                },
            );
            let mut own = [0.0; 3];
            for &(node, coefficient) in &slave_basis {
                own = add(
                    own,
                    scale(Self::position(&self.position_of, node)?, coefficient),
                );
            }
            let mut followed = scale(own, -diagonal);
            for (&master, &value) in &row {
                followed = add(
                    followed,
                    scale(Self::position(&self.position_of, master)?, value),
                );
            }
            let (masters, coupling) = row.into_iter().unzip();
            nodes.push(SlaveIntegrals {
                slave,
                diagonal,
                masters,
                coupling,
                coverage,
                normal,
                weighted_gap: dot(normal, followed),
                slave_basis,
                slave_spread,
            });
        }
        Ok(nodes)
    }
}

impl SlaveIntegrals {
    /// The tie weights D⁻¹M, without the round-off terms of a master the
    /// node barely reaches, summing to one.
    fn into_row(self) -> MortarRow {
        let total = self.diagonal;
        let (masters, mut weights): (Vec<usize>, Vec<f64>) = self
            .masters
            .into_iter()
            .zip(self.coupling)
            .map(|(master, value)| (master, value / total))
            .filter(|&(_, weight)| weight.abs() >= 1e-12)
            .unzip();
        let sum: f64 = weights.iter().sum();
        for weight in &mut weights {
            *weight /= sum;
        }
        MortarRow {
            slave: self.slave,
            masters,
            weights,
            coverage: self.coverage,
        }
    }
}

/// Mortar weights of every slave node on the slave faces, over the master
/// faces within `limit` of them (infinity for the whole surface), sorted by
/// slave node: D⁻¹M of [`mortar_integrals`]. A node whose multiplier support
/// the master surface covers less than half of gets no row.
///
/// # Errors
/// As [`mortar_integrals`], and [`FemError::Tie`] for a second-order face:
/// a tie on quadratic elements keeps the node-to-surface projection
/// ([`crate::tie`]) until its rows follow the transformed slave basis
/// (KOF-317).
pub fn mortar_weights(
    slave_faces: &[MortarFace],
    master_faces: &[MortarFace],
    limit: f64,
) -> Result<Vec<MortarRow>, FemError> {
    if let Some(face) = slave_faces
        .iter()
        .chain(master_faces)
        .find(|face| !face.second_order.is_empty())
    {
        return Err(FemError::Tie {
            reason: format!(
                "the face of corners {:?} is a second-order face: mortar tie weights are taken \
                 over linear faces only; a tie on quadratic elements uses the node-to-surface \
                 projection",
                face.nodes
            ),
        });
    }
    Ok(mortar_integrals(slave_faces, master_faces, limit)?
        .into_iter()
        .map(SlaveIntegrals::into_row)
        .collect())
}

/// A slave face in its own frame, its corners counter-clockwise there, with
/// each node's ∫ Ñⱼ over it.
struct OrientedSlave<'a> {
    frame: FaceFrame<'a>,
    corners: Vec<Point2>,
    corner_nodes: Vec<usize>,
    second_nodes: Vec<usize>,
    /// The corner nodes, then the second-order ones.
    nodes: Vec<usize>,
    points: Vec<[f64; 3]>,
    integrals: Vec<f64>,
}

impl<'a> OrientedSlave<'a> {
    fn of(original: &'a MortarFace) -> Result<Self, FemError> {
        let frame = frame_of(original)?;
        let mut corners: Vec<Point2> = original
            .points
            .iter()
            .map(|&point| in_plane(&frame, point))
            .collect();
        let mut corner_nodes = original.nodes.clone();
        let mut corner_points = original.points.clone();
        let mut second_nodes = original.second_order.clone();
        let mut second_points = original.second_order_points.clone();
        if signed_area(&corners) < 0.0 {
            corners.reverse();
            corner_nodes.reverse();
            corner_points.reverse();
            // Reversed, edge i runs from old corner n−1−i to n−2−i: the old
            // edge (n−2−i) mod n. A centre node stays last.
            let count = corners.len();
            if !second_nodes.is_empty() {
                let order: Vec<usize> = (0..count)
                    .map(|edge| (2 * count - 2 - edge) % count)
                    .chain(count..second_nodes.len())
                    .collect();
                second_nodes = order.iter().map(|&index| second_nodes[index]).collect();
                second_points = order.iter().map(|&index| second_points[index]).collect();
            }
        }
        let nodes: Vec<usize> = corner_nodes.iter().chain(&second_nodes).copied().collect();
        let points: Vec<[f64; 3]> = corner_points
            .iter()
            .chain(&second_points)
            .copied()
            .collect();
        let integrals = basis_integrals(frame.kind, &corners);
        Ok(Self {
            frame,
            corners,
            corner_nodes,
            second_nodes,
            nodes,
            points,
            integrals,
        })
    }
}

/// A node of a surface on its own, without a master surface.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct NodalIntegral {
    /// The unit outward normal, as [`mortar_integrals`] gives a slave node's
    /// ([`SlaveIntegrals::normal`]): the face normals around it weighted by
    /// ∫ Ñⱼ.
    pub normal: [f64; 3],
    /// ∫ Ñⱼ over the faces: the node's whole support, which a master
    /// surface covering all of it gives as Dⱼⱼ.
    pub integral: f64,
}

/// The [`NodalIntegral`] of every node of the surface `faces`.
///
/// # Errors
/// [`FemError::Tie`] for a face that is not a triangle or quadrilateral or
/// has zero area.
pub fn nodal_integrals(faces: &[MortarFace]) -> Result<BTreeMap<usize, NodalIntegral>, FemError> {
    let mut sums: BTreeMap<usize, ([f64; 3], f64)> = BTreeMap::new();
    for face in faces {
        let oriented = OrientedSlave::of(face)?;
        for (&node, &integral) in oriented.nodes.iter().zip(&oriented.integrals) {
            let (normal, total) = sums.entry(node).or_default();
            *normal = add(*normal, scale(oriented.frame.normal, integral));
            *total += integral;
        }
    }
    Ok(sums
        .into_iter()
        .map(|(node, (normal, integral))| {
            (
                node,
                NodalIntegral {
                    normal: unit(normal),
                    integral,
                },
            )
        })
        .collect())
}

/// The mortar integrals ([`SlaveIntegrals`]) of every slave node on the
/// slave faces, over the master faces within `limit` of them (infinity for
/// the whole surface), sorted by slave node. A node whose multiplier support
/// the master surface covers less than half of gets none.
///
/// # Errors
/// [`FemError::Tie`] for a negative search distance, or a face that is not a
/// triangle or quadrilateral, has zero area, or whose integrals are not
/// finite.
pub fn mortar_integrals(
    slave_faces: &[MortarFace],
    master_faces: &[MortarFace],
    limit: f64,
) -> Result<Vec<SlaveIntegrals>, FemError> {
    if limit.is_nan() || limit < 0.0 {
        return Err(FemError::Tie {
            reason: format!("the tie search distance must be non-negative, got {limit}"),
        });
    }
    let surface = MasterSurface::new(master_faces, slave_faces)?;
    let mut sums = MortarSums::default();
    for master in &surface.frames {
        for (&node, &point) in master.nodes.iter().zip(&master.points) {
            sums.position_of.insert(node, point);
        }
    }
    for original in slave_faces {
        let OrientedSlave {
            frame,
            corners,
            corner_nodes,
            second_nodes,
            nodes,
            points,
            integrals,
        } = OrientedSlave::of(original)?;
        for ((&node, &integral), &point) in nodes.iter().zip(&integrals).zip(&points) {
            *sums.integral_of.entry(node).or_default() += integral;
            let normal = sums.normal_of.entry(node).or_default();
            *normal = add(*normal, scale(frame.normal, integral));
            sums.position_of.insert(node, point);
        }
        if frame.kind.is_second_order() {
            sums.add_transformation(&corner_nodes, &second_nodes[..corner_nodes.len()]);
        }
        let mut covered = Covered::new(nodes.len());
        let slave = SlaveFace {
            kind: frame.kind,
            corners,
            nodes,
            points,
        };
        let (nearby, gap_limit) = surface.nearby(&frame, limit);
        for index in nearby {
            let master = &surface.frames[index];
            let master_corners: Vec<Point2> = master
                .face
                .points
                .iter()
                .map(|&point| in_plane(&frame, point))
                .collect();
            if let Some(values) =
                overlap_integrals(&slave, frame.radius, master, &master_corners, gap_limit)?
            {
                covered.add(&master.nodes, &values);
            }
        }
        sums.add_covered(&slave.nodes, &covered);
    }
    sums.into_integrals()
}

fn combine(points: &[[f64; 3]], weights: &[f64]) -> [f64; 3] {
    let mut out = [0.0; 3];
    for (point, &weight) in points.iter().zip(weights) {
        for axis in 0..3 {
            out[axis] += weight * point[axis];
        }
    }
    out
}

fn average(points: &[[f64; 3]]) -> [f64; 3] {
    let share = 1.0 / count_as_f64(points.len());
    combine(points, &vec![share; points.len()])
}

fn add(lhs: [f64; 3], rhs: [f64; 3]) -> [f64; 3] {
    [lhs[0] + rhs[0], lhs[1] + rhs[1], lhs[2] + rhs[2]]
}

fn sub(lhs: [f64; 3], rhs: [f64; 3]) -> [f64; 3] {
    [lhs[0] - rhs[0], lhs[1] - rhs[1], lhs[2] - rhs[2]]
}

fn dot(lhs: [f64; 3], rhs: [f64; 3]) -> f64 {
    lhs[0] * rhs[0] + lhs[1] * rhs[1] + lhs[2] * rhs[2]
}

fn cross(lhs: [f64; 3], rhs: [f64; 3]) -> [f64; 3] {
    [
        lhs[1] * rhs[2] - lhs[2] * rhs[1],
        lhs[2] * rhs[0] - lhs[0] * rhs[2],
        lhs[0] * rhs[1] - lhs[1] * rhs[0],
    ]
}

fn scale(vector: [f64; 3], factor: f64) -> [f64; 3] {
    vector.map(|component| factor * component)
}

fn norm(vector: [f64; 3]) -> f64 {
    dot(vector, vector).sqrt()
}

fn unit(vector: [f64; 3]) -> [f64; 3] {
    scale(vector, 1.0 / norm(vector))
}
