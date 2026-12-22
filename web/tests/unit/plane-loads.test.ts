// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Supports and loads of a 2D model (KOF-522): a group picked on a CAD face
// acts on the section's boundary edges that lie on that face, and its force
// is projected onto the plane's (u, v). What cannot act in the plane — a force
// along the normal, a moment, a face with no edge in the section, a point —
// is refused by name, never left out.

import { describe, expect, test } from "bun:test";
import type {
  BcFaceEntry,
  NamedBcGroup,
  NamedLoadGroup,
} from "../../src/store/boundaryGroups";
import {
  planeLoadCase,
  planeLoadProblem,
  planeSupportProblem,
  type PlaneSection,
} from "../../src/lib/planeLoads";

// A 2 × 1 mm rectangle in the plane z = 5 (the top face 7 of a plate), its
// sides on CAD faces 1 (y = 0), 2 (x = 2), 3 (y = 1) and 4 (x = 0).
const SECTION: PlaneSection = {
  frame: {
    origin: [0, 0, 5],
    u: [1, 0, 0],
    v: [0, 1, 0],
    normal: [0, 0, 1],
  },
  edges: [
    { a: 0, b: 1, face: 1 },
    { a: 1, b: 2, face: 2 },
    { a: 2, b: 3, face: 3 },
    { a: 3, b: 0, face: 4 },
  ],
};

const onFace = (id: number, face: number, nodeIds: number[]): BcFaceEntry => ({
  id,
  label: `Face ${id}`,
  nodeIds,
  cadFaceId: face,
});

// Every direction at `value`, or each at its own when `value` is a list.
function support(
  faces: BcFaceEntry[],
  dofs: number[],
  value: number | number[] = 0,
): NamedBcGroup {
  const values = typeof value === "number" ? dofs.map(() => value) : value;
  return { id: 1, name: "Fixed", dofs, values, faces };
}

function force(
  faces: BcFaceEntry[],
  components: [number, number, number],
): NamedLoadGroup {
  return {
    id: 1,
    name: "Pull",
    kind: "force",
    dof: 0,
    totalForce: components[0],
    components,
    faces,
  };
}

describe("planeLoadCase", () => {
  test("a support and a load on side faces act on the edges of those faces", () => {
    const fixed = support([onFace(1, 4, [0, 3])], [0, 1, 2]);
    const pull = force([onFace(2, 2, [1, 2])], [100, 0, 0]);
    expect(planeLoadCase([fixed], [pull], SECTION)).toEqual({
      edgeGroups: [{ edges: [[3, 0]] }, { edges: [[1, 2]] }],
      supports: [{ group: 0, ux: 0, uy: 0 }],
      loads: [{ group: 1, kind: "force", force: [100, 0] }],
    });
  });

  test("a group on several faces acts on the edges of each", () => {
    const fixed = support([onFace(1, 4, [0, 3]), onFace(2, 1, [0, 1])], [0, 1]);
    expect(planeLoadCase([fixed], [], SECTION).edgeGroups).toEqual([
      {
        edges: [
          [3, 0],
          [0, 1],
        ],
      },
    ]);
  });

  test("an edge picked on the section without a CAD face acts on the edges it covers", () => {
    const entry: BcFaceEntry = {
      id: 1,
      label: "Edge 1",
      nodeIds: [1, 2, 3],
      geometry: "edge",
    };
    expect(
      planeLoadCase([support([entry], [0, 1])], [], SECTION).edgeGroups,
    ).toEqual([
      {
        edges: [
          [1, 2],
          [2, 3],
        ],
      },
    ]);
  });

  test("the force is projected onto the plane's u and v", () => {
    const skew: PlaneSection = {
      ...SECTION,
      frame: {
        origin: [0, 0, 0],
        u: [0, 1, 0],
        v: [0, 0, 1],
        normal: [1, 0, 0],
      },
    };
    const pull = force([onFace(1, 2, [1, 2])], [0, 30, -40]);
    expect(planeLoadCase([], [pull], skew).loads).toEqual([
      { group: 0, kind: "force", force: [30, -40] },
    ]);
  });

  test("a pressure stays a pressure, positive pushing in", () => {
    const pressure: NamedLoadGroup = {
      id: 3,
      name: "Push",
      kind: "pressure",
      dof: 0,
      totalForce: 2,
      faces: [onFace(1, 3, [2, 3])],
    };
    expect(planeLoadCase([], [pressure], SECTION).loads).toEqual([
      { group: 0, kind: "pressure", pressure: 2 },
    ]);
  });

  test("a support on one in-plane axis holds that axis only", () => {
    const roller = support([onFace(1, 1, [0, 1])], [1]);
    expect(planeLoadCase([roller], [], SECTION).supports).toEqual([
      { group: 0, uy: 0 },
    ]);
  });

  test("a prescribed displacement keeps its sign along a reversed axis", () => {
    const reversed: PlaneSection = {
      ...SECTION,
      frame: { ...SECTION.frame, v: [0, -1, 0], normal: [0, 0, -1] },
    };
    const moved = support([onFace(1, 2, [1, 2])], [1], 0.5);
    expect(planeLoadCase([moved], [], reversed).supports).toEqual([
      { group: 0, uy: -0.5 },
    ]);
  });

  test("each in-plane axis is held at its own value", () => {
    const moved = support([onFace(1, 4, [0, 3])], [0, 1, 2], [0.5, 0.1, 0]);
    expect(planeSupportProblem(moved, SECTION)).toBeNull();
    expect(planeLoadCase([moved], [], SECTION).supports).toEqual([
      { group: 0, ux: 0.5, uy: 0.1 },
    ]);
  });

  test("everything that cannot act in the plane is refused, naming each", () => {
    const outOfPlane = force([onFace(1, 2, [1, 2])], [100, 0, 5]);
    const onTop = { ...force([onFace(2, 7, [0, 1, 2, 3])], [1, 0, 0]) };
    onTop.name = "Top";
    expect(() => planeLoadCase([], [outOfPlane, onTop], SECTION)).toThrow(
      /"Pull".*"Top"/s,
    );
  });
});

describe("planeLoadProblem: the in-plane check", () => {
  test("an in-plane force on a side face acts in the plane", () => {
    expect(
      planeLoadProblem(force([onFace(1, 2, [1, 2])], [10, -3, 0]), SECTION),
    ).toBeNull();
  });

  test("a force component along the normal is named", () => {
    expect(
      planeLoadProblem(force([onFace(1, 2, [1, 2])], [10, 0, 4]), SECTION),
    ).toBe('Load "Pull": Fz = 4 N is out of the 2D plane. Set it to 0.');
  });

  // KOF-523: the card names the out-of-plane part by the component the user
  // typed when the normal is a model axis, whichever way it faces.
  test("the component along a normal facing −z is named as typed", () => {
    const flipped: PlaneSection = {
      ...SECTION,
      frame: { ...SECTION.frame, v: [0, -1, 0], normal: [0, 0, -1] },
    };
    expect(
      planeLoadProblem(force([onFace(1, 2, [1, 2])], [0, 0, 50]), flipped),
    ).toBe('Load "Pull": Fz = 50 N is out of the 2D plane. Set it to 0.');
  });

  test("a tilted force with a small normal component is named, not dropped", () => {
    expect(
      planeLoadProblem(force([onFace(1, 2, [1, 2])], [1000, 0, 0.01]), SECTION),
    ).toBe('Load "Pull": Fz = 0.01 N is out of the 2D plane. Set it to 0.');
  });

  test("a normal component at round-off of the force's size is no warning", () => {
    expect(
      planeLoadProblem(force([onFace(1, 2, [1, 2])], [1000, 0, 1e-8]), SECTION),
    ).toBeNull();
  });

  // A normal is an axis only when its other components are round-off, so a
  // slightly tilted plane never reads "Fz = 0 N".
  test("a plane tilted off an axis by a hair names the part along its normal, not a zero component", () => {
    const tilted: PlaneSection = {
      ...SECTION,
      frame: {
        origin: [0, 0, 0],
        u: [Math.sqrt(1 - 1e-10), 0, -1e-5],
        v: [0, 1, 0],
        normal: [1e-5, 0, Math.sqrt(1 - 1e-10)],
      },
    };
    expect(
      planeLoadProblem(force([onFace(1, 2, [1, 2])], [100, 0, 0]), tilted),
    ).toBe(
      'Load "Pull": 0.001 N is out of the 2D plane, along its normal. Keep the force in the plane.',
    );
  });

  test("a normal off the model axes is named by the part along it", () => {
    const skew: PlaneSection = {
      ...SECTION,
      frame: {
        origin: [0, 0, 0],
        u: [0, 0, 1],
        v: [Math.SQRT1_2, -Math.SQRT1_2, 0],
        normal: [Math.SQRT1_2, Math.SQRT1_2, 0],
      },
    };
    expect(
      planeLoadProblem(force([onFace(1, 2, [1, 2])], [30, 10, 0]), skew),
    ).toBe(
      'Load "Pull": 28.2843 N is out of the 2D plane, along its normal. Keep the force in the plane.',
    );
  });

  test("before the 2D mesh only the direction is checked: the edges are not known yet", () => {
    const unmeshed = { frame: SECTION.frame, edges: null };
    expect(
      planeLoadProblem(
        force([onFace(1, 7, [0, 1, 2, 3])], [10, 0, 0]),
        unmeshed,
      ),
    ).toBeNull();
    expect(
      planeLoadProblem(force([onFace(1, 2, [1, 2])], [0, 0, 50]), unmeshed),
    ).toBe('Load "Pull": Fz = 50 N is out of the 2D plane. Set it to 0.');
    expect(
      planeSupportProblem(support([onFace(1, 4, [0, 3])], [2]), unmeshed),
    ).toBe(
      'Support "Fixed" holds only the direction along the plane\'s normal, which a 2D model has no displacement in.',
    );
  });

  test("a face with no edge in the section is named", () => {
    expect(
      planeLoadProblem(
        force([onFace(1, 7, [0, 1, 2, 3])], [10, 0, 0]),
        SECTION,
      ),
    ).toBe(
      'Load "Pull": Face 1 (CAD face 7) has no edge in the 2D section, so nothing there can carry it.',
    );
  });

  test("a point is named: in 2D loads act on edges", () => {
    const point: BcFaceEntry = {
      id: 4,
      label: "Point 1",
      nodeIds: [2],
      geometry: "point",
    };
    expect(planeLoadProblem(force([point], [1, 0, 0]), SECTION)).toBe(
      'Load "Pull": Point 1 is a point. In 2D, supports and loads act on edges.',
    );
  });

  test("a moment about an in-plane axis is named", () => {
    const moment: NamedLoadGroup = {
      id: 2,
      name: "Twist",
      kind: "moment",
      dof: 3,
      totalForce: 5,
      components: [5, 0, 0],
      faces: [onFace(1, 2, [1, 2])],
    };
    expect(planeLoadProblem(moment, SECTION)).toBe(
      'Load "Twist" is a moment about an axis in the plane, which a 2D model cannot carry.',
    );
  });

  test("a moment about the normal is named too: the 2D solve takes none", () => {
    const moment: NamedLoadGroup = {
      id: 2,
      name: "Spin",
      kind: "moment",
      dof: 5,
      totalForce: 5,
      components: [0, 0, 5],
      faces: [onFace(1, 2, [1, 2])],
    };
    expect(planeLoadProblem(moment, SECTION)).toBe(
      'Load "Spin" is a moment. The 2D solve takes forces and pressures only.',
    );
  });
});

describe("planeSupportProblem", () => {
  test("a fixed support holds in the plane", () => {
    expect(
      planeSupportProblem(support([onFace(1, 4, [0, 3])], [0, 1, 2]), SECTION),
    ).toBeNull();
  });

  test("a support that holds the normal direction only is named", () => {
    expect(
      planeSupportProblem(support([onFace(1, 4, [0, 3])], [2]), SECTION),
    ).toBe(
      'Support "Fixed" holds only the direction along the plane\'s normal, which a 2D model has no displacement in.',
    );
  });

  test("a support along an axis at an angle to the plane's u and v is named", () => {
    const tilted: PlaneSection = {
      ...SECTION,
      frame: {
        origin: [0, 0, 0],
        u: [Math.SQRT1_2, Math.SQRT1_2, 0],
        v: [-Math.SQRT1_2, Math.SQRT1_2, 0],
        normal: [0, 0, 1],
      },
    };
    expect(
      planeSupportProblem(support([onFace(1, 4, [0, 3])], [0]), tilted),
    ).toBe(
      'Support "Fixed" holds x, which lies at an angle to the plane\'s axes. Hold both in-plane directions, or none.',
    );
  });

  test("two axes that both hold the same in-plane direction must agree", () => {
    // Normal (1, 1, 0)/√2: x and y each hold only v = (1, −1, 0)/√2.
    const tilted: PlaneSection = {
      ...SECTION,
      frame: {
        origin: [0, 0, 0],
        u: [0, 0, 1],
        v: [Math.SQRT1_2, -Math.SQRT1_2, 0],
        normal: [Math.SQRT1_2, Math.SQRT1_2, 0],
      },
    };
    expect(
      planeSupportProblem(support([onFace(1, 4, [0, 3])], [0, 1], 1), tilted),
    ).toBe(
      'Support "Fixed" holds x, y, which lies at an angle to the plane\'s axes. Hold both in-plane directions, or none.',
    );
    expect(
      planeLoadCase([support([onFace(1, 4, [0, 3])], [0, 1])], [], tilted)
        .supports,
    ).toEqual([{ group: 0, uy: 0 }]);
  });

  test("a prescribed displacement along the normal is named", () => {
    expect(
      planeSupportProblem(
        support([onFace(1, 4, [0, 3])], [0, 1, 2], 0.1),
        SECTION,
      ),
    ).toBe(
      'Support "Fixed" moves 0.1 mm along the plane\'s normal, which a 2D model has no displacement in.',
    );
  });

  test("a held rotation is named", () => {
    expect(
      planeSupportProblem(support([onFace(1, 4, [0, 3])], [0, 1, 5]), SECTION),
    ).toBe(
      'Support "Fixed" holds a rotation. 2D elements have no rotations: hold displacements only.',
    );
  });
});
