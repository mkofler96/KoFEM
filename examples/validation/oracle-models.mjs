// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Models the oracle (oracle.mjs) compares with oracle-reference.json that are
// not published: no page, no start-panel tile, no generated files. Each keeps
// the model a stored C++ result was computed on, after the published example
// it came from moved on, so the comparison stays exact and the example is
// free to change.
//
//   mbb-beam-topopt-oracle   the MBB beam at the 5 mm mesh the C++ optimizer
//                            ran on (2,225 nodes, 7,887 tetrahedra); the page's
//                            example optimizes at 2.5 mm since KOF-315.

import cases from "./cases/index.mjs";
import galleryRecipes from "../gallery/recipes/index.mjs";
import mbbBeamTopopt from "../gallery/recipes/mbb-beam-topopt.mjs";
import { validateRecipe } from "./lib/recipe.mjs";

export const oracleModels = {
  "mbb-beam-topopt-oracle": {
    ...mbbBeamTopopt,
    mesh: { maxElementSize: 5, order: 1 },
    optimize: {
      objective: "min_compliance",
      volumeFraction: 0.5,
      penalty: 3,
      filterRadius: 10,
      moveLimit: 0.2,
      maxIterations: 200,
      tolerance: 0.01,
      // The stored C++ runs had no projection (KOF-249) and kept nothing
      // solid at the loads and supports (KOF-644).
      projection: false,
      keepLoadsAndSupportsSolid: false,
    },
  },
};

for (const [id, recipe] of Object.entries(oracleModels))
  validateRecipe(id, recipe);

/** Everything the oracle checks: the cases, the showcases, these models. */
export const ORACLE_EXAMPLES = [
  ...cases.map((c) => ({ id: c.id, recipe: c.recipe })),
  ...Object.entries(galleryRecipes).map(([id, recipe]) => ({ id, recipe })),
  ...Object.entries(oracleModels).map(([id, recipe]) => ({ id, recipe })),
];
