// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The 2D Lamé example (examples/validation/cases/lame-cylinder-2d.mjs,
// KOF-525) against the closed form across the wall, not only at the bore its
// page publishes: on y = 0 the x direction is radial and the y direction the
// hoop direction, so a probe there reads σr as σxx and σθ as σyy (Lamé 1852;
// Timoshenko & Goodier, Theory of Elasticity, §33).

import { beforeAll, expect, test } from "bun:test";
import lame from "../../../examples/validation/cases/lame-cylinder-2d.mjs";
import {
  buildFromRecipe,
  evaluateProbe,
} from "../../../examples/validation/lib/pipeline.mjs";

const input = (symbol) => lame.page.inputs.find(([s]) => s === symbol)[1];
const bore = input("a");
const outer = input("b");
const pressure = input("p");
const level = lame.recipe.discretization.basis.offset;
// σr = A − B/r², σθ = A + B/r², A = p·a²/(b² − a²), B = p·a²·b²/(b² − a²).
const lameA = (pressure * bore ** 2) / (outer ** 2 - bore ** 2);
const lameB = (pressure * bore ** 2 * outer ** 2) / (outer ** 2 - bore ** 2);
const radial = (radius) => lameA - lameB / radius ** 2;
const hoop = (radius) => lameA + lameB / radius ** 2;
// The case's own band, on the largest stress in the wall.
const TOLERANCE = (lame.tolPct / 100) * hoop(bore);

let build;
beforeAll(async () => {
  build = await buildFromRecipe(lame.id, lame.recipe);
});

const read = (field, radius) =>
  evaluateProbe(
    {
      spec: {
        kind: "stress",
        field,
        surface: "middle",
        point: [radius, 0, level],
      },
    },
    build,
  );

const wall = outer - bore;
for (const radius of [
  bore,
  bore + wall / 4,
  bore + wall / 2,
  outer - wall / 4,
  outer,
])
  test(`σr and σθ at r = ${radius} mm match Lamé within the case's band`, () => {
    expect(
      Math.abs(read("Normal stress σxx", radius) - radial(radius)),
    ).toBeLessThan(TOLERANCE);
    expect(
      Math.abs(read("Normal stress σyy", radius) - hoop(radius)),
    ).toBeLessThan(TOLERANCE);
  });
