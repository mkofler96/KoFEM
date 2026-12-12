// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Where patch recovery cannot fit, the mean stands in, and the Results panel
// says so (KOF-609). A tetrahedral column, clamped at one end and bent at the
// other, in which two tetrahedra are a body of their own: averaged within
// each body, that body's two constant stresses are too few samples for any
// fit, so its nodes take the mean.

import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";
import { openTree } from "./fixtures/tree";

// A 20 × 10 × 10 mm column along x of 5 mm cubes, each split into six
// tetrahedra around its diagonal. The tetrahedra at `small` (indices in
// element order) are body 2; the rest are body 1.
function twoBodyColumn(small: readonly number[]) {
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
  const elements: {
    id: number;
    type: "CTETRA";
    nodeIds: number[];
    propertyId: number;
  }[] = [];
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
            propertyId: small.includes(elements.length) ? 2 : 1,
          });
        }
  const onPlane = (x: number) =>
    nodes.filter((node) => node.x === x).map((node) => node.id);
  const smallBody = [...new Set(small.flatMap((e) => elements[e].nodeIds))];
  return {
    nodes,
    elements,
    clamped: onPlane(0),
    loaded: onPlane(nx * h),
    smallBody,
  };
}

async function solveBentColumn(
  page: Page,
  small: readonly number[],
): Promise<number[]> {
  const model = twoBodyColumn(small);
  await page.goto("/app/");
  await page.waitForFunction(() =>
    Boolean((window as unknown as { __kofemStore?: unknown }).__kofemStore),
  );
  await page.evaluate((model) => {
    type FaceArg = { label: string; nodeIds: number[] };
    const store = (
      window as unknown as {
        __kofemStore: {
          setState(s: object): void;
          getState(): {
            createBcGroup(
              faces: FaceArg[],
              dofs: number[],
              value: number,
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
      properties: [
        { id: 1, materialId: 1 },
        { id: 2, materialId: 1 },
      ],
      modelName: "Bent column",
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
      0,
    );
    // 1 kN along −z on the free end: the column bends.
    state.createLoadGroup(
      [{ label: "Face 2", nodeIds: model.loaded }],
      2,
      -1000,
    );
  }, model);
  await openTree(page, "static");
  const run = page.getByRole("button", { name: /Run static solve/ });
  await expect(run).toBeEnabled();
  await run.click();
  await expect(page.getByTestId("colorbar")).toBeVisible();
  return model.smallBody;
}

// Two tetrahedra of the first cube, at the clamped corner (0, 0, 0), sharing
// the face (0,0,0)-(5,0,0)-(5,5,5).
const AT_CORNER = [0, 1];
// Two tetrahedra of the cube above it, also on the clamped face, sharing the
// edge (0,0,5)-(5,5,10): six nodes, and within bodies the plotted min and
// max both land on them.
const AT_PEAK = [6, 11];

async function averagedWithinBodies(page: Page, small: readonly number[]) {
  const smallBody = await solveBentColumn(page, small);
  await page.getByTestId("plot-field").selectOption("Von Mises stress");
  await page.getByTestId("nodal-averaging").selectOption("patch");
  await expect(page.getByTestId("probe-value-max")).toBeVisible();
  // Averaged across bodies, every node's patch reaches a unique fit.
  await expect(page.getByTestId("recovery-averaged")).toHaveCount(0);
  await page.getByTestId("averaging-across-bodies").uncheck();
  return smallBody;
}

test("patch recovery says how many nodes the mean stands in at @pipeline", async ({
  page,
}) => {
  const smallBody = await averagedWithinBodies(page, AT_CORNER);
  const note = page.getByTestId("recovery-averaged");
  await expect(note).toHaveAttribute("data-count", String(smallBody.length));
  await expect(note).toHaveAttribute("data-max-averaged", "false");
  await expect(note).toHaveText("5 nodes averaged (no patch fit) Why");
  await expect(note.getByRole("link", { name: "Why" })).toHaveAttribute(
    "href",
    "/theory/results/nodal-and-element-results/#no-fit",
  );

  // The mean is a choice, not a stand-in: no note.
  await page.getByTestId("nodal-averaging").selectOption("mean");
  await expect(note).toHaveCount(0);
});

test("patch recovery says when the min and max are among the averaged nodes @pipeline", async ({
  page,
}) => {
  await averagedWithinBodies(page, AT_PEAK);
  const note = page.getByTestId("recovery-averaged");
  await expect(note).toHaveAttribute("data-max-averaged", "true");
  await expect(note).toHaveText(
    "6 nodes averaged (no patch fit) · incl. Min and Max Why",
  );
});
