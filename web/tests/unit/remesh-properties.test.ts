// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A new mesh replaces everything the previous mesh derived from the bodies
// (KOF-628): the shell sections (PSHELL) a Shell body was idealised to, and
// the beam data of a Beam body. A body set back to Solid and meshed again
// must not keep its old shell sections, or the solve takes the shell path for
// a body that has none ("body 3 is marked Shell but no thin walls were found").

import { beforeEach, describe, expect, test } from "bun:test";
import "../support/browser-globals.mjs";

const { useModelStore } = await import("../../src/store/modelStore");
const { isCadBody, meshKind } = await import("../../src/store/geometrySlice");

const nodes = [
  { id: 0, x: 0, y: 0, z: 0 },
  { id: 1, x: 1, y: 0, z: 0 },
  { id: 2, x: 0, y: 1, z: 0 },
  { id: 3, x: 0, y: 0, z: 1 },
  { id: 4, x: 1, y: 1, z: 1 },
];
const sizes = { max: 1, min: 0.1, regions: {}, faces: {} };

const tet = (id: number, propertyId: number) => ({
  id,
  type: "CTETRA" as const,
  nodeIds: [0, 1, 2, 3],
  propertyId,
});

// The mesh of body 1 solid and body 2 idealised as a shell: its facets carry
// the PSHELL (property 3) the mesh derived from body 2.
function meshWithShell() {
  const { properties } = useModelStore.getState();
  useModelStore
    .getState()
    .applyMeshResult(
      nodes,
      [tet(0, 1), { id: 1, type: "CTRIA3", nodeIds: [1, 2, 4], propertyId: 3 }],
      sizes,
      null,
      null,
      [
        ...properties,
        {
          id: 3,
          materialId: 1,
          thickness: 2,
          discretization: "shell",
          sourceBodyId: 2,
        },
      ],
    );
}

// The same bodies meshed all solid: the mesh derives nothing.
function meshSolid() {
  useModelStore
    .getState()
    .applyMeshResult(nodes, [tet(0, 1), tet(1, 2)], sizes, null, null);
}

describe("a new mesh replaces what the previous mesh derived (KOF-628)", () => {
  beforeEach(() => {
    const state = useModelStore.getState();
    state.reset();
    state.setStepBytes(new Uint8Array([1, 2, 3]), []);
    state.setBodies(2);
  });

  test("Shell → Solid: the solid mesh drops the shell sections", () => {
    useModelStore.getState().setBodyDiscretization(2, "shell");
    meshWithShell();
    expect(useModelStore.getState().properties).toHaveLength(3);

    useModelStore.getState().setBodyDiscretization(2, "solid");
    meshSolid();
    const { properties, elements } = useModelStore.getState();
    expect(meshKind(elements)).toBe("volume");
    expect(properties.map((p) => p.id)).toEqual([1, 2]);
    expect(properties.every(isCadBody)).toBe(true);
  });

  test("Solid → Shell → Solid leaves the body table as never switching does", () => {
    meshSolid();
    const never = structuredClone(useModelStore.getState().properties);

    useModelStore.getState().setBodyDiscretization(2, "shell");
    meshWithShell();
    useModelStore.getState().setBodyDiscretization(2, "solid");
    meshSolid();
    expect(useModelStore.getState().properties).toEqual(never);
  });

  test("a Beam body set back to Solid loses its beam data with the next mesh", () => {
    const beam = {
      origin: [0, 0, 0],
      axis: [1, 0, 0],
      length: 1,
      sectionSize: 1,
    };
    const { properties } = useModelStore.getState();
    useModelStore.getState().applyMeshResult(
      nodes,
      [tet(0, 1)],
      sizes,
      null,
      null,
      properties.map((p) =>
        p.id === 2 ? ({ ...p, beamBody: beam } as typeof p) : p,
      ),
    );
    meshSolid();
    const body2 = useModelStore.getState().properties.find((p) => p.id === 2);
    expect(body2?.beamBody).toBeUndefined();
  });
});
