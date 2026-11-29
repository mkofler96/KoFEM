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
