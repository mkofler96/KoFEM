// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Page text: the bimetallic strip, steel bonded to brass and heated
// (cases/bimetallic-strip.mjs), against Timoshenko's bi-metal curvature.

import { bimetalFigure } from "../lib/figures.mjs";
import { bimetalCurvature } from "../cases/bimetallic-strip.mjs";
import { REF } from "./refs.mjs";

// α is listed in 10⁻⁶ /°C (cases/bimetallic-strip.mjs).
const PER_MILLION = 1e-6;

/** The strip's constants from the case inputs: κ, δ and the stiffness ratio n. */
export function strip(inp) {
  const t = inp("t"),
    L = inp("L"),
    dT = inp("ΔT");
  const E1 = inp("E₁"),
    E2 = inp("E₂");
  const alpha1 = inp("α₁") * PER_MILLION,
    alpha2 = inp("α₂") * PER_MILLION;
  const kappa = bimetalCurvature({ t1: t, t2: t, E1, E2, alpha1, alpha2, dT });
  return {
    t,
    L,
    dT,
    n: E1 / E2,
    misfit: (alpha2 - alpha1) * dT,
    kappa,
    delta: (-kappa * L * L) / 2,
  };
}

export default {
  description:
    "A steel–brass bimetallic strip, clamped and heated: two materials in one body, bent by their different thermal expansion, against Timoshenko's bi-metal curvature.",
  figure: () => bimetalFigure(),
  intro: () => `
        <p>A strip of brass bonded to a strip of steel, the element of many
        thermostats. Heated, the brass would grow more than the steel; bonded
        to it, it cannot, and the pair bends towards the steel. The model is
        one body in two regions, each of its own material, so this example
        tests that every region carries its own stiffness and expansion
        coefficient into the solve, and that the two share their interface.
        Press Run, and the Results panel compares the tip deflection with
        Timoshenko's formula.</p>`,
  theoryTitle: "Timoshenko's bi-metal analysis",
  theory: ({ tex, texBlock, n, inp }) => {
    const k = strip(inp);
    return `
        <p>Take the steel layer 1 and the brass layer 2, of thicknesses
        ${tex("t_{1}")} and ${tex("t_{2}")}. Free, a temperature change
        ${tex("ΔT")} would stretch them by ${tex("α_{1} ΔT")} and
        ${tex("α_{2} ΔT")}; bonded, the difference, the misfit strain</p>
        ${texBlock("Δε = (α_{2} - α_{1}) ΔT,")}
        <p>is taken up by a force that stretches one layer and compresses the
        other, and by a uniform bending of both. Timoshenko balanced that
        force's moment against the bending stiffness of the two layers, each
        in uniaxial stress with plane cross-sections, and found the
        curvature</p>
        ${texBlock("κ = \\frac{6 Δε (1 + m)^{2}}{h \\left(3 (1 + m)^{2} + (1 + m n) \\left(m^{2} + \\frac{1}{m n}\\right)\\right)}, \\; m = \\frac{t_{1}}{t_{2}}, \\; n = \\frac{E_{1}}{E_{2}}, \\; h = t_{1} + t_{2}.")}
        <p>Neither the load nor the clamp enters it: away from the clamp the
        strip bends into a circular arc. For two layers of one thickness
        ${tex("t")}, ${tex("m = 1")} and it reads</p>
        ${texBlock("κ = \\frac{12 Δε}{t \\left(n + 14 + \\frac{1}{n}\\right)}.")}
        <p>Clamped at ${tex("x = 0")}, the arc leaves the clamp level, and for
        small rotations its free end moves by</p>
        ${texBlock("δ = -\\frac{κ L^{2}}{2}")}
        <p>in ${tex("y")}, towards the steel. Here
        ${tex(`n = ${n(k.n)}`)}, ${tex(`Δε = ${n(k.misfit)}`)},
        ${tex(`κ = ${n(k.kappa)}\\text{ mm}^{-1}`)} and
        ${tex(`δ = ${n(k.delta)}\\text{ mm}`)}.</p>`;
  },
  model: ({ row, inp, tex }) => `
        <p>The strip is one block in the STEP file a user imports, split into
        two bodies at the interface. The pieces of a split body stay regions
        of it, bonded at the cut: Netgen meshes the cut face once, so the two
        layers share its nodes. The block is steel, and the upper region is
        given brass in its Material field. The clamp is the two end faces at
        ${tex("x = 0")}, the temperature change a uniform
        ΔT&nbsp;=&nbsp;${inp("ΔT")}&nbsp;°C. The mesh has a
        ${row.mesh.maxElementSize}&nbsp;mm maximum element size, two quadratic
        tetrahedra through each ${inp("t")}&nbsp;mm layer, which bend without
        locking. The deflection is the mean ${tex("u_{y}")} of both end
        faces at ${tex("x = L")}, which is what the app's hand check
        reads.</p>`,
  discussion: ({ row, pct, n, tex, inp }) => {
    const k = strip(inp);
    const kappaFe = (-2 * row.fe) / k.L ** 2;
    return `
        <p>KoFEM's tip deflection is ${pct(row.errPct)} from Timoshenko's.
        Read back through ${tex("κ = -2 δ / L^{2}")}, the solved strip's
        curvature is ${tex(`${n(kappaFe)}\\text{ mm}^{-1}`)} against
        ${tex(`${n(k.kappa)}\\text{ mm}^{-1}`)}, the same difference: the
        arc is uniform, as the theory says.</p>
        <p>The difference is the model, not the mesh, which the convergence
        study shows settled. Timoshenko's layers are in uniaxial stress. In
        the solid, the brass would also grow more than the steel across the
        width and through the thickness, and its Poisson's ratio differs, so
        the bond sets up stresses in those directions too, and the clamp
        holds the end face's own growth. The solid strip deflects slightly
        more than the beam. The difference grows with the width, as a wide
        strip starts to bend as a plate, which is why this strip is as wide
        as it is thick. The ±${row.tolPct}&nbsp;% band holds that model
        difference with room to spare. A material mistake leaves it: with
        one stiffness for both layers the deflection moves by
        ${pct(((k.n + 14 + 1 / k.n) / 16 - 1) * 100)}, without the brass's
        expansion coefficient the strip does not bend, and with the materials
        swapped it bends the other way.</p>`;
  },
  references: [
    REF.timoshenko1925,
    REF.doitpomsBimetal,
    REF.cdaC26000,
    REF.sciSteel,
    REF.schoeberl,
  ],
};
