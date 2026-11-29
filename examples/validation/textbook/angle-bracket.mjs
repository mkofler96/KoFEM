// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Page text: the angle bracket, two ways to mesh its fillet
// (examples/gallery/generate-angle-bracket.mjs). Its files are in the example
// dataset (examples/README.md).

import { angleBracketFigure } from "../lib/figures.mjs";

const DATASET = "https://huggingface.co/datasets/mkofler96/kofem-examples";

const byId = (row, id) => {
  const s = row.strategies.find((x) => x.id === id);
  if (!s) throw new Error(`angle-bracket: the record has no strategy "${id}"`);
  return s;
};

export default {
  searchTitle: "Meshing a fillet: face refinement or a mesh region",
  description:
    "An angle bracket with a 1 mm fillet, meshed two ways in KoFEM: refining the fillet's face, or splitting the junction into a region of its own. Runs in your browser.",
  intro: () => `
        <p>A stress concentration needs small elements where the stress
        peaks, and only there. This bracket has a 1&nbsp;mm fillet in its
        inner corner, where the bending stress peaks. KoFEM offers two ways to
        put small elements there: a size on the fillet's face, or a region of
        its own for the whole junction. The model opens with the fillet
        refined.</p>`,
  figure: () => angleBracketFigure(),
  theoryTitle: "The hand check",
  theory: ({ tex, texBlock, row }) => `
        <p>Beam theory gives the top's displacement along the load. The
        upright bends as a cantilever, and the bottom arm, under the constant
        moment ${tex("F L")}, turns the corner by ${tex("F L^{2} / (E I)")},
        which swings the top by that angle times ${tex("L")}. On the arms'
        centre lines, ${tex("L = 95\\text{ mm}")}:</p>
        ${texBlock(`u = -\\frac{4}{3} \\frac{F L^{3}}{E I} = ${row.handCheck.value.toFixed(3)}\\text{ mm}, \\quad I = \\frac{a^{4}}{12}.`)}
        <p>It ignores the corner itself and shear, so it is a check on the
        setup, not a reference. It says nothing about the peak stress in the
        fillet, which is what the meshes differ in.</p>`,
  model: ({ row }) => {
    const refined = byId(row, "fillet-refinement");
    const regions = byId(row, "junction-regions");
    return `
        <p>The bracket is a STEP file in the example dataset. Both meshes
        start from 5&nbsp;mm quadratic tetrahedra and differ only in where
        they are fine:</p>
        <div class="table-wrap">
          <table class="spec">
            <tr><th scope="row">Fillet refined</th><td>${refined.strategy} ${refined.elements.toLocaleString("en-US")} elements.</td></tr>
            <tr><th scope="row">Junction region</th><td>${regions.strategy} ${regions.elements.toLocaleString("en-US")} elements.</td></tr>
          </table>
        </div>
        <p>Both are in the <a href="${DATASET}/tree/main/simulations/winkel">dataset</a>,
        ready to open in KoFEM.</p>`;
  },
  results: ({ row, num }) => {
    const refined = byId(row, "fillet-refinement");
    const regions = byId(row, "junction-regions");
    return `
      <div class="table-wrap">
        <table class="spec">
          <tr><th scope="row"></th><td><strong>Fillet refined</strong></td><td><strong>Junction region</strong></td></tr>
          <tr><th scope="row">Elements</th><td>${refined.elements.toLocaleString("en-US")}</td><td>${regions.elements.toLocaleString("en-US")}</td></tr>
          <tr><th scope="row">Peak von Mises on the fillet</th><td><strong>${num(refined.peakVonMises)}&nbsp;MPa</strong></td><td>${num(regions.peakVonMises)}&nbsp;MPa</td></tr>
          <tr><th scope="row">Top displacement along the load</th><td>${num(refined.displacement)}&nbsp;mm</td><td>${num(regions.displacement)}&nbsp;mm</td></tr>
          <tr><th scope="row">Beam theory</th><td colspan="2">${num(row.handCheck.value)}&nbsp;mm</td></tr>
        </table>
      </div>`;
  },
  discussion: ({ row }) => {
    const refined = byId(row, "fillet-refinement");
    const regions = byId(row, "junction-regions");
    const shortfall = (1 - regions.peakVonMises / refined.peakVonMises) * 100;
    const offHand = (1 - refined.displacement / row.handCheck.value) * 100;
    return `
        <p>Both meshes agree on the displacement, within
        ${offHand.toFixed(0)}&nbsp;% of beam theory: stiffness is a global
        quantity, and a coarse corner barely changes it. The peak stress is
        not. With 1&nbsp;mm elements the junction region puts about one
        element across the 1&nbsp;mm fillet and reads the peak
        ${shortfall.toFixed(0)}&nbsp;% low. Refining the fillet's face to
        0.2&nbsp;mm resolves it with about as many elements in total.</p>
        <p>A region pays off when a whole volume needs one size, for example
        a junction with several fillets, or to keep the fine mesh from
        spilling into the arms. To resolve one small radius, refine its face.
        A peak stress is only a result once a finer mesh no longer moves
        it.</p>`;
  },
  references: [
    "W. D. Pilkey, D. F. Pilkey, <cite>Peterson's Stress Concentration Factors</cite>, 3rd ed., Wiley, 2008.",
  ],
};
