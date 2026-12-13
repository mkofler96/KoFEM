// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A coupling's reference point is a node no element uses (KOF-565): the
// stress recovered at the nodes has no value there, so an all-compressive σ3
// keeps its own maximum in the legend and the min/max probes, instead of a 0
// that the reference point used to put there. A tetrahedral column, clamped at
// one end and pushed through a kinematic coupling at the other, solved through
// the app.

import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";
import { openTree } from "./fixtures/tree";

// A 20 × 10 × 10 mm column along x of 5 mm cubes, each split into six
// tetrahedra around its diagonal; couplings take tetrahedra only.
function tetColumn() {
  const [nx, ny, nz, h] = [4, 2, 2, 5];
  const id = (i: number, j: number, k: number) =>
    1 + i + (nx + 1) * (j + (ny + 1) * k);
  const nodes = [];
  for (let k = 0; k <= nz; k++)
    for (let j = 0; j <= ny; j++)
      for (let i = 0; i <= nx; i++)
        nodes.push({ id: id(i, j, k), x: i * h, y: j * h, z: k * h });
  const paths = [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ];
  const elements = [];
  for (let i = 0; i < nx; i++)
    for (let j = 0; j < ny; j++)
      for (let k = 0; k < nz; k++)
        for (const path of paths) {
          const at = [i, j, k];
          const nodeIds = [id(i, j, k)];
          for (const axis of path) {
            at[axis] += 1;
            nodeIds.push(id(at[0], at[1], at[2]));
          }
          elements.push({
            id: elements.length + 1,
            type: "CTETRA",
            nodeIds,
            propertyId: 1,
          });
        }
  const onPlane = (x: number) =>
    nodes.filter((node) => node.x === x).map((node) => node.id);
  return { nodes, elements, clamped: onPlane(0), pushed: onPlane(nx * h) };
}

async function solvePushedColumn(page: Page): Promise<void> {
  await page.goto("/app/");
  await page.waitForFunction(() =>
    Boolean((window as unknown as { __kofemStore?: unknown }).__kofemStore),
  );
  await page.evaluate((model) => {
    type FaceArg = { label: string; nodeIds: number[]; geometry?: string };
    const store = (
      window as unknown as {
        __kofemStore: {
          setState(s: object): void;
          getState(): {
            couplingGroups: { refNodeId: number }[];
            createBcGroup(
              faces: FaceArg[],
              dofs: number[],
              values: number[],
            ): void;
            createCouplingGroup(
              faces: FaceArg[],
              point: [number, number, number],
              kind: string,
              dofs: number[],
            ): void;
            createLoadGroup(faces: FaceArg[], dof: number, total: number): void;
          };
        };
      }
    ).__kofemStore;
    store.setState({
      nodes: model.nodes,
      elements: model.elements,
      materials: [
        {
          id: 1,
          name: "Steel",
          young: 210000,
          poisson: 0.3,
          density: 7.85e-9,
          color: "#4e79a7",
        },
      ],
      properties: [{ id: 1, materialId: 1 }],
      modelName: "Pushed column",
      result: null,
      stepSurface: null,
      volMesh: null,
      surfaceTriangles: null,
      surfaceFaceIds: null,
      bcGroups: [],
      loadGroups: [],
      couplingGroups: [],
      constraints: [],
      loads: [],
      surfaceLoads: [],
      nextBcGroupId: 1,
      nextLoadGroupId: 1,
      nextFaceEntryId: 1,
      viewRepr: "surface",
      selectedFace: null,
      pendingFaces: [],
      pickMode: null,
      pickTargetGroupId: null,
      hasStarted: true,
      mode: "geometry",
    });
    const state = store.getState();
    state.createBcGroup(
      [{ label: "Face 1", nodeIds: model.clamped }],
      [0, 1, 2],
      [0, 0, 0],
    );
    state.createCouplingGroup(
      [{ label: "Face 2", nodeIds: model.pushed }],
      [25, 5, 5],
      "kinematic",
      [0, 1, 2, 3, 4, 5],
    );
    const [coupling] = store.getState().couplingGroups;
    // 10 kN along −x through the reference point: about −100 MPa.
    store
      .getState()
      .createLoadGroup(
        [{ label: "Point", nodeIds: [coupling.refNodeId], geometry: "point" }],
        0,
        -10000,
      );
  }, tetColumn());
  await openTree(page, "static");
  const run = page.getByRole("button", { name: /Run static solve/ });
  await expect(run).toBeEnabled();
  await run.click();
  await expect(page.getByTestId("colorbar")).toBeVisible();
}

async function tickValue(page: Page, i: number): Promise<number> {
  const text = await page.getByTestId(`colorbar-tick-${i}`).innerText();
  return Number(text.replace(/^[≥≤]\s*/u, "").replace("−", "-"));
}

async function readNumber(page: Page, testId: string): Promise<number> {
  const value = page.getByTestId(testId);
  await expect(value).toHaveAttribute("data-value", /\d/);
  return Number(await value.getAttribute("data-value"));
}

test("a coupling's reference point leaves an all-compressive σ3 its own maximum @pipeline", async ({
  page,
}) => {
  await solvePushedColumn(page);
  await page.getByTestId("plot-field").selectOption("Min principal stress σ3");

  // The field over the nodes an element uses, as the surface draws it, and
  // the reference point (the last node) without a value.
  const field = await page.evaluate(() =>
    (
      window as unknown as {
        __kofemViewport: { plottedField(type: string): number[] | null };
      }
    ).__kofemViewport.plottedField("Min principal stress σ3"),
  );
  if (field === null) throw new Error("the result carries no σ3");
  expect(Number.isNaN(field.at(-1))).toBe(true);
  const drawn = field.slice(0, -1);
  const realMax = Math.max(...drawn);
  expect(realMax).toBeLessThan(0);

  // The legend's top and the max probe read that maximum, not 0.
  const top = await tickValue(page, 0);
  expect(top).toBeLessThan(0);
  expect(top).toBeCloseTo(realMax, 1);
  expect(await readNumber(page, "probe-value-max")).toBeCloseTo(realMax, 9);
  expect(await readNumber(page, "probe-value-min")).toBeCloseTo(
    Math.min(...drawn),
    9,
  );
});
