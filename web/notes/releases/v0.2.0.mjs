// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Sources: CHANGELOG [0.2.0].
export default {
  version: "0.2.0",
  date: "2026-09-08",
  // Tagged before CHANGELOG.md existed.
  changelogTag: "v0.4.0",
  summary:
    "Shell elements, mixed shell/solid models and assemblies of several bodies, each with its own material.",
  notes: [],
  body: `
    <h2 id="shells">Shell elements</h2>
    <p>Thin walls can be modelled as Kirchhoff (DKT) <a href="/theory/shells/formulation/">shell elements</a>,
alone or joined to solids. The <a href="/examples/plate-with-hole-shell/">shell
plate with a hole</a> is the example.</p>

    <h2 id="multibody">Assemblies of several bodies</h2>
    <p>Each body has its own element type and material, and bodies are joined by
bonded ties. Shells and solids can also be joined by explicit couplings.</p>

    <h2 id="results-that-changed">Results that changed</h2>
    <ul>
      <li>Loads on surfaces that share elements are all applied. Before, one
could silently replace another.</li>
      <li>A tie that couples nothing, a surface load that matches no face, and a
support or load that points at a missing entity now stop with an error instead
of being skipped.</li>
      <li>The default mesh size follows the geometry instead of a fixed value, so
meshes of unchanged models differ from 0.1.0.</li>
    </ul>`,
};
