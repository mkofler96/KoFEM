// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A two-body part built and solved through the app, for the tests that change
// a body and check what comes back (KOF-628): mesh, a clamp and a load picked
// as whole CAD faces, so every re-mesh carries them over, and the solve.

import { expect, type Page } from "@playwright/test";

export interface Store {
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

export const generation = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { __kofemStore: Store }).__kofemStore.getState()
        .fitViewTrigger,
  );

export async function mesh(page: Page): Promise<void> {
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

// Clamp body 1's top face (z = 30) and push sideways (+y, 100 N) on body
// `loadBody`'s face at its largest x, each picked as one whole CAD face.
export async function supportAndLoad(
  page: Page,
  loadBody: number,
): Promise<void> {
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

export async function solve(page: Page): Promise<void> {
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
export const solved = (page: Page) =>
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
