// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The model rules of a 2D model (KOF-522): one 2D type and one plane per
// model, never mixed with Solid or Shell bodies; and a 2D body is meshed only
// with a basis and a thickness. Each refusal names the bodies.

import { describe, expect, test } from "bun:test";
import type { Property } from "../../src/store/geometrySlice";
import type { PlaneFrame } from "../../src/lib/planeBasis";
import {
  planeBasisLabel,
  planeBodyMissing,
  planeMeshTarget,
  planeModelRefusal,
  samePlane,
  triangleThickness,
} from "../../src/lib/planeModel";

const TOP: PlaneFrame = {
  origin: [0, 0, 5],
  u: [1, 0, 0],
  v: [0, 1, 0],
  normal: [0, 0, 1],
};
const BOTTOM: PlaneFrame = {
  origin: [0, 0, 0],
  u: [1, 0, 0],
  v: [0, -1, 0],
  normal: [0, 0, -1],
};

function stress(id: number, frame = TOP, materialId = 1): Property {
  return {
    id,
    materialId,
    discretization: "planeStress",
    planeBasis: { basis: { kind: "face", face: 7 }, frame, depth: 5 },
    planeThickness: "5",
  };
}

describe("planeModelRefusal", () => {
  test("a model without 2D bodies has nothing to refuse", () => {
    expect(
      planeModelRefusal([
        { id: 1, materialId: 1, discretization: "solid" },
        { id: 2, materialId: 1, discretization: "shell" },
      ]),
    ).toBeNull();
  });

  test("2D bodies of one type in one plane are a model, whatever their materials", () => {
    expect(
      planeModelRefusal([stress(1, TOP, 1), stress(2, TOP, 2)]),
    ).toBeNull();
  });

  test("a 2D body with a Solid or Shell body is refused, naming both", () => {
    const message = planeModelRefusal([
      stress(1),
      { id: 2, materialId: 1, discretization: "solid" },
      { id: 3, materialId: 1, discretization: "shell" },
    ]);
    expect(message).toContain("Body 1");
    expect(message).toContain("Body 2, Body 3");
  });

  test("a body without a type is Solid", () => {
    expect(planeModelRefusal([stress(1), { id: 2, materialId: 1 }])).toContain(
      "Body 2",
    );
  });

  test("plane strain with plane stress is refused, naming the bodies of each", () => {
    const message = planeModelRefusal([
      stress(1),
      { ...stress(2), discretization: "planeStrain" },
    ]);
    expect(message).toContain("Body 1");
    expect(message).toContain("Body 2");
    expect(message).toMatch(/plane strain/i);
    expect(message).toMatch(/plane stress/i);
  });

  test("two planes are refused, naming the bodies", () => {
    const shifted: PlaneFrame = { ...TOP, origin: [0, 0, 7] };
    const message = planeModelRefusal([stress(1), stress(2, shifted)]);
    expect(message).toContain("Body 1");
    expect(message).toContain("Body 2");
  });

  test("a suppressed body takes no part in the rules", () => {
    expect(
      planeModelRefusal([
        stress(1),
        { id: 2, materialId: 1, discretization: "solid", suppressed: true },
      ]),
    ).toBeNull();
  });

  test("the derived shell sections of a mesh are not bodies", () => {
    expect(
      planeModelRefusal([
        stress(1),
        { id: 9, materialId: 1, thickness: 2, sourceBodyId: 1 },
      ]),
    ).toBeNull();
  });
});

describe("samePlane", () => {
  test("a face and the opposite face at the same level are one plane", () => {
    expect(samePlane(TOP, { ...BOTTOM, origin: [0, 0, 5] })).toBe(true);
  });
  test("parallel planes at different levels are not", () => {
    expect(samePlane(TOP, BOTTOM)).toBe(false);
  });
  test("planes at an angle are not", () => {
    expect(
      samePlane(TOP, {
        origin: [0, 0, 0],
        u: [0, 1, 0],
        v: [0, 0, 1],
        normal: [1, 0, 0],
      }),
    ).toBe(false);
  });
});

describe("planeBodyMissing", () => {
  test("a 2D body with a basis and a thickness is ready", () => {
    expect(planeBodyMissing([stress(1)])).toBeNull();
  });

  test("a 2D body without a basis is named", () => {
    const { planeBasis: _basis, ...noBasis } = stress(3);
    expect(planeBodyMissing([noBasis])).toBe(
      "Body 3 has no 2D basis: pick a face or a cut plane in Geometry → Body 3.",
    );
  });

  test("a 2D body without a thickness, or a depth under plane strain, is named", () => {
    expect(planeBodyMissing([{ ...stress(2), planeThickness: "" }])).toBe(
      "Body 2 needs a thickness: enter it in Geometry → Body 2.",
    );
    expect(
      planeBodyMissing([
        { ...stress(2), discretization: "planeStrain", planeThickness: " " },
      ]),
    ).toBe("Body 2 needs a depth: enter it in Geometry → Body 2.");
  });

  test("a thickness that is not a positive number is named", () => {
    expect(planeBodyMissing([{ ...stress(2), planeThickness: "-1" }])).toBe(
      'Body 2: the thickness must be a positive number of mm, not "-1".',
    );
  });
});

describe("planeBasisLabel", () => {
  test("a face basis names the face", () => {
    expect(planeBasisLabel({ kind: "face", face: 7 })).toBe("Face 7");
  });
  test("an axis plane names the axis and its level", () => {
    expect(
      planeBasisLabel({
        kind: "plane",
        origin: [0, 0, 2.5],
        normal: [0, 0, 1],
      }),
    ).toBe("Plane z = 2.5 mm");
  });
  test("any other plane names its normal and a point", () => {
    expect(
      planeBasisLabel({ kind: "plane", origin: [1, 2, 0], normal: [1, 1, 0] }),
    ).toBe("Plane through (1, 2, 0) mm, normal (0.707, 0.707, 0)");
  });
});

describe("planeMeshTarget: what the Mesh step meshes", () => {
  test("a model without 2D bodies is meshed as a volume", () => {
    expect(
      planeMeshTarget([{ id: 1, materialId: 1, discretization: "solid" }]),
    ).toEqual({ kind: "volume" });
  });

  test("one ready 2D body is meshed in its plane", () => {
    expect(planeMeshTarget([stress(1)])).toEqual({
      kind: "plane",
      bodies: [stress(1)],
      thickness: 5,
    });
  });

  test("the model rules come first, then what a body is missing", () => {
    expect(
      planeMeshTarget([
        { ...stress(1), planeThickness: "" },
        { id: 2, materialId: 1 },
      ]),
    ).toEqual({ kind: "refused", message: expect.stringContaining("Body 2") });
    expect(planeMeshTarget([{ ...stress(1), planeThickness: "" }])).toEqual({
      kind: "refused",
      message: "Body 1 needs a thickness: enter it in Geometry → Body 1.",
    });
  });

  test("2D bodies in one plane are meshed together, whatever their materials", () => {
    expect(planeMeshTarget([stress(1, TOP, 1), stress(2, TOP, 2)])).toEqual({
      kind: "plane",
      bodies: [stress(1, TOP, 1), stress(2, TOP, 2)],
      thickness: 5,
    });
  });

  test("bodies of different thicknesses are refused, naming them", () => {
    expect(
      planeMeshTarget([stress(1), { ...stress(2), planeThickness: "3" }]),
    ).toEqual({
      kind: "refused",
      message:
        "A 2D model has one thickness, but Body 1 has 5 mm and Body 2 has 3 mm. Give them the same.",
    });
  });

  test("a face basis with a cut plane is refused, naming the bodies", () => {
    const cut: Property = {
      ...stress(2),
      planeBasis: {
        basis: { kind: "plane", origin: [0, 0, 5], normal: [0, 0, 1] },
        frame: TOP,
        depth: 5,
      },
    };
    expect(planeMeshTarget([stress(1), cut])).toEqual({
      kind: "refused",
      message:
        "2D bodies are meshed together on faces or on one cut plane: Body 1 has a face, Body 2 a cut plane. Give them one kind of basis.",
    });
  });
});

describe("triangleThickness: what a surface element's volume uses", () => {
  test("a shell facet takes its section, a 2D triangle its body's thickness", () => {
    expect(triangleThickness("CTRIA3", { thickness: 2 })).toBe(2);
    expect(triangleThickness("CPLANE3", { planeThickness: "5" })).toBe(5);
  });
  test("none, blank or invalid is undefined, not a guess", () => {
    expect(triangleThickness("CTRIA3", {})).toBeUndefined();
    expect(
      triangleThickness("CPLANE3", { planeThickness: "" }),
    ).toBeUndefined();
    expect(
      triangleThickness("CPLANE3", { planeThickness: "-1" }),
    ).toBeUndefined();
    expect(triangleThickness("CPLANE3", undefined)).toBeUndefined();
  });
});
