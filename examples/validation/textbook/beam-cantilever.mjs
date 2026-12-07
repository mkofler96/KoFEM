// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Page text of the beam cantilevers (lib/beam-cantilever.mjs, KOF-553): the
// rectangular section and the I-section share it.

import { beamCantileverFigure } from "../lib/figures.mjs";
import { REF } from "./refs.mjs";

const THEORY = "/theory/beams/formulation/";

/** The published check of `row` named `key` (lib/beam-cantilever.mjs). */
const checkOf = (row, key) => {
  const check = row.checks?.find((c) => c.key === key);
  if (!check) throw new Error(`${row.id}: no published check "${key}"`);
  return check;
};

/**
 * @param {{ section: "rectangle" | "i", sectionName: string, kappa: string,
 *   other: string }} spec
 */
export function beamCantileverPage({ section, sectionName, kappa, other }) {
  return {
    description: `A cantilever of ${sectionName} modelled with KoFEM's Timoshenko beam elements: tip deflection, clamp moment and extreme-fibre stress against beam theory.`,
    figure: () => beamCantileverFigure({ section }),
    intro: ({ url }) => `
        <p>A straight prismatic region can be solved as a beam: KoFEM puts
        beam elements on its centroidal axis and computes the section's
        stiffness from the CAD face. This cantilever of ${sectionName} checks
        the beam against Timoshenko beam theory: the deflection, the moment
        at the clamp and the stress in the extreme fibre. Its companion is
        the <a href="${url(other)}">other section</a>; the method is on the
        Theory Guide page <a href="${THEORY}">Beams</a>.</p>`,
    theory: ({ tex, texBlock }) => `
        <p>The beam of length ${tex("L")} is clamped at ${tex("z = 0")}. Its
        free end carries a solid cap of length ${tex("c")}, loaded by
        ${tex("P")} on its end face. Whatever the cap does, equilibrium hands
        the beam end the shear force ${tex("P")} and the moment
        ${tex("P c")}. A Timoshenko beam under these end loads deflects at
        ${tex("z = L")} by</p>
        ${texBlock("δ = -\\left[\\frac{P L^{3}}{3 E I} + \\frac{P c L^{2}}{2 E I} + \\frac{P L}{κ G A}\\right],")}
        <p>the last term from shear, with ${tex("G = E / (2(1 + ν))")} and
        Cowper's shear coefficient ${tex(kappa)}. The clamp takes
        ${tex("M = P (L + c)")}, and the extreme fibre there carries
        ${tex("σ = M e / I")}, ${tex("e")} its distance from the centroid.</p>`,
    model: ({ row, tex }) => `
        <p>The STEP file is one prism of the section, ${tex("L + c")} long.
        The split tool cuts it at ${tex("z = L")} into two regions; the
        first is set to <strong>Beam</strong>, the cap stays
        <strong>Solid</strong>. Meshing puts ${row.mesh.beamElements}
        two-node beam elements on the beam's axis and meshes the cap with
        ${row.mesh.tetrahedra} linear tetrahedra. The beam end joins the
        cap's face through a distributing coupling. The clamp picked on the
        beam's end face holds its end node in translation and rotation. The
        app models beams only together with solids, which is why the load
        enters through the cap.</p>
        <p>The section's area, second moments, torsion constant and shear
        areas come from a triangle mesh of the end face. Area and second
        moment are exact for a polygon; the shear area comes from the
        section's shear functions.</p>`,
    discussion: ({ row, pct, pctSmall, tex }) => {
      const deflection = checkOf(row, "deflection");
      const moment = checkOf(row, "clampMoment");
      const stress = checkOf(row, "fibreStress");
      const shearArea = checkOf(row, "shearArea");
      return `
        <p>The deflection differs from beam theory with Cowper's shear
        coefficient by ${pct(row.errPct)}. All of it is the shear area:
        KoFEM's, from the section's shear functions, differs from Cowper's
        ${tex("κ A")} by ${pct(shearArea.errPct)}, and the shear term is a
        small part of ${tex("δ")}. With KoFEM's own shear area in the
        formula, the deflection differs by ${pctSmall(deflection.errPct)},
        the clamp moment by ${pctSmall(moment.errPct)} and the
        extreme-fibre stress by ${pctSmall(stress.errPct)}: solver
        precision. The element interpolates
        the exact Timoshenko solution, so the number of beam elements does
        not change these results.</p>
        <p>The beam stresses are those of beam theory. Where the beam meets
        the cap, the real part has a local stress concentration that the
        beam cannot show; keep such joints solid, as the
        <a href="/examples/angle-bracket/">angle bracket</a> does with its
        corner.</p>`;
    },
    references: [REF.felippaIfem, REF.cowper, REF.sectionproperties, REF.gere],
  };
}
