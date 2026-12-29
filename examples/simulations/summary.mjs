// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Builds one simulation from its recipe and summarises it: the mesh, the
// read-out against its hand check, and the peak von Mises stress on the face
// the simulations of a model compare (KOF-526). Used by generate.mjs and by
// the angle-bracket example (examples/gallery/generate-angle-bracket.mjs).

import { buildFromRecipe, nodalVonMises } from "../validation/lib/pipeline.mjs";
import { resolveFaceAt } from "../../web/src/lib/faceAtPoint.ts";
import { readoutQuantity } from "../validation/lib/recipe.mjs";
import winkel, { fillet } from "./winkel.mjs";

// Each model's simulations, and the face whose peak stress they compare: the
// model-wide peak sits on the clamped edges, where the stress is singular.
export const MODELS = { winkel: { simulations: winkel, peakFace: fillet } };

/**
 * The largest nodal von Mises stress on the nodes of CAD faces, each named by
 * a point on it (resolveFaceAt).
 */
export function peakOnFaces(build, faceRefs) {
  const nodes = new Set();
  for (const faceRef of faceRefs) {
    const face = resolveFaceAt(build.stepSurface, faceRef.at);
    const before = nodes.size;
    build.surfaceTriangles.forEach((triangle, k) => {
      if (build.surfaceFaceIds[k] === face)
        for (const id of triangle) nodes.add(id);
    });
    if (nodes.size === before)
      throw new Error(`${build.id}: CAD face ${face} has no surface mesh`);
  }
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

/** The build of simulation `id` of `model`, and its summary.json. */
export async function summaryOf(model, id) {
  const { simulations, peakFace } = MODELS[model];
  const simulation = simulations[id];
  if (simulation.recipe.readout === undefined)
    throw new Error(`${model}/${id}: a dataset simulation needs a readout`);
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
      quantity: readoutQuantity(simulation.recipe.readout),
      value: build.fe,
      reference: simulation.recipe.readout.reference,
      formula: simulation.recipe.readout.formula,
      unit: simulation.recipe.readout.probe.unit,
    },
    peakVonMises: {
      on: "fillet",
      value: peakOnFaces(build, [peakFace]),
      unit: "MPa",
    },
  };
  return { build, summary };
}
