// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Checks the arithmetic of the plane stress and plane strain article: the
// two D matrices derived from the 3D isotropic law, the out-of-plane
// components, and the closed-form Kirsch and Lamé values the worked example
// compares with. Lengths in mm, forces in N, E and stress in MPa. This
// checks the article's derivations, not the solver; plane-evidence.mjs runs
// the solver.
import assert from "node:assert/strict";
import {
  kirschArcForce,
  nodalForces,
  kirschReference,
  kirschStress,
  kirschTraction,
  lameReference,
  planeStrainD,
  planeStressD,
} from "./plane-formulas.mjs";

const close = (actual, expected, label, tolerance = 1e-12) =>
  assert.ok(
    Math.abs(actual - expected) <= tolerance * Math.max(1, Math.abs(expected)),
    `${label}: ${actual} != ${expected}`,
  );

// The 3D isotropic law in Voigt order xx, yy, zz, yz, xz, xy (engineering
// shear), as on the linear-elasticity page.
function solidD(young, poisson) {
  const mu = young / (2 * (1 + poisson));
  const lambda = (young * poisson) / ((1 + poisson) * (1 - 2 * poisson));
  const d = Array.from({ length: 6 }, () => new Array(6).fill(0));
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) d[i][j] = lambda;
    d[i][i] = lambda + 2 * mu;
    d[i + 3][i + 3] = mu;
  }
  return d;
}

// The in-plane rows and columns xx, yy, xy of the 6 × 6 matrix.
const IN_PLANE = [0, 1, 5];
const ZZ = 2;

for (const poisson of [-0.5, 0, 0.25, 0.3, 0.45, 0.49]) {
  const young = 210000;
  const d = solidD(young, poisson);

  // Plane strain: εzz = γyz = γxz = 0, so the in-plane block of D is the
  // whole law for the in-plane stresses.
  const strain = planeStrainD(young, poisson);
  for (const [r, row] of IN_PLANE.entries())
    for (const [c, col] of IN_PLANE.entries())
      close(
        strain[r][c],
        d[row][col],
        `plane strain D[${r}][${c}], ν ${poisson}`,
      );

  // Plane stress: σzz = 0 fixes εzz = −(D_zx εxx + D_zy εyy)/D_zz; putting it
  // back gives the condensed block D_ab − D_az D_zb / D_zz.
  const stress = planeStressD(young, poisson);
  for (const [r, row] of IN_PLANE.entries())
    for (const [c, col] of IN_PLANE.entries())
      close(
        stress[r][c],
        d[row][col] - (d[row][ZZ] * d[ZZ][col]) / d[ZZ][ZZ],
        `plane stress D[${r}][${c}], ν ${poisson}`,
      );

  // The out-of-plane components for an arbitrary in-plane strain.
  const [exx, eyy, gxy] = [3e-4, -1e-4, 2e-4];
  const apply = (m) =>
    m.map((row) => row[0] * exx + row[1] * eyy + row[2] * gxy);
  const [sxxStrain, syyStrain] = apply(strain);
  close(
    d[ZZ][0] * exx + d[ZZ][1] * eyy,
    poisson * (sxxStrain + syyStrain),
    `plane strain σzz = ν(σxx + σyy), ν ${poisson}`,
  );
  const [sxxStress, syyStress] = apply(stress);
  close(
    -(d[ZZ][0] * exx + d[ZZ][1] * eyy) / d[ZZ][ZZ],
    (-poisson / young) * (sxxStress + syyStress),
    `plane stress εzz = −ν/E (σxx + σyy), ν ${poisson}`,
  );
}

// Plane stress stays finite at ν = ½; plane strain does not.
assert.ok(Number.isFinite(planeStressD(210000, 0.5)[0][0]));
assert.ok(!Number.isFinite(planeStrainD(210000, 0.5)[0][0]));

// Kirsch: σθθ = 3S at (0, a) and −S at (a, 0); εzz at (0, a) under plane
// stress is −ν/E · 3S.
const kirsch = kirschReference({ tension: 100, young: 210000, poisson: 0.3 });
close(kirsch.hoopAtTop, 300, "Kirsch 3S");
close(kirsch.hoopAtSide, -100, "Kirsch −S");
close(kirsch.ezzAtTop, (-0.3 * 300) / 210000, "Kirsch εzz at the top");
// The field the evidence loads and the figure draws agrees with it: σθθ at
// the hole is 3S and −S, the hole is traction-free, and far away the field
// is the remote tension, σrr = S cos²θ; at r = 10⁶ mm the hole's terms,
// of order S(a/r)², are about 10⁻⁸ MPa.
const load = { hole: 10, tension: 100 };
close(kirschStress(load, 10, Math.PI / 2)[1], kirsch.hoopAtTop, "field 3S");
close(kirschStress(load, 10, 0)[1], kirsch.hoopAtSide, "field −S");
for (const angle of [0, 0.3, 1.1, Math.PI / 2]) {
  const [radial, , shear] = kirschStress(load, 10, angle);
  close(radial, 0, `hole σrr at θ = ${angle}`, 1e-12);
  close(shear, 0, `hole τrθ at θ = ${angle}`, 1e-12);
  close(
    kirschStress(load, 1e6, angle)[0],
    100 * Math.cos(angle) ** 2,
    `remote σrr at θ = ${angle}`,
    1e-6,
  );
  const [tx, ty] = kirschTraction(load, 1e6, angle);
  close(tx, 100 * Math.cos(angle), `remote traction x at θ = ${angle}`, 1e-6);
  close(ty, 0, `remote traction y at θ = ${angle}`, 1e-6);
}

// Lamé with a = 50, b = 100, p = 10: A = 10/3, B = 100000/3.
const lame = lameReference({
  inner: 50,
  outer: 100,
  pressure: 10,
  young: 210000,
  poisson: 0.3,
});
close(lame.hoop, 50 / 3, "Lamé σθθ(a) = p(b² + a²)/(b² − a²)");
close(lame.radial, -10, "Lamé σrr(a) = −p");
close(lame.szz, 2, "Lamé plane strain σzz = 2νA");
close(lame.ezz, (-2 * 0.3 * (10 / 3)) / 210000, "Lamé plane stress εzz");
close(
  lame.urStrain,
  (1.3 / 210000) * (0.4 * (10 / 3) * 50 + 100000 / 3 / 50),
  "Lamé plane strain ur(a)",
);
close(
  lame.urStress,
  (1 / 210000) * (0.7 * (10 / 3) * 50 + (1.3 * 100000) / 3 / 50),
  "Lamé plane stress ur(a)",
);
// As ν → ½ under plane strain, σzz tends to the mean of σrr and σθθ = A.
close(
  lameReference({
    inner: 50,
    outer: 100,
    pressure: 10,
    young: 210000,
    poisson: 0.4999,
  }).szz,
  2 * 0.4999 * (10 / 3),
  "Lamé σzz at ν = 0.4999",
);
// Nodal forces share each edge's total half to each node, so they sum to the
// total load and the end nodes carry half an edge each. The arc integral is
// additive up to its 5-point Gauss rule, about 10⁻⁸ relative here for a
// trigonometric traction.
const arc = [0, 0.3, 0.9, Math.PI / 2];
const edges = arc
  .slice(1)
  .map((to, k) => kirschArcForce(load, 100, arc[k], to, 5));
const nodes = nodalForces(edges);
for (const axis of [0, 1]) {
  const total = edges.reduce((sum, edge) => sum + edge[axis], 0);
  close(
    nodes.reduce((sum, node) => sum + node[axis], 0),
    total,
    `nodal forces sum to the edge totals, axis ${axis}`,
  );
  close(nodes[0][axis], edges[0][axis] / 2, `first node, axis ${axis}`);
  close(nodes.at(-1)[axis], edges.at(-1)[axis] / 2, `last node, axis ${axis}`);
  const whole = kirschArcForce(load, 100, 0, 0.9, 5)[axis];
  close(
    edges[0][axis] + edges[1][axis],
    whole,
    `arc additivity, axis ${axis}`,
    1e-6,
  );
}
console.log("Plane stress and plane strain worked examples check out.");
