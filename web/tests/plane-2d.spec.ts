// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-522: a body becomes a 2D model in Geometry / Body → Element type. The
// basis is a flat face of the body or a cut plane through it; the thickness
// comes from the part when it is a prism along the plane's normal. The plate
// meshes as triangles in the plane, its supports and loads act on the
// section's edges, and the result shows σyy in the plane. A load out of the
// plane refuses the solve by name.

import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";
import { importStepText } from "./fixtures/split";
import { addBoundary, openBody, openTree } from "./fixtures/tree";
import { clickModelAt, drawnSegments, lookFrom } from "./fixtures/viewport";
import { plateWithHoleStep } from "../../examples/gallery/step-prism.mjs";

// 100 × 100 × 5 mm with a Ø20 mm hole, centred on the z axis.
const HOLE = 10;
const HALF = 50;
const THICKNESS = 5;
const PLATE = plateWithHoleStep(HOLE, HALF, THICKNESS, "Plate with a hole");
// 10 kN pulling the y = 50 edge: 10000 / (100 · 5) = 20 MPa far from the hole.
const PULL = 10000;
const NOMINAL = PULL / (2 * HALF * THICKNESS);

interface PlaneState {
  basis: { kind: string; face?: number } | null;
  thickness: string | null;
  elementTypes: string[];
  planeMesh: boolean;
}

function planeState(page: Page): Promise<PlaneState> {
  return page.evaluate(() => {
    const state = (
      window as unknown as {
        __kofemStore: {
          getState(): {
            properties: {
              id: number;
              planeBasis?: { basis: { kind: string; face?: number } };
              planeThickness?: string;
            }[];
            elements: { type: string }[];
            planeMesh: unknown;
          };
        };
      }
    ).__kofemStore.getState();
    const body = state.properties.find((p) => p.id === 1);
    return {
      basis: body?.planeBasis?.basis ?? null,
      thickness: body?.planeThickness ?? null,
      elementTypes: [...new Set(state.elements.map((e) => e.type))],
      planeMesh: state.planeMesh !== null,
    };
  });
}

// The largest σyy over the nodes as plotted.
function peakStressYy(page: Page): Promise<number> {
  return page.evaluate(() => {
    const state = (
      window as unknown as {
        __kofemStore: {
          getState(): { result: { stress: { middle: Float64Array } } | null };
        };
      }
    ).__kofemStore.getState();
    const tensors = state.result?.stress.middle;
    if (!tensors) throw new Error("no stress result");
    let peak = -Infinity;
    for (let i = 1; i < tensors.length; i += 6)
      peak = Math.max(peak, tensors[i]);
    return peak;
  });
}

async function choosePlaneStress(page: Page): Promise<void> {
  await importStepText(page, PLATE);
  await openBody(page, 1);
  await page.getByTestId("body-type-1").selectOption("planeStress");
  await expect(page.getByTestId("plane-basis-prompt")).toBeVisible();
  // The assumptions are the Theory Guide's to explain (KOF-524).
  await expect(page.getByTestId("plane-theory-link")).toHaveAttribute(
    "href",
    "/theory/solid-mechanics/plane-stress-and-plane-strain/",
  );
}

async function meshIt(page: Page): Promise<void> {
  await openTree(page, "add-mesh");
  await page.getByTestId("max-element-size").fill("4");
  await page.getByTestId("min-element-size").fill("0.5");
  await page.getByTestId("mesh-generate").click();
  await expect(page.getByTestId("mesh-summary")).toBeVisible();
}

// Fixed on the y = −50 edge, pulled along +y on the y = +50 edge, both picked
// as edges of the 2D mesh in the plane z = `level`: a click on a triangle
// next to the edge, 1 mm inside the plate, selects that edge.
async function supportAndPull(
  page: Page,
  level: number,
  force: [string, string, string],
): Promise<void> {
  await lookFrom(page, [0, 0, 1]);
  await addBoundary(page, "bc");
  await page.getByTestId("pick-geometry-edge").click();
  await clickModelAt(page, [0, -(HALF - 1), level]);
  await page.getByRole("button", { name: "Apply support" }).click();

  await addBoundary(page, "load");
  await page.getByTestId("pick-geometry-edge").click();
  await clickModelAt(page, [0, HALF - 1, level]);
  const inputs = page.locator('[data-testid^="load-component-"]');
  for (let k = 0; k < 3; k++) await inputs.nth(k).fill(force[k]);
  await page.getByRole("button", { name: "Apply Load" }).click();
}

async function solveAndShowSyy(page: Page): Promise<number> {
  await openTree(page, "static");
  const run = page.getByRole("button", { name: /Run static solve/ });
  await expect(run).toBeEnabled();
  await run.click();
  await expect(page.getByTestId("plot-field")).toBeVisible();
  await page.getByTestId("plot-field").selectOption("Normal stress σyy");
  await expect(page.getByTestId("plot-field")).toHaveValue("Normal stress σyy");
  // Plane stress offers εzz, not σzz.
  const options = page.getByTestId("plot-field").locator("option");
  await expect(
    options.filter({ hasText: "Out-of-plane strain εzz" }),
  ).toHaveCount(1);
  await expect(
    options.filter({ hasText: "Out-of-plane stress σzz" }),
  ).toHaveCount(0);
  return peakStressYy(page);
}

test("a plate with a hole as 2D plane stress on its top face shows σyy @pipeline", async ({
  page,
}) => {
  await choosePlaneStress(page);
  await page.getByTestId("plane-basis-pick-face").click();
  await lookFrom(page, [0, 0, 1]);
  await clickModelAt(page, [30, 30, THICKNESS]);

  // The plate is a prism along z: the thickness comes from the part.
  await expect(page.getByTestId("body-plane-basis-1")).toContainText("Face");
  await expect(page.getByTestId("body-plane-thickness-1")).toHaveValue("5");
  const set = await planeState(page);
  expect(set.basis?.kind).toBe("face");

  await meshIt(page);
  const meshed = await planeState(page);
  expect(meshed.elementTypes).toEqual(["CPLANE3"]);
  expect(meshed.planeMesh).toBe(true);

  await supportAndPull(page, THICKNESS, ["0", String(PULL), "0"]);
  const peak = await solveAndShowSyy(page);
  // The hole raises the 20 MPa far-field stress about threefold (Kirsch).
  expect(peak).toBeGreaterThan(2.4 * NOMINAL);
  expect(peak).toBeLessThan(3.6 * NOMINAL);

  // KOF-534: Results → Reactions lists the fixed edge's reaction in the
  // model's axes, and it balances the pull.
  await page.getByTestId("tree-add-results").click();
  await page.getByTestId("add-reactions").click();
  await expect(page.getByTestId("support-reactions")).toBeVisible();
  const force = await page.getByTestId("reaction-0").getAttribute("data-force");
  if (force === null) throw new Error("the reaction row has no data-force");
  const [fx, fy, fz] = force.split(",").map(Number);
  expect(Math.abs(fy + PULL)).toBeLessThan(1e-3 * PULL);
  expect(Math.abs(fx)).toBeLessThan(1e-3 * PULL);
  expect(Math.abs(fz)).toBeLessThan(1e-3 * PULL);
  await expect(page.getByTestId("reaction-balance")).toHaveAttribute(
    "data-balanced",
    "true",
  );
});

// KOF-626: a 2D model's supports act on the section's edges and hold the
// directions in its plane, so the support form starts on Edge and offers
// those alone: Ux and Uy for a plate on its top face, no Uz, no rotations.
test("the support form on a 2D body starts on Edge and offers Ux, Uy @pipeline", async ({
  page,
}) => {
  await choosePlaneStress(page);
  await page.getByTestId("plane-basis-pick-face").click();
  await lookFrom(page, [0, 0, 1]);
  await clickModelAt(page, [30, 30, THICKNESS]);
  await meshIt(page);

  await lookFrom(page, [0, 0, 1]);
  await addBoundary(page, "bc");
  await expect(page.getByTestId("pick-geometry-edge")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await clickModelAt(page, [0, -(HALF - 1), THICKNESS]);
  await expect(page.getByRole("checkbox", { name: "Ux" })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Uy" })).toBeVisible();
  for (const hidden of ["Uz", "Rx", "Ry", "Rz"])
    await expect(page.getByRole("checkbox", { name: hidden })).toHaveCount(0);
});

test("the same plate on a cut plane through its middle @pipeline", async ({
  page,
}) => {
  await choosePlaneStress(page);
  await page.getByTestId("plane-basis-cut").click();
  await page.getByTestId("plane-cut-normal").selectOption("z");
  await page.getByTestId("plane-cut-offset-value").fill("2.5");
  // The section's outline is drawn on the part before the plane is applied.
  await expect
    .poll(() => drawnSegments(page, "plane-cut-outline"))
    .toBeGreaterThan(0);
  await page.getByTestId("plane-cut-apply").click();

  await expect(page.getByTestId("body-plane-basis-1")).toHaveText(
    "Plane z = 2.5 mm",
  );
  await expect(page.getByTestId("body-plane-thickness-1")).toHaveValue("5");

  await meshIt(page);
  await supportAndPull(page, THICKNESS / 2, ["0", String(PULL), "0"]);
  const peak = await solveAndShowSyy(page);
  expect(peak).toBeGreaterThan(2.4 * NOMINAL);
  expect(peak).toBeLessThan(3.6 * NOMINAL);
});

test("a curved face is refused as a basis @pipeline", async ({ page }) => {
  await choosePlaneStress(page);
  await page.getByTestId("plane-basis-pick-face").click();
  await lookFrom(page, [-1, -1, 0.3]);
  await clickModelAt(page, [
    HOLE * Math.SQRT1_2,
    HOLE * Math.SQRT1_2,
    THICKNESS / 2,
  ]);
  await expect(page.getByTestId("plane-basis-error")).toContainText(
    "is curved. Pick a flat face.",
  );
  expect((await planeState(page)).basis).toBeNull();
});

test("a 2D body without a thickness is refused in the Mesh step @pipeline", async ({
  page,
}) => {
  await choosePlaneStress(page);
  await page.getByTestId("plane-basis-pick-face").click();
  await lookFrom(page, [0, 0, 1]);
  await clickModelAt(page, [30, 30, THICKNESS]);
  await expect(page.getByTestId("body-plane-thickness-1")).toHaveValue("5");
  await page.getByTestId("body-plane-thickness-1").fill("");

  await openTree(page, "add-mesh");
  await page.getByTestId("mesh-generate").click();
  await expect(page.getByTestId("meshing-error")).toContainText(
    "Body 1 needs a thickness: enter it in Geometry → Body 1.",
  );
});

// KOF-523
test("a load out of the plane warns on its card and refuses the solve, until it is in the plane @pipeline", async ({
  page,
}) => {
  await choosePlaneStress(page);
  await page.getByTestId("plane-basis-pick-face").click();
  await lookFrom(page, [0, 0, 1]);
  await clickModelAt(page, [30, 30, THICKNESS]);
  await expect(page.getByTestId("body-plane-thickness-1")).toHaveValue("5");
  await meshIt(page);
  await supportAndPull(page, THICKNESS, ["0", "0", "500"]);

  const outOfPlane =
    'Load "Load 1": Fz = 500 N is out of the 2D plane. Set it to 0.';
  await page.locator('[data-testid^="tree-load-"]').click();
  const warning = page.getByTestId("group-plane-warning");
  await expect(warning).toHaveText(outOfPlane);

  await openTree(page, "static");
  await expect(
    page.getByRole("button", { name: /Run static solve/ }),
  ).toBeDisabled();
  await expect(page.getByTestId("check-fail")).toContainText(outOfPlane);

  await page.locator('[data-testid^="tree-load-"]').click();
  const form = page.getByTestId("load-edit-form");
  await form.locator("input").nth(1).fill(String(PULL));
  await form.locator("input").nth(2).fill("0");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(warning).toHaveCount(0);
  // 10 kN over the 100 mm edge of the 5 mm plate: the 20 MPa far field.
  await expect(page.getByTestId("group-summary")).toHaveText(
    "100 mm × 5 mm → 20 MPa",
  );

  const peak = await solveAndShowSyy(page);
  expect(peak).toBeGreaterThan(2.4 * NOMINAL);
  expect(peak).toBeLessThan(3.6 * NOMINAL);
});

// KOF-629: what a 2D model cannot run is not offered. The level set and the
// refinement study (which re-meshes in 3D) are refused for it, so the
// Optimize panel has no method choice and Studies → + Add no refinement.
test("a 2D model is offered neither the level set nor a refinement study @pipeline", async ({
  page,
}) => {
  await choosePlaneStress(page);
  await openTree(page, "topopt");
  await expect(page.getByTestId("optimize-panel")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Level set", exact: true }),
  ).toHaveCount(0);
  await page.getByTestId("tree-add-studies").click();
  await expect(page.getByTestId("add-study-static")).toBeVisible();
  await expect(page.getByTestId("add-study-refinement")).toHaveCount(0);
});
