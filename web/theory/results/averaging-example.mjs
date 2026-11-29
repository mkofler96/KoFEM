// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Educational two-element bar: x and u in mm, E and stress in MPa, forces
// in N. A bar clamped at x = 0 carries a uniform axial load q per unit
// length, so the exact stress q(L − x)/A falls linearly to zero at the free
// end. Two linear elements of unequal length are solved with consistent
// nodal loads; the element stresses, their jump at the shared node and the
// nodal averages are what the averaging article and its figure show. This
// checks the article's arithmetic, not the production FEM solver.
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

export const bar = {
  length: 300,
  area: 100,
  young: 200000,
  load: 10,
  nodes: [0, 100, 300],
};

export const exactStress = (x) => (bar.load * (bar.length - x)) / bar.area;
export const exactDisplacement = (x) =>
  (bar.load * (bar.length * x - (x * x) / 2)) / (bar.young * bar.area);

/** The two-element solve and the values read from it. */
export function solveBar() {
  const { nodes, young, area, load } = bar;
  const lengths = [nodes[1] - nodes[0], nodes[2] - nodes[1]];
  const stiffness = lengths.map((h) => (young * area) / h);
  // Consistent loads: each element passes q·h/2 to each of its nodes.
  const forces = [0, 0, 0];
  lengths.forEach((h, e) => {
    forces[e] += (load * h) / 2;
    forces[e + 1] += (load * h) / 2;
  });
  // Node 0 is clamped; solve the 2×2 system for nodes 1 and 2.
  const [k1, k2] = stiffness;
  const a = k1 + k2;
  const b = -k2;
  const d = k2;
  const det = a * d - b * b;
  const u1 = (d * forces[1] - b * forces[2]) / det;
  const u2 = (a * forces[2] - b * forces[1]) / det;
  const displacements = [0, u1, u2];
  const stresses = lengths.map(
    (h, e) => (young * (displacements[e + 1] - displacements[e])) / h,
  );
  const centres = lengths.map((h, e) => nodes[e] + h / 2);
  // The node both elements share: each weighs by its volume A·h, as
  // KoFEM's plotted field does, or by one, a plain mean.
  const volumes = lengths.map((h) => area * h);
  const volumeWeighted =
    (volumes[0] * stresses[0] + volumes[1] * stresses[1]) /
    (volumes[0] + volumes[1]);
  const equalWeights = (stresses[0] + stresses[1]) / 2;
  return {
    lengths,
    displacements,
    stresses,
    centres,
    nodal: [stresses[0], volumeWeighted, stresses[1]],
    equalWeights,
    jump: stresses[0] - stresses[1],
  };
}

export const worked = solveBar();

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const close = (actual, expected) =>
    assert.ok(
      Math.abs(actual - expected) < 1e-9 * Math.max(1, Math.abs(expected)),
      `${actual} != ${expected}`,
    );
  // Linear bar elements with consistent loads reproduce the exact nodal
  // displacements of this problem.
  worked.displacements.forEach((u, a) =>
    close(u, exactDisplacement(bar.nodes[a])),
  );
  // The element stress is the exact stress at the element centre.
  worked.stresses.forEach((s, e) => close(s, exactStress(worked.centres[e])));
  close(worked.stresses[0], 25);
  close(worked.stresses[1], 10);
  close(worked.jump, 15);
  // At the shared node: exact 20, plain mean 17.5, volume-weighted 15.
  close(exactStress(bar.nodes[1]), 20);
  close(worked.equalWeights, 17.5);
  close(worked.nodal[1], 15);
  // At the clamp the exact peak is 30; the node shows its one element, 25.
  close(exactStress(0), 30);
  close(worked.nodal[0], 25);
  // Equilibrium: the clamp carries the whole load, q·L = σ(0)·A exactly,
  // but the element next to it reports less.
  close(exactStress(0) * bar.area, bar.load * bar.length);
  console.log("averaging example: all checks passed");
}
