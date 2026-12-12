// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Where patch recovery cannot fit, the mean stands in, and the Results panel
// says so (KOF-609): how many nodes, and whether the max or min is one of
// them. A tetrahedral column, clamped at one end and bent at the other, whose
// two tetrahedra at a clamped corner are a body of their own: averaged within
// each body, that body's two constant stresses are too few samples for any
// fit, so its five nodes take the mean.

import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";
import { openTree } from "./fixtures/tree";

// A 20 × 10 × 10 mm column along x of 5 mm cubes, each split into six
// tetrahedra around its diagonal. The first two tetrahedra of the cube at the
// origin share a face and are body 2; the rest are body 1.
function twoBodyColumn() {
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
            propertyId: elements.length < 2 ? 2 : 1,
          });
        }
  const onPlane = (x: number) =>
    nodes.filter((node) => node.x === x).map((node) => node.id);
  const smallBody = [
    ...new Set(elements.slice(0, 2).flatMap((element) => element.nodeIds)),
  ];
  return {
    nodes,
    elements,
    clamped: onPlane(0),
    loaded: onPlane(nx * h),
    smallBody,
  };
}

async function solveBentColumn(page: Page): Promise<number[]> {
  const model = twoBodyColumn();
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

test("patch recovery says how many nodes the mean stands in at, and whether the max is one @pipeline", async ({
  page,
}) => {
  const smallBody = await solveBentColumn(page);
  await page.getByTestId("plot-field").selectOption("Von Mises stress");
  const note = page.getByTestId("recovery-averaged");

  // Averaged across bodies, every node's patch reaches a unique fit.
  await page.getByTestId("nodal-averaging").selectOption("patch");
  await expect(page.getByTestId("probe-value-max")).toBeVisible();
  await expect(note).toHaveCount(0);

  // Within each body, the small body has two samples: its five nodes are
  // averaged.
  await page.getByTestId("averaging-across-bodies").uncheck();
  await expect(note).toHaveAttribute("data-count", String(smallBody.length));
  await expect(note).toContainText(
    `Patch recovery: ${smallBody.length} nodes averaged, too few elements around to fit.`,
  );
  // The note says the max is averaged exactly when the max probe sits on
  // the small body.
  const maxNode = Number(
    await page.getByTestId("peak-location").getAttribute("data-node-id"),
  );
  const maxAveraged = smallBody.includes(maxNode);
  await expect(note).toHaveAttribute("data-max-averaged", String(maxAveraged));
  if (maxAveraged) await expect(note).toContainText("max");

  // The mean is a choice, not a stand-in: no note.
  await page.getByTestId("nodal-averaging").selectOption("mean");
  await expect(note).toHaveCount(0);
});
