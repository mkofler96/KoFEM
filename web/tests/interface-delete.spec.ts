// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Removing a bonded interface (KOF-541). The engine imprints touching bodies,
// so the face they share exists once and the mesh joins them across it. The
// interface is deleted like a support or a load: from the tree row's cross or
// the panel's Delete, after the same question. It is then gone (undo comes
// with KOF-558). Once meshed, each body keeps its own nodes on the faces, and
// the deletion survives save and load.

import fs from "fs";
import os from "os";
import path from "path";
import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";
import { gotoApp, importStep } from "./fixtures/app";
import { openTree, setElementType } from "./fixtures/tree";

const TWO_BOXES = path.resolve("..", "test_files", "two_boxes.stp");

interface StoreState {
  interfaces: { id: number; removed?: boolean }[] | null;
  nodes: { id: number }[];
  elements: { propertyId: number; nodeIds: number[] }[];
  meshRemovedInterfaceIds: number[];
  fitViewTrigger: number;
}

const snapshot = (page: Page) =>
  page.evaluate(() => {
    const state = (
      window as unknown as { __kofemStore: { getState(): StoreState } }
    ).__kofemStore.getState();
    const bodyNodes = (body: number) =>
      new Set(
        state.elements
          .filter((e) => e.propertyId === body)
          .flatMap((e) => e.nodeIds),
      );
    const one = bodyNodes(1);
    const shared = [...bodyNodes(2)].filter((n) => one.has(n)).length;
    return {
      removed: (state.interfaces ?? []).map((i) => i.removed === true),
      nodes: state.nodes.length,
      shared,
      meshRemoved: state.meshRemovedInterfaceIds,
      generation: state.fitViewTrigger,
    };
  });

const row = (page: Page) => page.getByTestId("tree-interface-1");
const confirmDialog = (page: Page) =>
  page.getByRole("dialog", { name: /^Delete / });

async function mesh(page: Page, entry: "add-mesh" | "mesh"): Promise<void> {
  const before = (await snapshot(page)).generation;
  await openTree(page, entry);
  await page
    .getByRole("button")
    .filter({ hasText: /generate mesh/i })
    .click();
  await expect
    .poll(async () => (await snapshot(page)).generation)
    .toBeGreaterThan(before);
}

test("an interface deleted from its tree row after the question is gone, and its bodies are unbonded", async ({
  page,
}) => {
  await importStep(page, TWO_BOXES);
  await row(page).hover();
  const cross = page.getByTestId("tree-delete-interface-1");
  await expect(cross).toHaveAttribute("aria-label", "Delete Body 1 ↔ Body 2");
  await cross.click();
  await expect(confirmDialog(page)).toHaveAccessibleName(
    "Delete Body 1 ↔ Body 2?",
  );
  await expect(confirmDialog(page)).toContainText("This cannot be undone.");
  await confirmDialog(page).getByRole("button", { name: "Delete" }).click();

  await expect(row(page)).toHaveCount(0);
  expect((await snapshot(page)).removed).toEqual([true]);
  await expect(page.getByTestId("tree-body-1")).toContainText("unbonded");
  await expect(page.getByTestId("tree-body-2")).toContainText("unbonded");
});

test("an interface deleted from its panel is gone, and the panel goes back to Add", async ({
  page,
}) => {
  await importStep(page, TWO_BOXES);
  await row(page).click();
  await page.getByTitle("Delete interface").click();
  await confirmDialog(page).getByRole("button", { name: "Delete" }).click();
  await expect(row(page)).toHaveCount(0);
  await expect(page.getByTestId("panel-title")).toHaveText(
    "Add boundary condition",
  );
  expect((await snapshot(page)).removed).toEqual([true]);
});

test("a deleted interface gives each body its own nodes and stays deleted through save and load @pipeline", async ({
  page,
}) => {
  await importStep(page, TWO_BOXES);
  await mesh(page, "add-mesh");
  const bonded = await snapshot(page);
  expect(bonded.shared).toBeGreaterThan(0);

  await row(page).hover();
  await page.getByTestId("tree-delete-interface-1").click();
  await confirmDialog(page).getByRole("button", { name: "Delete" }).click();
  // The mesh still joins the bodies: say so, and solve nothing on it.
  await expect(page.getByTestId("tree-mesh-1")).toContainText("out of date");
  await openTree(page, "static");
  await expect(
    page.getByText("Re-mesh: Body 1 ↔ Body 2 was removed after meshing"),
  ).toBeVisible();

  await mesh(page, "mesh");
  const split = await snapshot(page);
  expect(split.shared).toBe(0);
  expect(split.nodes).toBe(bonded.nodes + bonded.shared);
  expect(split.meshRemoved).toEqual([1]);
  await expect(page.getByTestId("tree-mesh-1")).not.toContainText(
    "out of date",
  );

  const file = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), "kofem-unbond-")),
    "two-boxes.vtu",
  );
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Save analysis" }).click();
  await (await download).saveAs(file);

  await gotoApp(page);
  await page.getByTestId("load-analysis-input").setInputFiles(file);
  await expect(page.getByTestId("tree-body-1")).toContainText("unbonded");
  await expect(row(page)).toHaveCount(0);
  const loaded = await snapshot(page);
  expect(loaded.removed).toEqual([true]);
  expect(loaded.shared).toBe(0);
  expect(loaded.meshRemoved).toEqual([1]);
  await expect(page.getByTestId("tree-mesh-1")).not.toContainText(
    "out of date",
  );
});

// KOF-665: a body set to Shell after its interface was deleted and the model
// meshed. The mesh no longer matches the element type, so it is out of date;
// re-meshing is refused by the interface's name, with the way out.
test("a body set to Shell after its interface is deleted marks the mesh out of date and names the way out @pipeline", async ({
  page,
}) => {
  await importStep(page, TWO_BOXES);
  await row(page).hover();
  await page.getByTestId("tree-delete-interface-1").click();
  await confirmDialog(page).getByRole("button", { name: "Delete" }).click();
  await mesh(page, "add-mesh");
  await expect(page.getByTestId("tree-mesh-1")).not.toContainText(
    "out of date",
  );

  await setElementType(page, 1, "shell");
  await expect(page.getByTestId("tree-mesh-1")).toContainText("out of date");
  await openTree(page, "static");
  await expect(
    page.getByText("Re-mesh: the element type of Body 1 changed after meshing"),
  ).toBeVisible();

  await openTree(page, "mesh");
  await page
    .getByRole("button")
    .filter({ hasText: /generate mesh/i })
    .click();
  await expect(
    page.getByText(
      "The interface Body 1 ↔ Body 2 is removed, and only solids can be parted there. Set Body 1 to Solid.",
    ),
  ).toBeVisible();
});
