// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What analytics is told about a part that cannot be meshed (KOF-669): the kind
// of defect and whether KoFEM offered a repair, never where or how large.

import { describe, expect, test } from "bun:test";
import {
  meshDefect,
  openDefect,
  repairOffered,
} from "../../src/lib/geometryDefect";
import { closableGap, hasClosedBody } from "../../src/lib/openSurface";

type MeshOverlap = Parameters<typeof meshDefect>[0][number];

const overlap = (
  kind: MeshOverlap["kind"],
  more: Partial<MeshOverlap> = {},
): MeshOverlap => ({
  kind,
  faceIds: new Int32Array([1]),
  bodyId: 1,
  positions: new Float64Array(9),
  ...more,
});
const cone = overlap("cone");
const surface = overlap("surface");
const selfIntersection = overlap("self-intersection");
const narrow = overlap("unmeshed", { width: 0.01 });
const wide = overlap("unmeshed", { width: 3 });

describe("the defect of a failed mesh", () => {
  test.each([
    ["hinge", overlap("hinge")],
    ["cone", cone],
    ["unmeshed_face", narrow],
    ["surface_overlap", surface],
    ["self_intersection", selfIntersection],
  ] as const)("%s", (defect, found) => {
    expect(meshDefect([found, found])).toBe(defect);
  });

  test("several kinds are mixed", () => {
    expect(meshDefect([cone, surface])).toBe("mixed");
  });

  test("a failure without an overlap is not a defect to name", () => {
    expect(() => meshDefect([])).toThrow("no overlap");
  });
});

describe("whether a repair was offered", () => {
  test("for a cone tip, not for a plain overlap", () => {
    expect(repairOffered([cone], "0.5")).toBe("yes");
    expect(repairOffered([surface], "0.5")).toBe("no");
    expect(repairOffered([selfIntersection], "0.5")).toBe("no");
    expect(repairOffered([surface, cone], "0.5")).toBe("yes");
  });

  test("for an unmeshed face only below the smallest element", () => {
    expect(repairOffered([narrow], "0.5")).toBe("yes");
    expect(repairOffered([wide], "0.5")).toBe("no");
  });
});

describe("the gap that may be closed", () => {
  test("only one narrower than the smallest element", () => {
    const part = { edges: [0, 0, 0, 1, 0, 0], gap: 0.02, leftOut: [] };
    expect(closableGap(part, "0.4")).toBe(0.02);
    expect(closableGap(part, "0.02")).toBeNull();
    expect(closableGap(part, "0")).toBeNull();
    expect(closableGap(part, "")).toBeNull();
  });

  test("none when an open edge has no other to meet", () => {
    expect(
      closableGap({ edges: [0, 0, 0, 1, 0, 0], gap: null, leftOut: [] }, "5"),
    ).toBeNull();
  });
});

describe("faces that bound no solid", () => {
  const whole = { edges: [], gap: null, leftOut: [] };
  const beside = { edges: [], gap: null, leftOut: [0, 0, 0, 1, 0, 0, 0, 1, 0] };

  test("beside a closed body they leave something to mesh", () => {
    expect(hasClosedBody(beside)).toBe(true);
    expect(hasClosedBody(whole)).toBe(false);
    expect(hasClosedBody(null)).toBe(true);
  });

  test("analytics tells the two apart", () => {
    expect(openDefect(beside)).toBe("open_body");
    expect(openDefect(whole)).toBe("open_surface");
  });
});
