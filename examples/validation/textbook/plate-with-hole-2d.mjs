// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Page text: the strip with a hole as a 2D plane-stress model
// (cases/plate-with-hole-2d.mjs, KOF-525).

import { quarterPlateFigure } from "../lib/figures.mjs";
import { REF } from "./refs.mjs";

const THEORY = "/theory/solid-mechanics/plane-stress-and-plane-strain/";

/** The errors (%) of one series of the page's convergence study. */
function seriesErrors(study, order) {
  if (!study) throw new Error("plate-with-hole-2d: the page needs its study");
  const series = study.series.find((s) => s.order === order);
  if (!series)
    throw new Error(`plate-with-hole-2d: the study has no P${order} series`);
  return series.points.map((p) => p.errPct);
}

export default {
  searchTitle: "Plate with a hole in 2D plane stress: FEM vs Kirsch",
  description:
    "Stress concentration at a hole in a strip under tension, solved as a 2D plane-stress model in the browser, against Howland's Kt = 3.14.",
  figure: () => quarterPlateFigure(),
  intro: ({ tex, url }) => `
        <p>The strip of the
        <a href="${url("plate-with-hole")}">plate with a hole</a> page, solved
        the way a thin plate loaded in its own plane is usually solved: as a
        2D plane-stress model of its face. Same strip, same load, same
        reference, ${tex("K_{\\mathrm{t}} = 3.14")}, with no thickness to
        mesh.</p>`,
  theory: ({ tex, url }) => `
        <p>The derivation is on the
        <a href="${url("plate-with-hole")}#theory">solid plate's page</a>. On
        the edge of the hole the hoop stress peaks at the points A across the
        load; in a long strip with ${tex("2a / W = 0.2")} Howland's solution
        puts the peak at ${tex("K_{\\mathrm{t}} = 3.14")} times the stress
        ${tex("σ")} at the ends.</p>
        <p>Both Kirsch's and Howland's solutions are plane-stress solutions:
        the plate's faces are free, so ${tex("σ_{zz} = τ_{xz} = τ_{yz} = 0")}
        through its thickness. A 2D plane-stress model assumes exactly that.
        With tractions alone on its boundary, the in-plane stress of such a
        model depends neither on ${tex("E")} and ${tex("ν")} nor on the
        thickness. The <a href="${THEORY}">Theory Guide</a> derives the
        plane-stress model from 3D elasticity.</p>`,
  model: ({ row, tex, inp }) => `
        <p>The strip is symmetric about ${tex("x = 0")} and ${tex("y = 0")},
        so the model keeps the quarter ${tex("x, y ≥ 0")}, a plate
        ${inp("t")}&nbsp;mm thick. Its body is made 2D (plane stress) on its
        top face: the section is that face, and the thickness the app
        measures from the part, ${inp("t")}&nbsp;mm, prefills the body's
        thickness.</p>
        <p>The supports and the load are picked on the part's faces and act
        on the edges where the section meets them: ${tex("u_{x}")} held on
        ${tex("x = 0")}, ${tex("u_{y}")} on ${tex("y = 0")}, and the edge
        ${tex("x = L")} pulled by an outward pressure ${tex("σ")}. The strip
        reaches ${tex(`L = ${inp("L") / inp("b")} b`)} on each side of the
        hole.</p>
        <p>Netgen meshes the section with
        ${row.mesh.elements.toLocaleString("en-US")} quadratic triangles: a
        ${row.mesh.maxElementSize}&nbsp;mm maximum element size, with the hole
        face given its own size, an eighth of that, so the triangles along
        the hole edge are ${row.mesh.maxElementSize / 8}&nbsp;mm. Each
        triangle's stress is recovered at its corners and averaged over the
        triangles that meet at a node; a probe placed at A by its coordinates
        reads ${tex("σ_{xx}")} there, which on the free edge at A is the hoop
        stress.</p>`,
  discussion: ({ row, pct, pctAbs, tex, url, study }) => {
    const p2 = seriesErrors(study, 2);
    const p1 = seriesErrors(study, 1);
    const rises = (errs) =>
      errs.every((err, k) => err < 0 && (k === 0 || err > errs[k - 1]));
    if (
      !rises(p1) ||
      !rises(p2) ||
      !(Math.abs(row.errPct) < Math.abs(p2.at(-1)))
    )
      throw new Error(
        "plate-with-hole-2d: the page says both series rise to 3.14 from below and that this example's mesh is closer than the finest; they do not",
      );
    return `
        <p>KoFEM's ${tex("K_{\\mathrm{t}}")} differs from Howland's 3.14 by
        ${pct(row.errPct)}. In the convergence study, which refines the whole
        section at one element size, linear and quadratic triangles rise to
        3.14 from below together, from ${pctAbs(p2[0], 0)} to
        ${pctAbs(p2.at(-1), 1)} low. The triangles are straight-sided, so the
        hole is a polygon, and its sides shrink only as the whole mesh does.
        An element size on the hole face, as on this example's mesh, gets
        closer with far fewer triangles.</p>
        <p>Meshes refined at the hole settle a few tenths of a percent above
        3.14.
        Howland's value has three significant figures, and this strip is
        long but not infinitely long, so the band is
        ±${row.tolPct}&nbsp;%. The
        <a href="${url("plate-with-hole")}">solid</a> and
        <a href="${url("plate-with-hole-shell")}">shell</a> pages model the
        same strip in 3D.</p>`;
  },
  references: [REF.kirsch, REF.howland, REF.timoshenkoGoodier, REF.peterson],
};
