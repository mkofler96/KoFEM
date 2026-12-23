// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A recipe can build a 2D body (KOF-525) as the app builds it (KOF-522): the
// body's Element type is 2D (plane stress or plane strain), its basis a
// planar face or a cut plane, its thickness or depth typed. The Mesh step
// meshes the section in its plane, supports and loads picked on the part's
// faces act on the section's edges, and the plane solve gives the closed
// form of a bar in uniform tension. The analysis file holds the 2D model, so
// the app opens it as one.

import { beforeAll, describe, expect, test } from "bun:test";
import { prismStep } from "../../../examples/gallery/step-prism.mjs";
import {
  APP_STEEL,
  validateRecipe,
} from "../../../examples/validation/lib/recipe.mjs";
import { buildFromRecipe } from "../../../examples/validation/lib/pipeline.mjs";
import {
  buildAnalysisFile,
  buildMeshStats,
} from "../../../examples/validation/lib/app-model.mjs";

// lib/analysisFile reaches the model store, which reads the window and its
// storage when it is created.
import "../support/browser-globals.mjs";

const { parseAnalysisFile } = await import("../../src/lib/analysisFile.ts");

// A 40 × 10 mm bar, 4 mm thick (z), pulled with σ = 100 MPa at x = 40,
// held in x at x = 0 and in y at y = 0.
const LENGTH = 40;
const WIDTH = 10;
const DEPTH = 4;
const SIGMA = 100;
const YOUNG = APP_STEEL.young;
const NU = APP_STEEL.poisson;

const bar = (discretization, reference) => ({
  step: () =>
    prismStep(
      [
        [0, 0],
        [LENGTH, 0],
        [LENGTH, WIDTH],
        [0, WIDTH],
      ],
      DEPTH,
      "Bar",
    ),
  splits: [],
  discretization,
  mesh: { maxElementSize: 2.5, order: 2 },
  material: APP_STEEL,
  supports: [
    { name: "Hold x", faces: [{ at: [0, 5, 2] }], dofs: [0], value: 0 },
    { name: "Hold y", faces: [{ at: [20, 0, 2] }], dofs: [1], value: 0 },
  ],
  loads: [
    {
      name: "Pull",
      kind: "pressure",
      faces: [{ at: [LENGTH, 5, 2] }],
      value: -SIGMA,
    },
  ],
  readout: {
    quantityKey: "tipExtension",
    probe: {
      kind: "displacement",
      component: 0,
      at: [LENGTH, WIDTH, discretization.basis.kind === "face" ? DEPTH : 1],
      unit: "mm",
    },
    formula: "σ·L / E′",
    reference,
  },
});

// Plane stress on the top face z = 4: u = σ·L / E.
const stress = bar(
  {
    kind: "planeStress",
    basis: { kind: "face", at: [20, 5, DEPTH] },
    thickness: DEPTH,
  },
  (SIGMA * LENGTH) / YOUNG,
);
// Plane strain on the cut plane z = 1: u = σ·L·(1 − ν²) / E.
const strain = bar(
  {
    kind: "planeStrain",
    basis: { kind: "plane", normal: [0, 0, 1], offset: 1 },
    thickness: DEPTH,
  },
  (SIGMA * LENGTH * (1 - NU * NU)) / YOUNG,
);

describe("the recipe contract for a 2D body", () => {
  test("accepts a face basis and a cut plane", () => {
    expect(() => validateRecipe("stress", stress)).not.toThrow();
    expect(() => validateRecipe("strain", strain)).not.toThrow();
  });

  test("refuses a 2D body without a basis or a thickness", () => {
    const { basis: _basis, ...noBasis } = stress.discretization;
    expect(() =>
      validateRecipe("x", { ...stress, discretization: noBasis }),
    ).toThrow(/basis/);
    expect(() =>
      validateRecipe("x", {
        ...stress,
        discretization: { ...stress.discretization, thickness: 0 },
      }),
    ).toThrow(/thickness/);
  });

  test("refuses a cut plane the prompt cannot enter", () => {
    expect(() =>
      validateRecipe("x", {
        ...strain,
        discretization: {
          ...strain.discretization,
          basis: { kind: "plane", normal: [1, 1, 0], offset: 1 },
        },
      }),
    ).toThrow(/x, y or z/);
  });
});

for (const [name, recipe] of [
  ["plane stress on a face", stress],
  ["plane strain on a cut plane", strain],
]) {
  describe(`a bar in tension, ${name}`, () => {
    let build;
    beforeAll(async () => {
      build = await buildFromRecipe(name, recipe);
    });

    test("is meshed as 2D triangles in its plane", () => {
      expect(new Set(build.elements.map((e) => e.type))).toEqual(
        new Set(["CPLANE3"]),
      );
      const level = recipe.readout.probe.at[2];
      for (const n of build.nodes) expect(n.z).toBeCloseTo(level, 9);
      expect(build.planeMesh.bodyIds).toEqual([1]);
      expect(build.properties[0].discretization).toBe(
        recipe.discretization.kind,
      );
      expect(build.properties[0].planeThickness).toBe(String(DEPTH));
    });

    test("its supports and loads act on the section's edges of their faces", () => {
      for (const group of [...build.bcGroups, ...build.loadGroups])
        for (const entry of group.faces) {
          expect(entry.geometry).toBe("edge");
          expect(typeof entry.cadFaceId).toBe("number");
          expect(entry.nodeIds.length).toBeGreaterThan(1);
        }
    });

    test("gives the closed-form extension", () => {
      const { reference } = recipe.readout;
      expect(Math.abs(build.fe - reference) / reference).toBeLessThan(1e-6);
    });

    test("counts two DOFs per node, edge midpoints included", () => {
      const stats = buildMeshStats(build);
      expect(stats.elementType).toBe("CPLANE3");
      expect(stats.dofs).toBe(2 * stats.nodes);
      expect(stats.nodes).toBeGreaterThan(stats.vertices);
    });

    test("opens in the app as the same 2D model", () => {
      const state = parseAnalysisFile(buildAnalysisFile(build, "Bar"));
      expect(state.elements.map((e) => e.type)).toEqual(
        build.elements.map(() => "CPLANE3"),
      );
      expect(state.planeMesh).toEqual(build.planeMesh);
      expect(state.properties[0].planeBasis.basis).toEqual(
        build.properties[0].planeBasis.basis,
      );
    });
  });
}
