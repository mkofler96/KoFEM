// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The warning for a beam that ends on a thin plate (KOF-684) says which beam,
// how thin the plate is and how much of the beam to keep solid. What counts
// as thin is tested in crates/kofem-fem/tests/beam_on_plate.rs, and on a
// meshed part in tests/integration/beam-on-plate.test.mjs.

import { expect, test } from "bun:test";
import {
  beamPlateFindings,
  beamPlateWarning,
} from "../../src/lib/solve/beamPlate";

test("the warning names the beam, the plate and the length to keep solid", () => {
  expect(beamPlateWarning({ bodyId: 2, thickness: 3, keepSolid: 25 })).toEqual({
    message:
      "Beam body 2 ends on a part only 3 mm thick: results may be far too soft. Split off the 25 mm of the beam next to it and set that piece to Solid.",
    detail:
      "The thin part bends inside the beam's outline, where the walls of the real part would hold it flat.",
  });
});

test("the length to keep is rounded up, so that keeping it is enough", () => {
  const { message } = beamPlateWarning({
    bodyId: 2,
    thickness: 3.04,
    keepSolid: 12.31,
  });
  expect(message).toContain("only 3 mm thick");
  expect(message).toContain("the 12.4 mm of the beam");
});

test("a model without beams has nothing to check", () => {
  expect(
    beamPlateFindings({
      nodes: [],
      elements: [],
      properties: [{ id: 1, materialId: 1 }],
      constraints: [],
      surfaceTriangles: null,
      surfaceFaceIds: null,
    }),
  ).toEqual([]);
});
