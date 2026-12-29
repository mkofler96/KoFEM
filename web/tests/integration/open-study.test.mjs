// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Opening a study in the app (lib/loadAnalysisFile): the study and its CAD
// file, chosen together, become the model the study describes. One that cannot
// be opened changes nothing. The C++ engine reads the CAD file, behind a
// stand-in for the worker that cannot mesh.
// Meshing and solving an opened study: tests/open-study.spec.ts.

import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import "../support/browser-globals.mjs";
import { loadFem } from "../support/wasm.mjs";
import { freshEngine } from "../../../examples/validation/lib/pipeline.mjs";
import { decodeCadFaceProperties } from "../../src/lib/cadFaceProperties.ts";
import { TESSELLATION_OPTIONS } from "../../src/lib/engineOptions.ts";

const { loadAnalysisFiles } = await import("../../src/lib/loadAnalysisFile");
const { useModelStore } = await import("../../src/store/modelStore");
const { resetWorker } = await import("../../src/workers/sharedWorker");
const { useLoadFailure } = await import("../../src/store/loadFailure");

const SITE = new URL("../../../examples/gallery/site/", import.meta.url);
const site = (name) => readFileSync(new URL(name, SITE));
const STEP = site("plate-with-hole.step");
const TEXT = site("plate-with-hole.study.yaml").toString();
const study = (text = TEXT) => new File([text], "plate.study.yaml");
const step = (name = "plate-with-hole.step") => new File([STEP], name);
const store = () => useModelStore.getState();

const triples = (values) =>
  Array.from({ length: values.length / 3 }, (_, at) =>
    Array.from(values.slice(3 * at, 3 * at + 3)),
  );

let engine;
class StandInWorker {
  postMessage({ id, type, payload }) {
    const answer = (data) =>
      queueMicrotask(() => this.onmessage({ data: { id, ...data } }));
    if (type !== "parse_step") {
      answer({ ok: false, error: "no mesher here" });
      return;
    }
    const found = engine.tessellate_step(
      payload.bytes,
      JSON.stringify({ ...TESSELLATION_OPTIONS, format: "step" }),
    );
    answer({
      ok: true,
      points: triples(found.vertices),
      triangles: triples(found.triangles),
      faceIds: Array.from(found.triangleFaceIds),
      bodyIds: Array.from(found.triangleBodyIds),
      bodyCount: found.bodyCount,
      cadFaces: decodeCadFaceProperties(engine.cad_face_properties()),
    });
  }
  terminate() {}
}

const { Worker: worker, isSecureContext } = globalThis;
beforeAll(async () => {
  await loadFem();
  engine = await freshEngine();
  Object.assign(globalThis, { Worker: StandInWorker, isSecureContext: true });
  resetWorker();
});
afterAll(() => {
  resetWorker();
  Object.assign(globalThis, { Worker: worker, isSecureContext });
});
beforeEach(() => {
  store().reset();
  useLoadFailure.setState({ failure: null });
});

test("a study and its CAD file open as the model the study describes", async () => {
  // Of the model before; a study has neither.
  store().setTemperature("20");
  store().setAcceleration({ linear: [0, 0, -9810], angular: null });
  // The CAD file is known by what is in it, not by its name.
  await loadAnalysisFiles([step("renamed.stp"), study()]);

  const model = store();
  expect(model.modelName).toBe("Plate with a hole under tension");
  expect(model.temperature).toBeNull();
  expect(model.acceleration).toBeNull();
  expect(model.materials.map(({ name, young }) => [name, young])).toEqual([
    ["Steel", 210000],
  ]);
  expect([model.maxElementSize, model.minElementSize]).toEqual(["2", "0.2"]);
  expect(model.elementOrder).toBe(2);
  expect(model.solverMethod).toBe("amg");
  expect(model.bcGroups.map(({ name, dofs }) => [name, dofs])).toEqual([
    ["Symmetry x = 0", [0]],
    ["Symmetry y = 0", [1]],
    ["Symmetry z = 0", [2]],
  ]);
  expect(model.loadGroups.map((g) => [g.name, g.components])).toEqual([
    ["Tension", [2500, 0, 0]],
  ]);
  // On whole CAD faces, which the first mesh gives their nodes.
  for (const { faces } of [...model.bcGroups, ...model.loadGroups]) {
    expect(faces.length).toBe(1);
    expect(faces[0].cadFaceId).toBeGreaterThan(0);
  }
  // The mesh that failed is said, and the study stays.
  expect(useLoadFailure.getState().failure.title).toContain("no mesher here");
  expect(model.activeRun).toBeNull();
});

const refusals = [
  [
    "without its CAD file",
    () => [study()],
    /plate-with-hole\.step.*together with the study/,
  ],
  [
    "with another CAD file",
    () => [study(), new File([site("cantilever-beam.step")], "beam.step")],
    /beam\.step is not the plate-with-hole\.step/,
  ],
  [
    "that is wrong",
    () => [study(TEXT.replace("order: 2", "order: 3")), step()],
    /order/,
  ],
  [
    "that names a point on no face",
    () => [study(TEXT.replace("[80, 0, 0.25]", "[80, 5, 9]")), step()],
    /Cut y = 0/,
  ],
];
test.each(refusals)(
  "a study %s is refused, and the model stays",
  async (_, files, reason) => {
    store().setModelName("Mine");
    const before = store().materials;
    await expect(loadAnalysisFiles(files())).rejects.toThrow(reason);
    expect(store().modelName).toBe("Mine");
    expect(store().materials).toBe(before);
    expect(store().stepSurface).toBeNull();
    expect(store().activeRun).toBeNull();
  },
);

test("a study refused once it is on the part leaves the model as it was", async () => {
  store().setModelName("Mine");
  const before = store().properties;
  const bolt = `bolts:
  - id: 0f6d2f0e-9a55-4b0c-8f0e-6b1f2d3c4a5b
    name: Bolt
    from: { value: [500, 500, 0], unit: mm }
    to: { value: [500, 500, 9], unit: mm }
    radius: { value: 2, unit: mm }

regions:`;
  await expect(
    loadAnalysisFiles([study(TEXT.replace("regions:", bolt)), step()]),
  ).rejects.toThrow(/Bolt/);
  expect(store().modelName).toBe("Mine");
  expect(store().properties).toBe(before);
  expect(store().stepSurface).toBeNull();
});

test("two studies at once are refused", async () => {
  await expect(loadAnalysisFiles([study(), study(), step()])).rejects.toThrow(
    /one/,
  );
});
