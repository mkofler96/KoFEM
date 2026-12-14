// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The MBB beam gallery example, built by hand: every step a user takes, through
// the UI, with real clicks on the faces — the recipe in
// examples/gallery/recipes/mbb-beam-topopt.mjs. examples-by-hand.spec.ts walks
// that recipe to the optimization and gets the published final compliance;
// this test covers what that one does not. It proves two things:
//
//   1. the example is something a user can make: from a plain block, the split
//      tool carves the pads, the pick panels put the supports and the load on
//      them, and the result is the very model the gallery ships (same CAD
//      faces, same supports, same load);
//   2. a finer re-mesh keeps the supports and the load — they sit on CAD faces,
//      not on the old mesh's nodes.

import { test, expect } from "./coverage";
import { waitForStore } from "./fixtures/app";
import type { Page } from "@playwright/test";
import { geometryCounts, importStepText, splitFaceAt } from "./fixtures/split";
import { clickModelAt, lookFrom } from "./fixtures/viewport";
import mbbRecipe from "../../examples/gallery/recipes/mbb-beam-topopt.mjs";
import { openTree, addBoundary, type MeshEntry } from "./fixtures/tree";

// The plain 300 × 50 × 10 mm block the example's page links.
const BLOCK = mbbRecipe.step();
const FROM_BELOW: [number, number, number] = [0.3, -1, 0.6];
const FROM_ABOVE: [number, number, number] = [0.3, 1, 0.6];
// The example's mesh size, and a finer one to re-mesh at.
const SIZE = mbbRecipe.mesh.maxElementSize;
const FINER = 0.8 * SIZE;

interface GroupSummary {
  name: string;
  dofs?: number[];
  components?: number[];
  // `onMesh`: the entry's nodes are exactly the current mesh's nodes of its
  // CAD face — what a fresh pick of that face would give.
  faces: { cadFaceId?: number; nodes: number; onMesh: boolean }[];
}

function readModel(page: Page) {
  return page.evaluate(() => {
    const state = (
      window as unknown as {
        __kofemStore: {
          getState(): {
            nodes: unknown[];
            bcGroups: {
              name: string;
              dofs: number[];
              faces: { cadFaceId?: number; nodeIds: number[] }[];
            }[];
            loadGroups: {
              name: string;
              components?: number[];
              faces: { cadFaceId?: number; nodeIds: number[] }[];
            }[];
            surfaceLoads: unknown[];
            remeshNotice: string | null;
            surfaceTriangles: [number, number, number][] | null;
            surfaceFaceIds: number[] | null;
          };
        };
      }
    ).__kofemStore.getState();
    const nodesOfFace = (id: number | undefined) => {
      const set = new Set<number>();
      state.surfaceTriangles?.forEach((tri, t) => {
        if (state.surfaceFaceIds?.[t] === id) tri.forEach((n) => set.add(n));
      });
      return [...set].sort((a, b) => a - b).join(",");
    };
    const faces = (list: { cadFaceId?: number; nodeIds: number[] }[]) =>
      list.map((f) => ({
        cadFaceId: f.cadFaceId,
        nodes: f.nodeIds.length,
        onMesh:
          [...f.nodeIds].sort((a, b) => a - b).join(",") ===
          nodesOfFace(f.cadFaceId),
      }));
    return {
      nodes: state.nodes.length,
      bc: state.bcGroups.map((g) => ({
        name: g.name,
        dofs: g.dofs,
        faces: faces(g.faces),
      })) as GroupSummary[],
      load: state.loadGroups.map((g) => ({
        name: g.name,
        components: g.components,
        faces: faces(g.faces),
      })) as GroupSummary[],
      surfaceLoads: state.surfaceLoads.length,
      remeshNotice: state.remeshNotice,
    };
  });
}

async function mesh(
  page: Page,
  entry: MeshEntry,
  maxSize: string,
): Promise<void> {
  const before = (await readModel(page)).nodes;
  await openTree(page, entry);
  await page.getByTestId("max-element-size").fill(maxSize);
  await page.getByTestId("min-element-size").fill(String(Number(maxSize) / 10));
  await page.getByRole("button", { name: /generate mesh/i }).click();
  await expect.poll(async () => (await readModel(page)).nodes).not.toBe(before);
}

async function pickSupport(
  page: Page,
  at: [number, number, number],
  keep: string[],
): Promise<void> {
  await addBoundary(page, "bc");
  await lookFrom(page, FROM_BELOW);
  await clickModelAt(page, at);
  for (const dof of ["Ux", "Uy", "Uz"]) {
    const box = page.getByLabel(dof, { exact: true });
    if ((await box.isChecked()) !== keep.includes(dof)) await box.click();
  }
  await page.getByRole("button", { name: "Apply BC" }).click();
}

test("the MBB beam example can be built by hand, and survives a finer re-mesh @pipeline", async ({
  page,
}) => {
  // ── Geometry: a plain block, four cuts ──────────────────────────────────────
  await importStepText(page, BLOCK);
  expect((await geometryCounts(page)).faces).toBe(6);
  await openTree(page, "split");
  await page.getByTestId("split-open").click();
  await lookFrom(page, FROM_BELOW);
  await splitFaceAt(page, [150, 0, 5], 5); // pin pad
  await splitFaceAt(page, [150, 0, 5], 295); // roller pad
  await lookFrom(page, FROM_ABOVE);
  await splitFaceAt(page, [100, 50, 5], 145);
  await splitFaceAt(page, [200, 50, 5], 155); // load pad
  expect(await geometryCounts(page)).toEqual({
    faces: 10,
    bodies: 1,
    edits: 4,
  });
  await page.getByRole("button", { name: "Close" }).click();

  // ── Mesh, supports, load ────────────────────────────────────────────────────
  await mesh(page, "add-mesh", String(SIZE));
  await pickSupport(page, [2.5, 0, 5], ["Ux", "Uy", "Uz"]); // pin
  await pickSupport(page, [297.5, 0, 5], ["Uy"]); // roller

  await addBoundary(page, "load");
  await lookFrom(page, FROM_ABOVE);
  await clickModelAt(page, [150, 50, 5]);
  await page.getByText("Fy (N)").locator("..").locator("input").fill("-1000");
  await page.getByRole("button", { name: "Apply Load" }).click();
  // Applying is saving: the new load opens as saved, with no editor waiting
  // for a second confirmation.
  await expect(page.getByTestId("panel-title")).toHaveText("Load 1");
  await expect(page.getByTestId("load-edit-form")).toBeHidden();

  const built = await readModel(page);
  expect(built.bc.map((g) => g.dofs)).toEqual([[0, 1, 2], [1]]);
  expect(built.load).toHaveLength(1);
  expect(built.load[0].components).toEqual([0, -1000, 0]);
  expect(built.surfaceLoads).toBe(1);
  // Every pick was a whole CAD face — the pads the split made.
  const picked = [...built.bc, ...built.load].map((g) => g.faces[0]);
  for (const face of picked) {
    expect(face.cadFaceId).toBeDefined();
    expect(face.onMesh).toBe(true);
  }
  expect(new Set(picked.map((f) => f.cadFaceId)).size).toBe(3);

  // ── A finer mesh keeps them ─────────────────────────────────────────────────
  await mesh(page, "mesh", String(FINER));
  const finer = await readModel(page);
  expect(finer.nodes).toBeGreaterThan(built.nodes);
  expect(finer.bc.map((g) => g.dofs)).toEqual([[0, 1, 2], [1]]);
  expect(finer.load[0].components).toEqual([0, -1000, 0]);
  expect(finer.surfaceLoads).toBe(1);
  const finerPicked = [...finer.bc, ...finer.load].map((g) => g.faces[0]);
  expect(finerPicked.map((f) => f.cadFaceId)).toEqual(
    picked.map((f) => f.cadFaceId),
  );
  // Re-resolved, not kept: each entry holds the NEW mesh's nodes of its face.
  for (const face of finerPicked) expect(face.onMesh).toBe(true);
  // Every group kept, so the mesh panel has nothing to tell (KOF-633).
  await expect(page.getByTestId("remesh-notice")).toHaveCount(0);

  // ── …and it is the model the gallery ships ──────────────────────────────────
  // Same split, same file, same CAD face numbering: the example's supports and
  // load sit on exactly the faces picked here. At the example's mesh size the
  // pads carry the same nodes as the hand-built mesh of that size did.
  await page.goto("/app/?example=mbb-beam-topopt");
  await waitForStore(page);
  await expect
    .poll(async () => (await readModel(page)).nodes)
    .toBeGreaterThan(0);
  const shipped = await readModel(page);
  expect(shipped.bc.map((g) => g.dofs)).toEqual([[0, 1, 2], [1]]);
  expect(shipped.load[0].components).toEqual([0, -1000, 0]);
  expect([...shipped.bc, ...shipped.load].map((g) => g.faces[0])).toEqual(
    picked,
  );
});
