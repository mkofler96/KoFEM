// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The closed forms of the plane stress and plane strain article, shared by
// the article (which prints them), plane-example.mjs (which checks them),
// plane-evidence.mjs (which loads and judges its models with them) and the
// figures (which draw them).
// Units: mm, N, MPa.

/** D relating (σxx, σyy, τxy) to (εxx, εyy, γxy) under plane stress. */
export function planeStressD(young, poisson) {
  const scale = young / (1 - poisson * poisson);
  return [
    [scale, scale * poisson, 0],
    [scale * poisson, scale, 0],
    [0, 0, (scale * (1 - poisson)) / 2],
  ];
}

/** D relating (σxx, σyy, τxy) to (εxx, εyy, γxy) under plane strain. */
export function planeStrainD(young, poisson) {
  const scale = young / ((1 + poisson) * (1 - 2 * poisson));
  return [
    [scale * (1 - poisson), scale * poisson, 0],
    [scale * poisson, scale * (1 - poisson), 0],
    [0, 0, (scale * (1 - 2 * poisson)) / 2],
  ];
}

/** Kirsch's hole in an infinite plate under remote tension S along x:
 *  σθθ at the hole edge on the y axis and on the x axis, and εzz at the
 *  first under plane stress. */
export function kirschReference({ tension, young, poisson }) {
  return {
    hoopAtTop: 3 * tension,
    hoopAtSide: -tension,
    ezzAtTop: (-poisson / young) * 3 * tension,
  };
}

/** Kirsch's stresses (σrr, σθθ, τrθ) at polar (r, θ) around a hole of
 *  radius `hole` under remote tension `tension` along θ = 0. */
export function kirschStress({ hole, tension }, radius, angle) {
  const ratio = (hole / radius) ** 2;
  const half = tension / 2;
  const [sin, cos] = [Math.sin(2 * angle), Math.cos(2 * angle)];
  return [
    half * (1 - ratio) + half * (1 - 4 * ratio + 3 * ratio * ratio) * cos,
    half * (1 + ratio) - half * (1 + 3 * ratio * ratio) * cos,
    -half * (1 + 2 * ratio - 3 * ratio * ratio) * sin,
  ];
}

/** The traction σ·n in (x, y) on the circle of radius `radius` at angle θ,
 *  with n the outward radial direction. */
export function kirschTraction(load, radius, angle) {
  const [srr, , srt] = kirschStress(load, radius, angle);
  const [sin, cos] = [Math.sin(angle), Math.cos(angle)];
  return [srr * cos - srt * sin, srr * sin + srt * cos];
}

// 5-point Gauss–Legendre on [−1, 1].
const GAUSS5 = [
  [0, 0.5688888888888889],
  [-0.538469310105683, 0.4786286704993665],
  [0.538469310105683, 0.4786286704993665],
  [-0.906179845938664, 0.2369268850561891],
  [0.906179845938664, 0.2369268850561891],
];

/** The total force (N) of the Kirsch traction on the arc of radius `radius`
 *  from angle `from` to `to`, over the thickness `thickness` (mm): the load
 *  the evidence puts on one outer edge. */
export function kirschArcForce(load, radius, from, to, thickness) {
  const half = (to - from) / 2;
  const total = [0, 0];
  for (const [abscissa, weight] of GAUSS5) {
    const traction = kirschTraction(load, radius, from + half * (1 + abscissa));
    for (const k of [0, 1])
      total[k] += weight * traction[k] * radius * Math.abs(half) * thickness;
  }
  return total;
}

/** The nodal forces of edge loads on a chain of 2-node edges, edge k from
 *  node k to node k + 1: each edge's total goes half to each of its nodes,
 *  as the solver shares a uniform edge load (crates/kofem-fem/src/plane/
 *  load_case.rs). The end nodes take half an edge each. */
export function nodalForces(edgeTotals) {
  const forces = Array.from({ length: edgeTotals.length + 1 }, () => [0, 0]);
  edgeTotals.forEach(([fx, fy], k) => {
    for (const node of [k, k + 1]) {
      forces[node][0] += fx / 2;
      forces[node][1] += fy / 2;
    }
  });
  return forces;
}

/** Kirsch's displacements (ur, uθ) at polar (r, θ) under plane stress. */
export function kirschDisplacement(
  { hole, tension, young, poisson },
  radius,
  angle,
) {
  const mu = young / (2 * (1 + poisson));
  const kappa = (3 - poisson) / (1 + poisson);
  const scale = tension / (4 * mu);
  const [a2, a4] = [hole ** 2, hole ** 4];
  const [sin, cos] = [Math.sin(2 * angle), Math.cos(2 * angle)];
  return [
    scale *
      (radius * ((kappa - 1) / 2 + cos) +
        (a2 / radius) * (1 + (1 + kappa) * cos) -
        (a4 / radius ** 3) * cos),
    scale * (((1 - kappa) * a2) / radius - radius - a4 / radius ** 3) * sin,
  ];
}

/** Lamé's thick cylinder a ≤ r ≤ b under internal pressure p, at the bore:
 *  σrr = A − B/r², σθθ = A + B/r² with A = pa²/(b² − a²), B = Ab². */
export function lameReference({ inner, outer, pressure, young, poisson }) {
  const a = (pressure * inner ** 2) / (outer ** 2 - inner ** 2);
  const b = a * outer ** 2;
  return {
    hoop: a + b / inner ** 2,
    radial: a - b / inner ** 2,
    szz: 2 * poisson * a,
    ezz: (-2 * poisson * a) / young,
    urStrain:
      ((1 + poisson) / young) * ((1 - 2 * poisson) * a * inner + b / inner),
    urStress:
      (1 / young) * ((1 - poisson) * a * inner + ((1 + poisson) * b) / inner),
  };
}
