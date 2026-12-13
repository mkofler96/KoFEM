// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Changing a body and changing it back gives back the model it was (KOF-628):
// a body switched Solid → Shell → Solid solves as if it had never been
// switched, and a body suppressed and un-suppressed comes back with its
// supports and loads.
//
// fin_two_parts.step: a 50 × 100 × 30 mm base block (body 1) with a 2 mm fin
// (body 2). The block's top is clamped and a load pushes on a face, both
// picked as whole CAD faces, so each re-mesh carries them over.

import path from "node:path";
import type { Page } from "@playwright/test";
import { test, expect } from "./coverage";
import { importStep } from "./fixtures/app";
import { openBody, openTree, setElementType } from "./fixtures/tree";

const FIN_TWO_PARTS = path.resolve("..", "test_files", "fin_two_parts.step");

interface Store {
  getState(): {
    nodes: { id: number; x: number; y: number; z: number }[];
    elements: { type: string; propertyId: number }[];
    properties: unknown[];
    surfaceTriangles: [number, number, number][] | null;
    surfaceFaceIds: number[] | null;
    stepSurface: { faceIds?: number[]; bodyIds?: number[] } | null;
    bcGroups: { name: string; faces: unknown[] }[];
    loadGroups: { name: string; faces: unknown[] }[];
    fitViewTrigger: number;
    result: { displacements: Float64Array } | null;
    remeshNotice: string | null;
    createBcGroup(
      faces: {
        label: string;
        nodeIds: number[];
        geometry: string;
        cadFaceId: number;
      }[],
      dofs: number[],
      values: number[],
    ): void;
    createLoadGroup(
      faces: {
        label: string;
        nodeIds: number[];
        geometry: string;
        cadFaceId: number;
      }[],
      dof: number,
      totalForce: number,
      kind: string,
      components: [number, number, number],
    ): void;
  };
}

const generation = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { __kofemStore: Store }).__kofemStore.getState()
        .fitViewTrigger,
  );

async function mesh(page: Page): Promise<void> {
  const before = await generation(page);
  const add = page.getByTestId("tree-add-mesh");
  await (
    (await add.count()) > 0 ? add : page.getByTestId("tree-mesh-1")
  ).click();
  await page
    .getByRole("button")
    .filter({ hasText: /generate mesh/i })
    .click();
  await expect.poll(() => generation(page)).toBeGreaterThan(before);
}

// Clamp the block's top face and load a face of body `loadBody` whose nodes
// all sit at the extreme of `axis`, each picked as one whole CAD face.
async function supportAndLoad(page: Page, loadBody: number): Promise<void> {
  await page.evaluate((body) => {
    const store = (window as unknown as { __kofemStore: Store }).__kofemStore;
    const state = store.getState();
    const surface = state.stepSurface;
    const tris = state.surfaceTriangles;
    const faceIds = state.surfaceFaceIds;
    if (!surface?.faceIds || !surface.bodyIds || !tris || !faceIds)
      throw new Error("the mesh has no CAD faces");
    const bodyOfFace = new Map<number, number>();
    surface.faceIds.forEach((face, t) =>
      bodyOfFace.set(face, surface.bodyIds?.[t] ?? 0),
    );
    const byId = new Map(state.nodes.map((n) => [n.id, n]));
    const faceNodes = new Map<number, Set<number>>();
    tris.forEach((tri, t) => {
      const set = faceNodes.get(faceIds[t]) ?? new Set<number>();
      for (const id of tri) set.add(id);
      faceNodes.set(faceIds[t], set);
    });
    const flat = (
      owner: number,
      coord: "x" | "y" | "z",
      pick: (values: number[]) => number,
    ) => {
      const candidates = [...faceNodes].filter(
        ([face]) => bodyOfFace.get(face) === owner,
      );
      const target = pick(
        candidates.flatMap(([, ids]) =>
          [...ids].map(
            (id) => (byId.get(id) as { [k: string]: number })[coord],
          ),
        ),
      );
      const hit = candidates.find(([, ids]) =>
        [...ids].every(
          (id) =>
            Math.abs(
              (byId.get(id) as { [k: string]: number })[coord] - target,
            ) < 1e-6,
        ),
      );
      if (!hit) throw new Error(`no flat face of body ${owner} at ${coord}`);
      return { face: hit[0], nodeIds: [...hit[1]].sort((a, b) => a - b) };
    };
    const top = flat(1, "z", (v) => Math.max(...v));
    const side = flat(body, "x", (v) => Math.max(...v));
    state.createBcGroup(
      [
        {
          label: `Face ${top.face}`,
          nodeIds: top.nodeIds,
          geometry: "face",
          cadFaceId: top.face,
        },
      ],
      [0, 1, 2],
      [0, 0, 0],
    );
    store.getState().createLoadGroup(
      [
        {
          label: `Face ${side.face}`,
          nodeIds: side.nodeIds,
          geometry: "face",
          cadFaceId: side.face,
        },
      ],
      1,
      100,
      "force",
      [0, 100, 0],
    );
  }, loadBody);
}

async function solve(page: Page): Promise<void> {
  const study = page.getByTestId("tree-study-1");
  if ((await study.count()) === 0) {
    await page.getByTestId("tree-add-studies").click();
    await page.getByTestId("add-study-static").click();
  } else await study.click();
  const run = page.getByRole("button", { name: /Run static solve/ });
  await expect(run).toBeEnabled();
  await run.click();
  await expect(page.getByTestId("colorbar")).toBeVisible();
}

// What the solve gave, and on which model.
const solved = (page: Page) =>
  page.evaluate(() => {
    const state = (
      window as unknown as { __kofemStore: Store }
    ).__kofemStore.getState();
    if (!state.result) throw new Error("no result");
    let max = 0;
    for (const value of state.result.displacements)
      max = Math.max(max, Math.abs(value));
    return {
      nodes: state.nodes.length,
      elementTypes: [...new Set(state.elements.map((e) => e.type))].sort(),
      properties: state.properties,
      supports: state.bcGroups.map((g) => g.name),
      loads: state.loadGroups.map((g) => g.name),
      maxDisplacement: max,
    };
  });

test("a body switched Solid → Shell → Solid solves as if never switched @pipeline", async ({
  page,
}) => {
  await importStep(page, FIN_TWO_PARTS);
  await mesh(page);
  await supportAndLoad(page, 1);
  await solve(page);
  const never = await solved(page);
  expect(never.elementTypes).toEqual(["CTETRA"]);

  await setElementType(page, 2, "shell");
  await mesh(page);
  await solve(page);
  expect((await solved(page)).elementTypes).toEqual(["CTETRA", "CTRIA3"]);

  await setElementType(page, 2, "solid");
  await mesh(page);
  // The 2 mm fin is too thin for linear tets: the note offers the remedies
  // the model takes, shells among them.
  await openTree(page, "static");
  await expect(page.getByText(/Thin wall on body 2/)).toBeVisible();
  await expect(page.getByText(/takes neither quadratic/)).toHaveCount(0);
  await solve(page);
  const back = await solved(page);
  expect(back.elementTypes).toEqual(never.elementTypes);
  expect(back.nodes).toBe(never.nodes);
  expect(back.properties).toEqual(never.properties);
  expect(back.supports).toEqual(never.supports);
  expect(back.loads).toEqual(never.loads);
  expect(back.maxDisplacement).toBeCloseTo(never.maxDisplacement, 9);
});

test("a body suppressed and un-suppressed comes back with its loads @pipeline", async ({
  page,
}) => {
  await importStep(page, FIN_TWO_PARTS);
  await mesh(page);
  // The load is on the fin, the body that is suppressed.
  await supportAndLoad(page, 2);
  await solve(page);
  const before = await solved(page);

  await openBody(page, 2);
  await page.getByTestId("body-suppressed-2").check();
  await mesh(page);
  const notice = await page.evaluate(
    () =>
      (window as unknown as { __kofemStore: Store }).__kofemStore.getState()
        .remeshNotice,
  );
  expect(notice ?? "").not.toMatch(/pick again/i);
  expect(
    await page.evaluate(() =>
      (window as unknown as { __kofemStore: Store }).__kofemStore
        .getState()
        .loadGroups.map((g) => g.name),
    ),
  ).toEqual(before.loads);

  await openBody(page, 2);
  await page.getByTestId("body-suppressed-2").uncheck();
  await mesh(page);
  await solve(page);
  const after = await solved(page);
  expect(after.nodes).toBe(before.nodes);
  expect(after.properties).toEqual(before.properties);
  expect(after.supports).toEqual(before.supports);
  expect(after.loads).toEqual(before.loads);
  expect(after.maxDisplacement).toBeCloseTo(before.maxDisplacement, 9);
});
