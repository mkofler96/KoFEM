// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The safety factor against yield (KOF-496): a material's optional yield
// strength, set in its editor, gives Results the safety factor against the
// max and the 99th percentile von Mises. Without one, no factor is shown.
// Solid (the axial bar) and shell (the plate with a hole).

import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";
import { openTree } from "./fixtures/tree";

async function solveExample(page: Page, id: string): Promise<void> {
  await page.goto(`/app/?example=${id}`);
  await expect(page.locator("nav")).toBeVisible();
  const run = page.getByRole("button", { name: /Run static solve/ });
  await expect(run).toBeEnabled();
  await run.click();
  await expect(page.getByTestId("colorbar")).toBeVisible();
}

async function setYield(page: Page, value: string): Promise<void> {
  await page.getByTestId("tree-material-1").click();
  await page.getByTestId("material-yield").fill(value);
  await page.getByRole("button", { name: "Save", exact: true }).click();
}

async function showVonMises(page: Page): Promise<void> {
  await page.getByTestId("tree-plot-1").click();
  await page.getByTestId("plot-field").selectOption("Von Mises stress");
}

async function readNumber(page: Page, testId: string): Promise<number> {
  const value = page.getByTestId(testId);
  await expect(value).toHaveAttribute("data-value", /\d/);
  return Number(await value.getAttribute("data-value"));
}

test("a yield strength gives the safety factor on the max and p99 von Mises @pipeline", async ({
  page,
}) => {
  await solveExample(page, "axial-bar");
  await page.getByTestId("plot-field").selectOption("Von Mises stress");
  // No yield strength, no factor.
  await expect(page.getByTestId("percentile-value-99")).toContainText("MPa");
  await expect(page.getByTestId("safety-factors")).toHaveCount(0);

  await setYield(page, "250");
  await showVonMises(page);
  const max = await readNumber(page, "probe-value-max");
  const p99 = await readNumber(page, "percentile-value-99");
  const onMax = await readNumber(page, "safety-factor-max-model");
  const onP99 = await readNumber(page, "safety-factor-p99-model");
  // σ = P / A = 100 MPa over almost all of the bar: about 2.5 against 250 MPa.
  expect(onP99).toBeCloseTo(250 / p99, 6);
  expect(Math.abs(onP99 - 2.5)).toBeLessThan(0.05);
  expect(onMax).toBeCloseTo(250 / max, 6);
  expect(onMax).toBeLessThanOrEqual(onP99);

  // Cleared again: no factor, never one against a default.
  await setYield(page, "");
  await showVonMises(page);
  await expect(page.getByTestId("percentile-value-99")).toContainText("MPa");
  await expect(page.getByTestId("safety-factors")).toHaveCount(0);
});

test("a shell model lists the safety factor too @pipeline", async ({
  page,
}) => {
  await solveExample(page, "plate-with-hole-shell");
  await setYield(page, "355");
  await showVonMises(page);
  const max = await readNumber(page, "probe-value-max");
  const onMax = await readNumber(page, "safety-factor-max-model");
  expect(onMax).toBeCloseTo(355 / max, 6);
});

const HEX_OF_BITS = [0, 1, 3, 2, 4, 5, 7, 6];

// A hexahedron dumbbell in N · mm: two blocks of 3 × 3 × 2 cubes of 10 mm,
// joined by one 10 × 10 × 2 mm hexahedron between their middle cells. Every
// node of the neck is shared with the blocks' large, low-stressed cubes, so
// the plotted max depends on how the neck's small volume is weighed (KOF-506).
function hexDumbbell() {
  const xs = [0, 10, 20, 22, 32, 42];
  const ys = [0, 10, 20, 30];
  const id = (i: number, j: number, k: number) => 1 + i + 6 * (j + 4 * k);
  const used = new Set<number>();
  const elements: { id: number; type: "CHEXA"; nodeIds: number[] }[] = [];
  for (let i = 0; i < 5; i++)
    for (let j = 0; j < 3; j++)
      for (let k = 0; k < 3; k++) {
        if (i === 2 && (j !== 1 || k !== 1)) continue;
        const hex = new Array<number>(8);
        HEX_OF_BITS.forEach((slot, bits) => {
          hex[slot] = id(
            i + (bits & 1),
            j + ((bits >> 1) & 1),
            k + (bits >> 2),
          );
          used.add(hex[slot]);
        });
        elements.push({ id: elements.length + 1, type: "CHEXA", nodeIds: hex });
      }
  const nodes = [];
  for (let k = 0; k < 4; k++)
    for (let j = 0; j < 4; j++)
      for (let i = 0; i < 6; i++)
        if (used.has(id(i, j, k)))
          nodes.push({ id: id(i, j, k), x: xs[i], y: ys[j], z: ys[k] });
  const onPlane = (x: number) =>
    nodes.filter((node) => node.x === x).map((node) => node.id);
  return {
    nodes,
    elements: elements.map((element) => ({ ...element, propertyId: 1 })),
    clamped: onPlane(0),
    pulled: onPlane(42),
  };
}

async function solveHexDumbbell(page: Page): Promise<void> {
  await page.goto("/app/");
  await page.waitForFunction(() =>
    Boolean((window as unknown as { __kofemStore?: unknown }).__kofemStore),
  );
  await page.evaluate((model) => {
    type FaceArg = { label: string; nodeIds: number[] };
    const store = (
      window as unknown as {
        __kofemStore: {
          setState(s: object): void;
          getState(): {
            createBcGroup(
              faces: FaceArg[],
              dofs: number[],
              values: number[],
            ): void;
            createLoadGroup(faces: FaceArg[], dof: number, total: number): void;
          };
        };
      }
    ).__kofemStore;
    store.setState({
      nodes: model.nodes,
      elements: model.elements,
      materials: [
        {
          id: 1,
          name: "Steel",
          young: 210000,
          poisson: 0.3,
          density: 7.85e-9,
          color: "#4e79a7",
          yieldStrength: 250,
        },
      ],
      properties: [{ id: 1, materialId: 1 }],
      modelName: "Hex dumbbell",
      result: null,
      stepSurface: null,
      volMesh: null,
      surfaceTriangles: null,
      surfaceFaceIds: null,
      bcGroups: [],
      loadGroups: [],
      constraints: [],
      loads: [],
      surfaceLoads: [],
      nextBcGroupId: 1,
      nextLoadGroupId: 1,
      nextFaceEntryId: 1,
      viewRepr: "surface",
      selectedFace: null,
      pendingFaces: [],
      pickMode: null,
      pickTargetGroupId: null,
      hasStarted: true,
      mode: "geometry",
    });
    const state = store.getState();
    state.createBcGroup(
      [{ label: "Face 1", nodeIds: model.clamped }],
      [0, 1, 2],
      [0, 0, 0],
    );
    state.createLoadGroup(
      [{ label: "Face 2", nodeIds: model.pulled }],
      0,
      9000,
    );
  }, hexDumbbell());
  await openTree(page, "static");
  const run = page.getByRole("button", { name: /Run static solve/ });
  await expect(run).toBeEnabled();
  await run.click();
  await expect(page.getByTestId("colorbar")).toBeVisible();
}

test("on a hexahedron model the safety factor on max is the yield strength over the plotted max", async ({
  page,
}) => {
  await solveHexDumbbell(page);
  await showVonMises(page);
  const max = await readNumber(page, "probe-value-max");
  const onMax = await readNumber(page, "safety-factor-max-model");
  expect(onMax).toBeCloseTo(250 / max, 6);
});
