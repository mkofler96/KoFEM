// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A fresh volume mesh with each body on its own nodes wherever no bonded face
// joins it to another: on the removed interfaces (KOF-541), and where bodies
// touch only along an edge or at a point (KOF-623). Around the Rust split (crates/kofem-fem/src/interface_split.rs). The engine imprints
// touching bodies, so Netgen meshes their shared faces once and both bodies'
// tetrahedra use the same nodes there: that is the bond. Not imprinting a
// removed pair instead would renumber every CAD face the supports and loads
// were picked on, and hand Netgen two coincident faces it cannot fill; so the
// mesh is made as always and the bond undone on it, by giving each body its
// own nodes on the removed faces. The surface triangles of a removed face come
// back once per side, on the same CAD face. The imprint also shares an edge
// or a vertex where bodies touch through no face, which would join them at
// single nodes; those nodes part on every mesh.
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

// Whether tetrahedra of two or more bodies are in `elements`: only then can a
// mesh join bodies, and need the Rust module to part them.
export function hasTetsOfSeveralBodies(
  elements: readonly Pick<Element, "type" | "propertyId">[],
): boolean {
  const bodies = new Set<number>();
  for (const e of elements) if (e.type === "CTETRA") bodies.add(e.propertyId);
  return bodies.size > 1;
}

// `mesh` with each body on its own nodes wherever no bonded face joins it to
// another: on every removed, active interface of `interfaces`, and where
// bodies touch only along an edge or at a point (KOF-623). The imprint shares
// such an edge or vertex, and the mesher then joins the bodies at single
// nodes: a bond no interface lists, whose stiffness is the mesh's. A mesh
// with nothing to part comes back as it is. Only tetrahedra are parted; a
// shell or beam has nodes of its own, joined to the solid by couplings.
export function separateBodies<M extends SplittableMesh>(
  mesh: M,
  interfaces: BodyInterface[] | null,
  properties: Property[],
): M {
  const refusal = interfaceSplitRefusal(interfaces, properties);
  if (refusal) throw new Error(refusal);
  const removed = (interfaces ?? []).filter(
    (i) => i.removed && isInterfaceActive(i, properties),
  );
  const { nodes, elements } = mesh;
  if (removed.length === 0 && !hasTetsOfSeveralBodies(elements)) return mesh;
  const tetElements = elements.filter((e) => e.type === "CTETRA");
  // Without surface triangles nothing is lost: the bonds are read from the
  // tetrahedra, and the triangles are only renumbered.
  const surfaceTriangles = mesh.surfaceTriangles ?? [];
  const surfaceFaceIds = mesh.surfaceFaceIds ?? [];
  if (removed.length > 0 && (!mesh.surfaceTriangles || !mesh.surfaceFaceIds))
    throw new Error(
      "Cannot open the removed interfaces: the mesh has no surface triangles with CAD faces",
    );

  const indexOf = new Map(nodes.map((n, i) => [n.id, i]));
  const index = (id: number, what: string): number => {
    const i = indexOf.get(id);
    if (i === undefined)
      throw new Error(`${what} names node ${id}, which the mesh does not have`);
    return i;
  };
  const tets = new Uint32Array(4 * tetElements.length);
  const bodies = new Uint32Array(tetElements.length);
  tetElements.forEach((e, k) => {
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
    const copiedFrom = split.copiedFrom;
    if (copiedFrom.length === 0) return mesh;
    // A shell or beam on a node the split copies would have no side.
    const copied = new Set(Array.from(copiedFrom, (from) => nodes[from].id));
    const onCopied = elements.find(
      (e) => e.type !== "CTETRA" && e.nodeIds.some((id) => copied.has(id)),
    );
    if (onCopied)
      throw new Error(
        `Cannot give each body its own nodes: ${onCopied.type} element ${onCopied.id} is on a node where tetrahedra of two bodies meet`,
      );
    // A copy takes the next free id and its node's position.
    let nextId = nodes.reduce((m, n) => Math.max(m, n.id), -1) + 1;
    const all: Node[] = [...nodes];
    for (const from of copiedFrom) {
      const n = nodes[from];
      all.push({ id: nextId++, x: n.x, y: n.y, z: n.z });
    }
    const idAt = (i: number) => all[i].id;
    const splitTets = split.tets;
    const splitTriangles = split.surfaceTriangles;
    const faces = split.surfaceFaces;
    let tet = 0;
    return {
      ...mesh,
      nodes: all,
      elements: elements.map((e) => {
        if (e.type !== "CTETRA") return e;
        const at = 4 * tet++;
        return {
          ...e,
          nodeIds: Array.from(splitTets.subarray(at, at + 4), idAt),
        };
      }),
      surfaceTriangles: mesh.surfaceTriangles
        ? Array.from({ length: faces.length }, (_, k): Triangle => [
            idAt(splitTriangles[3 * k]),
            idAt(splitTriangles[3 * k + 1]),
            idAt(splitTriangles[3 * k + 2]),
          ])
        : null,
      surfaceFaceIds: mesh.surfaceFaceIds ? Array.from(faces) : null,
    };
  } finally {
    release(split);
  }
}
