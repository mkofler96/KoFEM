// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Generates the hook interlock example (KOF-660): the sheet-metal clip of
// GitHub #654 hung in its slotted L-bracket and held by contact alone, built
// from its recipe (recipes/hook-interlock.mjs) as a user builds it in the GUI.
//
// Its files are too large for git, so they go in the example dataset's site/
// (examples/dataset/site/, examples/README.md), served at /examples/ like
// examples/gallery/site/:
//
//   hook-interlock.step        the filleted interlock a user imports (the
//                              dataset's cad/hook-interlock-filleted/),
//                              linked from the page;
//   hook-interlock.model.step  the same, the geometry the analysis names;
//   hook-interlock.vtu         the analysis "Open in KoFEM" loads;
//   hook-interlock.png         the figure: von Mises on the deformed parts;
//   hook-interlock.result.json the page's interactive 3D view.
//
// The numbers on the page go to examples/gallery/showcase/hook-interlock.json.
//
//   cd web && bun run examples:generate-hook-interlock
//
// Then publish the dataset's site/ and pin it (examples/README.md).

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildAnalysisFile,
  buildMeshStats,
} from "../validation/lib/app-model.mjs";
import { DATASET_SITE_DIR, writeShowcase } from "../validation/catalog.mjs";
import { buildFromRecipe } from "../validation/lib/pipeline.mjs";
import { readoutQuantity } from "../validation/lib/recipe.mjs";
import {
  modelStepPath,
  writeModelStep,
} from "../validation/lib/model-step.mjs";
import { resultFigure } from "../validation/lib/render.mjs";
import { solvedViews } from "../validation/lib/result-views.mjs";
import { viewerFile } from "../validation/lib/viewer.mjs";
import { contactSummaryOf } from "../../web/src/lib/contact.ts";
import {
  DEFAULT_AVERAGING,
  plottedField,
} from "../../web/src/lib/resultField.ts";
import {
  fieldPercentiles,
  RESULT_PERCENTILES,
} from "../../web/src/lib/resultStatistics.ts";
import recipes from "./recipes/index.mjs";

const ID = "hook-interlock";
const TITLE = "Hook interlock, held by contact";
const recipe = recipes[ID];
const F = -recipe.loads[0].components[2];

const build = await buildFromRecipe(ID, recipe);
const { result, nodes } = build;
const contact = result.contact;
if (!contact) throw new Error(`${ID}: the solve returned no contact result`);

// ── The contact forces ───────────────────────────────────────────────────────

const nodesOf = (faces) => new Set(faces.flatMap((face) => face.nodeIds));

// Each contact's force on the clip (side A) as a vector on the displaced
// geometry, and where it acts: the force-weighted centre of its conditions'
// nodes, undeformed. A condition pushes its node with −pressure·area·normal
// and the other side with the opposite (web/src/lib/contact.ts). The
// weights keep their sign: a mortar multiplier can dip below zero at a
// patch's edge, and the signed centre is where the resultant acts. Of a
// contact whose force nearly cancels, such as a slot side, that point says
// nothing, so only the couple's three contacts keep theirs in the record.
const contactsOf = (solved) => {
  const index = new Map(solved.nodes.map((node, i) => [node.id, i]));
  const contact = solved.result.contact;
  return solved.contactGroups.map((group, k) => {
    const sideA = nodesOf(group.facesA);
    const force = [0, 0, 0];
    const centre = [0, 0, 0];
    let weight = 0;
    contact.contactIndex.forEach((own, c) => {
      if (own !== k) return;
      const push = contact.pressure[c] * contact.area[c];
      if (push === 0) return;
      const sign = sideA.has(contact.nodeIds[c]) ? -1 : 1;
      for (let j = 0; j < 3; j++)
        force[j] += sign * push * contact.normal[3 * c + j];
      const node = solved.nodes[index.get(contact.nodeIds[c])];
      centre[0] += push * node.x;
      centre[1] += push * node.y;
      centre[2] += push * node.z;
      weight += push;
    });
    const summary = contactSummaryOf(k, contact);
    return {
      name: group.name,
      force,
      normalForce: summary.force,
      touching: summary.touching,
      nodes: summary.total,
      centre: weight > 0 ? centre.map((c) => c / weight) : null,
    };
  });
};
const contacts = contactsOf(build);
const index = new Map(nodes.map((node, i) => [node.id, i]));

// The same model on the prototype's 0.4 mm mesh, over twice the solve time:
// the page shows how far its contact forces move from those of the mesh the
// example opens with (recipes/hook-interlock.mjs).
const FINE = { maxElementSize: 0.4, minElementSize: 0.04 };
const fine = await buildFromRecipe(`${ID}/fine`, {
  ...recipe,
  mesh: { ...recipe.mesh, ...FINE },
});
const fineContacts = contactsOf(fine);
// Measured against the load: the slot sides carry almost nothing, so a
// relative change there says nothing about the page's numbers. The page
// prints both meshes' forces; this only stops a mesh that changes them by a
// percent of the load from being published without a look.
const MESH_TOLERANCE = 1e-2 * F;
const meshStudy = contacts.map((c, k) => {
  const other = fineContacts[k];
  if (Math.abs(c.normalForce - other.normalForce) > MESH_TOLERANCE)
    throw new Error(
      `${ID}: "${c.name}" carries ${c.normalForce} N on the ${recipe.mesh.maxElementSize} mm mesh and ${other.normalForce} N on the ${FINE.maxElementSize} mm one, more than ${MESH_TOLERANCE} N apart`,
    );
  return { name: c.name, coarse: c.normalForce, fine: other.normalForce };
});
const byName = (name) => {
  const c = contacts.find((x) => x.name === name);
  if (!c) throw new Error(`${ID}: no contact "${name}"`);
  return c;
};
const floor = byName("Hooks on slot floors");
const front = byName("Upright on wall front");
const back = byName("Hook tips on wall back");

// The clip is held by contact alone: the clamp must carry the load.
const [clamp] = result.reactions.supports;
const clampShare = Math.abs(clamp.force[2] - F) / F;
const springShare = contact.stabilisation?.share ?? 0;
if (clampShare > 1e-4 + springShare)
  throw new Error(
    `${ID}: the clamp carries ${clamp.force[2]} N of the ${F} N load`,
  );

// ── The hand check: statics of the clip ─────────────────────────────────────

// Where the load acts: the centroid of the loaded face. The app spreads a
// force on a face as a uniform traction, so this is its resultant's line.
const loadGroup = build.loadGroups[0];
const loadFaceIds = new Set(loadGroup.faces.map((face) => face.cadFaceId));
let area = 0;
let loadX = 0;
build.surfaceTriangles.forEach((tri, t) => {
  if (!loadFaceIds.has(build.surfaceFaceIds[t])) return;
  const [a, b, c] = tri.map((id) => nodes[index.get(id)]);
  const e1 = [b.x - a.x, b.y - a.y, b.z - a.z];
  const e2 = [c.x - a.x, c.y - a.y, c.z - a.z];
  const da =
    0.5 *
    Math.hypot(
      e1[1] * e2[2] - e1[2] * e2[1],
      e1[2] * e2[0] - e1[0] * e2[2],
      e1[0] * e2[1] - e1[1] * e2[0],
    );
  area += da;
  loadX += (da * (a.x + b.x + c.x)) / 3;
});
loadX /= area;

// The couple of the load's offset from the slot floor, F·a, is taken by the
// upright on the wall's front and the tab tips on its back, a pair H at the
// height h between them: H = F·a / h. Before the solve, the contact points
// follow from how the clip turns as it settles (the page's hand check): the
// floor's front edge, x = 1; the upright's lowest flat point, z = 4 above its
// r 1 bend; the tips' highest flat point, z = 10.2 − 0.15 below the r 0.15
// corner under the arm.
const predicted = { floorX: 1, uprightZ: 4, tipZ: 10.2 - 0.15 };
const aHand = loadX - predicted.floorX;
const hHand = predicted.tipZ - predicted.uprightZ;
const coupleHand = (F * aHand) / hHand;
// The same balance with the contact centres the solve found.
for (const c of [floor, front, back])
  if (c.centre === null)
    throw new Error(`${ID}: "${c.name}" has no centre to take the couple at`);
const aSolve = loadX - floor.centre[0];
const hSolve = back.centre[2] - front.centre[2];
const coupleSolve = (F * aSolve) / hSolve;

// ── Stress ──────────────────────────────────────────────────────────────────

const field = plottedField(
  result,
  "Von Mises stress",
  nodes,
  build.elements,
  build.properties,
  "top",
  DEFAULT_AVERAGING,
);
const percentiles = fieldPercentiles(
  field,
  nodes,
  build.elements,
  build.properties,
  RESULT_PERCENTILES,
);
const p99 = percentiles[RESULT_PERCENTILES.indexOf(0.99)];

// ── Files ───────────────────────────────────────────────────────────────────

// The figure's colours stop at the 99th percentile the Results panel shows:
// the spikes where a tab's side touches its slot sit at single nodes, and a
// scale up to them would leave the whole part in its bottom colour.
const cap = { value: p99, name: "99th percentile of the volume" };
const fig = { field: "vonMises", caps: { vonMises: p99 } };
const { field: shown, surface, payload } = solvedViews(build, ID, fig);
const { png, meta } = resultFigure(surface, { field: shown, unit: "MPa", cap });
const peak = meta.peak;

mkdirSync(DATASET_SITE_DIR, { recursive: true });
writeFileSync(viewerFile(DATASET_SITE_DIR, ID), payload(meta.deform));
writeFileSync(join(DATASET_SITE_DIR, `${ID}.step`), build.stepText);
writeModelStep(modelStepPath(DATASET_SITE_DIR, ID), build.stepBytes);
writeFileSync(
  join(DATASET_SITE_DIR, `${ID}.vtu`),
  buildAnalysisFile(build, TITLE),
);

const stats = buildMeshStats(build);
let maxDisplacement = 0;
for (let i = 0; i < nodes.length; i++)
  maxDisplacement = Math.max(
    maxDisplacement,
    Math.hypot(
      result.displacements[3 * i],
      result.displacements[3 * i + 1],
      result.displacements[3 * i + 2],
    ),
  );
const round = (v, digits = 6) => Number(v.toPrecision(digits));
const vec = (v) => v.map((x) => round(x));

writeShowcase(
  {
    id: ID,
    name: TITLE,
    script: "examples:generate-hook-interlock",
    headline: `The slot floors carry ${build.fe.toFixed(1)} N of the ${F} N load; the wall pushes back with ${front.normalForce.toFixed(0)} N on the upright and ${back.normalForce.toFixed(0)} N on the tab tips`,
    inputs: [
      { symbol: "F", value: F, unit: "N" },
      { symbol: "t", value: 1, unit: "mm" },
      { symbol: "g", value: 0.2, unit: "mm" },
      { symbol: "E", value: recipe.material.young, unit: "MPa" },
      { symbol: "ν", value: recipe.material.poisson, unit: "" },
    ],
    mesh: {
      elements: `${stats.elements.toLocaleString("en-US")} linear 4-node tetrahedra (P1)`,
      nodes: stats.nodes,
      dofs: stats.dofs,
      maxElementSize: stats.maxElementSize,
    },
    fe: build.fe,
    readout: null,
    handCheck: {
      quantity: readoutQuantity(recipe.readout),
      formula: recipe.readout.formula,
      value: recipe.readout.reference,
      unit: recipe.readout.probe.unit,
    },
    contacts: contacts.map((c) => ({
      name: c.name,
      normalForce: round(c.normalForce),
      force: vec(c.force),
      touching: c.touching,
      nodes: c.nodes,
      ...([floor, front, back].includes(c) ? { centre: vec(c.centre) } : {}),
    })),
    couple: {
      loadX: round(loadX),
      hand: {
        ...predicted,
        a: round(aHand),
        h: round(hHand),
        H: round(coupleHand),
      },
      solve: { a: round(aSolve), h: round(hSolve), H: round(coupleSolve) },
    },
    clamp: { force: vec(clamp.force), springShare: round(springShare) },
    iterations: contact.iterations,
    largeDeformation: recipe.largeDeformation,
    meshStudy: {
      fine: {
        ...FINE,
        elements: fine.elements.length,
        solveSeconds: round(fine.solveSeconds, 3),
      },
      contacts: meshStudy.map((m) => ({
        name: m.name,
        coarse: round(m.coarse),
        fine: round(m.fine),
      })),
    },
    maxDisplacement: round(maxDisplacement),
    stress: { p99: round(p99), peak: round(peak) },
    solveSeconds: round(build.solveSeconds, 3),
    figure: meta,
    page: {
      summary:
        "A sheet-metal clip hung in a slotted bracket and held by contact alone: where the load goes, and what the contact spikes are not.",
      model:
        "The clip's two tabs hook through the bracket's slots across 0.2 mm gaps; its plate carries F; the bracket's base is clamped.",
      supports:
        "The bracket's base clamped (Ux, Uy, Uz). Nothing holds the clip but contact.",
      loads:
        "F = 100 N downwards (−z), spread over the top of the clip's plate.",
      measured:
        "The force each contact carries, against the statics of the clip as a free body.",
      mesh: "Netgen, linear tetrahedra",
      source: "Statics of the clip",
    },
  },
  png,
  { solver: "rust" },
);

console.log(
  JSON.stringify(
    {
      fe: build.fe,
      contacts: contacts.map((c) => [c.name, c.normalForce]),
      loadX,
      coupleHand,
      coupleSolve,
      p99,
      peak,
      maxDisplacement,
      iterations: contact.iterations,
      solveSeconds: build.solveSeconds,
      ...stats,
    },
    null,
    1,
  ),
);
