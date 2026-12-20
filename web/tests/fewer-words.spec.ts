// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-633: the app keeps the text it shows to what the user decides on, and
// puts explanations one hover away on a symbol named by them. Each test reads
// the panel as a screen reader does: by role and accessible name.

import type { Page } from "@playwright/test";
import { test, expect } from "./coverage";
import { gotoExample } from "./fixtures/app";
import { openTree } from "./fixtures/tree";

type Face = { label: string; nodeIds: number[]; geometry: string };
type Store = {
  getState(): {
    properties: {
      id: number;
      materialId: number;
      discretization?: string;
      sourceBodyId?: number;
      thickness?: number;
    }[];
    tieGroups: { id: number }[];
    loadGroups: { faces: { nodeIds: number[] }[] }[];
    renameTieGroup(id: number, name: string): void;
    createBcGroup(faces: Face[], dofs: number[], values: number[]): void;
  };
  setState(patch: object): void;
};

async function solve(page: Page): Promise<void> {
  const run = page.getByRole("button", { name: /Run static solve/ });
  await expect(run).toBeEnabled();
  await run.click();
  await expect(page.getByTestId("colorbar")).toBeVisible();
}

test("a model tree name cut off by its width reads in full on hover", async ({
  page,
}) => {
  await gotoExample(page, "tie-cantilever");
  const name = "Flange to web, bonded along the whole weld seam";
  const id = await page.evaluate((longName) => {
    const store = (window as unknown as { __kofemStore: Store }).__kofemStore;
    const [tie] = store.getState().tieGroups;
    store.getState().renameTieGroup(tie.id, longName);
    return tie.id;
  }, name);
  const row = page.getByTestId(`tree-tie-${id}`);
  await expect(row).toContainText(name);
  await expect(row.getByTitle(name, { exact: true })).toBeVisible();
});

test("the solve settings list only what the user sets", async ({ page }) => {
  await gotoExample(page, "axial-bar");
  await openTree(page, "static");
  const panel = page.getByRole("main");
  await expect(page.getByText("U, S, RF")).toHaveCount(0);
  await expect(panel.getByText(/^Static · /)).toHaveCount(0);
  await expect(page.getByText("Solver", { exact: true })).toBeVisible();
});

test("the averaging threshold is named, and explained on hover @pipeline", async ({
  page,
}) => {
  await gotoExample(page, "axial-bar");
  await solve(page);
  await page.getByTestId("plot-field").selectOption("Von Mises stress");
  await expect(
    page.getByRole("combobox", { name: "Nodal averaging" }),
  ).toHaveValue("element");
  await expect(
    page.getByRole("textbox", { name: "Averaging threshold (%)" }),
  ).toHaveValue("100");
  await expect(page.getByText("Averaging threshold (%)")).toHaveCount(0);
  await expect(
    page.getByRole("img", { name: /100 % always averages/ }),
  ).toBeVisible();
});

test("load that acts on a support is explained on hover @pipeline", async ({
  page,
}) => {
  await gotoExample(page, "cantilever-beam");
  // A support on the loaded tip: the load goes straight into it.
  await page.evaluate(() => {
    const store = (window as unknown as { __kofemStore: Store }).__kofemStore;
    const [load] = store.getState().loadGroups;
    store.getState().createBcGroup(
      load.faces.map((face) => ({
        label: "Tip",
        nodeIds: face.nodeIds,
        geometry: "face",
      })),
      [0, 1, 2],
      [0, 0, 0],
    );
  });
  await solve(page);
  await page.getByTestId("tree-add-results").click();
  await page.getByTestId("add-reactions").click();
  const reactions = page.getByTestId("support-reactions");
  await expect(reactions).toBeVisible();
  await expect(reactions.getByText(/goes straight into/)).toHaveCount(0);
  await expect(
    reactions.getByRole("img", { name: /goes straight into the support/ }),
  ).toBeVisible();
});

test("a body the mesh made a shell names its thickness, not a sentence", async ({
  page,
}) => {
  await gotoExample(page, "cantilever-beam");
  await page.evaluate(() => {
    const store = (window as unknown as { __kofemStore: Store }).__kofemStore;
    const [body] = store.getState().properties;
    store.setState({
      properties: [
        { ...body, discretization: "shell" },
        {
          id: 99,
          materialId: body.materialId,
          discretization: "shell",
          sourceBodyId: body.id,
          thickness: 40.000125,
        },
      ],
    });
  });
  await page.getByTestId("tree-body-1").click();
  await expect(page.getByTestId("body-shell-thickness-1")).toHaveText(
    "t = 40 mm",
  );
  await expect(page.getByText(/Idealised as shells/)).toHaveCount(0);
});

test("the density view explains its threshold on hover @pipeline", async ({
  page,
}) => {
  await gotoExample(page, "mbb-beam-topopt");
  await openTree(page, "topopt");
  await page.getByRole("button", { name: "Advanced" }).click();
  await page.getByLabel("Max iters").fill("3");
  await page.getByRole("button", { name: /Run optimization/ }).click();
  await expect(page.getByText("Density threshold")).toBeVisible();
  // SIMP has no level set, so its hint does not name one.
  const hint = page.getByRole("img", { name: /crosses the threshold/ });
  await expect(hint).toBeVisible();
  await expect(hint).not.toHaveAttribute("aria-label", /level set/);
  await expect(page.getByText(/crosses the cutoff/)).toHaveCount(0);
});
