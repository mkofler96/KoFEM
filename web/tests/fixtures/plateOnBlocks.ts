// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The plate-on-two-blocks model (tests/support/plate-on-blocks.mjs) loaded
// into the app's store: body 1 a thin plate marked Shell, bodies 2 and 3 a
// steel and an aluminium block, the block bottom held and the plate top
// loaded by 100 N downwards. The mesh and materials go in via setState; the
// support and the load are built through the store's own actions.

import type { Page } from "@playwright/test";
import { plateOnBlocks } from "../support/plate-on-blocks.mjs";

interface Face {
  label: string;
  nodeIds: number[];
}

export async function bootstrapPlateOnBlocks(page: Page): Promise<void> {
  const model = plateOnBlocks();
  const byId = new Map(model.nodes.map((node) => [node.id, node]));
  // The boundary triangles of one box plane, as a face group the store takes.
  const face = (
    label: string,
    on: (x: number, y: number, z: number) => boolean,
  ): Face => {
    const nodeIds = new Set<number>();
    for (const triangle of model.surfaceTriangles)
      if (
        triangle.every((id) => {
          const node = byId.get(id);
          if (node === undefined) throw new Error(`no node ${id}`);
          return on(node.x, node.y, node.z);
        })
      )
        for (const id of triangle) nodeIds.add(id);
    return { label, nodeIds: [...nodeIds] };
  };
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;
  const base = face("Block bottom", (_x, _y, z) => near(z, -16));
  const top = face("Plate top", (_x, _y, z) => near(z, 0.5));

  await page.goto("/app/");
  await page.waitForFunction(
    () => !!(window as unknown as { __kofemStore?: unknown }).__kofemStore,
  );
  await page.evaluate(
    ({ model, base, top }) => {
      const store = (
        window as unknown as {
          __kofemStore: {
            setState(s: object): void;
            getState(): {
              createBcGroup(
                faces: Face[],
                dofs: number[],
                values: number[],
              ): void;
              createLoadGroup(faces: Face[], dof: number, total: number): void;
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
          },
          {
            id: 2,
            name: "Aluminium",
            young: 70000,
            poisson: 0.33,
            density: 2.7e-9,
          },
        ],
        properties: [
          { id: 1, materialId: 1, discretization: "shell" },
          { id: 2, materialId: 1, discretization: "solid" },
          { id: 3, materialId: 2, discretization: "solid" },
        ],
        modelName: "Plate on two blocks",
        result: null,
        stepSurface: null,
        volMesh: null,
        surfaceTriangles: model.surfaceTriangles,
        surfaceFaceIds: model.surfaceFaceIds,
        bcGroups: [],
        loadGroups: [],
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
      state.createBcGroup([base], [0, 1, 2], [0, 0, 0]);
      state.createLoadGroup([top], 2, -100);
    },
    { model, base, top },
  );
}
