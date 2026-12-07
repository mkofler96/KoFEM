// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The angle bracket ("Winkel", cad/winkel/ in the example dataset) under one
// load case, meshed by different strategies (KOF-526). Each entry is one
// simulation in the dataset's simulations/winkel/<id>/.
//
// The bracket: two 10 × 10 mm arms, x ∈ [0, 100] along the bottom and
// x ∈ [90, 100], y ∈ [0, 100] upright, z ∈ [0, 10], with a 1 mm fillet in the
// inner corner (centre (89, 11)). The end x = 0 is clamped; the top y = 100 is
// pushed back towards the clamp with 100 N.

import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { APP_STEEL } from "../validation/lib/recipe.mjs";

const STEP = fileURLToPath(
  new URL("../dataset/cad/winkel/winkel.step", import.meta.url),
);

const F = 100; // N, in −x: the fillet stays well below yield
const A = 10; // mm, the arms' square section
// Both arms' centre lines run 95 mm from the clamp or the load to the corner.
const ARM = 95;
const I = A ** 4 / 12;
const Z = A / 2;

const clampedEnd = { at: [0, A / 2, Z] };
const loadedTop = { at: [95, 100, Z] };
// A point on the fillet, halfway round its quarter circle.
export const fillet = {
  at: [89 + Math.SQRT1_2, 11 - Math.SQRT1_2, Z],
};

// The cuts that make the 15 × 15 mm corner a region of its own, and the
// corner's outer face, below the cut at y = 15.
const junctionSplits = [
  { mode: "bodies", origin: [85, 0, 0], normal: [1, 0, 0] },
  { mode: "bodies", origin: [0, 15, 0], normal: [0, 1, 0] },
];
const corner = { at: [100, 7.5, Z] };

function winkelStep() {
  if (!existsSync(STEP))
    throw new Error(
      `${STEP} is missing: run \`just fetch-dataset\` to fetch the example dataset`,
    );
  return readFileSync(STEP, "utf8");
}

const loadCase = {
  step: winkelStep,
  discretization: { kind: "solid" },
  material: APP_STEEL,
  supports: [
    { name: "Clamped end", faces: [clampedEnd], dofs: [0, 1, 2], value: 0 },
  ],
  loads: [
    {
      name: "Push at the top",
      kind: "force",
      faces: [loadedTop],
      components: [-F, 0, 0],
    },
  ],
  // Beam theory on the centre lines: the upright bends as a cantilever, and
  // the bottom arm, under the constant moment F·ARM, turns the corner by
  // F·ARM·ARM / (E·I), which swings the top by that angle times ARM.
  readout: {
    quantityKey: "topDisplacementAlongLoad",
    probe: {
      kind: "displacement",
      component: 0,
      faces: [loadedTop],
      unit: "mm",
    },
    formula: "−(4/3)·F·L³ / (E·I), L = 95 mm",
    reference: -((4 / 3) * F * ARM ** 3) / (APP_STEEL.young * I),
  },
};

export default {
  "fillet-refinement": {
    title: "Angle bracket, fillet refined",
    strategy:
      "5 mm quadratic tetrahedra, refined to 0.2 mm on the inner fillet with a face size.",
    recipe: {
      ...loadCase,
      splits: [],
      mesh: {
        maxElementSize: 5,
        minElementSize: 0.1,
        order: 2,
        localSizes: [{ faces: [fillet], size: 0.2 }],
      },
    },
  },
  "junction-regions": {
    title: "Angle bracket, junction as a region",
    strategy:
      "The body split at x = 85 mm and y = 15 mm into three regions; the 15 × 15 mm junction meshed at 1 mm, the arms at 5 mm, with quadratic tetrahedra.",
    recipe: {
      ...loadCase,
      splits: junctionSplits,
      mesh: {
        maxElementSize: 5,
        minElementSize: 0.1,
        order: 2,
        regionSizes: [{ faces: [corner], size: 1 }],
      },
    },
  },
  "beam-arms": {
    title: "Angle bracket, arms as beams",
    strategy:
      "The body split at x = 85 mm and y = 15 mm; both arms set to Beam, with a node every 5 mm on their axes; the 15 × 15 mm corner meshed at 2 mm with linear tetrahedra, refined to 0.2 mm on the fillet. The app joins beams to linear tetrahedra.",
    recipe: {
      ...loadCase,
      splits: junctionSplits,
      discretization: {
        kind: "mixed",
        bodies: [
          { body: { at: [40, 0, Z] }, kind: "beam" },
          { body: { at: [100, 60, Z] }, kind: "beam" },
          { body: corner, kind: "solid" },
        ],
      },
      mesh: {
        maxElementSize: 5,
        minElementSize: 0.1,
        order: 1,
        regionSizes: [{ faces: [corner], size: 2 }],
        localSizes: [{ faces: [fillet], size: 0.2 }],
      },
      // The top face is the upright beam's end face, which the beam's end
      // node stands for.
      readout: {
        ...loadCase.readout,
        probe: {
          kind: "displacement",
          component: 0,
          at: loadedTop.at,
          unit: "mm",
        },
      },
    },
  },
};
