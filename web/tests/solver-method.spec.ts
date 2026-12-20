// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Solve panel's solver choice: AMG multigrid is preselected and marked
// recommended, it solves linear- and quadratic-tet models through the Rust
// module, and Gauss–Seidel solves the same models in Rust too (not in the
// MFEM engine) to the same field. On a model with shells the method the solve
// runs, incomplete Cholesky, is preselected; the others are listed as not
// available, and choosing one says why and stops the solve (KOF-561).

import type { Page } from "@playwright/test";
import { test, expect } from "./coverage";
import { showRunLog } from "./fixtures/runLog";
import { waitForStore } from "./fixtures/app";
import type { VolumeModelData } from "../src/workers/solverTypes";

interface StoreWindow {
  __kofemStore: {
    getState(): {
      stepBytes: Uint8Array | null;
      result: { displacements: Float64Array } | null;
      activeRun: { kind: string } | null;
      elementOrder: number;
      properties: { id: number }[];
      solverMethod: string | null;
      setBodyDiscretization(propertyId: number, disc: "solid" | "shell"): void;
      setElementOrder(order: number): void;
      setMode(mode: "solve"): void;
    };
  };
}

async function openCantilever(page: Page) {
  await page.goto("/app/?example=cantilever-beam");
  await waitForStore(page);
  await page.waitForFunction(
    () =>
      (window as unknown as StoreWindow).__kofemStore.getState().stepBytes !==
      null,
    null,
  );
}

async function solveAndRead(page: Page): Promise<number[]> {
  await page.getByRole("button", { name: /Run static solve/ }).click();
  await page.waitForFunction(() => {
    const st = (window as unknown as StoreWindow).__kofemStore.getState();
    return st.activeRun === null && st.result !== null;
  }, null);
  return page.evaluate(() =>
    Array.from(
      (window as unknown as StoreWindow).__kofemStore.getState().result
        ?.displacements ?? [],
    ),
  );
}

async function backToSolve(page: Page) {
  await page.evaluate(() =>
    (window as unknown as StoreWindow).__kofemStore.getState().setMode("solve"),
  );
}

test("AMG is the recommended default and matches Gauss–Seidel", async ({
  page,
}) => {
  await openCantilever(page);

  const select = page.getByTestId("solver-method");
  await expect(select).toHaveValue("amg");
  await expect(select.locator("option:checked")).toHaveText(
    "AMG multigrid (recommended)",
  );
  await expect(select.locator("option")).toHaveText([
    "AMG multigrid (recommended)",
    "Gauss–Seidel",
  ]);

  // The example opens with quadratic elements, which AMG covers: no note, and
  // the solve runs through it.
  expect(
    await page.evaluate(
      () =>
        (window as unknown as StoreWindow).__kofemStore.getState().elementOrder,
    ),
  ).toBe(2);
  await expect(page.getByTestId("solver-method-note")).toHaveCount(0);
  const multigrid = await solveAndRead(page);
  // The solve log survives the switch to Results; go back and read it.
  await backToSolve(page);
  await showRunLog(page);
  await expect(page.getByText(/tetrahedra \(order 2\)/)).toBeVisible();
  await expect(page.getByText(/AMG CG converged/)).toBeVisible();

  // The same model with Gauss–Seidel, in Rust, gives the same displacements.
  await page.getByTestId("solver-method").selectOption("gauss-seidel");
  const gaussSeidel = await solveAndRead(page);
  await backToSolve(page);
  await showRunLog(page);
  await expect(page.getByText(/Gauss–Seidel CG converged/)).toBeVisible();
  await expect(page.getByText(/AMG CG converged/)).toHaveCount(0);
  await expect(page.getByText(/\[mfem\]/)).toHaveCount(0);

  expect(multigrid.length).toBe(gaussSeidel.length);
  const peak = Math.max(...gaussSeidel.map(Math.abs));
  const difference = Math.max(
    ...gaussSeidel.map((value, i) => Math.abs(value - multigrid[i])),
  );
  expect(peak).toBeGreaterThan(0);
  expect(difference / peak).toBeLessThan(1e-5);
});

// The example's one body set to Shell (or Solid) at linear order: shells are
// linear, so a Shell body at order 2 is refused.
async function setBody(page: Page, discretization: "solid" | "shell") {
  await page.evaluate((value) => {
    const state = (window as unknown as StoreWindow).__kofemStore.getState();
    state.setElementOrder(1);
    state.setBodyDiscretization(state.properties[0].id, value);
  }, discretization);
}

test("a shell model preselects incomplete Cholesky and refuses a method it cannot run @pipeline", async ({
  page,
}) => {
  await openCantilever(page);
  const select = page.getByTestId("solver-method");
  const note = page.getByTestId("solver-method-note");
  const run = page.getByRole("button", { name: /Run static solve/ });

  // The solid model: AMG preselected, both methods available, no note.
  await setBody(page, "solid");
  await expect(select).toHaveValue("amg");
  await expect(select.locator("option")).toHaveText([
    "AMG multigrid (recommended)",
    "Gauss–Seidel",
  ]);
  await expect(note).toHaveCount(0);
  await expect(run).toBeEnabled();

  // The body solved as a shell: the method the solve runs is preselected and
  // named, the others are listed as not available, and nothing says why yet.
  await setBody(page, "shell");
  await expect(select).toHaveValue("incomplete-cholesky");
  await expect(select.locator("option")).toHaveText([
    "AMG multigrid (not available)",
    "Gauss–Seidel (not available)",
    "Incomplete Cholesky",
  ]);
  await expect(note).toHaveCount(0);
  await expect(run).toBeEnabled();

  // Choosing AMG says why it is not available and stops the solve.
  await select.selectOption("amg");
  await expect(note).toHaveText(
    "AMG multigrid is not available for this model (it does not support bodies solved as shells). Choose another solver.",
  );
  await expect(run).toBeDisabled();
  // Gauss–Seidel too: it does not run shells either (KOF-415).
  await select.selectOption("gauss-seidel");
  await expect(note).toHaveText(
    "Gauss–Seidel is not available for this model (it does not support shells). Choose another solver.",
  );
  await expect(run).toBeDisabled();

  // The choice is kept when the model changes: back on the solid model
  // Gauss–Seidel runs, and on the shell model it is shown as not available
  // again rather than swapped for another method.
  await setBody(page, "solid");
  await expect(select).toHaveValue("gauss-seidel");
  await expect(note).toHaveCount(0);
  await expect(run).toBeEnabled();
  await setBody(page, "shell");
  await expect(select).toHaveValue("gauss-seidel");
  await expect(select.locator("option:checked")).toHaveText(
    "Gauss–Seidel (not available)",
  );
  await expect(run).toBeDisabled();

  // Incomplete Cholesky chosen and the body made solid again: the solid solve
  // has no incomplete Cholesky, so it stays listed as not available.
  await select.selectOption("incomplete-cholesky");
  await expect(note).toHaveCount(0);
  await expect(run).toBeEnabled();
  await setBody(page, "solid");
  await expect(select).toHaveValue("incomplete-cholesky");
  await expect(select.locator("option")).toHaveText([
    "AMG multigrid (recommended)",
    "Gauss–Seidel",
    "Incomplete Cholesky (not available)",
  ]);
  await expect(note).toHaveText(
    "Incomplete Cholesky is not available for this model (it is used only for shells and 2D models). Choose another solver.",
  );
  await expect(run).toBeDisabled();
  expect(
    await page.evaluate(
      () =>
        (window as unknown as StoreWindow).__kofemStore.getState().solverMethod,
    ),
  ).toBe("incomplete-cholesky");
});

test("the shell model solves with the preselected incomplete Cholesky @pipeline", async ({
  page,
}) => {
  await openCantilever(page);
  await setBody(page, "shell");
  await expect(page.getByTestId("solver-method")).toHaveValue(
    "incomplete-cholesky",
  );
  const displacements = await solveAndRead(page);
  expect(Math.max(...displacements.map(Math.abs))).toBeGreaterThan(0);
  await backToSolve(page);
  await showRunLog(page);
  // The solve ran what the panel named, so the log has no fallback notice.
  await expect(page.getByText(/is not available for this model/)).toHaveCount(
    0,
  );
});

interface WorkerWindow {
  __kofem: {
    sendToWorker(
      type: string,
      payload: object,
    ): Promise<{ displacements: Float64Array }>;
  };
}

// A linear-tet cantilever 1 × 0.1 × 0.1 m, clamped at x = 0, its tip face
// coupled kinematically to a reference point that carries a force and a
// moment.
function coupledTetBeam(): VolumeModelData {
  const [nx, ny, nz] = [10, 2, 2];
  const id = (ix: number, iy: number, iz: number) =>
    ix + (nx + 1) * (iy + (ny + 1) * iz);
  const model: VolumeModelData = {
    nodes: [],
    elements: [],
    materials: [
      { id: 1, name: "Steel", young: 210e9, poisson: 0.3, density: 7850 },
    ],
    properties: [{ id: 1, materialId: 1 }],
    constraints: [],
    loads: [],
  };
  for (let iz = 0; iz <= nz; iz++)
    for (let iy = 0; iy <= ny; iy++)
      for (let ix = 0; ix <= nx; ix++)
        model.nodes.push({
          id: id(ix, iy, iz),
          x: ix / nx,
          y: (0.1 * iy) / ny,
          z: (0.1 * iz) / nz,
        });
  const kuhn = [
    [0, 1, 3, 7],
    [0, 3, 2, 7],
    [0, 2, 6, 7],
    [0, 6, 4, 7],
    [0, 4, 5, 7],
    [0, 5, 1, 7],
  ];
  for (let iz = 0; iz < nz; iz++)
    for (let iy = 0; iy < ny; iy++)
      for (let ix = 0; ix < nx; ix++) {
        const corner = (bits: number) =>
          id(ix + (bits & 1), iy + ((bits >> 1) & 1), iz + ((bits >> 2) & 1));
        for (const tet of kuhn)
          model.elements.push({
            id: model.elements.length + 1,
            type: "CTETRA",
            nodeIds: tet.map(corner),
            propertyId: 1,
          });
      }
  const tip = model.nodes.filter((node) => node.x === 1).map((node) => node.id);
  for (const node of model.nodes)
    if (node.x === 0)
      for (let dof = 0; dof < 3; dof++)
        model.constraints.push({ nodeId: node.id, dof });
  const point = model.nodes.length;
  model.nodes.push({ id: point, x: 1, y: 0.05, z: 0.05 });
  model.couplings = [
    {
      name: "Tip",
      kind: "kinematic",
      dofs: [0, 1, 2, 3, 4, 5],
      refNodeId: point,
      faces: [{ nodeIds: tip }],
    },
  ];
  model.loads.push(
    { nodeId: point, dof: 1, value: -1000 },
    { nodeId: point, dof: 3, value: 50 },
  );
  return model;
}

test("a solid model with a coupling solves with AMG and matches Gauss–Seidel", async ({
  page,
}) => {
  const logs: string[] = [];
  page.on("console", (message) => logs.push(message.text()));
  await page.goto("/app/");
  await waitForStore(page);
  await page.waitForFunction(() =>
    Boolean((window as unknown as WorkerWindow).__kofem),
  );
  const model = coupledTetBeam();
  const solve = (solverMethod: "amg" | "gauss-seidel" | null) =>
    page.evaluate(
      async ({ model, solverMethod }) =>
        Array.from(
          (
            await (window as unknown as WorkerWindow).__kofem.sendToWorker(
              "solve",
              { kind: "volume", ...model, solverMethod },
            )
          ).displacements,
        ),
      { model, solverMethod },
    );

  // An unchosen method (null, as the store holds it until the user picks)
  // solves with the first the model runs: AMG.
  const unchosen = await solve(null);
  expect(logs.some((line) => line.includes("AMG CG converged"))).toBe(true);
  logs.length = 0;
  const multigrid = await solve("amg");
  // A method the model cannot run is refused, not swapped for another.
  const refusal = await page.evaluate(
    (model) =>
      (window as unknown as WorkerWindow).__kofem
        .sendToWorker("solve", {
          kind: "volume",
          ...model,
          solverMethod: "incomplete-cholesky",
        })
        .then(
          () => "solved",
          (error: Error) => error.message,
        ),
    model,
  );
  expect(refusal).toContain(
    "Incomplete Cholesky is not available for this model (it is used only for shells and 2D models).",
  );
  expect(unchosen).toEqual(multigrid);
  expect(logs.some((line) => line.includes("1 couplings"))).toBe(true);
  expect(logs.some((line) => line.includes("AMG CG converged"))).toBe(true);
  expect(logs.some((line) => line.includes("AMG is not available"))).toBe(
    false,
  );
  const gaussSeidel = await solve("gauss-seidel");
  expect(
    logs.some((line) => line.includes("Gauss–Seidel CG converged")),
    "a Gauss–Seidel request solves the coupled model in Rust",
  ).toBe(true);

  expect(multigrid.length).toBe(gaussSeidel.length);
  const peak = Math.max(...gaussSeidel.map(Math.abs));
  const difference = Math.max(
    ...gaussSeidel.map((value, i) => Math.abs(value - multigrid[i])),
  );
  expect(peak).toBeGreaterThan(0);
  expect(difference / peak).toBeLessThan(1e-5);
});
