// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-574: hovering a model tree row lights up what it stands for in the
// view, as hovering a body or an interface already does. A support, load, tie,
// contact or coupling lights up its faces on the mesh (a coupling also its
// spider and point), a face refinement its CAD faces, a body refinement its
// body. Leaving the row removes the highlight; a hidden row lights up nothing.

import type { Page } from "@playwright/test";
import { test, expect } from "./coverage";
import { drawnObjects } from "./fixtures/viewport";

type Store = {
  getState(): {
    bcGroups: { id: number; faces: { nodeIds: number[] }[] }[];
    loadGroups: { id: number; faces: object[] }[];
    tieGroups: { id: number; facesA: object[]; facesB: object[] }[];
    contactGroups: { id: number }[];
    couplingGroups: { id: number }[];
    properties: { id: number }[];
    faceSizes: { faceIds: number[] }[];
    stepSurface: { faceIds?: number[] } | null;
    highlightBodyId: number | null;
    createContactGroup(a: object[], b: object[]): void;
    createCouplingGroup(
      faces: object[],
      point: number[],
      kind: string,
      dofs: number[],
    ): void;
    setRegionMaxElementSize(propertyId: number, size: string): void;
    startFaceSizePicking(faceIds: number[]): void;
    saveFaceRefinement(key: number | null, size: string): void;
    toggleBoundaryVisibility(kind: string, id: number): void;
  };
};

// The tied cantilever, plus a contact, a coupling and both refinements.
async function openModel(page: Page) {
  await page.goto("/app/?example=tie-cantilever");
  await page.waitForFunction(
    () =>
      (window as unknown as { __kofemStore?: Store }).__kofemStore?.getState()
        .tieGroups.length,
  );
  return page.evaluate(() => {
    const store = (window as unknown as { __kofemStore: Store }).__kofemStore;
    const strip = (entry: object) => {
      const copy: Record<string, unknown> = { ...entry };
      delete copy.id;
      return copy;
    };
    const first = store.getState();
    const tie = first.tieGroups[0];
    first.createContactGroup(tie.facesA.map(strip), tie.facesB.map(strip));
    first.createCouplingGroup(
      first.loadGroups[0].faces.map(strip),
      [0, 0, 0],
      "distributing",
      [0, 1, 2, 3, 4, 5],
    );
    first.setRegionMaxElementSize(first.properties[0].id, "5");
    const cadFace = first.stepSurface?.faceIds?.[0];
    if (cadFace === undefined) throw new Error("the model has no CAD faces");
    first.startFaceSizePicking([cadFace]);
    first.saveFaceRefinement(null, "2");
    const state = store.getState();
    return {
      bc: state.bcGroups[0].id,
      load: state.loadGroups[0].id,
      tie: state.tieGroups[0].id,
      contact: state.contactGroups[0].id,
      coupling: state.couplingGroups[0].id,
      body: state.properties[0].id,
      faceRefinement: Math.min(...state.faceSizes[0].faceIds),
    };
  });
}

const row = (page: Page, kind: string, id: number) =>
  page.getByTestId(`tree-${kind}-${id}`);

async function leaveTree(page: Page) {
  await page.mouse.move(0, 0);
}

test("hovering a support, load, tie, contact or coupling row lights up its faces", async ({
  page,
}) => {
  const ids = await openModel(page);
  for (const kind of ["bc", "load", "tie", "contact", "coupling"] as const) {
    await row(page, kind, ids[kind]).hover();
    expect(await drawnObjects(page, "tree-hover-face")).toBeGreaterThan(0);
    await leaveTree(page);
    expect(await drawnObjects(page, "tree-hover-face")).toBe(0);
  }
});

test("hovering a coupling row also lights up its spider and point", async ({
  page,
}) => {
  const ids = await openModel(page);
  await row(page, "coupling", ids.coupling).hover();
  expect(await drawnObjects(page, "tree-hover-spider")).toBe(1);
  await leaveTree(page);
  expect(await drawnObjects(page, "tree-hover-spider")).toBe(0);
});

test("a hidden support lights up nothing", async ({ page }) => {
  const ids = await openModel(page);
  await row(page, "bc", ids.bc).hover();
  await page.getByTestId(`tree-eye-bc-${ids.bc}`).click();
  await row(page, "bc", ids.bc).hover();
  expect(await drawnObjects(page, "tree-hover-face")).toBe(0);
});

test("hovering a refinement lights up its faces or its body", async ({
  page,
}) => {
  const ids = await openModel(page);
  await row(page, "faceRefinement", ids.faceRefinement).hover();
  expect(await drawnObjects(page, "tree-hover-cad-face")).toBe(1);
  await leaveTree(page);
  expect(await drawnObjects(page, "tree-hover-cad-face")).toBe(0);

  await row(page, "bodyRefinement", ids.body).hover();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __kofemStore: Store }).__kofemStore.getState()
            .highlightBodyId,
      ),
    )
    .toBe(ids.body);
  await leaveTree(page);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __kofemStore: Store }).__kofemStore.getState()
            .highlightBodyId,
      ),
    )
    .toBeNull();
});
