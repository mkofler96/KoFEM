// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Generates the angle bracket example (KOF-526): the example dataset's bracket
// under one load case, modelled three ways (examples/simulations/winkel.mjs),
// each built from its recipe as a user builds it in the GUI. The page opens
// the fillet-refinement model and compares it with the junction-regions one
// and with the arms as beams (beam-arms, KOF-553).
//
// Its files are too large for git, so they go in the example dataset's site/
// (examples/dataset/site/, examples/README.md), served at /examples/ like
// examples/gallery/site/:
//
//   angle-bracket.step        the bracket a user imports (the dataset's
//                             cad/winkel/winkel.step), linked from the page;
//   angle-bracket.model.step  the same, the geometry the analysis names;
//   angle-bracket.vtu         the analysis "Open in KoFEM" loads;
//   angle-bracket.png         the figure: von Mises on the deformed bracket;
//   angle-bracket.result.json the page's interactive 3D view.
//
// The numbers on the page go to examples/gallery/showcase/angle-bracket.json.
//
//   cd web && bun run examples:generate-angle-bracket
//
// Then publish the dataset's site/ and pin it (examples/README.md).

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { summaryOf } from "../simulations/summary.mjs";
import {
  buildAnalysisFile,
  buildMeshStats,
} from "../validation/lib/app-model.mjs";
import { DATASET_SITE_DIR, writeShowcase } from "../validation/catalog.mjs";
import { readoutQuantity } from "../validation/lib/recipe.mjs";
import {
  modelStepPath,
  writeModelStep,
} from "../validation/lib/model-step.mjs";
import { resultFigure } from "../validation/lib/render.mjs";
import { solvedViews } from "../validation/lib/result-views.mjs";
import { viewerFile } from "../validation/lib/viewer.mjs";
import recipes from "./recipes/index.mjs";

const ID = "angle-bracket";
const TITLE = "Angle bracket, meshing the fillet";
const recipe = recipes[ID];
const F = -recipe.loads[0].components[0];

const strategies = [];
let opened = null;
for (const id of ["fillet-refinement", "junction-regions", "beam-arms"]) {
  const { build, summary } = await summaryOf("winkel", id);
  if (id === "fillet-refinement") opened = build;
  strategies.push({
    id,
    strategy: summary.strategy,
    elements: summary.mesh.elements,
    dofs: buildMeshStats(build).dofs,
    displacement: summary.displacement.value,
    peakVonMises: summary.peakVonMises.value,
  });
}
if (opened.fe !== strategies[0].displacement)
  throw new Error(
    `${ID}: the opened model's read-out ${opened.fe} is not its simulation's ${strategies[0].displacement}`,
  );

const fig = { field: "vonMises" };
const { field, surface, payload } = solvedViews(opened, ID, fig);
const { png, meta } = resultFigure(surface, { field, unit: "MPa" });

mkdirSync(DATASET_SITE_DIR, { recursive: true });
writeFileSync(viewerFile(DATASET_SITE_DIR, ID), payload(meta.deform));
writeFileSync(join(DATASET_SITE_DIR, `${ID}.step`), opened.stepText);
writeModelStep(modelStepPath(DATASET_SITE_DIR, ID), opened.stepBytes);
writeFileSync(
  join(DATASET_SITE_DIR, `${ID}.vtu`),
  buildAnalysisFile(opened, TITLE),
);

const stats = buildMeshStats(opened);
const [refined, regions, beams] = strategies;
// KOF-553: the arms as beams move the top as the all-solid bracket does.
const beamShift = Math.abs(beams.displacement / refined.displacement - 1);
if (beamShift > 0.02)
  throw new Error(
    `${ID}: the beam-arms top displacement ${beams.displacement} mm is ${(beamShift * 100).toFixed(2)} % from fillet-refinement's ${refined.displacement} mm, more than 2 %`,
  );
// With far fewer elements, and the corner's quadratic tetrahedra resolve the
// fillet's peak as the refined mesh does.
if (beams.elements >= refined.elements / 2)
  throw new Error(
    `${ID}: beam-arms has ${beams.elements} elements, not far fewer than fillet-refinement's ${refined.elements}`,
  );
const beamPeakShift = Math.abs(beams.peakVonMises / refined.peakVonMises - 1);
if (beamPeakShift > 0.02)
  throw new Error(
    `${ID}: the beam-arms fillet peak ${beams.peakVonMises} MPa is ${(beamPeakShift * 100).toFixed(2)} % from fillet-refinement's ${refined.peakVonMises} MPa, more than 2 %`,
  );
writeShowcase(
  {
    id: ID,
    name: TITLE,
    script: "examples:generate-angle-bracket",
    headline: `Peak von Mises on the fillet ${refined.peakVonMises.toFixed(0)} MPa with the fillet refined, ${regions.peakVonMises.toFixed(0)} MPa with a 1 mm junction region, ${beams.peakVonMises.toFixed(0)} MPa with beam arms`,
    inputs: [
      { symbol: "L", value: 100, unit: "mm" },
      { symbol: "a", value: 10, unit: "mm" },
      { symbol: "r", value: 1, unit: "mm" },
      { symbol: "E", value: recipe.material.young, unit: "MPa" },
      { symbol: "ν", value: recipe.material.poisson, unit: "" },
      { symbol: "F", value: F, unit: "N" },
    ],
    mesh: {
      elements: `${stats.elements.toLocaleString("en-US")} quadratic 10-node tetrahedra (P2)`,
      nodes: stats.nodes,
      dofs: stats.dofs,
      maxElementSize: stats.maxElementSize,
    },
    strategies,
    fe: opened.fe,
    readout: null,
    handCheck: {
      quantity: readoutQuantity(recipe.readout),
      formula: recipe.readout.formula,
      value: recipe.readout.reference,
      unit: recipe.readout.probe.unit,
    },
    figure: meta,
    page: {
      summary:
        "Three ways to model a stress concentration: refine the fillet's face, give the junction a region of its own, or make the arms beams.",
      model:
        "Two arms of length L and square section a; the inner corner rounded with radius r.",
      supports: "The end of the bottom arm clamped (Ux, Uy, Uz).",
      loads: "F in −x on the top of the upright, back towards the clamp.",
      measured:
        "The peak von Mises stress on the fillet, and the top's displacement along the load against beam theory.",
      mesh: "Netgen, 5 mm, refined at the fillet",
      source: "Beam theory hand check",
    },
  },
  png,
  { solver: "rust" },
);
