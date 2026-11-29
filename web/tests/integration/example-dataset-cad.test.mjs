// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Every CAD model the example dataset pins (examples/dataset.json, `cad/…`) is
// a STEP file KoFEM imports and meshes, every CAD face covered: a model the
// engine cannot read does not belong there (KOF-519). `just test-web` fetches
// the dataset into examples/dataset/ first.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parsePin } from "../../../scripts/example-dataset.mjs";
import { decodeCadFaceProperties } from "../../src/lib/cadFaceProperties.ts";
import { TESSELLATION_OPTIONS } from "../support/step-parts.mjs";
import { loadEngine } from "../support/wasm.mjs";

const EXAMPLES = fileURLToPath(new URL("../../../examples/", import.meta.url));
const pin = parsePin(readFileSync(join(EXAMPLES, "dataset.json"), "utf8"));
const steps = Object.keys(pin.files).filter(
  (path) => path.startsWith("cad/") && path.endsWith(".step"),
);

// About 30 elements across the part's surface: fine enough for every thin
// wall of the models to mesh, coarse enough to stay a smoke check.
const ELEMENTS_ACROSS = 30;

test("the dataset pins CAD models", () => {
  expect(steps.length).toBeGreaterThan(0);
});

describe.each(steps)("%s", (path) => {
  test("imports and meshes with every CAD face covered", async () => {
    const engine = await loadEngine();
    engine.tessellate_step(
      new Uint8Array(readFileSync(join(EXAMPLES, "dataset", path))),
      TESSELLATION_OPTIONS,
    );
    const faces = decodeCadFaceProperties(engine.cad_face_properties());
    expect(faces.length).toBeGreaterThan(0);
    const area = faces.reduce((sum, face) => sum + face.area, 0);
    const size = Math.sqrt(area) / ELEMENTS_ACROSS;
    const mesh = engine.generate_fem_mesh(
      JSON.stringify({
        max_element_size: size,
        min_element_size: size / 10,
        grading: 0.3,
        second_order: false,
      }),
    );
    expect(mesh.tetrahedra.length).toBeGreaterThan(0);
    expect(new Set(mesh.surfaceFaceIds).size).toBe(faces.length);
  });
});
