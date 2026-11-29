// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//! An axisymmetric Kirchhoff (Love) shell under internal pressure, solved
//! with conical frustum elements: the reference for a shell of revolution that
//! has no closed form (NAFEMS LE8, KOF-479). It shares no code with the facet
//! shells in [`crate::shell`], which it checks.
//!
//! Element (Grafton and Strome 1963; Zienkiewicz and Taylor, The Finite
//! Element Method, vol. 2, ch. 9): a straight frustum between two nodes of the
//! mid-surface meridian, the meridional displacement u linear along it and the
//! normal displacement w a cubic Hermite in w and its slope. Per node the DOFs
//! are (`u_r`, `u_z`, β), β = dw/ds the meridian's rotation towards the
//! normal. With the meridian tangent t = (c, s) = (dr/ds, dz/ds) and the
//! normal n = (s, −c),
//!
//! ```text
//! ε_s = du/ds,  ε_θ = (u·c + w·s) / r,  κ_s = −d²w/ds²,  κ_θ = −c·(dw/ds) / r,
//! ```
//!
//! and at a height ζ along n the strains are ε + ζ·κ. Frustums inscribed in a
//! curved meridian converge on the curved shell, so a value at a point comes
//! from three meshes halving the frustums, extrapolated by Richardson
//! ([`joint_hoop_stress`]).

use crate::error::FemError;

/// A piece of the meridian in the (r, z) half-plane, followed from the
/// previous point (or the shell's start) to `to`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum MeridianSegment {
    Line {
        to: [f64; 2],
    },
    /// A circular arc about `center`, counter-clockwise in the (r, z) plane
    /// when `counter_clockwise`.
    Arc {
        to: [f64; 2],
        center: [f64; 2],
        counter_clockwise: bool,
    },
}

impl MeridianSegment {
    fn end(&self) -> [f64; 2] {
        match *self {
            Self::Line { to } | Self::Arc { to, .. } => to,
        }
    }
}

/// A shell of revolution: its mid-surface meridian, which ends on the axis,
/// and a uniform thickness, material and pressure. The pressure acts along
/// n = (s, −c); with the meridian followed so that n points out of the
/// vessel, an internal pressure is positive. Supports: `u_z` = 0 at the start
/// (an open end held axially), `u_r` = β = 0 on the axis.
#[derive(Debug, Clone, PartialEq)]
pub struct AxisymmetricShell {
    pub start: [f64; 2],
    pub segments: Vec<MeridianSegment>,
    pub thickness: f64,
    pub young: f64,
    pub poisson: f64,
    pub pressure: f64,
}

/// The stresses on one surface at one point of the meridian.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MeridianStress {
    pub hoop: f64,
    pub meridional: f64,
}

/// One frustum of a solved meridian.
#[derive(Debug, Clone, Copy)]
struct Frustum {
    length: f64,
    cos: f64,
    sin: f64,
    r0: f64,
    r1: f64,
}

/// A solved shell: its frustums and nodal DOFs.
#[derive(Debug, Clone)]
pub struct AxisymmetricSolution {
    frustums: Vec<Frustum>,
    /// The node index where each meridian segment ends.
    segment_ends: Vec<usize>,
    dofs: Vec<f64>,
    young: f64,
    poisson: f64,
}

const NODE_DOFS: usize = 3;
const BAND: usize = 2 * NODE_DOFS;

/// The 4-point Gauss–Legendre rule on [0, 1]: (point, weight).
fn gauss() -> [(f64, f64); 4] {
    let inner = (3.0 / 7.0 - 2.0 / 7.0 * (6.0_f64 / 5.0).sqrt()).sqrt();
    let outer = (3.0 / 7.0 + 2.0 / 7.0 * (6.0_f64 / 5.0).sqrt()).sqrt();
    let inner_weight = (18.0 + 30.0_f64.sqrt()) / 36.0;
    let outer_weight = (18.0 - 30.0_f64.sqrt()) / 36.0;
    [
        (-outer, outer_weight),
        (-inner, inner_weight),
        (inner, inner_weight),
        (outer, outer_weight),
    ]
    .map(|(point, weight)| (f64::midpoint(point, 1.0), weight / 2.0))
}

/// The strain operator of a frustum at the fraction `f` along it: rows
/// `ε_s`, `ε_θ`, `κ_s`, `κ_θ` against the local DOFs (u0, w0, β0, u1, w1, β1),
/// and the four w shape functions there.
fn strain_operator(frustum: &Frustum, radius: f64, along: f64) -> ([[f64; 6]; 4], [f64; 4]) {
    let (length, cos, sin) = (frustum.length, frustum.cos, frustum.sin);
    let linear = [1.0 - along, along];
    let linear_slope = [-1.0 / length, 1.0 / length];
    let hermite = [
        1.0 - 3.0 * along * along + 2.0 * along.powi(3),
        length * (along - 2.0 * along * along + along.powi(3)),
        3.0 * along * along - 2.0 * along.powi(3),
        length * (along.powi(3) - along * along),
    ];
    let slope = [
        (6.0 * along * along - 6.0 * along) / length,
        1.0 - 4.0 * along + 3.0 * along * along,
        (6.0 * along - 6.0 * along * along) / length,
        3.0 * along * along - 2.0 * along,
    ];
    let curvature = [
        (12.0 * along - 6.0) / (length * length),
        (6.0 * along - 4.0) / length,
        (6.0 - 12.0 * along) / (length * length),
        (6.0 * along - 2.0) / length,
    ];
    let mut rows = [[0.0; 6]; 4];
    for node in 0..2 {
        let (axial, normal, turn) = (3 * node, 3 * node + 1, 3 * node + 2);
        let (wh, bh) = (2 * node, 2 * node + 1);
        rows[0][axial] = linear_slope[node];
        rows[1][axial] = cos * linear[node] / radius;
        rows[1][normal] = sin * hermite[wh] / radius;
        rows[1][turn] = sin * hermite[bh] / radius;
        rows[2][normal] = -curvature[wh];
        rows[2][turn] = -curvature[bh];
        rows[3][normal] = -cos * slope[wh] / radius;
        rows[3][turn] = -cos * slope[bh] / radius;
    }
    (rows, hermite)
}

/// Local (u, w, β) per node from global (`u_r`, `u_z`, β): u = c·`u_r` +
/// s·`u_z`, w = s·`u_r` − c·`u_z`.
fn rotation(frustum: &Frustum) -> [[f64; 6]; 6] {
    let (cos, sin) = (frustum.cos, frustum.sin);
    let mut matrix = [[0.0; 6]; 6];
    for node in 0..2 {
        let base = 3 * node;
        matrix[base][base] = cos;
        matrix[base][base + 1] = sin;
        matrix[base + 1][base] = sin;
        matrix[base + 1][base + 1] = -cos;
        matrix[base + 2][base + 2] = 1.0;
    }
    matrix
}

/// The sweep of an arc from `from`, signed by its direction.
fn arc_sweep(from: [f64; 2], to: [f64; 2], center: [f64; 2], counter_clockwise: bool) -> f64 {
    let start = (from[1] - center[1]).atan2(from[0] - center[0]);
    let mut sweep = (to[1] - center[1]).atan2(to[0] - center[0]) - start;
    if counter_clockwise && sweep <= 0.0 {
        sweep += std::f64::consts::TAU;
    }
    if !counter_clockwise && sweep >= 0.0 {
        sweep -= std::f64::consts::TAU;
    }
    sweep
}

impl AxisymmetricShell {
    /// The meridian's nodes on frustums no longer than `size`, and the node
    /// where each segment ends.
    fn nodes(&self, size: f64) -> Result<(Vec<[f64; 2]>, Vec<usize>), FemError> {
        let mut points = vec![self.start];
        let mut ends = Vec::with_capacity(self.segments.len());
        let mut from = self.start;
        for (index, segment) in self.segments.iter().enumerate() {
            match *segment {
                MeridianSegment::Line { to } => {
                    let length = (to[0] - from[0]).hypot(to[1] - from[1]);
                    let count = frustum_count(length, size);
                    points.extend((1..=count).map(|i| {
                        let share = fraction(i, count);
                        [
                            from[0] + share * (to[0] - from[0]),
                            from[1] + share * (to[1] - from[1]),
                        ]
                    }));
                }
                MeridianSegment::Arc {
                    to,
                    center,
                    counter_clockwise,
                } => {
                    let radius = (from[0] - center[0]).hypot(from[1] - center[1]);
                    let end_radius = (to[0] - center[0]).hypot(to[1] - center[1]);
                    if (radius - end_radius).abs() > 1e-9 * radius {
                        return Err(FemError::AxisymmetricArcRadii {
                            segment: index,
                            start: radius,
                            end: end_radius,
                        });
                    }
                    let start = (from[1] - center[1]).atan2(from[0] - center[0]);
                    let sweep = arc_sweep(from, to, center, counter_clockwise);
                    let count = frustum_count(radius * sweep.abs(), size);
                    points.extend((1..=count).map(|i| {
                        let angle = start + fraction(i, count) * sweep;
                        [
                            center[0] + radius * angle.cos(),
                            center[1] + radius * angle.sin(),
                        ]
                    }));
                }
            }
            ends.push(points.len() - 1);
            from = segment.end();
        }
        Ok((points, ends))
    }

    fn check(&self, size: f64) -> Result<(), FemError> {
        let coordinates = self
            .segments
            .iter()
            .flat_map(|segment| match *segment {
                MeridianSegment::Line { to } => [to[0], to[1], 0.0, 0.0],
                MeridianSegment::Arc { to, center, .. } => [to[0], to[1], center[0], center[1]],
            })
            .chain(self.start);
        for (what, value) in [
            ("thickness", self.thickness),
            ("Young's modulus", self.young),
            ("frustum size", size),
        ] {
            if !value.is_finite() {
                return Err(FemError::NonFinite { what, value });
            }
            if value <= 0.0 {
                return Err(FemError::AxisymmetricNonPositive { what, value });
            }
        }
        for (what, value) in [
            ("Poisson's ratio", self.poisson),
            ("pressure", self.pressure),
        ]
        .into_iter()
        .chain(coordinates.map(|value| ("a meridian coordinate", value)))
        {
            if !value.is_finite() {
                return Err(FemError::NonFinite { what, value });
            }
        }
        let end = self
            .segments
            .last()
            .map_or(self.start, MeridianSegment::end);
        if end[0].abs() > 1e-9 * (1.0 + self.start[0].abs()) {
            return Err(FemError::AxisymmetricMeridianOffAxis { radius: end[0] });
        }
        Ok(())
    }

    /// Solves the shell on frustums no longer than `size` (mm).
    ///
    /// # Errors
    /// A non-finite or non-positive input, a meridian that does not end on
    /// the axis, an arc whose ends lie at different radii, or a stiffness that
    /// is not positive definite.
    pub fn solve(&self, size: f64) -> Result<AxisymmetricSolution, FemError> {
        self.check(size)?;
        let (points, segment_ends) = self.nodes(size)?;
        let membrane = self.young * self.thickness / (1.0 - self.poisson * self.poisson);
        let bending = membrane * self.thickness * self.thickness / 12.0;
        let law = [
            [membrane, membrane * self.poisson, 0.0, 0.0],
            [membrane * self.poisson, membrane, 0.0, 0.0],
            [0.0, 0.0, bending, bending * self.poisson],
            [0.0, 0.0, bending * self.poisson, bending],
        ];
        let dof_count = NODE_DOFS * points.len();
        // Symmetric band storage: band[i][j − i] for j in i..i + BAND.
        let mut band = vec![[0.0; BAND]; dof_count];
        let mut load = vec![0.0; dof_count];
        let mut frustums = Vec::with_capacity(points.len() - 1);
        for (index, pair) in points.windows(2).enumerate() {
            let ([r0, z0], [r1, z1]) = (pair[0], pair[1]);
            let length = (r1 - r0).hypot(z1 - z0);
            let frustum = Frustum {
                length,
                cos: (r1 - r0) / length,
                sin: (z1 - z0) / length,
                r0,
                r1,
            };
            let mut stiffness = [[0.0; 6]; 6];
            let mut force = [0.0; 6];
            for (point, weight) in gauss() {
                let radius = r0 + point * (r1 - r0);
                let (rows, hermite) = strain_operator(&frustum, radius, point);
                let area = std::f64::consts::TAU * radius * length * weight;
                for (i, row) in stiffness.iter_mut().enumerate() {
                    for (j, entry) in row.iter_mut().enumerate() {
                        let mut sum = 0.0;
                        for (left, law_row) in rows.iter().zip(&law) {
                            for (right, coefficient) in rows.iter().zip(law_row) {
                                sum += left[i] * coefficient * right[j];
                            }
                        }
                        *entry += sum * area;
                    }
                }
                for (local, shape) in [
                    (1, hermite[0]),
                    (2, hermite[1]),
                    (4, hermite[2]),
                    (5, hermite[3]),
                ] {
                    force[local] += self.pressure * shape * area;
                }
            }
            let turn = rotation(&frustum);
            let base = NODE_DOFS * index;
            for i in 0..6 {
                load[base + i] += turn
                    .iter()
                    .zip(&force)
                    .map(|(turn_row, value)| turn_row[i] * value)
                    .sum::<f64>();
                for j in i..6 {
                    let mut sum = 0.0;
                    for (turn_row, stiffness_row) in turn.iter().zip(&stiffness) {
                        for (turn_column, entry) in turn.iter().zip(stiffness_row) {
                            sum += turn_row[i] * entry * turn_column[j];
                        }
                    }
                    band[base + i][j - i] += sum;
                }
            }
            frustums.push(frustum);
        }
        for dof in [1, dof_count - 3, dof_count - 1] {
            band[dof] = [0.0; BAND];
            band[dof][0] = 1.0;
            for row in dof.saturating_sub(BAND - 1)..dof {
                band[row][dof - row] = 0.0;
            }
            load[dof] = 0.0;
        }
        let dofs = solve_band(band, load)?;
        Ok(AxisymmetricSolution {
            frustums,
            segment_ends,
            dofs,
            young: self.young,
            poisson: self.poisson,
        })
    }
}

/// The fewest frustums of at most `size` that span `length`.
fn frustum_count(length: f64, size: f64) -> usize {
    let mut count = 1;
    while crate::count::count_as_f64(count) * size < length {
        count += 1;
    }
    count
}

fn fraction(index: usize, count: usize) -> f64 {
    crate::count::count_as_f64(index) / crate::count::count_as_f64(count)
}

/// Solves `K·u = F` for a symmetric positive definite band matrix (`LDLᵀ`
/// without pivoting).
fn solve_band(mut band: Vec<[f64; BAND]>, mut solution: Vec<f64>) -> Result<Vec<f64>, FemError> {
    let count = solution.len();
    for i in 0..count {
        let pivot = band[i][0];
        if pivot.is_nan() || pivot <= 0.0 {
            return Err(FemError::AxisymmetricNotPositive { dof: i });
        }
        for j in 1..BAND.min(count - i) {
            let factor = band[i][j] / pivot;
            if factor == 0.0 {
                continue;
            }
            for k in j..BAND.min(count - i) {
                band[i + j][k - j] -= factor * band[i][k];
            }
            solution[i + j] -= factor * solution[i];
        }
    }
    for i in (0..count).rev() {
        let mut sum = solution[i];
        for j in 1..BAND.min(count - i) {
            sum -= band[i][j] * solution[i + j];
        }
        solution[i] = sum / band[i][0];
    }
    Ok(solution)
}

impl AxisymmetricSolution {
    #[must_use]
    pub fn element_count(&self) -> usize {
        self.frustums.len()
    }

    /// The stresses at height `zeta` along n, at the fraction `fraction`
    /// (0..=1) along frustum `element`.
    ///
    /// # Panics
    /// When `element` is not a frustum of this solution.
    #[must_use]
    pub fn stress_at(&self, element: usize, fraction: f64, zeta: f64) -> MeridianStress {
        let frustum = &self.frustums[element];
        let radius = frustum.r0 + fraction * (frustum.r1 - frustum.r0);
        let base = NODE_DOFS * element;
        let turn = rotation(frustum);
        let local: [f64; 6] =
            std::array::from_fn(|i| (0..6).map(|j| turn[i][j] * self.dofs[base + j]).sum());
        let (rows, _) = strain_operator(frustum, radius, fraction);
        let [es, et, ks, kt] = rows.map(|row| {
            row.iter()
                .zip(&local)
                .map(|(entry, value)| entry * value)
                .sum::<f64>()
        });
        let factor = self.young / (1.0 - self.poisson * self.poisson);
        let (strain_s, strain_t) = (es + zeta * ks, et + zeta * kt);
        MeridianStress {
            hoop: factor * (strain_t + self.poisson * strain_s),
            meridional: factor * (strain_s + self.poisson * strain_t),
        }
    }

    /// The hoop stress at height `zeta` at the node where meridian segment
    /// `segment` ends: the mean of the two frustums that meet there.
    ///
    /// # Errors
    /// [`FemError::AxisymmetricSegment`] for a segment that does not exist or
    /// ends on the axis.
    pub fn joint_hoop(&self, segment: usize, zeta: f64) -> Result<f64, FemError> {
        let count = self.segment_ends.len();
        let node = *self
            .segment_ends
            .get(segment)
            .filter(|&&node| node < self.frustums.len())
            .ok_or(FemError::AxisymmetricSegment { segment, count })?;
        let before = self.stress_at(node - 1, 1.0, zeta).hoop;
        let after = self.stress_at(node, 0.0, zeta).hoop;
        Ok(f64::midpoint(before, after))
    }
}

/// The joint value on three meshes and its extrapolation.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct JointHoopStress {
    /// On frustums of `size`, `size`/2 and `size`/4.
    pub values: [f64; 3],
    /// The convergence order the three values show.
    pub order: f64,
    pub extrapolated: f64,
}

/// The hoop stress at height `zeta` where meridian segment `segment` ends, on
/// frustums of `size`, `size`/2 and `size`/4, extrapolated by Richardson with
/// the order the three values show. The joint value converges as O(h), not
/// the O(h²) of the frustum geometry: the cubic w gives each frustum a linear
/// curvature, whose end values carry an O(h) error.
///
/// # Errors
/// As [`AxisymmetricShell::solve`] and [`AxisymmetricSolution::joint_hoop`],
/// and [`FemError::AxisymmetricNotConverging`] when the three values do not
/// close in.
pub fn joint_hoop_stress(
    shell: &AxisymmetricShell,
    segment: usize,
    zeta: f64,
    size: f64,
) -> Result<JointHoopStress, FemError> {
    let mut values = [0.0; 3];
    for (value, divisor) in values.iter_mut().zip([1.0, 2.0, 4.0]) {
        *value = shell.solve(size / divisor)?.joint_hoop(segment, zeta)?;
    }
    let [coarse, middle, fine] = values;
    let ratio = (coarse - middle) / (middle - fine);
    if ratio.is_nan() || ratio <= 1.0 {
        return Err(FemError::AxisymmetricNotConverging { segment, values });
    }
    let order = ratio.log2();
    Ok(JointHoopStress {
        values,
        order,
        extrapolated: fine + (fine - middle) / (order.exp2() - 1.0),
    })
}
