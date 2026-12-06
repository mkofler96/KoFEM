// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Generates the plate-with-hole symmetry example (KOF-427): the strip with a
// hole solved whole and as a quarter, under a centred pull and under an
// off-centre one, each built from its recipe as a user builds it in the GUI
// (recipes/plate-with-hole-symmetry.mjs). The example opens the quarter under
// the centred pull.
//
//   site/plate-with-hole-symmetry.step        the quarter a user imports
//   site/plate-with-hole-symmetry.model.step  the same, the geometry the
//                                             analysis names
//   site/plate-with-hole-symmetry.vtu         the analysis "Open in KoFEM" loads
//   site/plate-with-hole-symmetry.png         the figure: von Mises at the hole
//   site/plate-with-hole-symmetry.result.json the page's interactive 3D view
//
// The numbers on the page go to showcase/plate-with-hole-symmetry.json. The
// run fails if the quarter and the whole strip disagree by more than the
// tolerances below, or if the off-centre pull does not show its error.
//
//   cd web && bun run examples:generate-plate-with-hole-symmetry

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { peakOnFaces } from "../simulations/summary.mjs";
import {
  buildAnalysisFile,
  buildMeshStats,
} from "../validation/lib/app-model.mjs";
import { SITE_DIR, writeShowcase } from "../validation/catalog.mjs";
import { buildFromRecipe } from "../validation/lib/pipeline.mjs";
import { readoutQuantity } from "../validation/lib/recipe.mjs";
import {
  modelStepPath,
  writeModelStep,
} from "../validation/lib/model-step.mjs";
import { resultFigure } from "../validation/lib/render.mjs";
import { solvedViews } from "../validation/lib/result-views.mjs";
import { viewerFile } from "../validation/lib/viewer.mjs";
import {
  A,
  B,
  HOLE_HALVES,
  KT_HOWLAND,
  L,
  MODELS,
  PAD,
  SIGMA,
  T,
} from "./recipes/plate-with-hole-symmetry.mjs";

const ID = "plate-with-hole-symmetry";
const TITLE = "Plate with a hole, full and quarter model";

// How closely the quarter must read the whole strip. The two are different
// Netgen meshes of one size, so they agree only to discretisation error:
//   - Kt is a peak nodal value, the most mesh-sensitive read-out there is. At
//     2 mm it sits 1.6–2.5 % above its converged value (the plate-with-hole
//     case's mesh study), and where the nodes fall on the hole moves it by a
//     fraction of that: 1 %.
//   - A displacement sums the strain along a path through the whole strip
//     and converges an order faster. The whole strip's 1 mm pads also hold a
//     little of the strain the symmetry planes leave free (0.2 % at the
//     hole's crown): 0.5 %.
const TOLERANCE = { ktPct: 1, displacementPct: 0.5 };

// Points both models have as CAD vertices, on the top face z = t.
const POINTS = [
  { label: "Hole edge on the load axis", at: [A, 0, T], component: 0 },
  { label: "Hole crown", at: [0, A, T], component: 1 },
  { label: "Hole crown", at: [0, A, T], component: 2 },
  { label: "End corner", at: [L, B, T], component: 0 },
  { label: "End corner", at: [L, B, T], component: 1 },
];
const COMPONENTS = ["Ux", "Uy", "Uz"];

/** The displacement component at the mesh node on point `at`. */
function displacementAt(build, at, component) {
  const tol = 1e-9 * (L + B);
  const i = build.nodes.findIndex(
    (n) => Math.hypot(n.x - at[0], n.y - at[1], n.z - at[2]) <= tol,
  );
  if (i < 0)
    throw new Error(
      `${build.id}: no mesh node at [${at.join(", ")}], a CAD vertex of both models`,
    );
  return build.result.displacements[3 * i + component];
}

const pct = (value, reference) => (100 * (value - reference)) / reference;

const builds = {};
const models = {};
for (const [id, recipe] of Object.entries(MODELS)) {
  const build = await buildFromRecipe(`${ID}/${id}`, recipe);
  const stats = buildMeshStats(build);
  const halves = HOLE_HALVES[id.startsWith("full") ? "full" : "quarter"];
  const ktUpper = peakOnFaces(build, halves.upper) / SIGMA;
  builds[id] = build;
  models[id] = {
    elements: stats.elements,
    nodes: stats.nodes,
    dofs: stats.dofs,
    solveSeconds: build.solveSeconds,
    kt: build.fe,
    ktUpper,
    // A quarter's lower half is its mirror image.
    ktLower:
      halves.lower.length > 0
        ? peakOnFaces(build, halves.lower) / SIGMA
        : ktUpper,
  };
  console.log(
    `${id}: Kt ${build.fe.toFixed(4)}, ${stats.dofs} DOF, solved in ${build.solveSeconds.toFixed(1)} s`,
  );
}

const pointsOf = (full, quarter) =>
  POINTS.map(({ label, at, component }) => ({
    label,
    at,
    component: COMPONENTS[component],
    full: displacementAt(builds[full], at, component),
    quarter: displacementAt(builds[quarter], at, component),
  }));
const points = pointsOf("full", "quarter");
const offCentrePoints = pointsOf("full-off-centre", "quarter-off-centre");

// The page states these tolerances: fail here rather than publish a page
// whose numbers contradict it.
const ktErr = pct(models.quarter.kt, models.full.kt);
if (Math.abs(ktErr) >= TOLERANCE.ktPct)
  throw new Error(
    `${ID}: the quarter's Kt ${models.quarter.kt} is ${ktErr.toFixed(2)} % off the whole strip's ${models.full.kt}, outside ${TOLERANCE.ktPct} %`,
  );
for (const p of points) {
  const err = pct(p.quarter, p.full);
  if (Math.abs(err) >= TOLERANCE.displacementPct)
    throw new Error(
      `${ID}: ${p.label} ${p.component} ${p.quarter} is ${err.toFixed(2)} % off the whole strip's ${p.full}, outside ${TOLERANCE.displacementPct} %`,
    );
}
const offErr = pct(
  models["quarter-off-centre"].kt,
  models["full-off-centre"].kt,
);
if (Math.abs(offErr) < 10 * TOLERANCE.ktPct)
  throw new Error(
    `${ID}: the off-centre pull reads Kt ${models["quarter-off-centre"].kt} on the quarter and ${models["full-off-centre"].kt} on the whole strip, only ${offErr.toFixed(2)} % apart: it no longer shows what breaking the symmetry costs`,
  );

// The opened example: the quarter under the centred pull.
const opened = builds.quarter;
const recipe = MODELS.quarter;
const fig = {
  field: "vonMises",
  view: [0, 0, -1],
  deform: false,
  focus: { center: [2.2 * A, 1.32 * A, T / 2], half: 2.2 * A, aspect: 0.6 },
};
const { field, surface, payload } = solvedViews(opened, ID, fig);
const { png, meta } = resultFigure(surface, {
  field,
  unit: "MPa",
  view: fig.view,
  deform: fig.deform,
  focus: fig.focus,
});

writeFileSync(viewerFile(SITE_DIR, ID), payload(meta.deform));
writeFileSync(join(SITE_DIR, `${ID}.step`), opened.stepText);
writeModelStep(modelStepPath(SITE_DIR, ID), opened.stepBytes);
writeFileSync(join(SITE_DIR, `${ID}.vtu`), buildAnalysisFile(opened, TITLE));

const full = models.full;
const quarter = models.quarter;
writeShowcase(
  {
    id: ID,
    name: TITLE,
    script: "examples:generate-plate-with-hole-symmetry",
    headline: `Kt ${quarter.kt.toFixed(2)} on the quarter, ${full.kt.toFixed(2)} on the whole strip, with ${(full.dofs / quarter.dofs).toFixed(1)} times the unknowns`,
    inputs: [
      { symbol: "a", value: A, unit: "mm" },
      { symbol: "b", value: B, unit: "mm" },
      { symbol: "L", value: L, unit: "mm" },
      { symbol: "t", value: T, unit: "mm" },
      { symbol: "d", value: PAD, unit: "mm" },
      { symbol: "E", value: recipe.material.young, unit: "MPa" },
      { symbol: "ν", value: recipe.material.poisson, unit: "" },
      { symbol: "σ", value: SIGMA, unit: "MPa" },
    ],
    mesh: {
      elements: `${quarter.elements.toLocaleString("en-US")} quadratic 10-node tetrahedra (P2)`,
      nodes: quarter.nodes,
      dofs: quarter.dofs,
      maxElementSize: recipe.mesh.maxElementSize,
    },
    models,
    points,
    offCentrePoints,
    tolerance: TOLERANCE,
    fe: opened.fe,
    readout: null,
    handCheck: {
      quantity: readoutQuantity(recipe.readout),
      formula: recipe.readout.formula,
      value: KT_HOWLAND,
      unit: recipe.readout.probe.unit,
    },
    figure: meta,
    page: {
      summary:
        "The same strip with a hole solved whole and as a quarter with symmetry supports, and a load that breaks the symmetry.",
      model:
        "A strip of length 2L and width 2b with a central hole of radius a, thickness t; the quarter x, y ≥ 0 of it.",
      supports:
        "Quarter: Ux on the cut x = 0, Uy on the cut y = 0, Uz on the bottom face. Whole strip: Uz on the bottom face, Ux on pads of width d across x = 0 on both long edges, Uy on pads at the middle of both ends.",
      loads:
        "Centred: tension σ on both ends, σ·b·t on the quarter's end. Off-centre: the same total force on each end's upper half.",
      measured:
        "The largest von Mises stress on the hole divided by σ (Kt), and displacements at points both models share.",
      mesh: "Netgen, 2 mm, quadratic tetrahedra",
      source: "Symmetry of the boundary value problem",
    },
  },
  png,
  { solver: "rust" },
);
