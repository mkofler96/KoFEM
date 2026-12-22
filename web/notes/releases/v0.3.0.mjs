// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Sources: CHANGELOG [0.3.0].
export default {
  version: "0.3.0",
  date: "2026-09-28",
  // Tagged before CHANGELOG.md existed.
  changelogTag: "v0.4.0",
  summary:
    "Topology optimization with SIMP or level sets, on solid, shell and coupled models.",
  notes: [],
  body: `
    <h2 id="topology-optimization">Topology optimization</h2>
    <p>KoFEM finds where material is needed. <a href="/theory/optimization/simp/">SIMP</a>
with the MMA optimizer minimises compliance, minimises volume under a
compliance limit, or works under a stress constraint. A density filter keeps
the result independent of the mesh. A reaction–diffusion level-set method is
the alternative to SIMP. Both work on solid, shell and coupled shell/solid
models.</p>

    <h2 id="live-results">While it runs, and after</h2>
    <p>The density field updates live while the optimizer runs. Afterwards a
threshold slider shows the design, a plot shows the convergence, and the shape
can be exported as STL.</p>

    <h2 id="validation">Checked against benchmarks</h2>
    <p>The <a href="/examples/mbb-beam-topopt/">MBB beam</a>, a 3D cantilever and
a mesh-independence check are the validation cases.</p>`,
};
