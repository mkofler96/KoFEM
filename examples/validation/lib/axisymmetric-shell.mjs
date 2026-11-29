// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// An axisymmetric Kirchhoff (Love) shell under internal pressure, solved with
// conical frustum elements, as the reference for a shell of revolution that
// has no closed form (NAFEMS LE8, KOF-479).
//
// It lives with the generator, in JavaScript, rather than in the Rust solver
// crates: it is the independent check of KoFEM's 3D facet shells, so it shares
// no code with them, and only the validation generator computes it.
//
// Element (Grafton and Strome 1963; Zienkiewicz and Taylor, The Finite Element
// Method, vol. 2, ch. 9): a straight frustum between two nodes of the
// mid-surface meridian, the meridional displacement u linear along it and the
// normal displacement w a cubic Hermite in w and its slope. Per node the DOFs
// are (u_r, u_z, β), β = dw/ds the meridian's rotation towards the normal.
// With the meridian tangent t = (c, s) = (dr/ds, dz/ds) and the normal
// n = (s, −c), the strains on the mid-surface and the changes of curvature are
//
//   ε_s = du/ds,  ε_θ = (u·c + w·s) / r,  κ_s = −d²w/ds²,  κ_θ = −c·(dw/ds) / r,
//
// and at a height ζ along n the strains are ε + ζ·κ. Frustums inscribed in a
// curved meridian converge on the curved shell as O(h²), so the value at a
// point comes from three meshes halving the element size, extrapolated by
// Richardson; the spread of the three is reported with it.

/**
 * A meridian segment, followed from the previous point (or `start`) to `to`:
 * a straight line, or a circular arc about `center`, counter-clockwise in the
 * (r, z) plane when `ccw`.
 * @typedef {{ type: "line", to: [number, number] }
 *   | { type: "arc", to: [number, number], center: [number, number], ccw: boolean }} Segment
 */

/**
 * @typedef {object} AxisymmetricShell
 * @property {[number, number]} start  first meridian point (r, z), mm
 * @property {Segment[]} segments      the meridian; it ends on the axis (r = 0)
 * @property {number} thickness        mm
 * @property {number} young            MPa
 * @property {number} poisson
 * @property {number} pressure         MPa, acting along n = (s, −c): with the
 *                                     meridian followed so that n points out
 *                                     of the vessel, an internal pressure is
 *                                     positive
 */

/**
 * Points of one segment, `count` elements of equal arc length, without the
 * segment's start.
 * @param {[number, number]} from @param {Segment} segment @param {number} count
 * @returns {[number, number][]}
 */
function segmentPoints(from, segment, count) {
  if (segment.type === "line")
    return Array.from({ length: count }, (_, i) => {
      const f = (i + 1) / count;
      return [
        from[0] + f * (segment.to[0] - from[0]),
        from[1] + f * (segment.to[1] - from[1]),
      ];
    });
  const [cr, cz] = segment.center;
  const radius = Math.hypot(from[0] - cr, from[1] - cz);
  const endRadius = Math.hypot(segment.to[0] - cr, segment.to[1] - cz);
  if (Math.abs(radius - endRadius) > 1e-9 * radius)
    throw new Error(
      `axisymmetric shell: arc ends at ${radius} and ${endRadius} from its centre`,
    );
  const a0 = Math.atan2(from[1] - cz, from[0] - cr);
  let sweep = Math.atan2(segment.to[1] - cz, segment.to[0] - cr) - a0;
  if (segment.ccw && sweep <= 0) sweep += 2 * Math.PI;
  if (!segment.ccw && sweep >= 0) sweep -= 2 * Math.PI;
  return Array.from({ length: count }, (_, i) => {
    const a = a0 + ((i + 1) / count) * sweep;
    return [cr + radius * Math.cos(a), cz + radius * Math.sin(a)];
  });
}

/** @param {[number, number]} from @param {Segment} segment */
function segmentLength(from, segment) {
  if (segment.type === "line")
    return Math.hypot(segment.to[0] - from[0], segment.to[1] - from[1]);
  const [cr, cz] = segment.center;
  const radius = Math.hypot(from[0] - cr, from[1] - cz);
  const a0 = Math.atan2(from[1] - cz, from[0] - cr);
  let sweep = Math.atan2(segment.to[1] - cz, segment.to[0] - cr) - a0;
  if (segment.ccw && sweep <= 0) sweep += 2 * Math.PI;
  if (!segment.ccw && sweep >= 0) sweep -= 2 * Math.PI;
  return radius * Math.abs(sweep);
}

// 4-point Gauss–Legendre rule on [0, 1].
const GAUSS = (() => {
  const a = Math.sqrt(3 / 7 - (2 / 7) * Math.sqrt(6 / 5));
  const b = Math.sqrt(3 / 7 + (2 / 7) * Math.sqrt(6 / 5));
  const wa = (18 + Math.sqrt(30)) / 36;
  const wb = (18 - Math.sqrt(30)) / 36;
  return [
    [-b, wb],
    [-a, wa],
    [a, wa],
    [b, wb],
  ].map(([x, w]) => [(x + 1) / 2, w / 2]);
})();

/**
 * The strain operator of one frustum at the fraction `f` along it: rows
 * ε_s, ε_θ, κ_s, κ_θ against the local DOFs (u0, w0, β0, u1, w1, β1).
 */
function localStrain(length, c, s, r, f) {
  const L = length;
  // Linear u, cubic Hermite w.
  const nu = [1 - f, f];
  const dnu = [-1 / L, 1 / L];
  const hw = [
    1 - 3 * f * f + 2 * f ** 3,
    L * (f - 2 * f * f + f ** 3),
    3 * f * f - 2 * f ** 3,
    L * (-f * f + f ** 3),
  ];
  const dhw = [
    (-6 * f + 6 * f * f) / L,
    1 - 4 * f + 3 * f * f,
    (6 * f - 6 * f * f) / L,
    -2 * f + 3 * f * f,
  ];
  const ddhw = [
    (-6 + 12 * f) / (L * L),
    (-4 + 6 * f) / L,
    (6 - 12 * f) / (L * L),
    (-2 + 6 * f) / L,
  ];
  const row = () => [0, 0, 0, 0, 0, 0];
  const es = row(),
    et = row(),
    ks = row(),
    kt = row();
  for (const [node, uIdx, wIdx, bIdx] of [
    [0, 0, 1, 2],
    [1, 3, 4, 5],
  ]) {
    es[uIdx] = dnu[node];
    et[uIdx] = (c * nu[node]) / r;
    et[wIdx] = (s * hw[2 * node]) / r;
    et[bIdx] = (s * hw[2 * node + 1]) / r;
    ks[wIdx] = -ddhw[2 * node];
    ks[bIdx] = -ddhw[2 * node + 1];
    kt[wIdx] = (-c * dhw[2 * node]) / r;
    kt[bIdx] = (-c * dhw[2 * node + 1]) / r;
  }
  return { rows: [es, et, ks, kt], hw };
}

/**
 * Solves the shell on a meridian of frustums no longer than `size` (mm).
 * Supports: u_z = 0 at the start (the open end), u_r = β = 0 on the axis.
 * @param {AxisymmetricShell} shell @param {number} size
 */
export function solveAxisymmetricShell(shell, size) {
  const points = [shell.start];
  /** @type {number[]} the node index where each segment ends */
  const segmentEnds = [];
  let from = shell.start;
  for (const segment of shell.segments) {
    const count = Math.max(1, Math.ceil(segmentLength(from, segment) / size));
    points.push(...segmentPoints(from, segment, count));
    segmentEnds.push(points.length - 1);
    from = segment.to;
  }
  const last = points[points.length - 1];
  if (Math.abs(last[0]) > 1e-9)
    throw new Error("axisymmetric shell: the meridian must end on the axis");

  const { thickness: t, young: E, poisson: nu, pressure: p } = shell;
  const membrane = (E * t) / (1 - nu * nu);
  const bending = (E * t ** 3) / (12 * (1 - nu * nu));
  const law = [
    [membrane, membrane * nu, 0, 0],
    [membrane * nu, membrane, 0, 0],
    [0, 0, bending, bending * nu],
    [0, 0, bending * nu, bending],
  ];

  const dofs = 3 * points.length;
  // Banded symmetric storage: each element couples DOFs within 5 of each
  // other.
  const band = 6;
  const K = Array.from({ length: dofs }, () => new Float64Array(band));
  const F = new Float64Array(dofs);
  const elements = [];
  for (let e = 0; e + 1 < points.length; e++) {
    const [r0, z0] = points[e];
    const [r1, z1] = points[e + 1];
    const L = Math.hypot(r1 - r0, z1 - z0);
    const c = (r1 - r0) / L;
    const s = (z1 - z0) / L;
    // Local (u, w, β) from global (u_r, u_z, β): u = c·u_r + s·u_z,
    // w = s·u_r − c·u_z.
    const T = [
      [c, s, 0, 0, 0, 0],
      [s, -c, 0, 0, 0, 0],
      [0, 0, 1, 0, 0, 0],
      [0, 0, 0, c, s, 0],
      [0, 0, 0, s, -c, 0],
      [0, 0, 0, 0, 0, 1],
    ];
    const k = Array.from({ length: 6 }, () => new Float64Array(6));
    const f = new Float64Array(6);
    for (const [g, weight] of GAUSS) {
      const r = r0 + g * (r1 - r0);
      const { rows, hw } = localStrain(L, c, s, r, g);
      const dA = 2 * Math.PI * r * L * weight;
      for (let i = 0; i < 6; i++)
        for (let j = 0; j < 6; j++) {
          let sum = 0;
          for (let a = 0; a < 4; a++)
            for (let b = 0; b < 4; b++)
              sum += rows[a][i] * law[a][b] * rows[b][j];
          k[i][j] += sum * dA;
        }
      // Pressure along n: the w shape functions.
      f[1] += p * hw[0] * dA;
      f[2] += p * hw[1] * dA;
      f[4] += p * hw[2] * dA;
      f[5] += p * hw[3] * dA;
    }
    const base = 3 * e;
    for (let i = 0; i < 6; i++) {
      let fi = 0;
      for (let a = 0; a < 6; a++) fi += T[a][i] * f[a];
      F[base + i] += fi;
      for (let j = i; j < 6; j++) {
        let sum = 0;
        for (let a = 0; a < 6; a++)
          for (let b = 0; b < 6; b++) sum += T[a][i] * k[a][b] * T[b][j];
        K[base + i][j - i] += sum;
      }
    }
    elements.push({ L, c, s, r0, r1, T, base });
  }

  const fixed = new Set([1, dofs - 3, dofs - 1]);
  for (const dof of fixed) {
    K[dof].fill(0);
    for (let i = Math.max(0, dof - band + 1); i < dof; i++) K[i][dof - i] = 0;
    K[dof][0] = 1;
    F[dof] = 0;
  }
  const U = solveBanded(K, F, band);

  /**
   * σ_θ and σ_s at height ζ along n, at the fraction `f` along element `e`.
   * @param {number} e @param {number} f @param {number} zeta
   */
  const stressAt = (e, f, zeta) => {
    const el = elements[e];
    const r = el.r0 + f * (el.r1 - el.r0);
    const local = el.T.map((row) =>
      row.reduce((sum, entry, j) => sum + entry * U[el.base + j], 0),
    );
    const { rows } = localStrain(el.L, el.c, el.s, r, f);
    const [es, et, ks, kt] = rows.map((row) =>
      row.reduce((sum, entry, j) => sum + entry * local[j], 0),
    );
    const factor = E / (1 - nu * nu);
    const strainS = es + zeta * ks;
    const strainT = et + zeta * kt;
    return {
      hoop: factor * (strainT + nu * strainS),
      meridional: factor * (strainS + nu * strainT),
    };
  };

  return { points, segmentEnds, elements, stressAt };
}

/** Solves K·x = F for a symmetric positive definite banded K (LDLᵀ). */
function solveBanded(K, F, band) {
  const n = F.length;
  const A = K.map((row) => Float64Array.from(row));
  const x = Float64Array.from(F);
  for (let i = 0; i < n; i++) {
    const pivot = A[i][0];
    if (!(pivot > 0))
      throw new Error(`axisymmetric shell: stiffness not positive at DOF ${i}`);
    for (let j = 1; j < band && i + j < n; j++) {
      const factor = A[i][j] / pivot;
      if (factor === 0) continue;
      for (let k = j; k < band && i + k < n; k++)
        A[i + j][k - j] -= factor * A[i][k];
      x[i + j] -= factor * x[i];
    }
  }
  for (let i = n - 1; i >= 0; i--) {
    let sum = x[i];
    for (let j = 1; j < band && i + j < n; j++) sum -= A[i][j] * x[i + j];
    x[i] = sum / A[i][0];
  }
  return x;
}

/**
 * The hoop stress at the end of meridian segment `segment` on the surface
 * ζ = `zeta` (mm along n): the mean of the two frustums that meet there, on
 * frustums of `size`, `size`/2 and `size`/4, extrapolated by Richardson with
 * the order the three values show. The joint value converges as O(h), not
 * the O(h²) of the frustum geometry: the cubic w gives each frustum a linear
 * curvature, whose end values carry an O(h) error.
 * @param {AxisymmetricShell} shell @param {number} segment
 * @param {number} zeta @param {number} size
 */
export function hoopStressAtJoint(shell, segment, zeta, size) {
  const values = [size, size / 2, size / 4].map((h) => {
    const solved = solveAxisymmetricShell(shell, h);
    const node = solved.segmentEnds[segment];
    const before = solved.stressAt(node - 1, 1, zeta).hoop;
    const after = solved.stressAt(node, 0, zeta).hoop;
    return (before + after) / 2;
  });
  const [coarse, middle, fine] = values;
  const ratio = (coarse - middle) / (middle - fine);
  if (!(ratio > 1))
    throw new Error(
      `axisymmetric shell: the joint value does not converge on ${size} mm frustums (${values.join(", ")})`,
    );
  const order = Math.log2(ratio);
  const extrapolated = fine + (fine - middle) / (2 ** order - 1);
  return { values, order, extrapolated };
}
