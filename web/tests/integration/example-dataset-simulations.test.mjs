// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Every pinned simulation (`simulations/<model>/<id>/`) opens in the app with
// the geometry to re-mesh it, and the Winkel's junction-regions simulation is
// one body of three regions (KOF-526).

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parsePin } from "../../../scripts/example-dataset.mjs";
import "../support/browser-globals.mjs";

const { parseAnalysisFile } = await import("../../src/lib/analysisFile.ts");

const DATASET = fileURLToPath(
  new URL("../../../examples/dataset/", import.meta.url),
);
const pin = parsePin(readFileSync(join(DATASET, "..", "dataset.json"), "utf8"));
const folders = [
  ...new Set(
    Object.keys(pin.files)
      .filter((path) => path.startsWith("simulations/"))
      .map((path) => dirname(path)),
  ),
];
const open = (folder) => {
  const [, model, id] = folder.split("/");
  return parseAnalysisFile(
    readFileSync(join(DATASET, folder, `${model}-${id}.vtu`), "utf8"),
  );
};

test("the dataset pins simulations", () => {
  expect(folders.length).toBeGreaterThan(0);
});

describe.each(folders)("%s", (folder) => {
  const [, model, id] = folder.split("/");

  test("holds its analysis, its geometry and its summary", () => {
    for (const file of [
      `${model}-${id}.vtu`,
      `${model}-${id}.model.step`,
      "summary.json",
    ])
      expect(pin.files[`${folder}/${file}`]).toBeDefined();
  });

  test("opens with supports, loads and the geometry its faces name", () => {
    const analysis = open(folder);
    expect(analysis.stepSurface).not.toBeNull();
    expect(analysis.bcGroups.length).toBeGreaterThan(0);
    expect(analysis.loadGroups.length).toBeGreaterThan(0);
    const step = readFileSync(
      join(DATASET, folder, `${model}-${id}.model.step`),
      "utf8",
    );
    expect(step.startsWith("ISO-10303-21")).toBe(true);
  });
});

test("the Winkel's junction-regions simulation is Body 1 of three regions, the junction at 1 mm", () => {
  const { properties } = open("simulations/winkel/junction-regions");
  expect(properties.map((p) => p.body)).toEqual([1, 1, 1]);
  expect(
    properties.map((p) => p.maxElementSize ?? null).filter((s) => s !== null),
  ).toEqual(["1"]);
});

test("the Winkel's beam-arms simulation opens with both arms as beams and the corner solid at 2 mm (KOF-553)", () => {
  const { properties, elements } = open("simulations/winkel/beam-arms");
  expect(properties.map((p) => p.discretization)).toEqual([
    "solid",
    "beam",
    "beam",
  ]);
  expect(properties.filter((p) => p.beamBody !== undefined)).toHaveLength(2);
  expect(properties[0].maxElementSize).toBe("2");
  expect(new Set(elements.map((e) => e.type))).toEqual(
    new Set(["CTETRA", "CBEAM"]),
  );
});
