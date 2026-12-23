// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Unit-level smoke test for the topology-optimization worker path (KOF-231):
// build a tiny solid tet mesh in the page, post it to the solver worker's
// `optimize_topology` message, and check that the engine returns a density field
// with one value per element and streams at least one per-iteration progress log
// line. It exercises the whole KOF-231 surface end to end — handleTopOpt's mesh
// packing, the Embind entry, the SIMP loop (KOF-230) and the progress channel —
// without needing a STEP import or the UI. The optimized layout itself (the
// "textbook truss") is validated separately in the native cases (KOF-234).

import { test, expect } from "./coverage";
import { gotoApp } from "./fixtures/app";

// A cantilever beam of unit cubes, each split into 6 tets (Freudenthal, all
// sharing the 0–7 body diagonal). Returns store-shaped nodes/elements plus the
// x=0 (built-in) and x=Lx (loaded) node ids, so the caller can constrain and
// load the two ends into a well-posed minimum-compliance problem.
function makeBeam(nx: number, ny: number, nz: number) {
  const nid = (ix: number, iy: number, iz: number) =>
    ix + (nx + 1) * (iy + (ny + 1) * iz);

  const nodes: { id: number; x: number; y: number; z: number }[] = [];
  for (let iz = 0; iz <= nz; iz++)
    for (let iy = 0; iy <= ny; iy++)
      for (let ix = 0; ix <= nx; ix++)
        nodes.push({ id: nid(ix, iy, iz), x: ix, y: iy, z: iz });

  // Local corner offsets 0..7 with bits (lx=1, ly=2, lz=4).
  const corner = [
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
    [1, 1, 0],
    [0, 0, 1],
    [1, 0, 1],
    [0, 1, 1],
    [1, 1, 1],
  ];
  const tets = [
    [0, 1, 3, 7],
    [0, 3, 2, 7],
    [0, 2, 6, 7],
    [0, 6, 4, 7],
    [0, 4, 5, 7],
    [0, 5, 1, 7],
  ];

  const elements: {
    id: number;
    type: string;
    nodeIds: number[];
    propertyId: number;
  }[] = [];
  for (let cz = 0; cz < nz; cz++)
    for (let cy = 0; cy < ny; cy++)
      for (let cx = 0; cx < nx; cx++) {
        const gnode = (local: number) =>
          nid(
            cx + corner[local][0],
            cy + corner[local][1],
            cz + corner[local][2],
          );
        for (const tet of tets)
          elements.push({
            id: elements.length,
            type: "CTETRA",
            nodeIds: tet.map(gnode),
            propertyId: 1,
          });
      }

  const fixedNodeIds = nodes.filter((n) => n.x === 0).map((n) => n.id);
  const loadedNodeIds = nodes.filter((n) => n.x === nx).map((n) => n.id);
  return { nodes, elements, fixedNodeIds, loadedNodeIds };
}

test("optimize_topology worker: density field of element length + progress logs", async ({
  page,
}) => {
  const logs: string[] = [];
  page.on("console", (msg) => logs.push(msg.text()));
  page.on("pageerror", (e) =>
    console.error(`[topopt-unit] page error: ${e.message}`),
  );

  await gotoApp(page);
  await page.waitForFunction(() => !!(window as any).__kofem);

  const result = (await page.evaluate(
    async (beam) => {
      const { nodes, elements, fixedNodeIds, loadedNodeIds } = beam;
      const constraints = fixedNodeIds.flatMap((nodeId) => [
        { nodeId, dof: 0 },
        { nodeId, dof: 1 },
        { nodeId, dof: 2 },
      ]);
      const loads = loadedNodeIds.map((nodeId) => ({
        nodeId,
        dof: 2,
        value: -100,
      }));

      const payload = {
        nodes,
        elements,
        materials: [
          {
            id: 1,
            name: "Steel",
            young: 210000,
            poisson: 0.3,
            density: 7.85e-9,
          },
        ],
        properties: [{ id: 1, materialId: 1 }],
        constraints,
        loads,
        settings: {
          objective: "min_compliance",
          constraints: { volumeFraction: 0.5 },
          penalty: 3,
          filterRadius: 1.5,
          moveLimit: 0.2,
          maxIterations: 8,
          tolerance: 0.01,
          keepLoadsAndSupportsSolid: false,
          projection: false,
        },
      };

      const res = (await (window as any).__kofem.sendToWorker(
        "optimize_topology",
        payload,
      )) as { density: Float64Array; history: unknown[] };
      return {
        densityLength: res.density.length,
        elementCount: elements.length,
        historyLength: res.history.length,
        allFinite: Array.from(res.density).every((d) => Number.isFinite(d)),
        inRange: Array.from(res.density).every((d) => d >= 0 && d <= 1),
      };
    },
    makeBeam(4, 1, 1),
  )) as {
    densityLength: number;
    elementCount: number;
    historyLength: number;
    allFinite: boolean;
    inRange: boolean;
  };

  // One density per element, all finite and within the SIMP [0, 1] bounds.
  expect(result.densityLength).toBe(result.elementCount);
  expect(result.historyLength).toBeGreaterThanOrEqual(1);
  expect(result.allFinite).toBe(true);
  expect(result.inRange).toBe(true);

  // At least one per-iteration progress line reached the log channel
  // ("[topopt] it N: c=… vol=… change=…" each iteration), and a solid SIMP run
  // optimizes in the Rust module (KOF-310), not in the engine.
  expect(logs.some((l) => l.includes("[topopt] it"))).toBe(true);
  expect(logs.some((l) => l.includes("solving with Rust multigrid CG"))).toBe(
    true,
  );
});

// A plate of CTRIA3 facets, n×n cells of two each over [0, n]², and its
// boundary and interior node ids.
function makePlate(n: number) {
  const id = (i: number, j: number) => i * (n + 1) + j + 1;
  const nodes: { id: number; x: number; y: number; z: number }[] = [];
  for (let i = 0; i <= n; i++)
    for (let j = 0; j <= n; j++) nodes.push({ id: id(i, j), x: i, y: j, z: 0 });
  const elements: {
    id: number;
    type: string;
    nodeIds: number[];
    propertyId: number;
  }[] = [];
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      const corners = [id(i, j), id(i + 1, j), id(i + 1, j + 1), id(i, j + 1)];
      for (const facet of [
        [0, 1, 2],
        [0, 2, 3],
      ])
        elements.push({
          id: elements.length + 1,
          type: "CTRIA3",
          nodeIds: facet.map((corner) => corners[corner]),
          propertyId: 1,
        });
    }
  const onEdge = (i: number, j: number) =>
    i === 0 || j === 0 || i === n || j === n;
  const edgeNodeIds: number[] = [];
  const innerNodeIds: number[] = [];
  for (let i = 0; i <= n; i++)
    for (let j = 0; j <= n; j++)
      (onEdge(i, j) ? edgeNodeIds : innerNodeIds).push(id(i, j));
  return { nodes, elements, edgeNodeIds, innerNodeIds };
}

// The shell and coupled design domains optimize in the Rust module too
// (KOF-310): a simply-supported plate of shells under a uniform load, and the
// solid beam with a distributing coupling, each through the worker.
test("optimize_topology worker: shell and coupled models optimize in Rust", async ({
  page,
}) => {
  const logs: string[] = [];
  page.on("console", (msg) => logs.push(msg.text()));
  await gotoApp(page);
  await page.waitForFunction(() =>
    Boolean((window as unknown as KofemTestHooks).__kofem),
  );

  const result = await page.evaluate(
    async ({ plate, beam }) => {
      const kofem = (window as unknown as KofemTestHooks).__kofem;
      if (!kofem)
        throw new Error("window.__kofem test hooks are not installed");
      const steel = {
        id: 1,
        name: "Steel",
        young: 210000,
        poisson: 0.3,
        density: 7.85e-9,
      };
      const settings = {
        method: "simp",
        objective: "min_compliance",
        constraints: { volumeFraction: 0.4 },
        penalty: 3,
        filterRadius: 1.5,
        moveLimit: 0.2,
        maxIterations: 6,
        tolerance: 0.01,
        keepLoadsAndSupportsSolid: false,
        projection: false,
      };
      const shell = (await kofem.sendToWorker("optimize_topology", {
        nodes: plate.nodes,
        elements: plate.elements,
        materials: [steel],
        properties: [{ id: 1, materialId: 1, thickness: 0.1 }],
        constraints: plate.edgeNodeIds.flatMap((nodeId) =>
          [0, 1, 2].map((dof) => ({ nodeId, dof })),
        ),
        loads: plate.innerNodeIds.map((nodeId) => ({
          nodeId,
          dof: 2,
          value: -1,
        })),
        settings,
      })) as {
        density: Float64Array;
        history: { compliance: number }[];
      };
      // A reference point one unit past the tip, carrying the load and
      // tied to all four tip nodes.
      const reference = 1000;
      const coupled = (await kofem.sendToWorker("optimize_topology", {
        nodes: [...beam.nodes, { id: reference, x: 5, y: 0.5, z: 0.5 }],
        elements: beam.elements,
        materials: [steel],
        properties: [{ id: 1, materialId: 1 }],
        constraints: beam.fixedNodeIds.flatMap((nodeId) =>
          [0, 1, 2].map((dof) => ({ nodeId, dof })),
        ),
        loads: [{ nodeId: reference, dof: 2, value: -100 }],
        couplings: [
          {
            name: "tip",
            kind: "distributing",
            dofs: [0, 1, 2, 3, 4, 5],
            refNodeId: reference,
            faces: [
              { nodeIds: beam.loadedNodeIds.slice(0, 3) },
              { nodeIds: beam.loadedNodeIds.slice(1, 4) },
            ],
          },
        ],
        settings,
      })) as {
        density: Float64Array;
        history: { compliance: number }[];
      };
      return {
        shell: {
          densityLength: shell.density.length,
          first: shell.history[0].compliance,
          last: shell.history[shell.history.length - 1].compliance,
        },
        coupled: {
          densityLength: coupled.density.length,
          historyLength: coupled.history.length,
        },
      };
    },
    { plate: makePlate(8), beam: makeBeam(4, 1, 1) },
  );

  expect(result.shell.densityLength).toBe(2 * 8 * 8);
  expect(result.shell.last).toBeLessThan(result.shell.first);
  expect(result.coupled.densityLength).toBe(6 * 4);
  expect(result.coupled.historyLength).toBeGreaterThanOrEqual(1);
  expect(
    logs.some((line) =>
      /\[topopt\] shell min_compliance.*Rust IC\(0\) CG/.test(line),
    ),
  ).toBe(true);
  expect(
    logs.some((line) =>
      /\[topopt\] coupled min_compliance.*Rust IC\(0\) CG/.test(line),
    ),
  ).toBe(true);
});

// A suppressed body is not in the mesh, so its element type no longer applies:
// a Shell-marked body that is suppressed must not make the solve or the
// optimizer of the remaining all-solid mesh ask for shell idealisation.
test("a suppressed Shell body does not block solving or optimizing the rest", async ({
  page,
}) => {
  await gotoApp(page);
  await page.waitForFunction(() =>
    Boolean((window as unknown as { __kofem?: unknown }).__kofem),
  );

  const outcome = (await page.evaluate(
    async (beam) => {
      const { nodes, elements, fixedNodeIds, loadedNodeIds } = beam;
      const model = {
        nodes,
        elements,
        materials: [
          {
            id: 1,
            name: "Steel",
            young: 210000,
            poisson: 0.3,
            density: 7.85e-9,
          },
        ],
        properties: [
          { id: 1, materialId: 1, discretization: "solid" },
          { id: 2, materialId: 1, discretization: "shell", suppressed: true },
        ],
        constraints: fixedNodeIds.flatMap((nodeId) => [
          { nodeId, dof: 0 },
          { nodeId, dof: 1 },
          { nodeId, dof: 2 },
        ]),
        loads: loadedNodeIds.map((nodeId) => ({ nodeId, dof: 2, value: -100 })),
        surfaceLoads: [],
        elementOrder: 1,
      };
      const run = async (name: string, payload: object) => {
        try {
          const win = window as unknown as {
            __kofem: {
              sendToWorker(name: string, payload: object): Promise<unknown>;
            };
          };
          await win.__kofem.sendToWorker(name, payload);
          return "ok";
        } catch (err) {
          return (err as Error).message;
        }
      };
      return {
        solve: await run("solve", {
          kind: "volume",
          ...model,
          solverMethod: "gauss-seidel",
        }),
        optimize: await run("optimize_topology", {
          ...model,
          settings: {
            objective: "min_compliance",
            constraints: { volumeFraction: 0.5 },
            penalty: 3,
            filterRadius: 1.5,
            moveLimit: 0.2,
            maxIterations: 2,
            tolerance: 0.01,
            keepLoadsAndSupportsSolid: false,
            projection: false,
          },
        }),
      };
    },
    makeBeam(4, 1, 1),
  )) as { solve: string; optimize: string };

  expect(outcome.solve).toBe("ok");
  expect(outcome.optimize).toBe("ok");
});

// The level-set method: same worker message with `method: "level_set"`. Besides
// the element densities it returns the nodal level set φ — one value per node,
// in payload node order, bounded to [−1, 1] — which the viewport contours at
// φ = 0 for the smooth boundary. The run starts from full material and walks the
// volume down, so the first history entry sits at volume 1.
test("optimize_topology worker: level-set method returns a nodal level set", async ({
  page,
}) => {
  page.on("pageerror", (e) =>
    console.error(`[topopt-levelset] page error: ${e.message}`),
  );

  await gotoApp(page);
  await page.waitForFunction(() =>
    Boolean((window as unknown as KofemTestHooks).__kofem),
  );

  const result = await page.evaluate(
    async (beam) => {
      const { nodes, elements, fixedNodeIds, loadedNodeIds } = beam;
      const kofem = (window as unknown as KofemTestHooks).__kofem;
      if (!kofem)
        throw new Error("window.__kofem test hooks are not installed");
      const res = (await kofem.sendToWorker("optimize_topology", {
        nodes,
        elements,
        materials: [
          {
            id: 1,
            name: "Steel",
            young: 210000,
            poisson: 0.3,
            density: 7.85e-9,
          },
        ],
        properties: [{ id: 1, materialId: 1 }],
        constraints: fixedNodeIds.flatMap((nodeId) =>
          [0, 1, 2].map((dof) => ({ nodeId, dof })),
        ),
        loads: loadedNodeIds.map((nodeId) => ({
          nodeId,
          dof: 2,
          value: -100,
        })),
        settings: {
          method: "level_set",
          objective: "min_compliance",
          constraints: { volumeFraction: 0.5 },
          filterRadius: 1,
          maxIterations: 40,
          tolerance: 0.01,
          keepLoadsAndSupportsSolid: false,
          projection: false,
        },
      })) as {
        density: Float64Array;
        levelSet?: Float64Array;
        history: { volume: number }[];
      };
      const phi = res.levelSet ? Array.from(res.levelSet) : [];
      return {
        nodeCount: nodes.length,
        elementCount: elements.length,
        densityLength: res.density.length,
        levelSetLength: phi.length,
        phiBounded: phi.every((v) => v >= -1 && v <= 1),
        hasBoundary: phi.some((v) => v > 0) && phi.some((v) => v < 0),
        densityInRange: Array.from(res.density).every((d) => d >= 0 && d <= 1),
        firstVolume: res.history[0].volume,
        lastVolume: res.history[res.history.length - 1].volume,
      };
    },
    makeBeam(8, 2, 2),
  );

  expect(result.densityLength).toBe(result.elementCount);
  expect(result.levelSetLength).toBe(result.nodeCount);
  expect(result.phiBounded).toBe(true);
  expect(result.hasBoundary).toBe(true);
  expect(result.densityInRange).toBe(true);
  expect(result.firstVolume).toBeCloseTo(1, 9);
  expect(Math.abs(result.lastVolume - 0.5)).toBeLessThan(0.01);
});

// A coupling routes even an all-solid model to the coupled optimizer, which is
// SIMP-only: a level-set request with a coupling must fail with a clear
// message rather than reach an engine entry that cannot run it.
test("optimize_topology worker: level set with a coupling is rejected clearly", async ({
  page,
}) => {
  await gotoApp(page);
  await page.waitForFunction(() =>
    Boolean((window as unknown as KofemTestHooks).__kofem),
  );

  const message = await page.evaluate(
    async (beam) => {
      const { nodes, elements, fixedNodeIds, loadedNodeIds } = beam;
      const kofem = (window as unknown as KofemTestHooks).__kofem;
      if (!kofem)
        throw new Error("window.__kofem test hooks are not installed");
      try {
        await kofem.sendToWorker("optimize_topology", {
          nodes,
          elements,
          materials: [
            {
              id: 1,
              name: "Steel",
              young: 210000,
              poisson: 0.3,
              density: 7.85e-9,
            },
          ],
          properties: [{ id: 1, materialId: 1 }],
          constraints: fixedNodeIds.flatMap((nodeId) =>
            [0, 1, 2].map((dof) => ({ nodeId, dof })),
          ),
          loads: loadedNodeIds.map((nodeId) => ({
            nodeId,
            dof: 2,
            value: -100,
          })),
          couplings: [
            {
              name: "tip",
              kind: "distributing",
              dofs: [0, 1, 2, 3, 4, 5],
              refNodeId: loadedNodeIds[0],
              faces: [{ nodeIds: loadedNodeIds.slice(0, 3) }],
            },
          ],
          settings: {
            method: "level_set",
            objective: "min_compliance",
            constraints: { volumeFraction: 0.5 },
            filterRadius: 1,
            maxIterations: 5,
            tolerance: 0.01,
            keepLoadsAndSupportsSolid: false,
            projection: false,
          },
        });
        return "resolved";
      } catch (err) {
        return (err as Error).message;
      }
    },
    makeBeam(4, 1, 1),
  );

  expect(message).toContain("level-set method does not support couplings");
});

// Live density streaming (KOF-240): the engine hands the worker the design
// density every iteration, and the worker forwards it as a progress message
// before the call resolves. One snapshot per iteration (streamEvery defaults to
// 1), iterations in order, the shape actually changing between snapshots, and
// the last snapshot bit-identical to the returned density.
type KofemTestHooks = {
  __kofem?: {
    sendToWorker(type: string, payload: unknown): Promise<unknown>;
    setProgressCallback(
      cb: ((progress: { it: number; density: Float64Array }) => void) | null,
    ): void;
  };
};

test("optimize_topology worker: streams the density every iteration", async ({
  page,
}) => {
  page.on("pageerror", (e) =>
    console.error(`[topopt-stream] page error: ${e.message}`),
  );

  await gotoApp(page);
  await page.waitForFunction(() =>
    Boolean((window as unknown as KofemTestHooks).__kofem),
  );

  const result = (await page.evaluate(
    async (beam) => {
      const { nodes, elements, fixedNodeIds, loadedNodeIds } = beam;
      const kofem = (window as unknown as KofemTestHooks).__kofem;
      if (!kofem)
        throw new Error("window.__kofem test hooks are not installed");
      const snapshots: { it: number; density: number[] }[] = [];
      kofem.setProgressCallback(
        ({ it, density }: { it: number; density: Float64Array }) =>
          snapshots.push({ it, density: Array.from(density) }),
      );
      const res = (await kofem.sendToWorker("optimize_topology", {
        nodes,
        elements,
        materials: [
          { id: 1, name: "Steel", young: 210000, poisson: 0.3, density: 0 },
        ],
        properties: [{ id: 1, materialId: 1 }],
        constraints: fixedNodeIds.flatMap((nodeId) =>
          [0, 1, 2].map((dof) => ({ nodeId, dof })),
        ),
        loads: loadedNodeIds.map((nodeId) => ({
          nodeId,
          dof: 2,
          value: -100,
        })),
        settings: {
          objective: "min_compliance",
          constraints: { volumeFraction: 0.5 },
          penalty: 3,
          filterRadius: 1.5,
          moveLimit: 0.2,
          maxIterations: 8,
          tolerance: 0.01,
          keepLoadsAndSupportsSolid: false,
          projection: false,
        },
      })) as { density: Float64Array; history: { it: number }[] };
      kofem.setProgressCallback(null);

      const last = snapshots[snapshots.length - 1];
      const final = Array.from(res.density);
      return {
        its: snapshots.map((snap) => snap.it),
        historyIts: res.history.map((h) => h.it),
        lengthsOk: snapshots.every(
          (snap) => snap.density.length === elements.length,
        ),
        lastMatchesFinal:
          last !== undefined &&
          last.density.length === final.length &&
          last.density.every((d, i) => d === final[i]),
        firstDiffersFromLast:
          snapshots.length > 1 &&
          snapshots[0].density.some((d, i) => d !== last.density[i]),
      };
    },
    makeBeam(4, 1, 1),
  )) as {
    its: number[];
    historyIts: number[];
    lengthsOk: boolean;
    lastMatchesFinal: boolean;
    firstDiffersFromLast: boolean;
  };

  expect(result.its.length).toBeGreaterThan(1);
  expect(result.its).toEqual(result.historyIts);
  expect(result.lengthsOk).toBe(true);
  expect(result.firstDiffersFromLast).toBe(true);
  expect(result.lastMatchesFinal).toBe(true);
});

// KOF-235: the min_volume objective (minimize volume s.t. compliance ≤ c_allow)
// runs through the same worker entry. The full-material compliance c_full is the
// least any design can reach, so a limit of 2·c_full is feasible and must shed
// material while meeting the limit, and a limit below c_full must be rejected.
test("optimize_topology worker: min_volume meets its compliance limit", async ({
  page,
}) => {
  await gotoApp(page);
  await page.waitForFunction(() =>
    Boolean((window as unknown as KofemTestHooks).__kofem),
  );

  const result = (await page.evaluate(
    async (beam) => {
      const { nodes, elements, fixedNodeIds, loadedNodeIds } = beam;
      type History = {
        it: number;
        objective: number;
        compliance: number;
        volume: number;
      }[];
      const kofem = (window as unknown as KofemTestHooks).__kofem;
      if (!kofem)
        throw new Error("window.__kofem test hooks are not installed");
      const run = async (settings: Record<string, unknown>) => {
        const payload = {
          nodes,
          elements,
          materials: [
            {
              id: 1,
              name: "Steel",
              young: 210000,
              poisson: 0.3,
              density: 7.85e-9,
            },
          ],
          properties: [{ id: 1, materialId: 1 }],
          constraints: fixedNodeIds.flatMap((nodeId) => [
            { nodeId, dof: 0 },
            { nodeId, dof: 1 },
            { nodeId, dof: 2 },
          ]),
          loads: loadedNodeIds.map((nodeId) => ({
            nodeId,
            dof: 2,
            value: -100,
          })),
          settings: {
            penalty: 3,
            filterRadius: 1.5,
            moveLimit: 0.2,
            tolerance: 0.01,
            keepLoadsAndSupportsSolid: false,
            projection: false,
            ...settings,
          },
        };
        try {
          const res = (await kofem.sendToWorker(
            "optimize_topology",
            payload,
          )) as { history: History };
          return { history: res.history, error: null };
        } catch (e) {
          return { history: [] as History, error: String(e) };
        }
      };

      // One full-material analysis gives c_full.
      const full = await run({
        objective: "min_compliance",
        constraints: { volumeFraction: 1 },
        maxIterations: 1,
      });
      const cFull = full.history[0].compliance;
      const limit = 2 * cFull;
      const minVol = await run({
        objective: "min_volume",
        constraints: { complianceLimit: limit },
        maxIterations: 60,
      });
      const infeasible = await run({
        objective: "min_volume",
        constraints: { complianceLimit: 0.5 * cFull },
        maxIterations: 5,
      });
      return { cFull, limit, minVol, infeasible };
    },
    makeBeam(6, 1, 1),
  )) as {
    cFull: number;
    limit: number;
    minVol: {
      history: {
        objective: number;
        compliance: number;
        volume: number;
      }[];
      error: string | null;
    };
    infeasible: { error: string | null };
  };

  expect(result.cFull).toBeGreaterThan(0);
  expect(result.minVol.error).toBeNull();
  const history = result.minVol.history;
  const last = history[history.length - 1];
  // Starts at full material; the objective reported is the volume fraction.
  expect(history[0].volume).toBeCloseTo(1, 9);
  expect(last.objective).toBe(last.volume);
  // Material was removed while the compliance limit held (within MMA's slack).
  expect(last.volume).toBeLessThan(0.9);
  expect(last.compliance).toBeLessThanOrEqual(result.limit * 1.02);

  expect(result.infeasible.error).toContain("infeasible");
});

// KOF-236: the maximum von Mises stress constraint runs through the same worker
// entry. A stress-constrained run reports the aggregated and the true max stress
// per iteration; min_volume can be bounded by stress alone (no compliance
// limit) and must meet it while shedding material; and a limit no design can
// reach ends in a clear error rather than a silently non-converged result.
test("optimize_topology worker: max-stress constraint", async ({ page }) => {
  await gotoApp(page);
  await page.waitForFunction(() =>
    Boolean((window as unknown as KofemTestHooks).__kofem),
  );

  type History = {
    it: number;
    compliance: number;
    volume: number;
    stress?: number;
    max_stress?: number;
  }[];
  type Run = { history: History; error: string | null };

  const result = (await page.evaluate(
    async (beam) => {
      const { nodes, elements, fixedNodeIds, loadedNodeIds } = beam;
      const kofem = (window as unknown as KofemTestHooks).__kofem;
      if (!kofem)
        throw new Error("window.__kofem test hooks are not installed");
      const run = async (settings: Record<string, unknown>) => {
        const payload = {
          nodes,
          elements,
          materials: [
            {
              id: 1,
              name: "Steel",
              young: 210000,
              poisson: 0.3,
              density: 7.85e-9,
            },
          ],
          properties: [{ id: 1, materialId: 1 }],
          constraints: fixedNodeIds.flatMap((nodeId) => [
            { nodeId, dof: 0 },
            { nodeId, dof: 1 },
            { nodeId, dof: 2 },
          ]),
          loads: loadedNodeIds.map((nodeId) => ({
            nodeId,
            dof: 2,
            value: -100,
          })),
          settings: {
            penalty: 3,
            filterRadius: 1.5,
            moveLimit: 0.2,
            tolerance: 0.01,
            keepLoadsAndSupportsSolid: false,
            projection: false,
            ...settings,
          },
        };
        try {
          const res = (await kofem.sendToWorker(
            "optimize_topology",
            payload,
          )) as { history: History };
          return { history: res.history, error: null };
        } catch (e) {
          return { history: [] as History, error: String(e) };
        }
      };

      // A compliance-only run carries no stress; a non-binding stress limit on
      // one full-material iteration measures the full-material peak.
      const plain = await run({
        objective: "min_compliance",
        constraints: { volumeFraction: 0.5 },
        maxIterations: 2,
      });
      const full = await run({
        objective: "min_volume",
        constraints: { maxStress: 1e12 },
        maxIterations: 1,
      });
      const peakFull = full.history[0]?.max_stress ?? NaN;
      const limit = 1.5 * peakFull;
      const minVol = await run({
        objective: "min_volume",
        constraints: { maxStress: limit },
        maxIterations: 60,
      });
      const infeasible = await run({
        objective: "min_compliance",
        constraints: { volumeFraction: 0.3, maxStress: 1e-6 * peakFull },
        maxIterations: 5,
      });
      // The level-set method has no stress constraint: a stress limit is
      // rejected, and its own history carries no stress fields.
      const levelSetStress = await run({
        method: "level_set",
        objective: "min_compliance",
        constraints: { volumeFraction: 0.5, maxStress: 1e9 },
        maxIterations: 2,
      });
      const levelSetPlain = await run({
        method: "level_set",
        objective: "min_compliance",
        constraints: { volumeFraction: 0.5 },
        maxIterations: 2,
      });
      return {
        plain,
        full,
        peakFull,
        limit,
        minVol,
        infeasible,
        levelSetStress,
        levelSetPlain,
      };
    },
    makeBeam(6, 1, 1),
  )) as {
    plain: Run;
    full: Run;
    peakFull: number;
    limit: number;
    minVol: Run;
    infeasible: Run;
    levelSetStress: Run;
    levelSetPlain: Run;
  };

  expect(result.plain.error).toBeNull();
  expect(result.plain.history[0].stress).toBeUndefined();
  expect(result.plain.history[0].max_stress).toBeUndefined();

  expect(result.full.error).toBeNull();
  expect(result.full.history[0].volume).toBeCloseTo(1, 9);
  expect(result.peakFull).toBeGreaterThan(0);
  expect(Number.isFinite(result.full.history[0].stress)).toBe(true);

  expect(result.minVol.error).toBeNull();
  const last = result.minVol.history[result.minVol.history.length - 1];
  // Material was removed while the true max stress held the limit (within the
  // loop's 2% slack on the lagged P-norm normalization).
  expect(last.volume).toBeLessThan(0.9);
  expect(last.max_stress as number).toBeLessThanOrEqual(result.limit * 1.02);

  expect(result.infeasible.error).toContain("was not met");

  expect(result.levelSetStress.error).toContain(
    "level-set method does not support the maximum-stress constraint",
  );
  expect(result.levelSetPlain.error).toBeNull();
  expect(result.levelSetPlain.history[0].stress).toBeUndefined();
  expect(result.levelSetPlain.history[0].max_stress).toBeUndefined();
});
