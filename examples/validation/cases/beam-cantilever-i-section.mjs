// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A cantilever of I-section modelled as a beam, bent about its strong axis,
// against Timoshenko beam theory (KOF-553; the model and the checks:
// ../lib/beam-cantilever.mjs). The section has sharp corners, no root
// fillets, so its area and second moment are those of the polygon.
//
// Reference: Timoshenko beam theory (Felippa, IFEM ch. 13); Cowper's shear
// coefficient of an I-section, with m = 2·b·t_f/(h·t_w) and n = b/h.

import { APP_STEEL } from "../lib/recipe.mjs";
import { beamCantilever } from "../lib/beam-cantilever.mjs";

const nu = APP_STEEL.poisson;
const h = 100, // mm, depth along y (the load direction)
  b = 50, // mm, flange width along x
  tf = 8, // mm, flange thickness
  tw = 6; // mm, web thickness

const x0 = (b - tw) / 2,
  x1 = (b + tw) / 2;
const m = (2 * b * tf) / (h * tw);
const n = b / h;

export default beamCantilever({
  id: "beam-cantilever-i-section",
  name: "Cantilever beam, I-section",
  section: {
    outline: [
      [b, 0],
      [b, tf],
      [x1, tf],
      [x1, h - tf],
      [b, h - tf],
      [b, h],
      [0, h],
      [0, h - tf],
      [x0, h - tf],
      [x0, tf],
      [0, tf],
      [0, 0],
    ],
    centroid: [b / 2, h / 2],
    area: 2 * b * tf + (h - 2 * tf) * tw,
    inertia: (b * h ** 3) / 12 - ((b - tw) * (h - 2 * tf) ** 3) / 12,
    fibre: h / 2,
    kappa:
      (10 * (1 + nu) * (1 + 3 * m) ** 2) /
      (12 +
        72 * m +
        150 * m ** 2 +
        90 * m ** 3 +
        nu * (11 + 66 * m + 135 * m ** 2 + 90 * m ** 3) +
        10 * n ** 2 * ((3 + nu) * m + 3 * m ** 2)),
    kappaFormula: "I-section formula",
    // The web's face at mid-depth.
    side: [x1, h / 2],
    inputs: [
      ["h × b", `${h} × ${b}`, "mm"],
      ["t_f, t_w", `${tf}, ${tw}`, "mm"],
    ],
  },
  L: 1000,
  c: 20,
  P: 1000,
  size: 10,
  page: {
    summary:
      "An I-section cantilever as Timoshenko beam elements: deflection, clamp moment and flange stress against beam theory.",
    model:
      "Beam of length L along z, I-section of depth h, flange width b, flange and web thicknesses t_f, t_w, clamped at z = 0; a solid cap of length c at its free end carries the load P.",
  },
});
