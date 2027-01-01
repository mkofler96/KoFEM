// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Cross-section properties of a homogeneous, isotropic beam section from a
//! triangle mesh of the section ([`CrossSectionMesh`]).
//!
//! The method and every formula below follow R. van Leeuwen's
//! *sectionproperties* (MIT licence): the theory pages at
//! <https://sectionproperties.readthedocs.io/en/stable/user_guide/theory.html>
//! and the code at <https://github.com/robbievanleeuwen/section-properties>
//! (`analysis/fea.py`, `analysis/section.py`, version 3.10.2), which take
//! them from W. D. Pilkey, *Analysis and Design of Elastic Beams*, Wiley
//! 2002 (a closed book). Its x, y are this module's y, z: the beam axis is
//! x, so Iy = ∫z² dA bends about y and Iz = ∫y² dA about z.
//!
//! * Area, centroid and second moments are integrals of polynomials of
//!   degree ≤ 2 and come out exact on straight-sided triangles.
//! * Saint-Venant torsion: the warping function ω solves the Neumann problem
//!   ∫∇N·∇ω dA = ∫(N,y z − N,z y) dA about the centroid, and
//!   J = Iy + Iz − ωᵀK ω.
//! * Shear: the shear functions Ψ (shear along y) and Φ (along z) solve the
//!   same Laplacian with Pilkey's loads, which include Poisson's ratio. They
//!   give the shear centre (the elasticity approach, not Trefftz's) and the
//!   shear areas `A_s` = Δs²/κ that a Timoshenko element uses.
//!
//! Each Neumann problem fixes its solution only up to a constant: the node 0
//! value is held at zero for the solve, and the result is then shifted to a
//! zero mean over the section. No property depends on that constant.
//!
//! The integrals use the 6-point, degree-4 rule of D. A. Dunavant, "High
//! degree efficient symmetrical Gaussian quadrature rules for the triangle",
//! IJNME 21 (1985) 1129–1148 (a closed paper; *sectionproperties* uses the
//! same rule), exact for every integrand here on straight-sided quadratic
//! triangles.

use crate::amg::SymmetricGaussSeidel;
use crate::beam::section_mesh::CrossSectionMesh;
use crate::cg::{solve_pcg_with, CgSettings};
use crate::constraints::{apply_dirichlet, Dirichlet};
use crate::count::index_as_u32;
use crate::error::FemError;
use crate::mesh::ElementOrder;
use crate::sparse::CsrMatrix;

/// Second moments of area about the centroid, in mm⁴.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SecondMoments {
    /// ∫z² dA: bending about the y axis.
    pub iy: f64,
    /// ∫y² dA: bending about the z axis.
    pub iz: f64,
    /// ∫yz dA.
    pub iyz: f64,
}

/// The principal axes through the centroid.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PrincipalAxes {
    /// Angle from the y axis to axis 1, in radians, in (−π/2, π/2]; axis 2
    /// is axis 1 turned by +π/2.
    pub angle: f64,
    /// The larger principal moment, about axis 1.
    pub i1: f64,
    /// The smaller principal moment, about axis 2.
    pub i2: f64,
}

/// Shear areas `A_s`, in mm²: the area that, under the mean shear stress,
/// stores the section's shear strain energy (A·κ with κ Timoshenko's shear
/// coefficient).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ShearAreas {
    /// For a shear force along y.
    pub along_y: f64,
    /// For a shear force along z.
    pub along_z: f64,
    /// For a shear force along principal axis 1.
    pub along_1: f64,
    /// For a shear force along principal axis 2.
    pub along_2: f64,
}

/// The extreme fibre on one side of a bending axis: the node furthest from
/// the axis, where bending about it stresses the section most.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Fibre {
    pub node: u32,
    /// Its distance from the axis, in mm.
    pub distance: f64,
    /// The elastic section modulus I/distance, in mm³: the bending stress
    /// there is M/modulus.
    pub modulus: f64,
}

/// The extreme fibres for bending about each axis through the centroid, the
/// positive side first: for bending about y the fibres at the largest and the
/// smallest z, about z at the largest and smallest y, about axis 1 along
/// axis 2 and about axis 2 along axis 1.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ExtremeFibres {
    pub about_y: [Fibre; 2],
    pub about_z: [Fibre; 2],
    pub about_1: [Fibre; 2],
    pub about_2: [Fibre; 2],
}

#[derive(Debug, Clone, PartialEq)]
pub struct CrossSectionProperties {
    /// In mm².
    pub area: f64,
    /// (y, z) in the mesh's coordinates.
    pub centroid: [f64; 2],
    pub second_moments: SecondMoments,
    pub principal: PrincipalAxes,
    /// Saint-Venant torsion constant J, in mm⁴.
    pub torsion_constant: f64,
    /// (y, z) in the mesh's coordinates.
    pub shear_centre: [f64; 2],
    pub shear_areas: ShearAreas,
    pub fibres: ExtremeFibres,
    /// ω per node, about the centroid, with zero mean: a unit twist rate
    /// gives the shear stresses τxy = G(∂ω/∂y − z), τxz = G(∂ω/∂z + y).
    pub warping: Vec<f64>,
    /// Ψ per node (shear along y), zero mean.
    pub shear_function_y: Vec<f64>,
    /// Φ per node (shear along z), zero mean.
    pub shear_function_z: Vec<f64>,
}

/// Most nodes a triangle has.
pub(crate) const MAX_NODES: usize = 6;

/// Dunavant's degree-4 rule: area coordinates and weights (summing to 1).
pub(crate) const RULE: [([f64; 3], f64); 6] = {
    const INNER: f64 = 0.445_948_490_915_965;
    const OUTER: f64 = 0.091_576_213_509_771;
    const INNER_WEIGHT: f64 = 0.223_381_589_678_011;
    const OUTER_WEIGHT: f64 = 0.109_951_743_655_322;
    const INNER_REST: f64 = 1.0 - 2.0 * INNER;
    const OUTER_REST: f64 = 1.0 - 2.0 * OUTER;
    [
        ([INNER, INNER, INNER_REST], INNER_WEIGHT),
        ([INNER, INNER_REST, INNER], INNER_WEIGHT),
        ([INNER_REST, INNER, INNER], INNER_WEIGHT),
        ([OUTER, OUTER, OUTER_REST], OUTER_WEIGHT),
        ([OUTER, OUTER_REST, OUTER], OUTER_WEIGHT),
        ([OUTER_REST, OUTER, OUTER], OUTER_WEIGHT),
    ]
};

/// One integration point of one triangle.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Point {
    /// Weight times area: ∫f dA ≈ Σ weight·f.
    pub(crate) weight: f64,
    /// (y, z), in the mesh's coordinates until [`Points::centre`].
    pub(crate) position: [f64; 2],
    pub(crate) shape: [f64; MAX_NODES],
    /// ∂N/∂y, ∂N/∂z of every node.
    pub(crate) gradient: [[f64; 2]; MAX_NODES],
}

/// Every integration point, triangle by triangle.
struct Points<'a> {
    mesh: &'a CrossSectionMesh,
    points: Vec<Point>,
}

impl<'a> Points<'a> {
    fn new(mesh: &'a CrossSectionMesh) -> Self {
        let mut points = Vec::with_capacity(RULE.len() * mesh.triangle_count());
        for triangle in 0..mesh.triangle_count() {
            let mut corners = [[0.0; 2]; MAX_NODES];
            for (slot, &node) in corners.iter_mut().zip(mesh.element_nodes(triangle)) {
                *slot = mesh.node_coordinates()[node as usize];
            }
            for (area_coordinates, rule_weight) in RULE {
                points.push(point(mesh.order(), &corners, area_coordinates, rule_weight));
            }
        }
        Self { mesh, points }
    }

    /// The integration points of one triangle with its node indices.
    fn of(&self, triangle: usize) -> (&[u32], &[Point]) {
        (
            self.mesh.element_nodes(triangle),
            &self.points[RULE.len() * triangle..RULE.len() * (triangle + 1)],
        )
    }

    /// ∫integrand dA.
    fn integrate(&self, integrand: impl Fn(&Point) -> f64) -> f64 {
        self.points
            .iter()
            .map(|point| point.weight * integrand(point))
            .sum()
    }

    /// Move the origin to `centre`.
    fn centre(&mut self, [y0, z0]: [f64; 2]) {
        for point in &mut self.points {
            point.position[0] -= y0;
            point.position[1] -= z0;
        }
    }

    /// The vector ∫ load(point, node) dA over every node.
    fn load(&self, load: impl Fn(&Point, usize) -> f64) -> Vec<f64> {
        let mut vector = vec![0.0; self.mesh.node_count()];
        for triangle in 0..self.mesh.triangle_count() {
            let (nodes, points) = self.of(triangle);
            for point in points {
                for (local, &node) in nodes.iter().enumerate() {
                    vector[node as usize] += point.weight * load(point, local);
                }
            }
        }
        vector
    }

    /// The gradient Σ ∇N·values at an integration point of a triangle with
    /// these nodes.
    fn gradient_of(nodes: &[u32], point: &Point, values: &[f64]) -> [f64; 2] {
        let mut gradient = [0.0; 2];
        for (local, &node) in nodes.iter().enumerate() {
            gradient[0] += point.gradient[local][0] * values[node as usize];
            gradient[1] += point.gradient[local][1] * values[node as usize];
        }
        gradient
    }
}

/// Shape functions in area coordinates (L1, L2, L3) and their derivatives
/// with respect to ξ = L2 and η = L3.
pub(crate) fn shape(
    order: ElementOrder,
    [l1, l2, l3]: [f64; 3],
) -> (usize, [f64; 6], [[f64; 2]; 6]) {
    match order {
        ElementOrder::Linear => (
            3,
            [l1, l2, l3, 0.0, 0.0, 0.0],
            [
                [-1.0, -1.0],
                [1.0, 0.0],
                [0.0, 1.0],
                [0.0; 2],
                [0.0; 2],
                [0.0; 2],
            ],
        ),
        ElementOrder::Quadratic => (
            6,
            [
                l1 * (2.0 * l1 - 1.0),
                l2 * (2.0 * l2 - 1.0),
                l3 * (2.0 * l3 - 1.0),
                4.0 * l1 * l2,
                4.0 * l2 * l3,
                4.0 * l3 * l1,
            ],
            [
                [1.0 - 4.0 * l1, 1.0 - 4.0 * l1],
                [4.0 * l2 - 1.0, 0.0],
                [0.0, 4.0 * l3 - 1.0],
                [4.0 * (l1 - l2), -4.0 * l2],
                [4.0 * l3, 4.0 * l2],
                [-4.0 * l3, 4.0 * (l1 - l3)],
            ],
        ),
    }
}

/// The integration point at `area_coordinates` of the triangle with nodes
/// at `coordinates` (isoparametric).
pub(crate) fn point(
    order: ElementOrder,
    coordinates: &[[f64; 2]; MAX_NODES],
    area_coordinates: [f64; 3],
    rule_weight: f64,
) -> Point {
    let (count, shape, local) = shape(order, area_coordinates);
    let mut position = [0.0; 2];
    let mut jacobian = [[0.0; 2]; 2];
    for node in 0..count {
        for axis in 0..2 {
            position[axis] += shape[node] * coordinates[node][axis];
            jacobian[0][axis] += local[node][0] * coordinates[node][axis];
            jacobian[1][axis] += local[node][1] * coordinates[node][axis];
        }
    }
    let determinant = jacobian[0][0] * jacobian[1][1] - jacobian[0][1] * jacobian[1][0];
    let mut gradient = [[0.0; 2]; MAX_NODES];
    for node in 0..count {
        let [d_xi, d_eta] = local[node];
        gradient[node] = [
            (jacobian[1][1] * d_xi - jacobian[0][1] * d_eta) / determinant,
            (-jacobian[1][0] * d_xi + jacobian[0][0] * d_eta) / determinant,
        ];
    }
    Point {
        weight: 0.5 * determinant.abs() * rule_weight,
        position,
        shape,
        gradient,
    }
}

/// The properties of the section meshed by `mesh`, for a material of
/// Poisson's ratio `poisson` (only the shear centre and shear areas depend
/// on it). `settings` steer the three conjugate-gradient solves.
///
/// # Errors
/// [`FemError::CrossSection`] for ν outside (−1, 0.5); a breakdown or
/// non-convergence of the warping and shear-function solves.
pub fn cross_section_properties(
    mesh: &CrossSectionMesh,
    poisson: f64,
    settings: CgSettings,
) -> Result<CrossSectionProperties, FemError> {
    if !(poisson.is_finite() && poisson > -1.0 && poisson < 0.5) {
        return Err(FemError::CrossSection {
            reason: format!("Poisson's ratio must lie in (-1, 0.5), got {poisson}"),
        });
    }
    let mut points = Points::new(mesh);
    let area = points.integrate(|_| 1.0);
    let centroid = [
        points.integrate(|point| point.position[0]) / area,
        points.integrate(|point| point.position[1]) / area,
    ];
    points.centre(centroid);
    let moments = SecondMoments {
        iy: points.integrate(|point| point.position[1].powi(2)),
        iz: points.integrate(|point| point.position[0].powi(2)),
        iyz: points.integrate(|point| point.position[0] * point.position[1]),
    };
    let principal = principal_axes(moments);
    let mut laplacian = Laplacian::new(&points, settings);

    let torsion_load = points.load(|point, node| {
        let [along_y, along_z] = point.position;
        point.gradient[node][0] * along_z - point.gradient[node][1] * along_y
    });
    let warping = laplacian.solve(&torsion_load)?;
    let torsion_constant = moments.iy + moments.iz - dot(&warping, &torsion_load);

    let pilkey = Pilkey::new(moments, poisson);
    let load_y = points.load(|point, node| {
        let [along_y, along_z] = point.position;
        let gradient = point.gradient[node];
        pilkey.half_nu * dot(&gradient, &pilkey.psi_term(point.position))
            + pilkey.two_one_plus_nu
                * point.shape[node]
                * (moments.iy * along_y - moments.iyz * along_z)
    });
    let load_z = points.load(|point, node| {
        let [along_y, along_z] = point.position;
        let gradient = point.gradient[node];
        pilkey.half_nu * dot(&gradient, &pilkey.phi_term(point.position))
            + pilkey.two_one_plus_nu
                * point.shape[node]
                * (moments.iz * along_z - moments.iyz * along_y)
    });
    let shear_y = laplacian.solve(&load_y)?;
    let shear_z = laplacian.solve(&load_z)?;

    let delta = pilkey.two_one_plus_nu * (moments.iy * moments.iz - moments.iyz.powi(2));
    let centre_y = points.integrate(|point| {
        let [along_y, along_z] = point.position;
        (moments.iz * along_y + moments.iyz * along_z) * (along_y.powi(2) + along_z.powi(2))
    });
    let centre_z = points.integrate(|point| {
        let [along_y, along_z] = point.position;
        (moments.iy * along_z + moments.iyz * along_y) * (along_y.powi(2) + along_z.powi(2))
    });
    let shear_centre = [
        centroid[0] + (pilkey.half_nu * centre_y - dot(&torsion_load, &shear_z)) / delta,
        centroid[1] + (pilkey.half_nu * centre_z + dot(&torsion_load, &shear_y)) / delta,
    ];
    let shear_areas = shear_areas(
        &points,
        &pilkey,
        [&shear_y, &shear_z],
        area,
        delta,
        principal,
    );

    let mean = points.load(|point, node| point.shape[node]);
    Ok(CrossSectionProperties {
        area,
        centroid,
        second_moments: moments,
        principal,
        torsion_constant,
        shear_centre,
        shear_areas,
        fibres: extreme_fibres(mesh, centroid, moments, principal),
        warping: zero_mean(warping, &mean, area),
        shear_function_y: zero_mean(shear_y, &mean, area),
        shear_function_z: zero_mean(shear_z, &mean, area),
    })
}

fn dot(lhs: &[f64], rhs: &[f64]) -> f64 {
    lhs.iter().zip(rhs).map(|(left, right)| left * right).sum()
}

/// The principal axes of second moments about the centroid.
pub(crate) fn principal_axes(moments: SecondMoments) -> PrincipalAxes {
    let SecondMoments { iy, iz, iyz } = moments;
    let mean = f64::midpoint(iy, iz);
    let radius = (0.5 * (iy - iz)).hypot(iyz);
    PrincipalAxes {
        angle: 0.5 * (-2.0 * iyz).atan2(iy - iz),
        i1: mean + radius,
        i2: mean - radius,
    }
}

/// `values` shifted so that ∫value dA = 0; `mean` holds ∫N dA per node.
fn zero_mean(mut values: Vec<f64>, mean: &[f64], area: f64) -> Vec<f64> {
    let shift = dot(&values, mean) / area;
    for value in &mut values {
        *value -= shift;
    }
    values
}

/// Pilkey's shear parameters (the `_shear_parameter` of *sectionproperties*
/// with its x, y as y, z).
pub(crate) struct Pilkey {
    moments: SecondMoments,
    pub(crate) half_nu: f64,
    pub(crate) two_one_plus_nu: f64,
}

impl Pilkey {
    pub(crate) fn new(moments: SecondMoments, poisson: f64) -> Self {
        Self {
            moments,
            half_nu: 0.5 * poisson,
            two_one_plus_nu: 2.0 * (1.0 + poisson),
        }
    }

    /// Pilkey's r = y² − z² and q = 2yz.
    fn squares([along_y, along_z]: [f64; 2]) -> (f64, f64) {
        (along_y.powi(2) - along_z.powi(2), 2.0 * along_y * along_z)
    }

    /// (d₁, d₂), which enter Ψ.
    pub(crate) fn psi_term(&self, position: [f64; 2]) -> [f64; 2] {
        let (difference, product) = Self::squares(position);
        let SecondMoments { iy, iyz, .. } = self.moments;
        [
            iy * difference - iyz * product,
            iyz * difference + iy * product,
        ]
    }

    /// (h₁, h₂), which enter Φ.
    pub(crate) fn phi_term(&self, position: [f64; 2]) -> [f64; 2] {
        let (difference, product) = Self::squares(position);
        let SecondMoments { iz, iyz, .. } = self.moments;
        [
            -iyz * difference + iz * product,
            -iz * difference - iyz * product,
        ]
    }
}

/// `A_s` = Δs²/κ along y and z, and along the principal axes by rotating the
/// shear-coefficient tensor α = κA/Δs².
fn shear_areas(
    points: &Points,
    pilkey: &Pilkey,
    [shear_y, shear_z]: [&[f64]; 2],
    area: f64,
    delta: f64,
    principal: PrincipalAxes,
) -> ShearAreas {
    // κ as [yy, zz, yz].
    let mut kappa = [0.0; 3];
    for triangle in 0..points.mesh.triangle_count() {
        let (nodes, triangle_points) = points.of(triangle);
        for point in triangle_points {
            let half_nu = pilkey.half_nu;
            let gradient_y = Points::gradient_of(nodes, point, shear_y);
            let gradient_z = Points::gradient_of(nodes, point, shear_z);
            let term_y = pilkey.psi_term(point.position);
            let term_z = pilkey.phi_term(point.position);
            let strain_y = [0, 1].map(|axis| gradient_y[axis] - half_nu * term_y[axis]);
            let strain_z = [0, 1].map(|axis| gradient_z[axis] - half_nu * term_z[axis]);
            kappa[0] += point.weight * dot(&strain_y, &strain_y);
            kappa[1] += point.weight * dot(&strain_z, &strain_z);
            kappa[2] += point.weight * dot(&strain_y, &strain_z);
        }
    }
    let [yy, zz, yz] = kappa.map(|value| value * area / delta.powi(2));
    let (sin, cos) = principal.angle.sin_cos();
    let along_1 = cos * cos * yy + 2.0 * sin * cos * yz + sin * sin * zz;
    let along_2 = sin * sin * yy - 2.0 * sin * cos * yz + cos * cos * zz;
    ShearAreas {
        along_y: area / yy,
        along_z: area / zz,
        along_1: area / along_1,
        along_2: area / along_2,
    }
}

/// The furthest vertices on either side of each bending axis. A straight
/// edge's midpoint never lies further out than its ends, so the vertices
/// suffice.
fn extreme_fibres(
    mesh: &CrossSectionMesh,
    [y0, z0]: [f64; 2],
    moments: SecondMoments,
    principal: PrincipalAxes,
) -> ExtremeFibres {
    let (sin, cos) = principal.angle.sin_cos();
    let vertices = &mesh.node_coordinates()[..mesh.vertex_count()];
    let pair = |moment: f64, offset: &dyn Fn(f64, f64) -> f64| {
        let (mut most, mut least) = ((0, f64::NEG_INFINITY), (0, f64::INFINITY));
        for (vertex, &[along_y, along_z]) in vertices.iter().enumerate() {
            let value = offset(along_y - y0, along_z - z0);
            if value > most.1 {
                most = (vertex, value);
            }
            if value < least.1 {
                least = (vertex, value);
            }
        }
        [most, least].map(|(vertex, value)| Fibre {
            node: index_as_u32(vertex),
            distance: value.abs(),
            modulus: moment / value.abs(),
        })
    };
    ExtremeFibres {
        about_y: pair(moments.iy, &|_, along_z| along_z),
        about_z: pair(moments.iz, &|along_y, _| along_y),
        about_1: pair(principal.i1, &|along_y, along_z| {
            -along_y * sin + along_z * cos
        }),
        about_2: pair(principal.i2, &|along_y, along_z| {
            along_y * cos + along_z * sin
        }),
    }
}

/// The node whose value the Neumann solves hold at zero.
const HELD: u32 = 0;

/// The section's Laplacian K = ∫∇Nᵀ∇N dA with node 0 held, which makes the
/// Neumann problems of the warping and shear functions definite: the mesh
/// is one connected region, so K's only null vector is the constant.
struct Laplacian {
    /// K with node 0 eliminated, inside its Gauss–Seidel preconditioner.
    system: SymmetricGaussSeidel,
    settings: CgSettings,
}

impl Laplacian {
    fn new(points: &Points, settings: CgSettings) -> Self {
        let mesh = points.mesh;
        let mut neighbours: Vec<Vec<u32>> = vec![Vec::new(); mesh.node_count()];
        for triangle in 0..mesh.triangle_count() {
            let nodes = mesh.element_nodes(triangle);
            for &node in nodes {
                neighbours[node as usize].extend_from_slice(nodes);
            }
        }
        for list in &mut neighbours {
            list.sort_unstable();
            list.dedup();
        }
        let mut matrix = CsrMatrix::from_node_blocks(&neighbours, 1);
        for triangle in 0..mesh.triangle_count() {
            let (nodes, triangle_points) = points.of(triangle);
            for point in triangle_points {
                for (local_a, &node_a) in nodes.iter().enumerate() {
                    for (local_b, &node_b) in nodes.iter().enumerate() {
                        let position = matrix
                            .find(node_a as usize, node_b as usize)
                            .unwrap_or_else(|| {
                                unreachable!("nodes of triangle {triangle} are neighbours")
                            });
                        matrix.values_mut()[position] +=
                            point.weight * dot(&point.gradient[local_a], &point.gradient[local_b]);
                    }
                }
            }
        }
        let held = Dirichlet::new(mesh.node_count(), &[HELD], &[0.0])
            .unwrap_or_else(|_| unreachable!("a mesh has at least three nodes"));
        // The held value is zero, so the elimination moves nothing to a
        // right-hand side: `solve` only has to zero the held entry.
        let mut zero_rhs = vec![0.0; mesh.node_count()];
        apply_dirichlet(&mut matrix, &mut zero_rhs, &held);
        Self {
            system: SymmetricGaussSeidel::new(matrix),
            settings,
        }
    }

    /// K·x = load with x₀ = 0. `load` sums to zero (every load here is
    /// compatible), so the equation of node 0 holds as well. Mutable only
    /// because a preconditioner's `apply` is.
    fn solve(&mut self, load: &[f64]) -> Result<Vec<f64>, FemError> {
        let mut rhs = load.to_vec();
        rhs[HELD as usize] = 0.0;
        Ok(solve_pcg_with(&mut self.system, &rhs, self.settings)?.0)
    }
}
