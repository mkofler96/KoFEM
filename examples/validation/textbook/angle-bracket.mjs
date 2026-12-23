// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Page text: the angle bracket, two ways to mesh its fillet and its arms as
// beams (examples/gallery/generate-angle-bracket.mjs). Its files are in the example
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
    "An angle bracket with a 1 mm fillet, modelled three ways in KoFEM: refining the fillet's face, splitting the junction into a region of its own, or making the arms beams. Runs in your browser.",
  intro: () => `
        <p>A stress concentration needs small elements where the stress
        peaks, and only there. This bracket has a 1&nbsp;mm fillet in its
        inner corner, where the bending stress peaks. KoFEM offers two ways to
        put small elements there: a size on the fillet's face, or a region of
        its own for the whole junction. Or the arms, which only bend, become
        beams and only the corner stays solid. The model opens with the
        fillet refined.</p>`,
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
    const beams = byId(row, "beam-arms");
    return `
        <p>The bracket is a STEP file in the example dataset. The two solid
        meshes start from 5&nbsp;mm quadratic tetrahedra and differ only in
        where they are fine. The third model keeps the corner solid and
        makes each arm a row of
        <a href="/theory/beams/formulation/">beam elements</a> on its axis,
        joined to the corner's faces:</p>
        <div class="table-wrap">
          <table class="spec">
            <tr><th scope="row">Fillet refined</th><td>${refined.strategy} ${refined.elements.toLocaleString("en-US")} elements.</td></tr>
            <tr><th scope="row">Junction region</th><td>${regions.strategy} ${regions.elements.toLocaleString("en-US")} elements.</td></tr>
            <tr><th scope="row">Beam arms</th><td>${beams.strategy} ${beams.elements.toLocaleString("en-US")} elements.</td></tr>
          </table>
        </div>
        <p>All three are in the <a href="${DATASET}/tree/main/simulations/winkel">dataset</a>,
        ready to open in KoFEM.</p>`;
  },
  results: ({ row, num }) => {
    const refined = byId(row, "fillet-refinement");
    const regions = byId(row, "junction-regions");
    const beams = byId(row, "beam-arms");
    const all = [refined, regions, beams];
    const cells = (value) => all.map((s) => `<td>${value(s)}</td>`).join("");
    const int = (n) => n.toLocaleString("en-US");
    return `
      <div class="table-wrap">
        <table class="spec">
          <tr><th scope="row"></th><td><strong>Fillet refined</strong></td><td><strong>Junction region</strong></td><td><strong>Beam arms</strong></td></tr>
          <tr><th scope="row">Elements</th>${cells((s) => int(s.elements))}</tr>
          <tr><th scope="row">Unknowns</th>${cells((s) => int(s.dofs))}</tr>
          <tr><th scope="row">Fillet peak von Mises</th>${cells((s) => `${num(s.peakVonMises)}&nbsp;MPa`)}</tr>
          <tr><th scope="row">Top displacement</th>${cells((s) => `${num(s.displacement)}&nbsp;mm`)}</tr>
          <tr><th scope="row">Beam theory</th><td colspan="3">${num(row.handCheck.value)}&nbsp;mm</td></tr>
        </table>
      </div>`;
  },
  discussion: ({ row }) => {
    const refined = byId(row, "fillet-refinement");
    const regions = byId(row, "junction-regions");
    const shortfall = (1 - regions.peakVonMises / refined.peakVonMises) * 100;
    const offHand = (1 - refined.displacement / row.handCheck.value) * 100;
    const beams = byId(row, "beam-arms");
    const beamShift = (beams.displacement / refined.displacement - 1) * 100;
    const beamPeakShift = (beams.peakVonMises / refined.peakVonMises - 1) * 100;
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
        it.</p>
        <p>With the arms as beams and the corner as quadratic tetrahedra,
        the top moves within ${Math.abs(beamShift).toFixed(2)}&nbsp;% of the
        fillet-refined bracket with
        ${(refined.elements / beams.elements).toFixed(1)} times fewer
        elements (${beams.elements.toLocaleString("en-US")} against
        ${refined.elements.toLocaleString("en-US")}), and the fillet's peak
        reads ${beams.peakVonMises.toFixed(1)}&nbsp;MPa against
        ${refined.peakVonMises.toFixed(1)}&nbsp;MPa
        (${beamPeakShift >= 0 ? "+" : "−"}${Math.abs(beamPeakShift).toFixed(1)}&nbsp;%).
        The peak stays in the solid corner, where it belongs: a beam's stress
        comes from its section forces and cannot show a concentration at a
        joint.</p>`;
  },
  references: [
    "W. D. Pilkey, D. F. Pilkey, <cite>Peterson's Stress Concentration Factors</cite>, 3rd ed., Wiley, 2008.",
  ],
};
