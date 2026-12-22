// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Sources: CHANGELOG [0.1.0].
export default {
  version: "0.1.0",
  date: "2026-07-05",
  // Tagged before CHANGELOG.md existed.
  changelogTag: "v0.4.0",
  summary:
    "The first release: import a STEP or IGES part, mesh it with tetrahedra and solve a linear-elastic solid in the browser.",
  notes: [],
  body: `
    <h2 id="solid-pipeline">From CAD to stress in the browser</h2>
    <p>KoFEM imports STEP and IGES files, sews loose IGES surfaces into solids
and heals the CAD before meshing. It meshes the part with linear or quadratic
tetrahedra and solves a <a href="/theory/solid-mechanics/linear-elasticity/">linear-elastic</a>
solid, all in the browser. Units are N, mm and MPa throughout.</p>

    <h2 id="loads-and-supports">Loads and supports</h2>
    <p>Forces and moments by component, pressure applied as work-equivalent
surface tractions, fixed supports and prescribed displacements.</p>

    <h2 id="checked">Checked, not just plausible</h2>
    <p>The first validation cases, including <a href="/examples/beam-torsion/">beam torsion</a>,
shipped with the release. A solve that does not converge, a missing or invalid
material, and a zero or non-finite load stop with an error instead of giving a
plausible-looking result.</p>`,
};
