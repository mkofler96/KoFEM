// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The thin-wall warning (KOF-274) advises quadratic elements or a shell; it
// names only the remedies the model's routing takes (KOF-505): with contact a
// shell is refused but quadratic elements are not, and where neither is
// taken it advises a finer mesh across the wall.

import { describe, expect, test } from "bun:test";
import {
  thinWallFindings,
  thinWallRemedies,
  thinWallWarnings,
  type ThinWallCheck,
  type ThinWallRemedies,
} from "../../src/lib/solve/thinWall";
import type { VolumeSolveModel } from "../../src/workers/solverTypes";

const finding = {
  bodyId: 2,
  thickness: 3,
  elementsThrough: 2,
  curved: false,
};

const remedies = (quadratic: boolean, shell: boolean): ThinWallRemedies => ({
  quadratic,
  shellBodies: new Set(shell ? [finding.bodyId] : []),
});

describe("the thin-wall warning", () => {
  const warn = (open: ThinWallRemedies) =>
    thinWallWarnings({ status: "done", findings: [finding] }, open);

  test("with both remedies open it advises quadratic elements or a shell", () => {
    expect(warn(remedies(true, true))).toEqual([
      {
        message:
          "Thin wall on body 2: results may be far too stiff. Use quadratic elements or set the body to Shell.",
        detail: "Body 2: about 2.0 linear elements across 3.0 mm.",
        quadratic: true,
      },
    ]);
  });

  test("where a shell is refused it advises quadratic elements only", () => {
    const [{ message }] = warn(remedies(true, false));
    expect(message).toBe(
      "Thin wall on body 2: results may be far too stiff. Use quadratic elements.",
    );
  });

  test("where quadratic elements are refused it advises a shell only", () => {
    const [{ message }] = warn(remedies(false, true));
    expect(message).toContain("Set the body to Shell.");
    expect(message).not.toMatch(/quadratic/);
  });

  test("where neither is taken it advises a finer mesh", () => {
    const [{ message }] = warn(remedies(false, false));
    expect(message).toStartWith(
      "Thin wall on body 2: results may be far too stiff.",
    );
    expect(message).not.toMatch(/Use quadratic|Set the body to Shell/i);
    expect(message).toContain("refine the mesh across the wall");
  });

  // KOF-633: the row switches to quadratic elements in one click, but only
  // where the model's routing takes them.
  test("a warning says whether its row can switch to quadratic elements", () => {
    const flags = (check: ThinWallCheck, open: ThinWallRemedies) =>
      thinWallWarnings(check, open).map((warning) => warning.quadratic);
    const done: ThinWallCheck = { status: "done", findings: [finding] };
    expect(flags(done, remedies(true, true))).toEqual([true]);
    expect(flags(done, remedies(true, false))).toEqual([true]);
    expect(flags(done, remedies(false, true))).toEqual([false]);
    expect(flags(done, remedies(false, false))).toEqual([false]);
    expect(flags({ status: "failed" }, remedies(true, false))).toEqual([true]);
    expect(flags({ status: "failed" }, remedies(false, false))).toEqual([
      false,
    ]);
  });

  // KOF-633: one warning for all bodies, not 30–40 words per body; how thin
  // each wall is goes on hover.
  test("thin walls on several bodies are one warning", () => {
    const other = { ...finding, bodyId: 5, thickness: 1.5, elementsThrough: 1 };
    const open: ThinWallRemedies = {
      quadratic: true,
      shellBodies: new Set([2, 5]),
    };
    expect(
      thinWallWarnings({ status: "done", findings: [finding, other] }, open),
    ).toEqual([
      {
        message:
          "Thin walls on bodies 2, 5: results may be far too stiff. Use quadratic elements or set the bodies to Shell.",
        detail:
          "Body 2: about 2.0 linear elements across 3.0 mm. Body 5: about 1.0 linear elements across 1.5 mm.",
        quadratic: true,
      },
    ]);
  });

  test("bodies that take different remedies are told apart", () => {
    const other = { ...finding, bodyId: 5 };
    const open: ThinWallRemedies = {
      quadratic: true,
      shellBodies: new Set([5]),
    };
    const warnings = thinWallWarnings(
      { status: "done", findings: [finding, other] },
      open,
    );
    expect(warnings.map((w) => w.message)).toEqual([
      "Thin wall on body 2: results may be far too stiff. Use quadratic elements.",
      "Thin wall on body 5: results may be far too stiff. Use quadratic elements or set the body to Shell.",
    ]);
  });
});

// Two tetrahedra of body 2 meshed on their own, with a contact between them.
const contactModel: VolumeSolveModel = {
  kind: "volume",
  nodes: [
    { id: 1, x: 0, y: 0, z: 0 },
    { id: 2, x: 1, y: 0, z: 0 },
    { id: 3, x: 0, y: 1, z: 0 },
    { id: 4, x: 0, y: 0, z: 1 },
    { id: 5, x: 0, y: 0, z: 0 },
    { id: 6, x: 1, y: 0, z: 0 },
    { id: 7, x: 0, y: 1, z: 0 },
    { id: 8, x: 0, y: 0, z: -1 },
  ],
  elements: [
    { id: 1, type: "CTETRA", nodeIds: [1, 2, 3, 4], propertyId: 2 },
    { id: 2, type: "CTETRA", nodeIds: [5, 6, 7, 8], propertyId: 3 },
  ],
  materials: [
    { id: 1, name: "Steel", young: 210000, poisson: 0.3, density: 7.85e-9 },
  ],
  properties: [
    { id: 2, materialId: 1, discretization: "solid" },
    { id: 3, materialId: 1, discretization: "solid" },
  ],
  constraints: [],
  loads: [],
  elementOrder: 1,
  contacts: [
    {
      name: "Contact1",
      facesA: [{ nodeIds: [1, 2, 3] }],
      facesB: [{ nodeIds: [5, 6, 7] }],
    },
  ],
};

describe("the remedies a model's routing takes", () => {
  test("a model with contact takes quadratic elements but no shell", () => {
    const open = thinWallRemedies(contactModel, [2]);
    expect(open.quadratic).toBe(true);
    expect(open.shellBodies.has(2)).toBe(false);
    const [{ message }] = thinWallWarnings(
      { status: "done", findings: [finding] },
      open,
    );
    expect(message).not.toMatch(/Shell/);
    expect(message).toContain("Use quadratic elements");
  });

  test("a model without contact takes both", () => {
    const open = thinWallRemedies({ ...contactModel, contacts: [] }, [2]);
    expect(open.quadratic).toBe(true);
    expect(open.shellBodies.has(2)).toBe(true);
  });

  // Contact between all bodies solves on linear elements and solids only
  // (KOF-502), so neither remedy is open and the warning advises a finer mesh.
  test("a model with contact between all bodies takes neither", () => {
    const open = thinWallRemedies(
      {
        ...contactModel,
        contacts: [],
        generalContact: { limit: null, finiteSliding: false },
      },
      [2],
    );
    expect(open.quadratic).toBe(false);
    expect(open.shellBodies.has(2)).toBe(false);
    const [{ message }] = thinWallWarnings(
      { status: "done", findings: [finding] },
      open,
    );
    expect(message).toContain("refine");
  });
});

// A check that failed must not read as "no thin walls" (KOF-567): the user
// would lose the warning exactly when the walls give too-stiff results.
describe("the thin-wall check result", () => {
  // The cause is a defect in KoFEM, which the user cannot fix; what they can
  // act on is that the walls went unchecked and how to stay safe without it.
  test("a failed check says the walls went unchecked and what to do", () => {
    expect(
      thinWallWarnings({ status: "failed" }, remedies(true, true)),
    ).toEqual([
      {
        message:
          "Wall thickness could not be checked, so a wall too thin for linear elements would not be flagged. To be safe, use quadratic elements, and please report this problem.",
        quadratic: true,
      },
    ]);
  });

  test("where quadratic elements are refused it advises a finer mesh", () => {
    const [{ message: warning }] = thinWallWarnings(
      { status: "failed" },
      remedies(false, false),
    );
    expect(warning).not.toMatch(/use quadratic elements/);
    expect(warning).toContain("refine the mesh across thin walls");
  });

  test("a finished check without findings warns of nothing", () => {
    const open = remedies(true, true);
    expect(thinWallWarnings({ status: "done", findings: [] }, open)).toEqual(
      [],
    );
  });

  test("surface triangles without a face id each are refused", () => {
    expect(() =>
      thinWallFindings({
        nodes: [],
        elements: [],
        properties: [],
        surfaceTriangles: [
          [1, 2, 3],
          [2, 3, 4],
        ],
        surfaceFaceIds: [1],
        elementOrder: 1,
      }),
    ).toThrow("2 surface triangles but 1 CAD face ids");
  });
});
