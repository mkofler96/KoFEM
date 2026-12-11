// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The words of the rigid-body check (KOF-388): which body is loose and how it
// can still move, from the free motions the Rust check reports.

import { describe, expect, test } from "bun:test";
import {
  contactUnheldMessage,
  freeMotionMessage,
  type LooseComponent,
} from "../../src/lib/solve/rigidBody";

const ALONG_X: [number, number, number] = [1, 0, 0];
const ALONG_Y: [number, number, number] = [0, 1, 0];
const ALONG_Z: [number, number, number] = [0, 0, 1];

const loose = (
  labels: number[],
  translations: [number, number, number][],
  rotationAxes: [number, number, number][],
): LooseComponent => ({ labels, translations, rotationAxes });

const bodies = [
  { id: 1, materialId: 1 },
  { id: 2, materialId: 1 },
  { id: 3, materialId: 1 },
];

describe("freeMotionMessage", () => {
  test("is null when nothing is loose", () => {
    expect(freeMotionMessage([], bodies)).toBeNull();
  });

  test("names the body and the free motion, as in the issue", () => {
    expect(freeMotionMessage([loose([2], [ALONG_X], [ALONG_Z])], bodies)).toBe(
      "Body 2 can still move along X and rotate about Z. " +
        "Add a support or connect it to another body.",
    );
  });

  test("lists several axes and separates the clauses", () => {
    expect(
      freeMotionMessage([loose([1], [ALONG_X, ALONG_Y], [ALONG_Z])], bodies),
    ).toBe(
      "Body 1 can still move along X and Y, and rotate about Z. " +
        "Add a support or connect it to another body.",
    );
  });

  test("states a direction off the axes by its components", () => {
    const diagonal: [number, number, number] = [Math.SQRT1_2, Math.SQRT1_2, 0];
    expect(freeMotionMessage([loose([1], [], [diagonal])], bodies)).toBe(
      "Body 1 can still rotate about (0.71, 0.71, 0). " +
        "Add a support or connect it to another body.",
    );
  });

  test("names an axis the printed components are, though the check reports it a hair off (KOF-593)", () => {
    // The hanger hook's unheld axis on a 0.6 mm mesh: a coordinate axis to
    // 1.4e-8, not to the check's round-off, and (0, 1, 0) at two decimals.
    const nearlyY: [number, number, number] = [1.16e-4, 0.99999999, 0];
    expect(freeMotionMessage([loose([1], [], [nearlyY])], bodies)).toBe(
      "Body 1 can still rotate about Y. " +
        "Add a support or connect it to another body.",
    );
  });

  test("keeps the components of a direction that prints off the axis", () => {
    const tilted: [number, number, number] = [0.006, 0.99998, 0];
    expect(freeMotionMessage([loose([1], [tilted], [])], bodies)).toBe(
      "Body 1 can still move along (0.01, 1, 0). " +
        "Add a support or connect it to another body.",
    );
  });

  test("names bodies joined to each other together", () => {
    expect(freeMotionMessage([loose([1, 3], [ALONG_Z], [])], bodies)).toBe(
      "Bodies 1 and 3 can still move along Z. " +
        "Add supports or connect them to other bodies.",
    );
  });

  test("gives one sentence per loose group and advice for all of them", () => {
    expect(
      freeMotionMessage(
        [loose([1], [ALONG_X], []), loose([2], [], [ALONG_Y])],
        bodies,
      ),
    ).toBe(
      "Body 1 can still move along X. Body 2 can still rotate about Y. " +
        "Add supports or connect them to other bodies.",
    );
  });

  test("names pieces that can make the same motion in one sentence", () => {
    expect(
      freeMotionMessage(
        [loose([1], [ALONG_X], [ALONG_Z]), loose([2], [ALONG_X], [ALONG_Z])],
        bodies,
      ),
    ).toBe(
      "Bodies 1 and 2 can still move along X and rotate about Z. " +
        "Add supports or connect them to other bodies.",
    );
  });

  test("names regions and idealised shells by the body they belong to", () => {
    const properties = [
      { id: 1, materialId: 1, body: 1 },
      { id: 2, materialId: 1, body: 1 },
      { id: 3, materialId: 1 },
      { id: 4, materialId: 1, thickness: 2, sourceBodyId: 3 },
    ];
    expect(
      freeMotionMessage(
        [loose([2], [ALONG_X], []), loose([4], [], [ALONG_Z])],
        properties,
      ),
    ).toBe(
      "Body 1 can still move along X. Body 3 can still rotate about Z. " +
        "Add supports or connect them to other bodies.",
    );
  });

  test("refuses a label no property describes", () => {
    expect(() =>
      freeMotionMessage([loose([9], [ALONG_X], [])], bodies),
    ).toThrow(/9/);
  });
});

describe("contactUnheldMessage", () => {
  const elements = [{ nodeIds: [0, 1, 2, 3], propertyId: 1 }];

  test("names the axis the hanger hook would turn about (KOF-593)", () => {
    expect(
      contactUnheldMessage(
        {
          nodeId: 2,
          direction: [1.16e-4, 0.99999999, 0],
          turns: true,
          stabilised: null,
        },
        elements,
        bodies,
      ),
    ).toBe(
      "Body 1 is held only by contact, which cannot stop it: its load would " +
        "make it rotate about Y. Add a support or connect it to another body.",
    );
  });

  // KOF-597: under large deformation the solve's stabilising springs may
  // carry a small share of a body's load; above it the body is refused.
  test("names the share the stabilising springs would carry and the limit", () => {
    expect(
      contactUnheldMessage(
        {
          nodeId: 2,
          direction: [0, 1, 0],
          turns: false,
          stabilised: { share: 3e-3, limit: 1e-3 },
        },
        elements,
        bodies,
      ),
    ).toBe(
      "Body 1 is held only by contact, which barely stops it: its load would " +
        "make it move along Y, and the solver's stabilising springs would " +
        "carry 0.3 % of that load (at most 0.1 % allowed). Add a support or " +
        "connect it to another body.",
    );
  });
});
