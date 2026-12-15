// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The new-load form says how a load reaches the model on hover, not as a line
// under the inputs (KOF-633): the user decides nothing from "applied as a
// work-equivalent surface traction". What the user must act on — a moment on a
// solid node, which the form refuses — stays visible as text.
//
// Face picking needs 3D clicks, so the picked selection is written into the
// same pick-session state the viewport writes (selectedFace); the form is
// driven through the real UI.

import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";
import { boxHexMesh } from "../../examples/validation/lib/mesh.mjs";
import { addBoundary } from "./fixtures/tree";

type Store = {
  getState(): {
    setSelectedFace(face: {
      nodeIds: number[];
      label: string;
      axis: "X" | "Y" | "Z";
      isMax: boolean;
    }): void;
  };
  setState(s: object): void;
};

// One hex box, 10 × 4 × 4 mm; returns the node ids of its x = 10 face.
async function openBox(page: Page): Promise<number[]> {
  const mesh = boxHexMesh(10, 4, 4, 5, 2, 2);
  const nodes = mesh.vertices.map((v: number[], i: number) => ({
    id: i,
    x: v[0],
    y: v[1],
    z: v[2],
  }));
  const elements = mesh.hexahedra.map((h: number[], i: number) => ({
    id: i,
    type: "CHEXA",
    nodeIds: [...h],
    propertyId: 1,
  }));
  await page.goto("/app/");
  await page.waitForFunction(() =>
    Boolean((window as unknown as { __kofemStore?: unknown }).__kofemStore),
  );
  await page.evaluate(
    (injected) => {
      (window as unknown as { __kofemStore: Store }).__kofemStore.setState({
        nodes: injected.nodes,
        elements: injected.elements,
        properties: [{ id: 1, materialId: 1 }],
        modelName: "Box",
        hasStarted: true,
        viewRepr: "surface",
        mode: "constraints",
      });
    },
    { nodes, elements },
  );
  return nodes
    .filter((node: { x: number }) => Math.abs(node.x - 10) < 1e-9)
    .map((node: { id: number }) => node.id);
}

async function pick(page: Page, nodeIds: number[]) {
  await page.evaluate((ids) => {
    (window as unknown as { __kofemStore: Store }).__kofemStore
      .getState()
      .setSelectedFace({
        nodeIds: ids,
        label: `Face (${ids.length} nodes)`,
        axis: "X",
        isMax: true,
      });
  }, nodeIds);
}

test("a pressure says on hover that a positive one pushes into the part", async ({
  page,
}) => {
  const endFace = await openBox(page);
  await addBoundary(page, "load");
  await pick(page, endFace);
  await page.getByRole("combobox", { name: "Type" }).selectOption("pressure");

  const signHint = page.getByRole("img", {
    name: "A positive pressure pushes into the part; a negative one pulls on it.",
  });
  await expect(signHint).toBeVisible();
  await expect(page.getByText(/p·n̂|work-equivalent/)).toHaveCount(0);

  // Editing the pressure says the same.
  await page.getByRole("button", { name: "Apply Load" }).click();
  await page.getByTitle("Edit load").click();
  await expect(page.getByTestId("load-edit-form")).toBeVisible();
  await expect(signHint).toBeVisible();
});

test("a force on a face says on hover how it is spread", async ({ page }) => {
  const endFace = await openBox(page);
  await addBoundary(page, "load");
  await pick(page, endFace);

  await expect(
    page.getByRole("img", {
      name: "Spread evenly over the picked faces, by area.",
    }),
  ).toBeVisible();
  await expect(page.getByText(/work-equivalent/)).toHaveCount(0);
});

test("a moment on a solid node stays visible as text: the form refuses it", async ({
  page,
}) => {
  const endFace = await openBox(page);
  await addBoundary(page, "load");
  await page.getByTestId("pick-geometry-point").click();
  await pick(page, [endFace[0]]);
  await page.getByRole("combobox", { name: "Type" }).selectOption("moment");

  await expect(
    page.getByText(
      "a solid mesh node carries no rotation — use a coupling's reference point",
    ),
  ).toBeVisible();
});
