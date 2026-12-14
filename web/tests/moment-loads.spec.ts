// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { test, expect } from "./coverage";
import { bootstrapCantilever } from "./fixtures/cantilever";

// A moment on a face reaches the solve as a surface load over the face's
// element faces, which the Rust module spreads by the area each node carries
// (KOF-626). The resultants and the stress against the hand calculation are
// pinned in crates/kofem-fem/tests/moment_load.rs and
// tests/integration/moment-load.test.mjs; here the app's store and worker.

type SurfaceLoad = {
  type: string;
  moment?: [number, number, number];
  faces: number[][];
  name?: string;
  unmatchedSelections?: number;
};

type Store = {
  getState(): {
    nodes: { id: number; x: number; y: number; z: number }[];
    loads: { nodeId: number; dof: number; value: number }[];
    surfaceLoads: SurfaceLoad[];
    clearLoads(): void;
    createLoadGroup(
      faces: { label: string; nodeIds: number[] }[],
      dof: number,
      totalForce: number,
    ): void;
  };
};

for (const [axis, dof] of [
  ["x", 3],
  ["y", 4],
  ["z", 5],
] as const)
  test(`M${axis} on the end face reaches the solve as a moment over its quadrilaterals`, async ({
    page,
  }) => {
    await bootstrapCantilever(page);
    const result = await page.evaluate((momentDof) => {
      const store = (window as unknown as { __kofemStore: Store }).__kofemStore;
      // End face of the cantilever (x = 1): 3 × 3 nodes, 2 × 2 hex faces.
      const endNodes = store
        .getState()
        .nodes.filter((n) => Math.abs(n.x - 1.0) < 1e-9);
      store.getState().clearLoads();
      store
        .getState()
        .createLoadGroup(
          [{ label: "End face", nodeIds: endNodes.map((n) => n.id) }],
          momentDof,
          1000,
        );
      const { loads, surfaceLoads } = store.getState();
      return { nodeCount: endNodes.length, loads, surfaceLoads };
    }, dof);

    expect(result.nodeCount).toBe(9);
    expect(result.loads).toEqual([]);
    expect(result.surfaceLoads).toHaveLength(1);
    const [load] = result.surfaceLoads;
    const moment = [0, 0, 0];
    moment[dof - 3] = 1000;
    expect(load.type).toBe("moment");
    expect(load.moment).toEqual(moment);
    expect(load.unmatchedSelections).toBe(0);
    expect(load.faces).toHaveLength(4);
    for (const face of load.faces) expect(face).toHaveLength(4);
  });

test("a moment on an edge of a solid spans no face and is kept for the solve to refuse", async ({
  page,
}) => {
  await bootstrapCantilever(page);

  const result = await page.evaluate(() => {
    const store = (window as unknown as { __kofemStore: Store }).__kofemStore;
    // The y = 0, z = 0 edge of the cantilever: a line of nodes, no face of
    // the solid, so there is no area for the moment's traction.
    const edgeNodes = store
      .getState()
      .nodes.filter((n) => Math.abs(n.y) < 1e-9 && Math.abs(n.z) < 1e-9);
    store.getState().clearLoads();
    store.getState().createLoadGroup(
      [{ label: "x-axis edge", nodeIds: edgeNodes.map((n) => n.id) }],
      3, // Mx
      1000,
    );
    const { loads, surfaceLoads } = store.getState();
    return { nodeCount: edgeNodes.length, loads, surfaceLoads };
  });

  expect(result.nodeCount).toBeGreaterThan(1);
  expect(result.loads).toEqual([]);
  // Refused by name at the solve (surfaceLoadRefusal), not dropped.
  expect(result.surfaceLoads).toEqual([
    {
      type: "moment",
      moment: [1000, 0, 0],
      faces: [],
      name: expect.any(String),
      unmatchedSelections: 1,
    },
  ]);
});

// ── Solve integration ─────────────────────────────────────────────────────────

test("solve worker completes when loads include a moment (Mz)", async ({
  page,
}) => {
  await bootstrapCantilever(page);

  // Replace the default Fy force load with a Mz moment load, then feed the
  // solver payload straight into the worker — no UI.
  const result = (await page.evaluate(async () => {
    const store = (window as unknown as { __kofemStore: Store }).__kofemStore;
    const state = store.getState();
    const endNodes = state.nodes.filter((n) => Math.abs(n.x - 1.0) < 1e-9);
    state.clearLoads();
    state.createLoadGroup(
      [{ label: "End face", nodeIds: endNodes.map((n) => n.id) }],
      5, // Mz — 1 kN·m at the free end
      1000,
    );

    // Re-read after clearLoads/createLoadGroup so the payload carries the
    // mutated load set, not the snapshot taken above.
    const freshState = store.getState() as unknown as {
      nodes: unknown[];
      elements: unknown[];
      materials: unknown[];
      properties: unknown[];
      constraints: unknown[];
      loads: unknown[];
      surfaceLoads: unknown[];
    };
    const kofem = (
      window as unknown as {
        __kofem: {
          sendToWorker(name: string, payload: object): Promise<unknown>;
        };
      }
    ).__kofem;
    return kofem.sendToWorker("solve", {
      kind: "volume",
      solverMethod: "gauss-seidel",
      nodes: freshState.nodes,
      elements: freshState.elements,
      materials: freshState.materials,
      properties: freshState.properties,
      constraints: freshState.constraints,
      loads: freshState.loads,
      surfaceLoads: freshState.surfaceLoads,
    });
  })) as { displacements: number[] };

  // 3 displacement components per node — a complete solve with no NaNs, and
  // the moment bends the beam.
  expect(result.displacements.length).toBeGreaterThan(0);
  expect(result.displacements.every((v) => Number.isFinite(v))).toBe(true);
  expect(Math.max(...result.displacements.map(Math.abs))).toBeGreaterThan(0);
});
