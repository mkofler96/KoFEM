// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A fresh volume mesh with the removed interfaces opened (KOF-541), around the
// Rust split (crates/kofem-fem/src/interface_split.rs). The engine imprints
// touching bodies, so Netgen meshes their shared faces once and both bodies'
// tetrahedra use the same nodes there: that is the bond. Not imprinting a
// removed pair instead would renumber every CAD face the supports and loads
// were picked on, and hand Netgen two coincident faces it cannot fill; so the
// mesh is made as always and the bond undone on it, by giving each body its
// own nodes on the removed faces. The surface triangles of a removed face come
// back once per side, on the same CAD face.
//
// Only tetrahedral meshes of solid bodies are opened: a Shell body's walls are
// a mid-surface, and a 2D body a section, with nothing to open on the faces.
// The Rust module must be loaded first (loadFemModule).

import { splitInterfaces, surfaceOwners } from "../wasm/fem/kofem_wasm.js";
import type { Element, Node, Property } from "../store/geometrySlice";
import { isInterfaceActive, type BodyInterface } from "./interfaces";
import { solidName } from "./regions";
import { release } from "./solve/rustFailure.js";
import { tr } from "../i18n/useLocale";
import { meshMessages } from "../i18n/messages/mesh";

type Triangle = [number, number, number];

export interface SplittableMesh {
  nodes: Node[];
  elements: Element[];
  surfaceTriangles: Triangle[] | null;
  surfaceFaceIds: number[] | null;
}

// The bodies whose tetrahedra own each surface triangle, two per triangle, 0
// where fewer do (Rust surface_owners). On a removed interface each side's
// triangles have their own body alone: what keeps a pick on an interface face,
// and its re-resolution on a new mesh, to the side it was made on.
export function surfaceTriangleOwners(
  nodeIds: Iterable<number>,
  elements: readonly Pick<Element, "id" | "type" | "nodeIds" | "propertyId">[],
  surfaceTriangles: readonly Triangle[],
): Uint32Array {
  const ids = [...nodeIds];
  const indexOf = new Map(ids.map((id, at) => [id, at]));
  const index = (id: number, what: string): number => {
    const at = indexOf.get(id);
    if (at === undefined)
      throw new Error(`${what} names node ${id}, which the mesh does not have`);
    return at;
  };
  const tets = elements.filter((e) => e.type === "CTETRA");
  const corners = new Uint32Array(4 * tets.length);
  tets.forEach((e, k) => {
    for (let c = 0; c < 4; c++)
      corners[4 * k + c] = index(e.nodeIds[c], `Tetrahedron ${e.id}`);
  });
  const triangles = new Uint32Array(3 * surfaceTriangles.length);
  surfaceTriangles.forEach((t, k) =>
    t.forEach((id, c) => {
      triangles[3 * k + c] = index(id, `Surface triangle ${k}`);
    }),
  );
  return surfaceOwners(
    ids.length,
    corners,
    Uint32Array.from(tets, (e) => e.propertyId),
    triangles,
  );
}

// Why the removed interfaces cannot be opened on a mesh of these bodies, or
// null when they can (or none is removed). Asked before meshing, so the user
// learns it before Netgen runs.
export function interfaceSplitRefusal(
  interfaces: BodyInterface[] | null,
  properties: Property[],
): string | null {
  for (const i of interfaces ?? []) {
    if (!i.removed || !isInterfaceActive(i, properties)) continue;
    for (const body of [i.bodyA, i.bodyB]) {
      const prop = properties.find((p) => p.id === body);
      if (!prop)
        throw new Error(
          `Interface ${i.id} names body ${body}, which the model does not have`,
        );
      // Absent is solid: every body starts solid (Property.discretization).
      if (prop.discretization !== undefined && prop.discretization !== "solid")
        return tr(meshMessages).removedInterfaceNotSolid(
          solidName(properties, i.bodyA),
          solidName(properties, i.bodyB),
          solidName(properties, body),
        );
    }
  }
  return null;
}

// `mesh` with every removed, active interface of `interfaces` opened. A mesh
// with none removed comes back as it is.
export function splitRemovedInterfaces<M extends SplittableMesh>(
  mesh: M,
  interfaces: BodyInterface[] | null,
  properties: Property[],
): M {
  const refusal = interfaceSplitRefusal(interfaces, properties);
  if (refusal) throw new Error(refusal);
  const removed = (interfaces ?? []).filter(
    (i) => i.removed && isInterfaceActive(i, properties),
  );
  if (removed.length === 0) return mesh;
  const { nodes, elements, surfaceTriangles, surfaceFaceIds } = mesh;
  if (!surfaceTriangles || !surfaceFaceIds)
    throw new Error(
      "Cannot open the removed interfaces: the mesh has no surface triangles with CAD faces",
    );
  const notTet = elements.find((e) => e.type !== "CTETRA");
  if (notTet)
    throw new Error(
      `Cannot open the removed interfaces: element ${notTet.id} is a ${notTet.type}, and only a mesh of tetrahedra can be opened`,
    );

  const indexOf = new Map(nodes.map((n, i) => [n.id, i]));
  const index = (id: number, what: string): number => {
    const i = indexOf.get(id);
    if (i === undefined)
      throw new Error(`${what} names node ${id}, which the mesh does not have`);
    return i;
  };
  const tets = new Uint32Array(4 * elements.length);
  const bodies = new Uint32Array(elements.length);
  elements.forEach((e, k) => {
    if (e.nodeIds.length !== 4)
      throw new Error(
        `Tetrahedron ${e.id} has ${e.nodeIds.length} nodes; the mesh stores 4`,
      );
    e.nodeIds.forEach((id, c) => {
      tets[4 * k + c] = index(id, `Tetrahedron ${e.id}`);
    });
    bodies[k] = e.propertyId;
  });
  const triangles = new Uint32Array(3 * surfaceTriangles.length);
  surfaceTriangles.forEach((t, k) =>
    t.forEach((id, c) => {
      triangles[3 * k + c] = index(id, `Surface triangle ${k}`);
    }),
  );

  const split = splitInterfaces(
    nodes.length,
    tets,
    bodies,
    triangles,
    Uint32Array.from(surfaceFaceIds),
    Uint32Array.from(removed.flatMap((i) => [i.bodyA, i.bodyB])),
    Uint32Array.from(removed.flatMap((i) => i.faceIds)),
  );
  try {
    // A copy takes the next free id and its node's position.
    let nextId = nodes.reduce((m, n) => Math.max(m, n.id), -1) + 1;
    const all: Node[] = [...nodes];
    for (const from of split.copiedFrom) {
      const n = nodes[from];
      all.push({ id: nextId++, x: n.x, y: n.y, z: n.z });
    }
    const idAt = (i: number) => all[i].id;
    const splitTets = split.tets;
    const splitTriangles = split.surfaceTriangles;
    const faces = split.surfaceFaces;
    return {
      ...mesh,
      nodes: all,
      elements: elements.map((e, k) => ({
        ...e,
        nodeIds: Array.from(splitTets.subarray(4 * k, 4 * k + 4), idAt),
      })),
      surfaceTriangles: Array.from(
        { length: faces.length },
        (_, k): Triangle => [
          idAt(splitTriangles[3 * k]),
          idAt(splitTriangles[3 * k + 1]),
          idAt(splitTriangles[3 * k + 2]),
        ],
      ),
      surfaceFaceIds: Array.from(faces),
    };
  } finally {
    release(split);
  }
}
