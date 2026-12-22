// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Page text for every example, /examples/<id>/, keyed by id. Each entry:
// description (meta), searchTitle (optional: the search-result title, if not
// the example's name), opens (optional: what Open in KoFEM opens, if not the
// model ready to run), figure (the sketch), intro, theory (optional, with an
// optional theoryTitle), model (notes on the finite element model), results
// (optional; replaces the default results table), limitation (required for a
// case with an expected failure: the notice under the title), discussion and
// references.
// The functions receive the page context built in ../lib/page.mjs: the
// example's published row or record, its inputs, its convergence study and
// formatting helpers. Every number in the text is computed from those, never
// typed.

import axialBar from "./axial-bar.mjs";
import beamTorsion from "./beam-torsion.mjs";
import plateWithHole from "./plate-with-hole.mjs";
import shaftTorsion from "./shaft-torsion.mjs";
import cooksMembrane from "./cooks-membrane.mjs";
import cooksMembraneIncompressible from "./cooks-membrane-incompressible.mjs";
import cantileverBeam from "./cantilever-beam.mjs";
import bimetallicStrip from "./bimetallic-strip.mjs";
import plateWithHoleShell from "./plate-with-hole-shell.mjs";
import mbbBeamTopopt from "./mbb-beam-topopt.mjs";
import angleBracket from "./angle-bracket.mjs";
import hookInterlock from "./hook-interlock.mjs";
import plateWithHoleSymmetry from "./plate-with-hole-symmetry.mjs";
import surfacePressure from "./surface-pressure.mjs";
import tiePatchTest from "./tie-patch-test.mjs";
import tieLameCylinder from "./tie-lame-cylinder.mjs";
import tieCantilever from "./tie-cantilever.mjs";
import mixedCantilever from "./mixed-cantilever.mjs";
import beamCantileverRectangle from "./beam-cantilever-rectangle.mjs";
import beamCantileverISection from "./beam-cantilever-i-section.mjs";
import nafemsLe1 from "./nafems-le1.mjs";
import nafemsLe2 from "./nafems-le2.mjs";
import nafemsLe3 from "./nafems-le3.mjs";
import nafemsLe4 from "./nafems-le4.mjs";
import nafemsLe5 from "./nafems-le5.mjs";
import nafemsLe6 from "./nafems-le6.mjs";
import nafemsLe7 from "./nafems-le7.mjs";
import nafemsLe8 from "./nafems-le8.mjs";
import nafemsLe10 from "./nafems-le10.mjs";
import nafemsLe11 from "./nafems-le11.mjs";
import scordelisLoRoof from "./scordelis-lo-roof.mjs";
import pinchedCylinder from "./pinched-cylinder.mjs";
import plateWithHole2d from "./plate-with-hole-2d.mjs";
import lameCylinder2d from "./lame-cylinder-2d.mjs";
import nafemsLe12d from "./nafems-le1-2d.mjs";

export default new Map([
  ["axial-bar", axialBar],
  ["beam-torsion", beamTorsion],
  ["plate-with-hole", plateWithHole],
  ["shaft-torsion", shaftTorsion],
  ["cooks-membrane", cooksMembrane],
  ["cooks-membrane-incompressible", cooksMembraneIncompressible],
  ["cantilever-beam", cantileverBeam],
  ["bimetallic-strip", bimetallicStrip],
  ["plate-with-hole-shell", plateWithHoleShell],
  ["mbb-beam-topopt", mbbBeamTopopt],
  ["angle-bracket", angleBracket],
  ["hook-interlock", hookInterlock],
  ["plate-with-hole-symmetry", plateWithHoleSymmetry],
  ["surface-pressure", surfacePressure],
  ["tie-patch-test", tiePatchTest],
  ["tie-lame-cylinder", tieLameCylinder],
  ["tie-cantilever", tieCantilever],
  ["mixed-cantilever", mixedCantilever],
  ["beam-cantilever-rectangle", beamCantileverRectangle],
  ["beam-cantilever-i-section", beamCantileverISection],
  ["nafems-le1", nafemsLe1],
  ["nafems-le2", nafemsLe2],
  ["nafems-le3", nafemsLe3],
  ["nafems-le4", nafemsLe4],
  ["nafems-le5", nafemsLe5],
  ["nafems-le6", nafemsLe6],
  ["nafems-le7", nafemsLe7],
  ["nafems-le8", nafemsLe8],
  ["nafems-le10", nafemsLe10],
  ["nafems-le11", nafemsLe11],
  ["scordelis-lo-roof", scordelisLoRoof],
  ["pinched-cylinder", pinchedCylinder],
  ["plate-with-hole-2d", plateWithHole2d],
  ["lame-cylinder-2d", lameCylinder2d],
  ["nafems-le1-2d", nafemsLe12d],
]);
