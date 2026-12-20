// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-644: where an optimization keeps its elements solid. A support, and a
// load introduced at a face, an edge or a point of the part, keep the
// elements there; a pressure or force on the facets of a shell acts on the
// design itself and keeps none. A support or load on a coupling's reference
// point acts through the surface the coupling grips.

import { describe, expect, test } from "bun:test";
import { keepSolidNodeIds } from "../../src/lib/solve/keepSolid";

// Two facets of a shell square, 1-2-3 and 1-3-4.
const shell = [
  { id: 1, type: "CTRIA3", nodeIds: [1, 2, 3] },
  { id: 2, type: "CTRIA3", nodeIds: [1, 3, 4] },
];
// One tet.
const solid = [{ id: 1, type: "CTETRA", nodeIds: [1, 2, 3, 4] }];

const sorted = (ids: Iterable<number>) => [...ids].sort((a, b) => a - b);

describe("the nodes an optimization keeps solid", () => {
  test("on a solid: the supported nodes and every loaded face", () => {
    expect(
      keepSolidNodeIds({
        elements: solid,
        constraints: [{ nodeId: 1, dof: 0 }],
        loads: [],
        surfaceLoads: [{ type: "pressure", pressure: 1, faces: [[2, 3, 4]] }],
      }),
    ).toEqual([1, 2, 3, 4]);
  });

  test("on a shell: a pressure on its facets keeps nothing, an edge or a point load keeps its nodes", () => {
    const model = {
      elements: shell,
      constraints: [{ nodeId: 1, dof: 2 }],
      loads: [{ nodeId: 4, dof: 2, value: -1 }],
      surfaceLoads: [
        { type: "pressure" as const, pressure: 1, faces: [[3, 2, 1]] },
        { type: "force" as const, force: [0, 0, 1], faces: [[2, 3]] },
      ],
    };
    expect(keepSolidNodeIds(model)).toEqual([1, 2, 3, 4]);
    expect(
      keepSolidNodeIds({
        ...model,
        loads: [],
        surfaceLoads: [model.surfaceLoads[0]],
      }),
    ).toEqual([1]);
  });

  test("at a coupling's reference point: the surface it grips", () => {
    const couplings = [
      {
        name: "Coupling1",
        kind: "distributing" as const,
        dofs: [],
        refNodeId: 9,
        faces: [{ nodeIds: [2, 3, 4] }],
      },
    ];
    const held = keepSolidNodeIds({
      elements: solid,
      constraints: [{ nodeId: 9, dof: 0 }],
      loads: [],
      surfaceLoads: [],
      couplings,
    });
    expect(sorted(held)).toEqual([2, 3, 4]);
    const loaded = keepSolidNodeIds({
      elements: solid,
      constraints: [{ nodeId: 1, dof: 0 }],
      loads: [{ nodeId: 9, dof: 0, value: 1 }],
      surfaceLoads: [],
      couplings,
    });
    expect(loaded).toEqual([1, 2, 3, 4]);
  });
});
