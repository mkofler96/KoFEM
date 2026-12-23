// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A cantilever of rectangular section modelled as a beam, against
// Timoshenko beam theory (KOF-553; the model and the checks:
// ../lib/beam-cantilever.mjs).
//
// Reference: Timoshenko beam theory (Felippa, IFEM ch. 13); Cowper's shear
// coefficient κ = 10(1 + ν)/(12 + 11ν) of a rectangle.

import { APP_STEEL } from "../lib/recipe.mjs";
import { beamCantilever } from "../lib/beam-cantilever.mjs";

const nu = APP_STEEL.poisson;
const b = 10, // mm, width along x
  h = 20; // mm, depth along y (the load direction)

export default beamCantilever({
  id: "beam-cantilever-rectangle",
  name: "Cantilever beam, rectangular section",
  section: {
    outline: [
      [b, 0],
      [b, h],
      [0, h],
      [0, 0],
    ],
    centroid: [b / 2, h / 2],
    area: b * h,
    inertia: (b * h ** 3) / 12,
    fibre: h / 2,
    kappa: (10 * (1 + nu)) / (12 + 11 * nu),
    kappaFormula: "κ = 10(1 + ν)/(12 + 11ν)",
    side: [b, h / 2],
    inputs: [["b × h", `${b} × ${h}`, "mm"]],
  },
  L: 200,
  c: 10,
  P: 100,
  size: 5,
  page: {
    summary:
      "A rectangular cantilever as Timoshenko beam elements: deflection, clamp moment and fibre stress against beam theory.",
    model:
      "Beam of length L along z, b × h section, clamped at z = 0; a solid cap of length c at its free end carries the load P.",
  },
});
