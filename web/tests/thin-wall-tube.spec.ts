// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The thin-wall warning (KOF-274, KOF-312) reads the solved result (KOF-665):
// linear elements are too stiff where a thin wall bends, and exact where it
// only stretches. A thin plate bent as a cantilever with linear elements gets
// the warning, with the Shell advice and the switch to quadratic elements; a
// thin tube pulled along its axis does not, and neither does a model before
// its first solve.

import { test, expect, type Page } from "./coverage";
import { annulusStep, prismStep } from "../../examples/gallery/step-prism.mjs";
import { gotoApp, startEmptyAnalysis } from "./fixtures/app";
import { openTree } from "./fixtures/tree";
import type { Store } from "./fixtures/bodyModel";

// 60 × 40 mm, 2 mm thick.
const PLATE = Buffer.from(
  prismStep(
    [
      [0, 0],
      [60, 0],
      [60, 40],
      [0, 40],
    ],
    2,
    "thin plate",
  ),
);
// 2 mm wall, 40/44 mm bore/outside, 60 mm long.
const TUBE = Buffer.from(annulusStep(20, 22, 60, "thin tube"));

async function importAndMesh(page: Page, name: string, step: Buffer) {
  await gotoApp(page);
  await startEmptyAnalysis(page);
  await page.locator('input[type="file"][accept=".stp,.step"]').setInputFiles({
    name,
    mimeType: "application/octet-stream",
    buffer: step,
  });
  const meshButton = page.getByRole("button", { name: /Generate mesh/ });
  await expect(meshButton).toBeVisible();
  // The suggested element size, linear elements (the default).
  await meshButton.click();
  await expect(page.getByTestId("mesh-summary")).toBeVisible();
}

// Clamp the flat face where `axis` is least, and push 100 N along `load` on
// the flat face where it is most, each picked as one whole CAD face.
async function clampAndLoad(
  page: Page,
  axis: "x" | "z",
  load: [number, number, number],
) {
  await page.evaluate(
    ({ axis, load }) => {
      const store = (window as unknown as { __kofemStore: Store }).__kofemStore;
      const state = store.getState();
      const tris = state.surfaceTriangles;
      const faceIds = state.surfaceFaceIds;
      if (!tris || !faceIds) throw new Error("the mesh has no CAD faces");
      const byId = new Map(state.nodes.map((n) => [n.id, n]));
      const faceNodes = new Map<number, Set<number>>();
      tris.forEach((tri, t) => {
        const set = faceNodes.get(faceIds[t]) ?? new Set<number>();
        for (const id of tri) set.add(id);
        faceNodes.set(faceIds[t], set);
      });
      const values = state.nodes.map((n) => n[axis]);
      const flatAt = (target: number) => {
        const hit = [...faceNodes].find(([, ids]) =>
          [...ids].every(
            (id) => Math.abs((byId.get(id)?.[axis] ?? NaN) - target) < 1e-6,
          ),
        );
        if (!hit) throw new Error(`no flat face at ${axis} = ${target}`);
        return {
          label: `Face ${hit[0]}`,
          nodeIds: [...hit[1]].sort((a, b) => a - b),
          geometry: "face",
          cadFaceId: hit[0],
        };
      };
      state.createBcGroup([flatAt(Math.min(...values))], [0, 1, 2], [0, 0, 0]);
      const dof = load.findIndex((component) => component !== 0);
      store
        .getState()
        .createLoadGroup(
          [flatAt(Math.max(...values))],
          dof,
          Math.abs(load[dof]),
          "force",
          load,
        );
    },
    { axis, load },
  );
}

async function solve(page: Page) {
  await openTree(page, "static");
  const run = page.getByRole("button", { name: /Run static solve/ });
  await expect(run).toBeEnabled();
  await run.click();
  await expect(page.getByTestId("colorbar")).toBeVisible();
  await openTree(page, "static");
}

test("a thin plate bent with linear elements gets the thin-wall warning after the solve, with the Shell advice @pipeline", async ({
  page,
}) => {
  await importAndMesh(page, "thin-plate.step", PLATE);
  await clampAndLoad(page, "x", [0, 0, -100]);
  await openTree(page, "static");
  // Before the solve the check has no result to read.
  await expect(page.getByText(/Thin wall/)).toHaveCount(0);

  await solve(page);
  const warning = page
    .getByTestId("check-fail")
    .filter({ hasText: "Thin wall on body 1" });
  await expect(warning).toHaveCount(1);
  await expect(warning).toContainText(
    "Use quadratic elements or set the body to Shell.",
  );
  // How thin the wall is goes on hover (KOF-633), on a symbol named by it.
  await expect(warning).not.toContainText("2.0 mm");
  await expect(
    warning.getByRole("img", { name: /across 2\.0 mm/ }),
  ).toHaveAttribute("title", /Body 1: about [\d.]+ linear elements/);
});

// KOF-633: the remedy is one click away. The row switches the model to
// quadratic elements, the setting the Mesh panel holds; the warning goes with
// the result it read.
test("the thin-wall warning switches to quadratic elements in one click @pipeline", async ({
  page,
}) => {
  await importAndMesh(page, "thin-plate.step", PLATE);
  await clampAndLoad(page, "x", [0, 0, -100]);
  await solve(page);
  const warning = page
    .getByTestId("check-fail")
    .filter({ hasText: "Thin wall on body 1" });
  await expect(warning).toHaveCount(1);
  await warning.getByRole("button", { name: "Use quadratic elements" }).click();

  await expect(page.getByText(/Thin wall on body/)).toHaveCount(0);
  await expect(page.getByText("Quadratic (2nd order)")).toBeVisible();
});

// KOF-665: a wall two linear elements thin or less is exact when it only
// stretches, so a tube pulled along its axis raises no warning.
test("a thin tube pulled along its axis gets no thin-wall warning @pipeline", async ({
  page,
}) => {
  await importAndMesh(page, "thin-tube.step", TUBE);
  await clampAndLoad(page, "z", [0, 0, 100]);
  await solve(page);
  await expect(
    page.getByTestId("check-fail").filter({ hasText: /Thin wall/ }),
  ).toHaveCount(0);
});
