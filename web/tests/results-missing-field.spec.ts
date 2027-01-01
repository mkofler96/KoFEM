// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A plot keeps its field when the next solve no longer has it (KOF-683). For
// a body that became 2D, or changed between plane stress and plane strain,
// the dropdown names the plotted field, the panel says that the result lacks
// it, and every field on offer can be picked. The results are written into
// the store, as a solve hands them over: this is about the panel, not the
// solver. contact-connections.spec.ts has the same for a contact.

import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";
import { hexBox, openInConstraints } from "./fixtures/injectedModel";

type Store = {
  getState(): {
    resultPlots: { field: string }[];
    setResult(result: object): void;
    setMode(mode: string): void;
  };
  setState(s: object): void;
};

type Idealisation = "plane_stress" | "plane_strain";

// A 10 × 4 mm section in the xy plane, of two triangles.
const SECTION = {
  nodes: [
    { id: 0, x: 0, y: 0, z: 0 },
    { id: 1, x: 10, y: 0, z: 0 },
    { id: 2, x: 10, y: 4, z: 0 },
    { id: 3, x: 0, y: 4, z: 0 },
  ],
  elements: [
    { id: 0, type: "CPLANE3", nodeIds: [0, 1, 2], propertyId: 1 },
    { id: 1, type: "CPLANE3", nodeIds: [0, 2, 3], propertyId: 1 },
  ],
  properties: [{ id: 1, materialId: 1, planeThickness: "5" }],
  surfaceTriangles: [
    [0, 1, 2],
    [0, 2, 3],
  ],
  planeMesh: {
    bodyIds: [1],
    bases: [{ kind: "face", face: 1 }],
    frame: {
      origin: [0, 0, 0],
      u: [1, 0, 0],
      v: [0, 1, 0],
      normal: [0, 0, 1],
    },
    edges: [
      { a: 0, b: 1, face: 2 },
      { a: 1, b: 2, face: 3 },
      { a: 2, b: 3, face: 4 },
      { a: 3, b: 0, face: 5 },
    ],
    edgeMidpoints: [],
  },
};

// The hex box stretched along x by a 3D solve, its plot open in Results.
async function solve3D(page: Page) {
  const box = hexBox();
  await openInConstraints(page, box);
  await page.evaluate((nodes) => {
    const store = (window as unknown as { __kofemStore: Store }).__kofemStore;
    store.getState().setResult({
      displacements: Float64Array.from(
        nodes.flatMap(({ x, y, z }) => [1e-3 * x, -3e-4 * y, -3e-4 * z]),
      ),
    });
    store.getState().setMode("results");
  }, box.nodes);
}

// The section solved in 2D, stretched along x.
async function solve2D(page: Page, idealisation: Idealisation) {
  await page.evaluate(
    ({ section, idealisation }) => {
      const store = (window as unknown as { __kofemStore: Store }).__kofemStore;
      store.setState(section);
      store.getState().setResult({
        displacements: Float64Array.from(
          section.nodes.flatMap(({ x, y }) => [1e-3 * x, -3e-4 * y, 0]),
        ),
        plane: {
          idealisation,
          order: 1,
          outOfPlane: new Float64Array(6).fill(
            idealisation === "plane_strain" ? 90 : -4e-4,
          ),
        },
      });
      store.getState().setMode("results");
    },
    { section: SECTION, idealisation },
  );
}

const plottedFields = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { __kofemStore: Store }).__kofemStore
      .getState()
      .resultPlots.map((plot) => plot.field),
  );

const cases = [
  {
    change: "from plane stress to plane strain",
    field: "Out-of-plane strain εzz",
    first: (page: Page) => solve2D(page, "plane_stress"),
    second: (page: Page) => solve2D(page, "plane_strain"),
    message: "This result has no out-of-plane strain εzz.",
  },
  {
    change: "from plane strain to plane stress",
    field: "Out-of-plane stress σzz",
    first: (page: Page) => solve2D(page, "plane_strain"),
    second: (page: Page) => solve2D(page, "plane_stress"),
    message: "This result has no out-of-plane stress σzz.",
  },
  {
    change: "from 3D to 2D across z",
    field: "Uz",
    // Already solved in 3D, by every case's start.
    first: async () => {},
    second: (page: Page) => solve2D(page, "plane_stress"),
    message: "This result has no uz.",
  },
];

for (const { change, field, first, second, message } of cases)
  test(`a ${field} plot names its field after a body goes ${change}`, async ({
    page,
  }) => {
    await solve3D(page);
    await first(page);
    const select = page.getByTestId("plot-field");
    await select.selectOption(field);
    await expect(page.getByTestId("plot-field-missing")).toHaveCount(0);

    await second(page);
    expect(await plottedFields(page)).toEqual([field]);
    await expect(select).toHaveValue(field);
    await expect(page.getByTestId("plot-field-missing")).toHaveText(message);

    await select.selectOption("Displacement (magnitude)");
    expect(await plottedFields(page)).toEqual(["Displacement (magnitude)"]);
    await expect(page.getByTestId("plot-field-missing")).toHaveCount(0);
  });
