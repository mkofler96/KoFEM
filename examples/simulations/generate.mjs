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
import { buildFromRecipe, nodalVonMises } from "../validation/lib/pipeline.mjs";
import { buildAnalysisFile } from "../validation/lib/app-model.mjs";
import { writeModelStep } from "../validation/lib/model-step.mjs";
import { resolveFaceAt } from "../validation/lib/recipe.mjs";
import winkel, { fillet } from "./winkel.mjs";

// Each model's simulations, and the face whose peak stress they compare: the
// model-wide peak sits on the clamped edges, where the stress is singular.
const MODELS = { winkel: { simulations: winkel, peakFace: fillet } };
const OUT = fileURLToPath(new URL("../dataset/simulations/", import.meta.url));

// Relative bands of --check.
const BANDS = { elements: 0.05, displacement: 0.01, peakVonMises: 0.05 };

// The largest nodal von Mises stress on the nodes of one CAD face.
function peakOnFace(build, faceRef) {
  const face = resolveFaceAt(build.stepSurface, faceRef.at);
  const nodes = new Set(
    build.surfaceTriangles
      .filter((_, k) => build.surfaceFaceIds[k] === face)
      .flat(),
  );
  if (nodes.size === 0)
    throw new Error(`${build.id}: CAD face ${face} has no surface mesh`);
  const vonMises = nodalVonMises(build);
  const index = new Map(build.nodes.map((n, i) => [n.id, i]));
  let peak = -Infinity;
  for (const id of nodes) {
    const i = index.get(id);
    if (i === undefined)
      throw new Error(`${build.id}: surface node ${id} is not a mesh node`);
    peak = Math.max(peak, vonMises[i]);
  }
  return peak;
}

async function summaryOf(model, id, simulation, peakFace) {
  const build = await buildFromRecipe(`${model}/${id}`, simulation.recipe);
  const summary = {
    title: simulation.title,
    strategy: simulation.strategy,
    mesh: {
      elements: build.elements.length,
      nodes: build.nodes.length,
      order: simulation.recipe.mesh.order,
    },
    displacement: {
      quantity: simulation.recipe.readout.quantity,
      value: build.fe,
      reference: simulation.recipe.readout.reference,
      formula: simulation.recipe.readout.formula,
      unit: simulation.recipe.readout.probe.unit,
    },
    peakVonMises: {
      on: "fillet",
      value: peakOnFace(build, peakFace),
      unit: "MPa",
    },
  };
  return { build, summary };
}

function outOfBand(name, pinned, rebuilt, band) {
  const moved = Math.abs(rebuilt - pinned) / Math.abs(pinned);
  return moved > band
    ? `${name}: ${rebuilt} against the pinned ${pinned} (${(moved * 100).toFixed(1)} %, band ${band * 100} %)`
    : null;
}

const check = process.argv.includes("--check");
const failures = [];
for (const [model, { simulations, peakFace }] of Object.entries(MODELS))
  for (const [id, simulation] of Object.entries(simulations)) {
    const dir = join(OUT, model, id);
    const { build, summary } = await summaryOf(model, id, simulation, peakFace);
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
