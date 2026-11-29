// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The axisymmetric Kirchhoff shell that gives NAFEMS LE8 its thin-shell
// reference (KOF-479), checked against closed forms, and the LE8 case's
// contract: it is measured against that reference, with the NAFEMS target
// kept as context.

import { describe, expect, test } from "bun:test";
import {
  hoopStressAtJoint,
  solveAxisymmetricShell,
} from "../../../examples/validation/lib/axisymmetric-shell.mjs";
import le8, {
  NAFEMS_TARGET,
  thinShell,
  thinShellReference,
} from "../../../examples/validation/cases/nafems-le8.mjs";

const relative = (got, want) => Math.abs(got / want - 1);

describe("axisymmetric Kirchhoff shell", () => {
  test("a hemisphere under pressure is a membrane at pR/2t", () => {
    const radius = 100;
    const thickness = 1;
    const shell = {
      start: [radius, 0],
      segments: [{ type: "arc", to: [0, radius], center: [0, 0], ccw: true }],
      thickness,
      young: 2e5,
      poisson: 0.3,
      pressure: 1,
    };
    const solved = solveAxisymmetricShell(shell, 0.5);
    const membrane = radius / (2 * thickness);
    // Away from the equator, where the axial support's discrete edge acts.
    for (const element of [50, 150, 300]) {
      for (const zeta of [thickness / 2, -thickness / 2]) {
        const { hoop, meridional } = solved.stressAt(element, 0.5, zeta);
        expect(relative(hoop, membrane)).toBeLessThan(1e-4);
        expect(relative(meridional, membrane)).toBeLessThan(1e-4);
      }
    }
  });

  test("a simply supported circular plate bends as Timoshenko gives", () => {
    // Timoshenko and Woinowsky-Krieger, Theory of Plates and Shells, §16:
    // M_r = M_θ = (3 + ν)·p·a²/16 at the centre, M_θ = (1 − ν)·p·a²/8 at
    // the edge (a the radius, p the pressure), and the stress on the surface
    // 6·M/t².
    const radius = 100;
    const thickness = 1;
    const nu = 0.3;
    const pressure = 0.01;
    const shell = {
      start: [radius, 0],
      segments: [{ type: "line", to: [0, 0] }],
      thickness,
      young: 2e5,
      poisson: nu,
      pressure,
    };
    const solved = solveAxisymmetricShell(shell, 0.25);
    const last = solved.elements.length - 1;
    const centre = solved.stressAt(last, 1 - 1e-9, thickness / 2).hoop;
    const edge = solved.stressAt(0, 0, thickness / 2).hoop;
    const surface = (moment) => (6 * moment) / thickness ** 2;
    // n = (s, −c) = (0, 1): the pressure pushes along +z and ζ = +t/2 is the
    // top, the convex side of the bulge the load makes, in tension.
    expect(
      relative(centre, surface(((3 + nu) * pressure * radius * radius) / 16)),
    ).toBeLessThan(2e-3);
    expect(
      relative(edge, surface(((1 - nu) * pressure * radius * radius) / 8)),
    ).toBeLessThan(2e-3);
  });

  test("the joint value converges as the frustums halve", () => {
    const { values, extrapolated, order } = hoopStressAtJoint(
      thinShell,
      1,
      5,
      0.5,
    );
    expect(order).toBeGreaterThan(0.8);
    expect(order).toBeLessThan(2.2);
    expect(Math.abs(extrapolated - values[2])).toBeLessThan(0.05);
  });
});

describe("NAFEMS LE8", () => {
  test("is measured against the axisymmetric thin-shell solution", () => {
    const reference = thinShellReference();
    expect(reference).toBeGreaterThan(87.8);
    expect(reference).toBeLessThan(88.0);
    expect(le8.recipe.readout.reference).toBe(reference);
    expect(le8.tolPct).toBe(3);
  });

  test("keeps the NAFEMS target as context", () => {
    expect(NAFEMS_TARGET).toBe(94.5);
  });
});
