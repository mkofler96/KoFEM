// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Page text: Lamé's thick-walled cylinder as a 2D plane-strain model
// (cases/lame-cylinder-2d.mjs, KOF-525).

import { lameFigure } from "../lib/figures.mjs";
import { hoopStress } from "../cases/lame-cylinder-2d.mjs";
import { REF } from "./refs.mjs";

const THEORY = "/theory/solid-mechanics/plane-stress-and-plane-strain/";

/** The errors (%) of one series of the page's convergence study. */
function seriesErrors(study, order) {
  if (!study) throw new Error("lame-cylinder-2d: the page needs its study");
  const series = study.series.find((s) => s.order === order);
  if (!series)
    throw new Error(`lame-cylinder-2d: the study has no P${order} series`);
  return series.points.map((p) => p.errPct);
}

export default {
  searchTitle: "Thick-walled cylinder in 2D plane strain: FEM vs Lamé",
  description:
    "Lamé's thick-walled cylinder under internal pressure, solved as a 2D plane-strain section in the browser, against the closed-form hoop stress at the bore.",
  figure: () => lameFigure(),
  intro: ({ tex, n, row }) => `
        <p>A long pipe under internal pressure is the classic plane-strain
        problem: far from its ends every cross-section deforms alike, and
        none can move along the axis. Lamé's solution gives the stresses in
        closed form. Here the pipe is a 2D section cut through the middle of
        a long cylinder, and the hoop stress at the bore must come out at
        ${tex(`σ_{θ}(a) = ${n(row.reference)}\\text{ MPa}`)}.</p>`,
  theory: ({ tex, texBlock, inp, n }) => `
        <p>A cylinder ${tex("a ≤ r ≤ b")} under an internal pressure
        ${tex("p")} is held in equilibrium by a radial stress
        ${tex("σ_{r}")} and a hoop stress ${tex("σ_{θ}")} that depend on the
        radius alone. Equilibrium, ${tex("\\mathrm{d}σ_{r}/\\mathrm{d}r + (σ_{r} - σ_{θ})/r = 0")},
        and compatible strains give Lamé's (1852) solution</p>
        ${texBlock("σ_{r} = A - \\frac{B}{r^{2}},\\qquad σ_{θ} = A + \\frac{B}{r^{2}},\\qquad A = \\frac{p\\, a^{2}}{b^{2} - a^{2}},\\quad B = \\frac{p\\, a^{2} b^{2}}{b^{2} - a^{2}},")}
        <p>with ${tex("σ_{r}(a) = -p")} and ${tex("σ_{r}(b) = 0")} on the two
        surfaces. The hoop stress is largest at the bore,</p>
        ${texBlock("σ_{θ}(a) = p\\,\\frac{a^{2} + b^{2}}{b^{2} - a^{2}},")}
        <p>${tex(`${n(hoopStress(inp("a")))}\\text{ MPa}`)} for
        ${tex(`a = ${inp("a")}`)}&nbsp;mm, ${tex(`b = ${inp("b")}`)}&nbsp;mm
        and ${tex(`p = ${inp("p")}`)}&nbsp;MPa, and falls to
        ${tex(`${n(hoopStress(inp("b")))}\\text{ MPa}`)} at the outer
        surface. Neither stress depends on ${tex("E")} or ${tex("ν")}; in
        plane strain the axial stress ${tex("σ_{zz} = ν(σ_{r} + σ_{θ})")}
        keeps the cylinder from lengthening. The
        <a href="${THEORY}">Theory Guide</a> derives the plane-strain model
        from 3D elasticity.</p>`,
  model: ({ row, tex, inp }) => `
        <p>The section is symmetric about ${tex("x = 0")} and
        ${tex("y = 0")}, so the model keeps a quarter of a cylinder
        ${inp("L")}&nbsp;mm long. Its body is made 2D (plane strain) on the
        cut plane ${tex(`z = ${inp("L") / 2}`)}&nbsp;mm through its middle:
        the section is the quarter ring, and the depth the app measures from
        the part, ${inp("L")}&nbsp;mm, prefills the body's depth.</p>
        <p>The supports and the load are picked on the part's faces and act
        on the edges where the cut plane meets them: ${tex("u_{x}")} held on
        ${tex("x = 0")}, ${tex("u_{y}")} on ${tex("y = 0")}, and the pressure
        ${tex("p")} on the bore, which pushes into the wall, so it is entered
        as positive.</p>
        <p>Netgen meshes the section with
        ${row.mesh.elements.toLocaleString("en-US")} quadratic triangles at a
        ${row.mesh.maxElementSize}&nbsp;mm maximum element size. Each
        triangle's stress is recovered at its corners and averaged over the
        triangles that meet at a node; a probe placed at the bore on
        ${tex("y = 0")} reads ${tex("σ_{yy}")}, which there is the hoop
        stress.</p>`,
  discussion: ({ row, pct, pctAbs, url, study }) => {
    const p2 = seriesErrors(study, 2);
    const p1 = seriesErrors(study, 1);
    return `
        <p>KoFEM's hoop stress at the bore differs from Lamé's by
        ${pct(row.errPct)}. In the convergence study quadratic triangles
        approach it from below, from ${pctAbs(Math.abs(p2[0]), 2)} on the
        coarsest mesh to ${pctAbs(Math.abs(p2.at(-1)), 2)} on this one, a
        quarter of the error each time the elements halve. Linear triangles
        read ${pctAbs(Math.abs(p1.at(-1)), 1)} low on the same mesh: the hoop
        stress falls across the wall, and a constant stress per triangle
        cannot follow it to the bore. The band is ±${row.tolPct}&nbsp;%.</p>
        <p>The <a href="${url("tie-lame-cylinder")}">tied cylinder</a> page
        solves a cylinder in 3D, built from two rings tied across a gap.</p>`;
  },
  references: [REF.lame, REF.timoshenkoGoodier],
};
