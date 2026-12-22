// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The hook interlock example (KOF-660): the clip of GitHub #654 hung in its
// slotted bracket and held by contact alone, from a filleted copy of the
// contact regression geometry (cad/hook-interlock-filleted/ in the example
// dataset, made by the CadQuery script beside it). The regression case,
// interlockHanging in examples/validation/contact-hooks.mjs, keeps the sharp
// geometry and its own recipe.

import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  INTERLOCK_CONTACTS,
  INTERLOCK_LOAD,
  interlockHanging,
} from "../../validation/contact-hooks.mjs";

const STEP = fileURLToPath(
  new URL(
    "../../dataset/cad/hook-interlock-filleted/hook-interlock-filleted.step",
    import.meta.url,
  ),
);

// The clip's outer bend (r 1) takes the upright's face below z = 4, where the
// regression case picks it, so the upright is picked higher up.
const UPRIGHT = "Upright on wall front";
const UPRIGHT_FACE = { at: [1.2, 0, 4.5] };

export const contacts = INTERLOCK_CONTACTS.map(({ name, facesA, facesB }) => ({
  name,
  facesA: name === UPRIGHT ? [UPRIGHT_FACE] : facesA,
  facesB,
}));
if (!INTERLOCK_CONTACTS.some((c) => c.name === UPRIGHT))
  throw new Error(`contact-hooks.mjs names no contact "${UPRIGHT}"`);

export default {
  ...interlockHanging,
  step: () => {
    if (!existsSync(STEP))
      throw new Error(
        `${STEP} is missing: run \`just fetch-dataset\` to fetch the example dataset`,
      );
    return readFileSync(STEP, "utf8");
  },
  contacts,
  // The coarsest mesh at which contact holds the clip. At 0.8 mm the
  // upright's face has too few nodes and the solve refuses the clip as held
  // by contact alone along x. The 0.4 mm mesh of the prototype changes no
  // contact force by more than 0.2 % of the load (the generator builds it and
  // the page shows both), and its solve takes over twice as long in the GUI
  // rebuild every CI run makes (web/tests/examples-by-hand.spec.ts).
  mesh: { maxElementSize: 0.6, minElementSize: 0.06, order: 1 },
  // Statics of the clip as a free body: only the slot floors face the load's
  // direction, so they carry all of it; the upright and the tab tips, whose
  // faces stand across it, carry the couple of its offset (the page's hand
  // check, examples/validation/textbook/hook-interlock.mjs).
  readout: {
    quantityKey: "slotFloorContactForce",
    formula: "F",
    reference: INTERLOCK_LOAD,
    probe: { kind: "contactForce", contact: "Hooks on slot floors", unit: "N" },
  },
};
