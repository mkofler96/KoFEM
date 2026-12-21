// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-312: a thin-walled tube meshed with linear elements gets the thin-wall
// pre-flight warning. A tube has no opposite planar faces, so only the
// curved-wall pass finds it. Shell collapses curved walls too (KOF-448), so
// the advice offers it as for a flat wall, unless the model refuses a shell.

import { test, expect } from "./coverage";
import { annulusStep } from "../../examples/gallery/step-prism.mjs";
import { gotoApp, startEmptyAnalysis } from "./fixtures/app";
import { openTree } from "./fixtures/tree";

// 2 mm wall, 40/44 mm bore/outside, 60 mm long.
const TUBE = Buffer.from(annulusStep(20, 22, 60, "thin tube"));

test("a thin tube with linear elements gets the thin-wall warning, with the Shell advice @pipeline", async ({
  page,
}) => {
  await gotoApp(page);
  await startEmptyAnalysis(page);
  await page.locator('input[type="file"][accept=".stp,.step"]').setInputFiles({
    name: "thin-tube.step",
    mimeType: "application/octet-stream",
    buffer: TUBE,
  });
  const meshButton = page.getByRole("button", { name: /Generate mesh/ });
  await expect(meshButton).toBeVisible();
  // The suggested element size, linear elements (the default).
  await meshButton.click();
  await expect(page.getByTestId("mesh-summary")).toBeVisible();
  await expect(page.getByTestId("mesh-body-1-edge")).toContainText("mm");
  await expect(page.getByText(/Thin wall/)).toHaveCount(0);

  await openTree(page, "static");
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
// quadratic elements, the setting the Mesh panel holds; the warning goes, since
// quadratic elements do not lock through a thin wall.
test("the thin-wall warning switches to quadratic elements in one click @pipeline", async ({
  page,
}) => {
  await gotoApp(page);
  await startEmptyAnalysis(page);
  await page.locator('input[type="file"][accept=".stp,.step"]').setInputFiles({
    name: "thin-tube.step",
    mimeType: "application/octet-stream",
    buffer: TUBE,
  });
  await page.getByRole("button", { name: /Generate mesh/ }).click();
  await expect(page.getByTestId("mesh-summary")).toBeVisible();

  await openTree(page, "static");
  const warning = page
    .getByTestId("check-fail")
    .filter({ hasText: "Thin wall on body 1" });
  await expect(warning).toHaveCount(1);
  await warning.getByRole("button", { name: "Use quadratic elements" }).click();

  await expect(page.getByText(/Thin wall on body/)).toHaveCount(0);
  await expect(page.getByText("Quadratic (2nd order)")).toBeVisible();
});

// KOF-505: a model with contact solves with quadratic elements but not with
// a shell, so its thin-wall warning advises quadratic elements alone.
test("with a contact, the thin-wall warning advises quadratic elements, not Shell @pipeline", async ({
  page,
}) => {
  await gotoApp(page);
  await startEmptyAnalysis(page);
  await page.locator('input[type="file"][accept=".stp,.step"]').setInputFiles({
    name: "thin-tube.step",
    mimeType: "application/octet-stream",
    buffer: TUBE,
  });
  await page.getByRole("button", { name: /Generate mesh/ }).click();
  await expect(page.getByTestId("mesh-summary")).toBeVisible();
  // A contact between the bore and the outside, as the picked faces store it.
  await page.evaluate(() => {
    const store = (
      window as Window & {
        __kofemStore?: {
          getState(): { nodes: { id: number; x: number; y: number }[] };
          setState(patch: object): void;
        };
      }
    ).__kofemStore;
    if (!store) throw new Error("the model store is not exposed");
    const at = (radius: number) =>
      store
        .getState()
        .nodes.filter(
          (node) => Math.abs(Math.hypot(node.x, node.y) - radius) < 1e-6,
        )
        .map((node) => node.id);
    store.setState({
      contactGroups: [
        {
          id: 1,
          name: "Contact 1",
          facesA: [{ id: 1, label: "Bore", nodeIds: at(20) }],
          facesB: [{ id: 2, label: "Outside", nodeIds: at(22) }],
        },
      ],
    });
  });

  await openTree(page, "static");
  const warning = page
    .getByTestId("check-fail")
    .filter({ hasText: "Thin wall on body 1" });
  await expect(warning).toHaveCount(1);
  await expect(warning).toContainText("Use quadratic elements.");
  await expect(warning).not.toContainText("Shell");
  await expect(
    warning.getByRole("button", { name: "Use quadratic elements" }),
  ).toBeVisible();
});

// KOF-567: a thin-wall check that fails is a warning that says so, not an
// empty list that reads as "no thin walls". Surface data whose triangles and
// CAD face ids do not pair up makes the check refuse the mesh; that cause is
// KoFEM's defect, so the warning says what the user can do instead.
test("a thin-wall check that fails says so in the pre-flight @pipeline", async ({
  page,
}) => {
  await gotoApp(page);
  await startEmptyAnalysis(page);
  await page.locator('input[type="file"][accept=".stp,.step"]').setInputFiles({
    name: "thin-tube.step",
    mimeType: "application/octet-stream",
    buffer: TUBE,
  });
  await page.getByRole("button", { name: /Generate mesh/ }).click();
  await expect(page.getByTestId("mesh-summary")).toBeVisible();

  await openTree(page, "static");
  await expect(
    page.getByTestId("check-fail").filter({ hasText: "Thin wall on body 1" }),
  ).toHaveCount(1);

  await page.evaluate(() => {
    const store = (
      window as Window & {
        __kofemStore?: {
          getState(): { surfaceFaceIds: number[] | null };
          setState(patch: { surfaceFaceIds: number[] }): void;
        };
      }
    ).__kofemStore;
    if (!store) throw new Error("the model store is not exposed");
    const faceIds = store.getState().surfaceFaceIds;
    if (!faceIds) throw new Error("the mesh has no CAD face ids");
    store.setState({ surfaceFaceIds: faceIds.slice(1) });
  });

  const failure = page
    .getByTestId("check-fail")
    .filter({ hasText: "Wall thickness could not be checked" });
  await expect(failure).toHaveCount(1);
  await expect(failure).toContainText("use quadratic elements");
  await expect(failure).not.toContainText("CAD face ids");
  await expect(
    failure.getByRole("button", { name: "Use quadratic elements" }),
  ).toBeVisible();
  await expect(page.getByText(/Thin wall on body/)).toHaveCount(0);
});
