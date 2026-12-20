// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-633: the app keeps the text it shows to what the user decides on, and
// puts explanations one hover away on a symbol named by them. Each test reads
// the panel as a screen reader does: by role and accessible name.

import type { Page } from "@playwright/test";
import { test, expect } from "./coverage";
import { gotoExample } from "./fixtures/app";
import { addBoundary, openTree } from "./fixtures/tree";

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
    loadGroups: { id: number; faces: { nodeIds: number[] }[] }[];
    updateLoadGroup(
      id: number,
      kind: string,
      totalForce: number,
      components: [number, number, number],
    ): void;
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
  await expect(page.getByRole("combobox", { name: "Solver" })).toBeVisible();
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

test("the tie form names its method plainly and explains its choices on hover", async ({
  page,
}) => {
  await gotoExample(page, "tie-cantilever");
  await addBoundary(page, "tie");
  const method = page.getByRole("combobox", { name: "Method" });
  await expect(method.locator("option:checked")).toHaveText("Constraint");
  await expect(page.getByText(/follow the opposite surface/)).toHaveCount(0);
  await expect(page.getByText(/whole of the two surfaces/i)).toHaveCount(0);
  await expect(page.getByText(/leave Surface B empty/i)).toHaveCount(0);
  await expect(
    page.getByRole("img", { name: /follow the opposite surface.*\(MPC\)/ }),
  ).toBeVisible();
  await expect(
    page.getByRole("img", { name: /whole of the two surfaces/i }),
  ).toBeVisible();
  await expect(
    page.getByRole("img", { name: /leave Surface B empty/i }),
  ).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Extent" })).toBeVisible();
});

test("the contact form explains itself on hover", async ({ page }) => {
  await gotoExample(page, "tie-cantilever");
  await addBoundary(page, "contact");
  await expect(page.getByText(/press on each other/)).toHaveCount(0);
  await expect(page.getByText(/finer surface follows/)).toHaveCount(0);
  await expect(
    page.getByRole("img", { name: /press on each other.*finer surface/s }),
  ).toBeVisible();
});

test("a load card shows its figures on hover, and its value fields are named", async ({
  page,
}) => {
  await gotoExample(page, "axial-bar");
  await page.locator('[data-testid^="tree-load-"]').click();
  await expect(page.getByText("10,000 mm² → 100 MPa")).toHaveCount(0);
  await expect(
    page.getByRole("img", { name: "10,000 mm² → 100 MPa" }),
  ).toBeVisible();
  const form = page.getByTestId("load-edit-form");
  await expect(form.getByRole("textbox", { name: "Fx (N)" })).toBeVisible();
  await form.getByRole("combobox", { name: "Type" }).selectOption("pressure");
  await expect(
    form.getByRole("textbox", { name: "Pressure (MPa)" }),
  ).toBeVisible();
});

test("a load card without a value says so in view", async ({ page }) => {
  await gotoExample(page, "axial-bar");
  await page.evaluate(() => {
    const store = (window as unknown as { __kofemStore: Store }).__kofemStore;
    const [load] = store.getState().loadGroups;
    store.getState().updateLoadGroup(load.id, "force", 0, [0, 0, 0]);
  });
  await page.locator('[data-testid^="tree-load-"]').click();
  await expect(page.getByTestId("group-summary")).toHaveText(
    "No value set · 10,000 mm²",
  );
});

test("the solver and averaging choices have plain names, the exact terms on hover @pipeline", async ({
  page,
}) => {
  await gotoExample(page, "axial-bar");
  await openTree(page, "static");
  const solver = page.getByRole("combobox", { name: "Solver" });
  await expect(solver.locator("option:checked")).toHaveText(
    "Multigrid (recommended)",
  );
  await expect(page.getByRole("img", { name: /\(AMG\)/ })).toBeVisible();
  await solve(page);
  await page.getByTestId("plot-field").selectOption("Von Mises stress");
  const averaging = page.getByRole("combobox", { name: "Nodal averaging" });
  await expect(averaging.locator("option:checked")).toHaveText("Automatic");
  await expect(averaging.locator("option")).not.toContainText([
    "Patch recovery",
  ]);
  await expect(page.getByRole("img", { name: /patch recovery/ })).toBeVisible();
});

test("the status bar names element kinds plainly, the exact type on hover @pipeline", async ({
  page,
}) => {
  await gotoExample(page, "cantilever-beam");
  await openTree(page, "mesh");
  const bar = page.getByTestId("status-bar");
  await expect(bar).not.toContainText(/C(TETRA|HEXA)/);
  await expect(bar.getByTitle(/^C(TETRA|HEXA)$/)).toHaveText(
    /^\d+ (tetrahedra|hexahedra)$/,
  );
});

test("the optimization names its settings plainly and does not repeat the element count", async ({
  page,
}) => {
  await gotoExample(page, "mbb-beam-topopt");
  await openTree(page, "topopt");
  const panel = page.getByTestId("optimize-panel");
  await expect(panel.getByText("Design domain")).toHaveCount(0);
  await expect(panel.getByText(/\d+ solid elements?/)).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Density" })).toHaveAttribute(
    "title",
    /SIMP/,
  );
  await expect(panel.getByText(/SIMP|r_min|Volume frac\./)).toHaveCount(0);
  await expect(
    panel.getByRole("textbox", { name: "Filter radius" }),
  ).toBeVisible();
  await expect(panel.getByRole("img", { name: /r_min/ })).toBeVisible();
  await expect(
    panel.getByRole("textbox", { name: "Volume fraction" }),
  ).toBeVisible();
  await panel.getByRole("button", { name: "Advanced" }).click();
  await expect(panel.getByRole("img", { name: /MMA/ })).toBeVisible();
  await expect(panel.getByText(/MMA/)).toHaveCount(0);
});
