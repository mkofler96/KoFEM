// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Starting and stopping long runs (KOF-617, KOF-618). One worker does all the
// work, one run at a time: while it runs, the buttons that start another are
// off and say what is running; a mesh can be cancelled, and leaves the model
// as it was; a mesh far too fine for a browser is asked about first.
//
// The worker gate holds a run in the middle, so each test looks at the app
// while the run lasts for as long as it needs.

import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";
import { gotoApp, gotoExample } from "./fixtures/app";
import { fakeImport } from "./fixtures/mesh";
import { openTree } from "./fixtures/tree";
import {
  holdAfter,
  installWorkerGate,
  releaseGate,
  waitUntilHeld,
} from "./fixtures/workerGate";

// What a button that waits for the mesh says on hover.
const MESH_RUNS = "A mesh is being built.";
const MESHING = { stageProgress: { stage: "meshing" } };

const meshButton = (page: Page) => page.getByTestId("mesh-generate");
const solveButton = (page: Page) =>
  page.getByRole("button", { name: "▶  Run static solve" });

// Everything a cancelled mesh has to leave alone.
function model(page: Page) {
  return page.evaluate(() => {
    const state = (
      window as unknown as {
        __kofemStore: { getState(): Record<string, unknown> };
      }
    ).__kofemStore.getState();
    return JSON.stringify(
      [
        "nodes",
        "elements",
        "properties",
        "materials",
        "stepSurface",
        "bcGroups",
        "loadGroups",
        "constraints",
        "loads",
        "surfaceLoads",
        "meshSizes",
        "maxElementSize",
        "minElementSize",
        "faceSizes",
        "elementOrder",
        "studies",
      ].map((key) => [key, state[key]]),
    );
  });
}

test("Solve waits for a mesh, says so, and solves the new mesh after it @pipeline", async ({
  page,
}) => {
  await installWorkerGate(page);
  await gotoExample(page, "axial-bar");
  await openTree(page, "static");
  await expect(solveButton(page)).toBeEnabled();

  await openTree(page, "mesh");
  await holdAfter(page, MESHING);
  await meshButton(page).click();
  await waitUntilHeld(page);

  await openTree(page, "static");
  await expect(solveButton(page)).toBeDisabled();
  await expect(solveButton(page)).toHaveAttribute("title", MESH_RUNS);

  await releaseGate(page);
  await expect(solveButton(page)).toBeEnabled();
  await expect(solveButton(page)).not.toHaveAttribute("title");
  await solveButton(page).click();
  await expect(page.getByTestId("plot-field")).toBeVisible();
});

test("the other starts wait for a mesh as well @pipeline", async ({ page }) => {
  await installWorkerGate(page);
  await gotoExample(page, "axial-bar");
  await openTree(page, "topopt");
  const optimize = page.getByRole("button", { name: /Run optimization/ });
  await expect(optimize).toBeEnabled();
  await openTree(page, "refinement");
  const study = page.getByTestId("refinement-study-run");
  await expect(study).toBeEnabled();

  await openTree(page, "mesh");
  await holdAfter(page, MESHING);
  await meshButton(page).click();
  await waitUntilHeld(page);

  await openTree(page, "topopt");
  await expect(optimize).toBeDisabled();
  await expect(optimize).toHaveAttribute("title", MESH_RUNS);
  await openTree(page, "refinement");
  await expect(study).toBeDisabled();
  await expect(study).toHaveAttribute("title", MESH_RUNS);
});

test("Mesh waits for an optimization @pipeline", async ({ page }) => {
  await installWorkerGate(page);
  await gotoExample(page, "axial-bar");
  await openTree(page, "topopt");
  await holdAfter(page, { progress: {} });
  await page.getByRole("button", { name: /Run optimization/ }).click();
  await waitUntilHeld(page);

  await openTree(page, "mesh");
  await expect(meshButton(page)).toBeDisabled();
  await expect(meshButton(page)).toHaveAttribute(
    "title",
    "An optimization is running.",
  );

  // Cancelled, the worker is free again.
  await openTree(page, "topopt");
  await page.getByRole("button", { name: "Cancel" }).click();
  await openTree(page, "mesh");
  await expect(meshButton(page)).toBeEnabled();
});

test("the reason is in the user's language @pipeline", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("kofem.locale", "de"));
  await installWorkerGate(page);
  await gotoExample(page, "axial-bar");
  await openTree(page, "mesh");
  await holdAfter(page, MESHING);
  await meshButton(page).click();
  await waitUntilHeld(page);
  await page.getByTestId("tree-study-1").click();
  await expect(page.getByTitle("Ein Netz wird gerade erzeugt.")).toBeDisabled();
});

test("a cancelled mesh leaves the model as it was and can be started again @pipeline", async ({
  page,
}) => {
  await installWorkerGate(page);
  await gotoExample(page, "axial-bar");
  await openTree(page, "mesh");
  const before = await model(page);

  await holdAfter(page, MESHING);
  await meshButton(page).click();
  await waitUntilHeld(page);
  await page.getByTestId("mesh-cancel").click();

  await expect(page.getByTestId("mesh-cancel")).toHaveCount(0);
  await expect(page.getByTestId("meshing-error")).toHaveCount(0);
  await expect(page.getByTestId("analysis-progress")).toHaveCount(0);
  await expect(meshButton(page)).toBeEnabled();
  expect(await model(page)).toBe(before);

  // What the ended worker still had to say changes nothing.
  await releaseGate(page);
  await meshButton(page).click();
  await expect(page.getByTestId("analysis-progress")).toHaveAttribute(
    "data-stage",
    "done",
  );
  await expect(page.getByTestId("meshing-error")).toHaveCount(0);
});

test.describe("an element size far too fine", () => {
  // A 1 mm cube at 0.00233 mm is about as many elements as the cantilever
  // example at 0.5 mm. Its bytes are no CAD file: a mesh started for real ends
  // at once, on reading it.
  const FAR_TOO_FINE = "0.00233";

  const dialog = (page: Page) =>
    page.getByRole("dialog", { name: "About 480M elements" });

  async function pressMeshFarTooFine(page: Page) {
    await gotoApp(page);
    await fakeImport(page);
    await page.getByTestId("max-element-size").fill(FAR_TOO_FINE);
    await page.getByTestId("min-element-size").fill("0.001");
    await expect(page.getByTestId("mesh-estimate")).toHaveText(
      "≈480M elements",
    );
    await meshButton(page).click();
    await expect(dialog(page)).toBeVisible();
  }

  test("is asked about, and Cancel starts nothing", async ({ page }) => {
    await pressMeshFarTooFine(page);
    await expect(meshButton(page)).toHaveText(/Generate mesh/);
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(meshButton(page)).toHaveText(/Generate mesh/);
    await expect(page.getByTestId("analysis-progress")).toHaveCount(0);
    await expect(page.getByTestId("meshing-error")).toHaveCount(0);
  });

  test("is meshed when the user says so", async ({ page }) => {
    await pressMeshFarTooFine(page);
    await dialog(page).getByRole("button", { name: "Mesh anyway" }).click();
    await expect(dialog(page)).toHaveCount(0);
    // It went to the worker, which cannot read the made-up file.
    await expect(page.getByTestId("meshing-error")).toBeVisible();
  });

  test("a usual size is meshed without a question", async ({ page }) => {
    await gotoApp(page);
    await fakeImport(page);
    await meshButton(page).click();
    await expect(page.getByTestId("meshing-error")).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });
});
