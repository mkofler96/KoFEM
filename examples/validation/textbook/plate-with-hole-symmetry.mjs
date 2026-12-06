// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Page text: the strip with a hole solved whole and as a quarter
// (examples/gallery/generate-plate-with-hole-symmetry.mjs, KOF-427).

import { offCentrePullFigure, symmetryStripFigure } from "../lib/figures.mjs";
import { REF } from "./refs.mjs";

const THEORY = "/theory/numerical-methods/symmetry/";

const model = (row, id) => {
  const m = row.models[id];
  if (!m)
    throw new Error(
      `plate-with-hole-symmetry: the record has no model "${id}"`,
    );
  return m;
};
const pctOf = (value, reference) => (100 * (value - reference)) / reference;
const signed = (x, digits) =>
  `${x < 0 ? "−" : "+"}${Math.abs(x).toFixed(digits)}&nbsp;%`;
const int = (x) => x.toLocaleString("en-US");
const seconds = (s) => `${s.toFixed(1)}&nbsp;s`;

function pointRows(points, num) {
  return points
    .map(
      (p) =>
        `<tr><th scope="row">${p.label}, ${p.component}</th><td>${num(p.full)}&nbsp;mm</td><td>${num(p.quarter)}&nbsp;mm</td><td>${signed(pctOf(p.quarter, p.full), 2)}</td></tr>`,
    )
    .join("\n          ");
}

export default {
  searchTitle: "Symmetry in FEM: full model vs quarter model",
  description:
    "A plate with a hole solved whole and as a quarter with symmetry supports in KoFEM: the same peak stress and displacements with a quarter of the unknowns, and the error when the load breaks the symmetry.",
  figure: () => symmetryStripFigure(),
  intro: () => `
        <p>A part that is symmetric, under symmetric loads and supports,
        deforms symmetrically, so a quarter of it holds the whole answer. This
        example solves one strip with a hole twice, whole and as a quarter
        with <a href="${THEORY}">symmetry supports</a>, and compares them. It
        then pulls the strip off-centre, which breaks the symmetry, and shows
        what the quarter gets wrong. The model opens as the quarter.</p>`,
  theoryTitle: "Why the quarter is exact",
  theory: ({ tex }) => `
        <p>The strip is a mirror image of itself about ${tex("x = 0")} and about
        ${tex("y = 0")}, and so are its material and the centred pull. Its
        displacement is then mirrored too: on ${tex("x = 0")} the displacement
        ${tex("u_x")} is zero and ${tex("u_y, u_z")} are free, on ${tex("y = 0")}
        ${tex("u_y")} is zero. A support holding only Ux on the cut
        ${tex("x = 0")} and only Uy on the cut ${tex("y = 0")} gives the quarter
        exactly these conditions, so it solves the same problem as the whole
        strip, not an approximation of it
        (<a href="${THEORY}#mirror-plane">Symmetry conditions</a>).</p>
        <p>Neither plane holds the plate in ${tex("z")}. Both models are held
        there on the bottom face, which keeps them the same problem. The whole
        strip has no cut to hold it in its plane, so small pads of width
        ${tex("d")} take its rigid-body motion where the symmetric solution
        hardly moves: Ux across ${tex("x = 0")} on the long edges, Uy at the
        middle of each end. Under the centred pull they carry no net force.
        Over their width they do hold a little strain that the planes leave
        free, which is why they are kept narrow.</p>
        <p>The quarter carries its share of the pull, ${tex("σ b t")} on its
        one end, a quarter of the whole strip's ${tex("2 σ \\cdot 2 b t")} over
        two ends.</p>`,
  model: ({ row }) => {
    const full = model(row, "full");
    const quarter = model(row, "quarter");
    return `
        <p>Both models are meshed with the same settings, so the elements
        at the hole have the same size. They are separate Netgen meshes, so
        the nodes at the hole do not sit in the same places:</p>
        <div class="table-wrap">
          <table class="spec">
            <tr><th scope="row"></th><td><strong>Whole strip</strong></td><td><strong>Quarter</strong></td></tr>
            <tr><th scope="row">Elements</th><td>${int(full.elements)}</td><td>${int(quarter.elements)}</td></tr>
            <tr><th scope="row">Degrees of freedom</th><td>${int(full.dofs)}</td><td>${int(quarter.dofs)}</td></tr>
            <tr><th scope="row">Solve time</th><td>${seconds(full.solveSeconds)}</td><td>${seconds(quarter.solveSeconds)}</td></tr>
          </table>
        </div>
        <p>The solve time is that of the solve alone, without meshing, on the
        machine that generated this page, with the app's WebAssembly solver.
        It varies from run to run; the ratio is the point.</p>`;
  },
  results: ({ row, num, tex }) => {
    const full = model(row, "full");
    const quarter = model(row, "quarter");
    const { ktPct, displacementPct } = row.tolerance;
    return `
      <p>Centred pull. Displacements at points both models share, on the top
      face: the hole edge on the load axis ${tex("(a, 0, t)")}, the hole crown
      ${tex("(0, a, t)")} and the end corner ${tex("(L, b, t)")}.</p>
      <div class="table-wrap">
        <table class="spec">
          <tr><th scope="row"></th><td><strong>Whole strip</strong></td><td><strong>Quarter</strong></td><td><strong>Difference</strong></td></tr>
          <tr><th scope="row">${tex("K_{\\mathrm{t}}")}</th><td>${num(full.kt)}</td><td><strong>${num(quarter.kt)}</strong></td><td>${signed(pctOf(quarter.kt, full.kt), 2)}</td></tr>
          ${pointRows(row.points, num)}
        </table>
      </div>
      <p>Tolerances: ${ktPct}&nbsp;% on ${tex("K_{\\mathrm{t}}")}, ${displacementPct}&nbsp;% on a
      displacement. The two models are different meshes, so they agree to
      the discretisation error, not to round-off. ${tex("K_{\\mathrm{t}}")} is the
      largest nodal stress on the hole, the most mesh-sensitive number there
      is: at this element size it reads about 2&nbsp;% above its converged
      value (the <a href="/examples/plate-with-hole/">plate with a hole</a>
      mesh study), and where the nodes fall moves it by a fraction of that.
      A displacement sums the strain along the whole strip and converges much
      faster; ${displacementPct}&nbsp;% also covers the small strain the
      whole strip's pads hold.</p>
      <p>The whole strip reads ${tex("K_{\\mathrm{t}}")} ${num(full.ktUpper)} on the
      upper half of the hole and ${num(full.ktLower)} on the lower half: the
      same mesh-sized scatter, inside one model.</p>`;
  },
  discussion: ({ row, num, tex }) => {
    const full = model(row, "full");
    const quarter = model(row, "quarter");
    const offFull = model(row, "full-off-centre");
    const offQuarter = model(row, "quarter-off-centre");
    const dofRatio = full.dofs / quarter.dofs;
    const timeRatio = full.solveSeconds / quarter.solveSeconds;
    const offErr = pctOf(offQuarter.kt, offFull.kt);
    const halfForceErr = pctOf(quarter.kt, offFull.kt);
    const crown = row.offCentrePoints.find(
      (p) => p.label === "Hole crown" && p.component === "Uy",
    );
    if (!crown)
      throw new Error(
        "plate-with-hole-symmetry: no hole crown Uy in the record",
      );
    if (!(offFull.ktUpper > offFull.ktLower))
      throw new Error(
        "plate-with-hole-symmetry: the page says the off-centre pull peaks on the upper half of the hole; it does not",
      );
    return `
        <p>The quarter reads the whole strip's peak stress and displacements
        within the tolerances with ${dofRatio.toFixed(1)} times fewer
        unknowns, and solves ${timeRatio.toFixed(1)} times faster. Memory
        scales with the unknowns too. On a model that only just fits, symmetry
        is the difference between a solve and none.</p>
        <h3 id="off-centre">A load that breaks the symmetry</h3>
        <figure class="diagram">
          ${offCentrePullFigure()}
          <figcaption>The off-centre pull: the same total force on each end's
          upper half, a traction of 2σ there. Sketch, not to scale.</figcaption>
        </figure>
        <p>Pull the same total force through the upper half of each end only.
        The strip is still symmetric about ${tex("x = 0")}, but no longer about
        ${tex("y = 0")}: the off-centre pull is a centred one plus an in-plane
        bending moment, and the strip bends. A quarter cut from it carries
        2σ on its end, the traction its face sees. Its symmetry support on
        ${tex("y = 0")} mirrors that load onto the lower half, where there is
        none, and holds the bending that should happen there.</p>
        <div class="table-wrap">
          <table class="spec">
            <tr><th scope="row"></th><td><strong>Whole strip</strong></td><td><strong>Quarter</strong></td><td><strong>Difference</strong></td></tr>
            <tr><th scope="row">${tex("K_{\\mathrm{t}}")}, upper half of the hole</th><td>${num(offFull.ktUpper)}</td><td>${num(offQuarter.ktUpper)}</td><td>${signed(pctOf(offQuarter.ktUpper, offFull.ktUpper), 0)}</td></tr>
            <tr><th scope="row">${tex("K_{\\mathrm{t}}")}, lower half of the hole</th><td>${num(offFull.ktLower)}</td><td>${num(offQuarter.ktLower)} (mirror)</td><td>${signed(pctOf(offQuarter.ktLower, offFull.ktLower), 0)}</td></tr>
            ${pointRows(row.offCentrePoints, num)}
          </table>
        </div>
        <p>The quarter's peak is ${signed(offErr, 0)} off, and its
        displacements are not even of the right shape: the whole strip's hole
        crown moves ${num(crown.full)}&nbsp;mm sideways as the strip bends,
        the quarter's ${num(crown.quarter)}&nbsp;mm. Giving the quarter a
        quarter of the total force instead does not help: it then solves the
        centred pull, ${tex("K_{\\mathrm{t}}")} ${num(quarter.kt)}, ${signed(halfForceErr, 0)}
        against the true peak, and errs on the unsafe side. No load on a
        quarter gives this answer; the strip needs its whole model, or a half
        cut only at ${tex("x = 0")}, about which it is still symmetric.</p>
        <p>Nothing in the solve warns about this: a symmetric model under any
        load converges to a smooth, plausible field. Check that geometry,
        material, supports and loads are all symmetric before cutting, and
        see <a href="${THEORY}#when-not">when symmetry does not apply</a> for
        the other cases.</p>`;
  },
  references: [REF.howland, REF.peterson, REF.cmpw],
};
