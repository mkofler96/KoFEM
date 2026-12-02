// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Page text: the cantilever whose clamped half is a solid and whose free half
// is a shell (cases/mixed-cantilever.mjs), with its convergence study.

import { mixedCantileverFigure } from "../lib/figures.mjs";
import { REF } from "./refs.mjs";

/** The study's points, coarsest first. */
const studyPoints = (study) => {
  const [series] = study.series;
  if (!series || study.series.length !== 1)
    throw new Error("mixed-cantilever study must have one series");
  return series.points;
};

export default {
  description:
    "A cantilever whose clamped half is a solid and whose free half is a shell: the shell–solid joint carrying shear and bending, against Euler–Bernoulli theory, with a mesh-convergence study.",
  figure: () => mixedCantileverFigure(),
  intro: ({ url }) => `
        <p>A thin part is cheaper and often more accurate as a shell, but
        where it meets a thick one the model needs a joint: the shell's edge
        has to pass its forces and moments into the solid's face. This strip
        is the simplest such model, the
        <a href="${url("cantilever-beam")}">cantilever</a> as a strip in two
        bodies, the clamped half meshed as a solid and the free half as a
        shell. The joint at mid-span carries the full shear force and half
        the clamp's bending moment, and the answer is known.</p>`,
  theory: ({ tex, texBlock, n, inp }) => {
    const [b, t] = inp("b × t");
    const I = (b * t ** 3) / 12;
    const delta = (inp("P") * inp("L") ** 3) / (3 * inp("E") * I);
    return `
        <p>Beam theory does not care which element type each half has: the
        strip is one beam of span ${tex("L")}, clamped at ${tex("x = 0")},
        with the bending moment ${tex("M(x) = -P\\,(L - x)")}. The tip
        deflects by</p>
        ${texBlock("δ = -\\frac{P L^{3}}{3 E I}, \\quad I = \\frac{b t^{3}}{12},")}
        <p>here ${tex(`I = ${n(I)}\\text{ mm}^4`)} and
        ${tex(`δ = ${n(-delta)}\\text{ mm}`)}. At the joint, ${tex("x = L/2")},
        the section carries the shear force ${tex("P")} and the moment
        ${tex("P L / 2")}. Of the tip deflection, the unit-load integral
        ${tex("\\int M\\,m\\,\\mathrm{d}x / (E I)")} over the clamped half
        gives ${tex("7/8")}, and over the free half ${tex("1/8")}: the solid
        half sets most of the answer, and the shell half moves with the
        slope it hands over at the joint.</p>`;
  },
  model: ({ row, inp }) => {
    const t = inp("b × t")[1];
    return `
        <p>The two halves are separate solids in one STEP file. The free one
        is set to Shell in its Body panel; the app meshes it on its
        mid-surface with flat triangles (bending by the discrete Kirchhoff
        triangle) and measures its thickness, ${t}&nbsp;mm, from the CAD
        faces. The clamped one stays Solid and is meshed with tetrahedra. Both
        are linear: a shell facet, and a tetrahedron joined to one, has
        corner nodes only. Netgen meshes both at a
        ${row.mesh.maxElementSize}&nbsp;mm maximum element size, about
        ${Math.round(t / row.mesh.maxElementSize)} tetrahedra through the
        thickness.</p>
        <p>The joint is made by the app, from where the bodies meet: every
        node of the solid's face at mid-span follows the shell's edge, as a
        point rigidly attached to the edge at the place it faces, so that
        section stays plane and turns with the shell (a rigid multi-point
        constraint). The clamp is the solid's end face; the load is a force
        on the free end, which on the shell is an edge, picked with Edge
        selection. The read-out is the vertical displacement of the free
        end's corner on the mid-surface.</p>`;
  },
  discussion: ({ row, pct, study }) => {
    const points = studyPoints(study);
    const coarse = points[0];
    const fine = points[points.length - 1];
    return `
        <p>KoFEM's tip deflection differs from Euler–Bernoulli theory by
        ${pct(row.errPct)}, within the ±${row.tolPct}&nbsp;% band. The
        convergence study refines the whole model: from
        ${pct(coarse.errPct)} at ${coarse.maxElementSize}&nbsp;mm the error
        falls to ${pct(fine.errPct)} at ${fine.maxElementSize}&nbsp;mm, always
        too stiff.</p>
        <p>What remains is the solid half, not the joint. Linear tetrahedra
        <em>lock</em> in bending: a straight-edged element can only bend by
        also shearing, and the spurious shear makes the mesh too stiff
        until many elements span the thickness, as the all-solid cantilever's
        linear series shows. The solid half carries seven eighths of the tip
        deflection, so its locking sets the error. A joint that let the
        shell turn freely would make the strip a mechanism, and one that
        failed to pass the slope on would leave the free half pointing the
        wrong way; either would move the tip by far more than the band.</p>`;
  },
  references: [REF.gere, REF.batoz, REF.luRelaxedMpc, REF.hughes],
};
