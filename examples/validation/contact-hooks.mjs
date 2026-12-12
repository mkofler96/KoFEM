// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The contact regression cases from GitHub #654 (KOF-590): what each one
// builds and checks is in examples/validation/README.md
// (`contact-hooks.test.mjs`).

import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { APP_STEEL } from "./lib/recipe.mjs";

function datasetStep(name) {
  const path = fileURLToPath(
    new URL(`../dataset/cad/${name}/${name}.step`, import.meta.url),
  );
  return () => {
    if (!existsSync(path))
      throw new Error(
        `${path} is missing: run \`just fetch-dataset\` to fetch the example dataset`,
      );
    return readFileSync(path, "utf8");
  };
}

// ── Hanger hook (cad/hanger-hook/) ───────────────────────────────────────────
// P1, the plate: x ∈ [0, 2], y ∈ [−7, 7], z ∈ [0, 24], with a 2.4 × 8 mm slot
// (y ∈ [−1.2, 1.2], z ∈ [11, 19]). P2, the hook: a 2 mm plate (y ∈ [−1, 1])
// whose arm passes through the slot, its underside at z = 11.3, 0.3 mm above
// the slot floor; its back at x = 2.3, 0.3 mm in front of the plate; its tip
// at x = −0.3, 0.3 mm behind the plate; a Ø3.5 mm pin hole centred at
// (8.7, ·, 6.5).

export const HANGER_LOAD = 1000; // N
export const HANGER_GAP = 0.3; // mm, every gap between hook and plate

const hangerPlate = {
  top: { at: [1, 0, 24] },
  bottom: { at: [1, 0, 0] },
  front: { at: [2, 4, 5] },
  back: { at: [0, 4, 5] },
  slotFloor: { at: [1, 0, 11] },
};
const hangerHook = {
  armUnderside: { at: [1, 0, 11.3] },
  back: { at: [2.3, 0, 6] },
  tipFront: { at: [-0.3, 0, 10] },
  pinHole: { at: [8.7, 0, 6.5 - 1.75] },
};

// The three surfaces the hanging hook leans on, as KOF-501 picked them: the
// arm on the slot floor carries the weight, the hook's back on the plate's
// front and its tip on the plate's back the couple of the offset load.
// `normal` is side B's outward normal, pointing at side A: what the test
// measures penetration along, not something the Contact panel asks for.
export const HANGER_CONTACTS = [
  {
    name: "Arm on slot floor",
    facesA: [hangerHook.armUnderside],
    facesB: [hangerPlate.slotFloor],
    normal: [0, 0, 1],
  },
  {
    name: "Hook back on plate front",
    facesA: [hangerHook.back],
    facesB: [hangerPlate.front],
    normal: [1, 0, 0],
  },
  {
    name: "Hook tip on plate back",
    facesA: [hangerHook.tipFront],
    facesB: [hangerPlate.back],
    normal: [-1, 0, 0],
  },
];

const contactsOf = (list) =>
  list.map(({ name, facesA, facesB }) => ({ name, facesA, facesB }));

const hangerBase = {
  step: datasetStep("hanger-hook"),
  splits: [],
  discretization: { kind: "solid" },
  mesh: { maxElementSize: 0.6, minElementSize: 0.06, order: 1 },
  material: APP_STEEL,
  supports: [
    {
      name: "Plate clamped",
      faces: [hangerPlate.top, hangerPlate.bottom],
      dofs: [0, 1, 2],
      value: 0,
    },
  ],
};

/** Case 1: the hook hangs from the plate, a −Z force on its pin hole. */
export const hangerHanging = {
  ...hangerBase,
  // Large deformation turns the hook onto its contacts as far as it goes and
  // pairs them anew on the displaced surfaces at every iterate, so the
  // plate's slot edge behind the hook tip stays out of the tip (KOF-597).
  largeDeformation: { increments: 2 },
  loads: [
    {
      name: "Hanging load",
      kind: "force",
      faces: [hangerHook.pinHole],
      components: [0, 0, -HANGER_LOAD],
    },
  ],
  contacts: contactsOf(HANGER_CONTACTS),
};

/**
 * Case 2: the hook pulled off the plate along +X, held only by its tip on the
 * plate's back. The pull acts below that patch, so the hook would tip about
 * Y: the solve must refuse it with that cause.
 */
export const hangerPulled = {
  ...hangerBase,
  loads: [
    {
      name: "Pull",
      kind: "force",
      faces: [hangerHook.pinHole],
      components: [HANGER_LOAD, 0, 0],
    },
  ],
  contacts: contactsOf([HANGER_CONTACTS[2]]),
};

// The refusal as the solve words it: the axis is Y, a hair off on this mesh,
// and named as Y since its printed components are that axis (KOF-593).
export const HANGER_PULLED_REFUSAL =
  "Body 1 is held only by contact, which cannot stop it: its load would make it rotate about Y. Add a support or connect it to another body.";

// ── Hook interlock (cad/hook-interlock/) ─────────────────────────────────────
// P1, the clip: a 1 mm plate (z ∈ [3, 4], x ∈ [1.2, 11.2], y ∈ [−6, 6]) with an
// upright (x ∈ [1.2, 2.2]) and two 2 mm wide hooks (y ∈ [4, 6] and
// y ∈ [−6, −4]) that pass through the bracket's slots. P2, the L-bracket: a
// 1 mm wall (x ∈ [0, 1], z ∈ [0, 20]) on a 1 mm base (z ∈ [0, 1]), with two
// 2.4 mm slots (y ∈ [3.8, 6.2] and [−6.2, −3.8], z ∈ [10, 18]). Every gap is
// 0.2 mm: the hooks' undersides (z = 10.2) above the slot floors, the upright
// (x = 1.2) in front of the wall, the hook tips (x = −0.2) behind it, and each
// hook's sides from its slot's sides.

// 100 N: the clip's 1 mm plate, a 9 mm cantilever from its upright, then
// bends about 0.1 mm, well inside the 2 mm it clears the bracket's base by.
export const INTERLOCK_LOAD = 100; // N
export const INTERLOCK_GAP = 0.2; // mm, every gap between clip and bracket

const bracket = {
  base: { at: [8, 0, 0] },
  front: { at: [1, 0, 5] },
  back: { at: [0, 0, 5] },
  slotFloors: [{ at: [0.5, 5, 10] }, { at: [0.5, -5, 10] }],
  // Facing +Y (the slots' sides at the lower y) and −Y.
  slotSidesUp: [{ at: [0.5, 3.8, 14] }, { at: [0.5, -6.2, 14] }],
  slotSidesDown: [{ at: [0.5, 6.2, 14] }, { at: [0.5, -3.8, 14] }],
};
const clip = {
  top: { at: [6, 0, 4] },
  hookUndersides: [{ at: [0.5, 5, 10.2] }, { at: [0.5, -5, 10.2] }],
  upright: { at: [1.2, 0, 4] },
  hookTips: [{ at: [-0.2, 5, 9] }, { at: [-0.2, -5, 9] }],
  hookSidesDown: [{ at: [0.5, 4, 10.7] }, { at: [0.5, -6, 10.7] }],
  hookSidesUp: [{ at: [0.5, 6, 10.7] }, { at: [0.5, -4, 10.7] }],
};

export const INTERLOCK_CONTACTS = [
  {
    name: "Hooks on slot floors",
    facesA: clip.hookUndersides,
    facesB: bracket.slotFloors,
    normal: [0, 0, 1],
  },
  {
    name: "Upright on wall front",
    facesA: [clip.upright],
    facesB: [bracket.front],
    normal: [1, 0, 0],
  },
  {
    name: "Hook tips on wall back",
    facesA: clip.hookTips,
    facesB: [bracket.back],
    normal: [-1, 0, 0],
  },
  {
    name: "Hooks on slot sides at −Y",
    facesA: clip.hookSidesDown,
    facesB: bracket.slotSidesUp,
    normal: [0, 1, 0],
  },
  {
    name: "Hooks on slot sides at +Y",
    facesA: clip.hookSidesUp,
    facesB: bracket.slotSidesDown,
    normal: [0, -1, 0],
  },
];

/**
 * Case 3: the clip hangs in the bracket, a −Z force on its plate, the bracket
 * clamped at its base. Held by contact alone across its gaps, the clip turns
 * until its upright bears on the wall's front and its hook tips on the back.
 *
 * Limitation of the case: the contact is frictionless, so nothing but the
 * slots' sides can hold the clip along Y, and they are contacts too. The
 * load has no Y part, but the contact surfaces of the deformed mesh are
 * faceted, and their normals push the clip along Y by a small fraction of
 * the load; without the slots' sides only the stabilising springs would
 * hold that push, and the solve refuses that. A real clip has friction as
 * well, which this case does not model.
 */
export const interlockHanging = {
  step: datasetStep("hook-interlock"),
  splits: [],
  discretization: { kind: "solid" },
  mesh: { maxElementSize: 0.4, minElementSize: 0.04, order: 1 },
  material: APP_STEEL,
  // As the hanger hook's, for the slot floors' edges behind the hook tips.
  largeDeformation: { increments: 2 },
  supports: [
    {
      name: "Bracket clamped",
      faces: [bracket.base],
      dofs: [0, 1, 2],
      value: 0,
    },
  ],
  loads: [
    {
      name: "Hanging load",
      kind: "force",
      faces: [clip.top],
      components: [0, 0, -INTERLOCK_LOAD],
    },
  ],
  contacts: contactsOf(INTERLOCK_CONTACTS),
};
