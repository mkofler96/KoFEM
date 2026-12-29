// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The studies of two published examples, on the geometry they are about: each
// names its STEP file by the right hash, and its points name the same faces as
// the example's own recipe.

import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import cases from "../../../examples/validation/cases/index.mjs";
import { freshEngine } from "../../../examples/validation/lib/pipeline.mjs";
import { resolveFaceAt } from "../../src/lib/faceAtPoint.ts";
import { TESSELLATION_OPTIONS } from "../../src/lib/engineOptions.ts";
import { locateStudy } from "../../src/lib/study/locate.ts";
import { readStudy } from "../../src/lib/study/read.ts";

const site = new URL("../../../examples/gallery/site/", import.meta.url);

const triples = (values) =>
  Array.from({ length: values.length / 3 }, (_, at) => [
    values[3 * at],
    values[3 * at + 1],
    values[3 * at + 2],
  ]);

async function surfaceOf(step) {
  const engine = await freshEngine();
  const found = engine.tessellate_step(
    step,
    JSON.stringify({ ...TESSELLATION_OPTIONS, format: "step" }),
  );
  return {
    points: triples(found.vertices),
    triangles: triples(found.triangles),
    faceIds: Array.from(found.triangleFaceIds),
    bodyIds: Array.from(found.triangleBodyIds),
  };
}

describe("the study of a published example", () => {
  test.each(["cantilever-beam", "plate-with-hole"])("%s", async (name) => {
    const study = readStudy(readFileSync(new URL(`${name}.study.yaml`, site)));
    const step = readFileSync(new URL(study.geometry.path, site));
    expect(createHash("sha256").update(step).digest("hex")).toBe(
      study.geometry.sha256,
    );

    const surface = await surfaceOf(new Uint8Array(step));
    const { regions } = locateStudy(study, surface);
    const { recipe } = cases.find(({ id }) => id === name);
    const facesOf = ({ faces }) =>
      faces.map(({ at }) => resolveFaceAt(surface, at));

    expect(
      study.supports.map(({ region, displacement }) => [
        regions.get(region),
        Object.keys(displacement),
      ]),
    ).toEqual(
      recipe.supports.map((support) => [
        facesOf(support),
        support.dofs.map((dof) => ["x", "y", "z"][dof]),
      ]),
    );
    expect(
      study.loads.map(({ region, force }) => [regions.get(region), force]),
    ).toEqual(recipe.loads.map((load) => [facesOf(load), load.components]));
    expect(study.mesh).toMatchObject({
      maxSize: recipe.mesh.maxElementSize,
      order: recipe.mesh.order,
    });
    const { young, poisson, density } = recipe.material;
    expect(study.materials[0]).toMatchObject({ young, poisson, density });
  });
});
