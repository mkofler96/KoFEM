// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Builds the example dataset's simulations (KOF-526) from their recipes, as a
// user builds them in the app (examples/validation/lib/pipeline.mjs), into
// examples/dataset/simulations/<model>/<id>/:
//
//   <model>-<id>.vtu         the analysis, unsolved, ready to run in the app
//   <model>-<id>.model.step  the geometry after the recipe's splits, whose CAD
//                            faces the analysis names, for a re-mesh
//   summary.json             the mesh and the solved numbers
//
//   bun examples/simulations/generate.mjs           write them
//   bun examples/simulations/generate.mjs --check   rebuild and compare
//
// --check writes nothing and fails when a rebuilt number leaves its band
// around the pinned summary.json. Netgen is not bit-reproducible across engine
// builds, so the bands hold the mesh to a few percent and the results to what
// such a mesh moves them by.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildAnalysisFile } from "../validation/lib/app-model.mjs";
import { writeModelStep } from "../validation/lib/model-step.mjs";
import { MODELS, summaryOf } from "./summary.mjs";

const OUT = fileURLToPath(new URL("../dataset/simulations/", import.meta.url));

// Relative bands of --check.
const BANDS = { elements: 0.05, displacement: 0.01, peakVonMises: 0.05 };

function outOfBand(name, pinned, rebuilt, band) {
  const moved = Math.abs(rebuilt - pinned) / Math.abs(pinned);
  return moved > band
    ? `${name}: ${rebuilt} against the pinned ${pinned} (${(moved * 100).toFixed(1)} %, band ${band * 100} %)`
    : null;
}

const check = process.argv.includes("--check");
const failures = [];
for (const [model, { simulations }] of Object.entries(MODELS))
  for (const [id, simulation] of Object.entries(simulations)) {
    const dir = join(OUT, model, id);
    const { build, summary } = await summaryOf(model, id);
    console.log(
      `${model}/${id}: ${summary.mesh.elements} elements, ${summary.displacement.value.toPrecision(4)} mm (beam theory ${summary.displacement.reference.toPrecision(4)}), peak von Mises on the ${summary.peakVonMises.on} ${summary.peakVonMises.value.toPrecision(4)} MPa`,
    );
    if (check) {
      const pinned = JSON.parse(
        readFileSync(join(dir, "summary.json"), "utf8"),
      );
      for (const problem of [
        outOfBand(
          "elements",
          pinned.mesh.elements,
          summary.mesh.elements,
          BANDS.elements,
        ),
        outOfBand(
          "displacement",
          pinned.displacement.value,
          summary.displacement.value,
          BANDS.displacement,
        ),
        outOfBand(
          "peak von Mises",
          pinned.peakVonMises.value,
          summary.peakVonMises.value,
          BANDS.peakVonMises,
        ),
      ])
        if (problem) failures.push(`${model}/${id}: ${problem}`);
      continue;
    }
    mkdirSync(dir, { recursive: true });
    const base = join(dir, `${model}-${id}`);
    writeFileSync(`${base}.vtu`, buildAnalysisFile(build, simulation.title));
    writeModelStep(`${base}.model.step`, build.stepBytes);
    writeFileSync(
      join(dir, "summary.json"),
      `${JSON.stringify(summary, null, 2)}\n`,
    );
  }

if (failures.length > 0) {
  console.error(
    `ERROR: rebuilt simulations left their bands:\n  ${failures.join("\n  ")}`,
  );
  process.exit(1);
}
