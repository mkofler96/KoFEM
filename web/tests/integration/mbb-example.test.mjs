// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The MBB beam example (/examples/mbb-beam-topopt/) publishes the run the app
// makes (KOF-360): its generator optimizes through the app's own optimizer
// (optimizeSolidInRust, the worker's path), the recipe's settings let that run
// meet its tolerance well inside the iteration cap, and the published record
// is that run.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { beforeAll, describe, expect, test } from "bun:test";
import recipes from "../../../examples/gallery/recipes/index.mjs";
import {
  showcaseRecord,
  siteDirOf,
} from "../../../examples/validation/catalog.mjs";
import { buildFromRecipe } from "../../../examples/validation/lib/pipeline.mjs";
import {
  viewerFile,
  weldSurface,
} from "../../../examples/validation/lib/viewer.mjs";
import { optimizeSolidInRust } from "../../src/lib/solve/topOptRust.ts";
import {
  buildSmoothDensitySurface,
  nodalDensity,
} from "../../src/lib/densityField.ts";
import { loadFem } from "../support/wasm.mjs";

const ID = "mbb-beam-topopt";
const here = dirname(fileURLToPath(import.meta.url));
const PAGE = join(here, "../../examples", ID, "index.html");

// Drops what the optimizer reports while it runs.
const ignore = () => undefined;

let fem = null;
let build = null;
beforeAll(async () => {
  fem = await loadFem();
  build = await buildFromRecipe(ID, recipes[ID]);
});

describe("the MBB beam example", () => {
  test("is optimized by the app's optimizer", () => {
    // The Rust optimizer is deterministic, so its first steps on the built
    // model are the build's own, to the last bit. Another optimizer's differ
    // by round-off from the first solve on.
    const STEPS = 5;
    const { settings, history } = build.optimization;
    const app = optimizeSolidInRust(
      fem,
      {
        ...build.solvePayload,
        settings: { ...settings, maxIterations: STEPS },
      },
      ignore, // the optimizer's log lines
      ignore, // the density it streams for display
    );
    expect(history.slice(0, STEPS)).toEqual(app.history);
  });

  test("meets its tolerance with room to spare under the iteration cap", () => {
    // The design does not come to rest: it meets the tolerance in the quiet
    // stretch of a cycle about 20 iterations long, and which cycle's stretch
    // is the first one deep enough changes with round-off and the mesh. A run
    // that stops close to the cap converged only because that stretch
    // happened to come in time; this one must leave a third of its cap,
    // several cycles, unused.
    const { settings, history } = build.optimization;
    expect(history.at(-1).max_change).toBeLessThan(settings.tolerance);
    expect(history.length).toBeLessThanOrEqual(
      (2 / 3) * settings.maxIterations,
    );
  });

  test("publishes this run", () => {
    const record = showcaseRecord(ID);
    const { history } = build.optimization;
    expect(record.history).toHaveLength(history.length);
    expect(Math.abs(record.fe - build.fe)).toBeLessThanOrEqual(
      1e-9 * Math.abs(build.fe),
    );
    // The record names the build of the Rust module that optimized it, which
    // the page's solver line cites.
    expect(record.fem).toMatch(/^fem-[0-9a-f]{12}$/);
  });
});

// KOF-315: the page shows the optimized design as the app's smooth surface,
// optimized on a mesh twice as fine as before.
describe("the MBB beam example's design", () => {
  test("is optimized on a 2.5 mm mesh with every optimizer setting unchanged", () => {
    const recipe = recipes[ID];
    expect(recipe.mesh).toEqual({ maxElementSize: 2.5, order: 1 });
    // The filter, not the mesh, sets the member width: r_min stays 10 mm.
    expect(recipe.optimize).toEqual({
      objective: "min_compliance",
      volumeFraction: 0.5,
      penalty: 3,
      filterRadius: 10,
      moveLimit: 0.2,
      maxIterations: 200,
      tolerance: 0.01,
    });
    expect(showcaseRecord(ID).mesh.maxElementSize).toBe(2.5);
  });

  test("is drawn on the page as the app's smooth surface at the threshold", () => {
    const record = showcaseRecord(ID);
    const level = record.settings.threshold;
    expect(level).toBe(0.5);
    // What the app's "Smooth boundary (isosurface)" view draws for this run.
    const field = nodalDensity(
      build.nodes,
      build.elements,
      Float64Array.from(build.optimization.density),
    );
    const app = weldSurface(
      buildSmoothDensitySurface(build.nodes, build.elements, field, level),
    );
    const view = JSON.parse(
      readFileSync(viewerFile(siteDirOf(ID), ID), "utf8"),
    );
    expect(view.triangles).toHaveLength(app.triangles.length);
    expect(view.positions).toHaveLength(app.positions.length);
    // One neutral material colour, no element edges, no field to colour by.
    expect(view.colour).toEqual(app.colour);
    expect(view.edges).toEqual([]);
    expect(view.fields).toBeUndefined();
    expect(record.figure.kind).toBe("design");
  });

  test("states the mesh, the compliance, the iterations and the run time in the browser", () => {
    const record = showcaseRecord(ID);
    const page = readFileSync(PAGE, "utf8");
    expect(page).toContain("Netgen, 2.5 mm maximum element size");
    expect(page).toContain(
      `<strong>${record.fe.toPrecision(5)}&nbsp;N·mm</strong> at the end`,
    );
    expect(page).toContain(`<td>${record.history.length}, converged`);
    expect(page).toMatch(/The run takes about \d+&nbsp;s in the browser/);
  });
});
