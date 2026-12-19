// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Page text: NAFEMS LE1 as a 2D plane-stress model
// (cases/nafems-le1-2d.mjs, KOF-525).

import { ellipticMembraneFigure } from "../lib/figures.mjs";
import {
  closerOnEveryMesh,
  risesFromBelow,
  seriesErrors,
  seriesSizes,
} from "../lib/study-series.mjs";
import { REF } from "./refs.mjs";

const THEORY = "/theory/solid-mechanics/plane-stress-and-plane-strain/";

export default {
  description:
    "NAFEMS benchmark LE1 as a 2D plane-stress model: σyy at the sharp end of the inner ellipse, against KoFEM's quadratic triangles.",
  searchTitle: "NAFEMS LE1 elliptic membrane in 2D plane stress",
  figure: () => ellipticMembraneFigure({ load: "outward" }),
  intro: ({ tex, n, row, url }) => `
        <p>The first NAFEMS linear-elastic benchmark is a plane-stress
        problem, and here it is solved as one: a 2D model of the elliptic
        ring's face. Where the inner ellipse is sharpest, at D, the
        tangential stress must come out at
        ${tex(`σ_{yy} = ${n(row.reference)}\\text{ MPa}`)}. The
        <a href="${url("nafems-le1")}">3D page</a> solves the same ring as a
        thin solid.</p>`,
  theory: ({ tex, url }) => `
        <p>The benchmark is described on the
        <a href="${url("nafems-le1")}#theory">3D page</a>. In plane stress the
        faces of the ring carry no load, so
        ${tex("σ_{zz} = τ_{xz} = τ_{yz} = 0")}; a 2D plane-stress model
        assumes exactly that, with no thickness left to mesh. The ring is too
        short for a closed-form solution: NAFEMS' target is a converged
        numerical one. The <a href="${THEORY}">Theory Guide</a> derives the
        plane-stress model from 3D elasticity.</p>`,
  model: ({ inp, row, tex }) => `
        <p>The ring, ${inp("t")}&nbsp;mm thick, is made 2D (plane stress) on
        its top face, which prefills the body's thickness with the
        ${inp("t")}&nbsp;mm the app measures. The supports and the load are
        picked on the part's faces and act on the edges where the section
        meets them: rollers on the cut edges, and an outward pressure of
        ${inp("p")}&nbsp;MPa on the outer edge (the app's pressure pushes
        along the inward normal, so it is entered as negative).</p>
        <p>Netgen meshes the section with
        ${row.mesh.elements.toLocaleString("en-US")} quadratic triangles: a
        ${row.mesh.maxElementSize}&nbsp;mm maximum element size, with the
        inner elliptic face given a quarter of it, where the stress rises
        towards D. Each triangle's stress is recovered at its corners and
        averaged over the triangles that meet at a node; a probe placed at D
        by its coordinates reads ${tex("σ_{yy}")} there.</p>`,
  discussion: ({ row, pct, study }) => {
    const p2 = seriesErrors("nafems-le1-2d", study, 2);
    const p1 = seriesErrors("nafems-le1-2d", study, 1);
    const sizes = seriesSizes("nafems-le1-2d", study, 2);
    if (
      !risesFromBelow(p1) ||
      !risesFromBelow(p2) ||
      !closerOnEveryMesh(p2, p1) ||
      // A quadratic level has about the unknowns of the next linear one.
      !closerOnEveryMesh(p1.slice(1), p2.slice(0, -1))
    )
      throw new Error(
        "nafems-le1-2d: the page says both series approach the target from below, quadratic triangles closer on every mesh, linear ones closer for the same unknowns; they do not",
      );
    return `
        <p>KoFEM reads ${pct(row.errPct)} from the NAFEMS target on this mesh,
        refined along the inner ellipse. The quadratic triangles' mid-side
        nodes on the two ellipses lie on the curves. In the convergence study,
        which refines the whole ring at one element size, they read
        ${pct(p2[0])} at ${sizes[0]}&nbsp;mm and ${pct(p2.at(-1))} at
        ${sizes.at(-1)}&nbsp;mm, where linear triangles read ${pct(p1[0])}
        and ${pct(p1.at(-1))}. For the same number of unknowns linear
        triangles are closer. Refining along the inner ellipse gets close
        with fewer triangles.
        The band is ±${row.tolPct}&nbsp;%.</p>`;
  },
  references: [REF.nafems],
};
