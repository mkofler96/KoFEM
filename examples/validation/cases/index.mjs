// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Registry of validation cases. Each default-exports a descriptor:
//
//   { id, name, quantity, unit, tolPct, readout?, figure?, page, recipe }
//
//   recipe    how a user builds the example in the GUI from one STEP file
//             (../lib/recipe.mjs); run.mjs builds and solves it through
//             ../lib/pipeline.mjs. Its read-out gives the reference and the
//             reference label (readout.reference, readout.formula).
//   quantity  what the page calls the measured value, e.g. "tip extension δ";
//   unit      its unit — must equal recipe.readout.probe.unit;
//   tolPct    the tolerance band in percent of the reference;
//   readout   optional extra check: the Result-summary line the app shows for
//             the solved model ({ field: "Ux" | "Uy" | "Uz" | "|U|",
//             stat: "Min" | "Max" }), printed on the page;
//   figure    optional { field: "displacement" | "vonMises", unit, view,
//             deform, focus } for the page's result figure (lib/render.mjs);
//   expectedFailure
//             optional { order, errPct, bandPct }: a published limitation. The
//             recipe solved again at mesh order `order` misses the reference
//             by errPct percent (outside tolPct); run.mjs fails when that
//             error moves more than bandPct points, so the limitation can
//             neither grow nor disappear unnoticed (KOF-400);
//   checks    optional (build) => [{ key, quantity, unit, fe, reference,
//             formula, tolPct }], `key` naming the check for the page text: further quantities of the solved build, each against
//             its own reference and tolerance, published in the results table;
//             the case fails if one leaves its tolerance;
//   page      the text on /examples/ and /examples/<id>/ (../lib/page.mjs):
//             { summary, model, inputs: [[symbol, value, unit]], supports,
//             loads, measured, source, note? }. The mesh line is written from
//             the solved mesh (Netgen max element size, element count).
//
// The page's longer text lives in ../textbook/<id>.mjs.

import axialBar from "./axial-bar.mjs";
import cantileverBeam from "./cantilever-beam.mjs";
import bimetallicStrip from "./bimetallic-strip.mjs";
import beamTorsion from "./beam-torsion.mjs";
import plateWithHole from "./plate-with-hole.mjs";
import plateWithHoleShell from "./plate-with-hole-shell.mjs";
import shaftTorsion from "./shaft-torsion.mjs";
import cooksMembrane from "./cooks-membrane.mjs";
import cooksMembraneIncompressible from "./cooks-membrane-incompressible.mjs";
import surfacePressure from "./surface-pressure.mjs";
import tiePatchTest from "./tie-patch-test.mjs";
import tieLameCylinder from "./tie-lame-cylinder.mjs";
import tieCantilever from "./tie-cantilever.mjs";
import mixedCantilever from "./mixed-cantilever.mjs";
import beamCantileverRectangle from "./beam-cantilever-rectangle.mjs";
import beamCantileverISection from "./beam-cantilever-i-section.mjs";
import nafemsLe1 from "./nafems-le1.mjs";
import nafemsLe10 from "./nafems-le10.mjs";
import nafemsLe11 from "./nafems-le11.mjs";
import nafemsLe2 from "./nafems-le2.mjs";
import nafemsLe3 from "./nafems-le3.mjs";
import nafemsLe4 from "./nafems-le4.mjs";
import nafemsLe5 from "./nafems-le5.mjs";
import nafemsLe6 from "./nafems-le6.mjs";
import nafemsLe7 from "./nafems-le7.mjs";
import nafemsLe8 from "./nafems-le8.mjs";
import scordelisLoRoof from "./scordelis-lo-roof.mjs";
import pinchedCylinder from "./pinched-cylinder.mjs";
import plateWithHole2d from "./plate-with-hole-2d.mjs";
import lameCylinder2d from "./lame-cylinder-2d.mjs";
import nafemsLe12d from "./nafems-le1-2d.mjs";
import { validateRecipe } from "../lib/recipe.mjs";

const CASE_KEYS = new Set([
  "id",
  "name",
  "quantity",
  "unit",
  "tolPct",
  "readout",
  "figure",
  "expectedFailure",
  "checks",
  "page",
  "recipe",
]);

// A case, checked and completed with what its recipe implies. Every example
// is built from its STEP file in the GUI's steps, so a case without a recipe
// is an error.
export function register(c) {
  const at = `case "${c.id}"`;
  if (c.recipe === undefined)
    throw new Error(
      `${at} has no recipe: every example is built from its STEP file in the GUI's steps (../lib/recipe.mjs)`,
    );
  for (const key of Object.keys(c))
    if (!CASE_KEYS.has(key))
      throw new Error(
        `${at}: "${key}" does not belong in a case (the recipe defines the model, reference and read-out)`,
      );
  for (const key of ["id", "name", "quantity"])
    if (typeof c[key] !== "string" || !c[key])
      throw new Error(`${at}: ${key} must be a non-empty string`);
  if (!(c.tolPct > 0)) throw new Error(`${at}: tolPct must be positive`);
  validateRecipe(c.id, c.recipe);
  const ro = c.recipe.readout;
  if (ro === undefined)
    throw new Error(`${at}: a published case needs its recipe's readout`);
  if (c.unit !== ro.probe.unit)
    throw new Error(
      `${at}: unit "${c.unit}" differs from the recipe probe's unit "${ro.probe.unit}"`,
    );
  const xf = c.expectedFailure;
  if (xf !== undefined) {
    if (xf.order !== 1 && xf.order !== 2)
      throw new Error(`${at}: expectedFailure.order must be 1 or 2`);
    if (xf.order === c.recipe.mesh.order)
      throw new Error(
        `${at}: expectedFailure.order must differ from the recipe's own order, which has to pass`,
      );
    if (!Number.isFinite(xf.errPct) || Math.abs(xf.errPct) <= c.tolPct)
      throw new Error(
        `${at}: expectedFailure.errPct must be a number outside the ±${c.tolPct} % tolerance`,
      );
    if (!(xf.bandPct > 0) || xf.bandPct >= Math.abs(xf.errPct) - c.tolPct)
      throw new Error(
        `${at}: expectedFailure.bandPct must be positive and keep the band outside the tolerance`,
      );
  }
  if (c.checks !== undefined && typeof c.checks !== "function")
    throw new Error(`${at}: checks must be a function of the solved build`);
  if (c.page.grid !== undefined || c.page.mesh !== undefined)
    throw new Error(
      `${at}: page.grid / page.mesh are not page fields; the mesh line comes from the case's Netgen mesh`,
    );
  return { ...c, reference: ro.reference, referenceLabel: ro.formula };
}

export default [
  axialBar,
  surfacePressure,
  cantileverBeam,
  bimetallicStrip,
  beamTorsion,
  plateWithHole,
  plateWithHoleShell,
  shaftTorsion,
  cooksMembrane,
  cooksMembraneIncompressible,
  tiePatchTest,
  tieLameCylinder,
  tieCantilever,
  mixedCantilever,
  beamCantileverRectangle,
  beamCantileverISection,
  nafemsLe1,
  nafemsLe2,
  nafemsLe3,
  nafemsLe4,
  nafemsLe5,
  nafemsLe6,
  nafemsLe7,
  nafemsLe8,
  nafemsLe10,
  nafemsLe11,
  scordelisLoRoof,
  pinchedCylinder,
  plateWithHole2d,
  lameCylinder2d,
  nafemsLe12d,
].map(register);
