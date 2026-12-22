// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A hand-built mesh written straight into the store, opened in the
// Constraints step, and face picks injected into the live pick session. Face
// picking needs 3D clicks, so a spec that is about a form rather than about
// picking writes the selection where a viewport click would (selectedFace)
// and drives everything after it through the real UI.

import type { Page } from "@playwright/test";
import { boxHexMesh } from "../../../examples/validation/lib/mesh.mjs";
import { APP_PATH, waitForStore } from "./app";

export interface InjectedNode {
  id: number;
  x: number;
  y: number;
  z: number;
}

export interface InjectedElement {
  id: number;
  type: string;
  nodeIds: number[];
  propertyId: number;
}

export interface InjectedModel {
  name: string;
  nodes: InjectedNode[];
  elements: InjectedElement[];
  properties: { id: number; materialId: number }[];
  // Absent: the app's default material.
  materials?: object[];
}

type Store = {
  getState(): {
    setSelectedFace(face: {
      nodeIds: number[];
      label: string;
      axis: "X" | "Y" | "Z";
      isMax: boolean;
    }): void;
  };
  setState(s: object): void;
};

// Nodes and hexahedra of a boxHexMesh, shifted along x and with ids offset so
// that several boxes can share one model, each body on its own property.
export function hexBoxPart(
  mesh: { vertices: number[][]; hexahedra: number[][] },
  part: {
    nodeOffset: number;
    elementOffset: number;
    propertyId: number;
    shiftX: number;
  },
): { nodes: InjectedNode[]; elements: InjectedElement[] } {
  return {
    nodes: mesh.vertices.map((v, i) => ({
      id: part.nodeOffset + i,
      x: v[0] + part.shiftX,
      y: v[1],
      z: v[2],
    })),
    elements: mesh.hexahedra.map((h, i) => ({
      id: part.elementOffset + i,
      type: "CHEXA",
      nodeIds: h.map((n) => part.nodeOffset + n),
      propertyId: part.propertyId,
    })),
  };
}

// The ids of the nodes on the plane x = `x`.
export function nodesAtX(nodes: InjectedNode[], x: number): number[] {
  return nodes
    .filter((node) => Math.abs(node.x - x) < 1e-9)
    .map((node) => node.id);
}

// One hex box, 10 × 4 × 4 mm, 5 × 2 × 2 elements, and its x = 10 face.
export function hexBox(): InjectedModel & { endFace: number[] } {
  const { nodes, elements } = hexBoxPart(boxHexMesh(10, 4, 4, 5, 2, 2), {
    nodeOffset: 0,
    elementOffset: 0,
    propertyId: 1,
    shiftX: 0,
  });
  return {
    name: "Box",
    nodes,
    elements,
    properties: [{ id: 1, materialId: 1 }],
    endFace: nodesAtX(nodes, 10),
  };
}

// Open the app with `model` as the meshed model, in the Constraints step.
export async function openInConstraints(
  page: Page,
  model: InjectedModel,
): Promise<void> {
  await page.goto(APP_PATH);
  await waitForStore(page);
  await page.evaluate((injected) => {
    (window as unknown as { __kofemStore: Store }).__kofemStore.setState({
      nodes: injected.nodes,
      elements: injected.elements,
      properties: injected.properties,
      ...(injected.materials ? { materials: injected.materials } : {}),
      modelName: injected.name,
      hasStarted: true,
      viewRepr: "surface",
      mode: "constraints",
    });
  }, model);
}

// Write a picked face into the live pick session, the way a viewport click does.
export async function pickFace(page: Page, nodeIds: number[]): Promise<void> {
  await page.evaluate((ids) => {
    (window as unknown as { __kofemStore: Store }).__kofemStore
      .getState()
      .setSelectedFace({
        nodeIds: ids,
        label: `Face (${ids.length} nodes)`,
        axis: "X",
        isMax: true,
      });
  }, nodeIds);
}
