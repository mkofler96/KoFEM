// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Sources: CHANGELOG [0.6.0].
export default {
  version: "0.6.0",
  date: "2026-11-07",
  summary:
    "A public Theory Guide, meshing diagnostics with geometry repairs, and solves that can continue past their iteration budget.",
  notes: [],
  body: `
    <h2 id="theory-guide">A public Theory Guide</h2>
    <p>The <a href="/theory/">Theory Guide</a> explains the mathematics behind a KoFEM
study: FEM fundamentals, units, elements, loads, solving, stress
interpretation, shells and topology optimization. Worked examples, 27 figures
and four interactive 3D result viewers tie the explanations to the public
example cases.</p>

    <h2 id="meshing-repairs">Meshing diagnostics and repairs</h2>
    <p>When meshing fails, the app highlights the faces and straight hinges that
caused it. <strong>Connect</strong> and <strong>Separate</strong> repair
hinges, <strong>Split face</strong> handles sharp cone tips, and
<strong>Remove narrow faces</strong> removes details smaller than the minimum
element size. Every repair can be undone.</p>

    <h2 id="continue-solve">Continue a slow solve</h2>
    <p>A solid, shell or coupled solve that is still converging can run past its
iteration budget: <strong>Continue</strong> adds iterations to the live solve,
<strong>Stop</strong> discards the partial result. A continued solve keeps its
state and its original tolerance, so it ends with the same result as an
uninterrupted one.</p>

    <h2 id="results-that-changed">Results that changed</h2>
    <ul>
      <li>Meshing now stops before the volume fill when a boundary face could not
be meshed. Before, such a model could crash, report misleading overlaps or get
an incomplete volume mesh. A model that now reports a failure may have been
meshed incorrectly before: re-mesh and re-solve it.</li>
      <li>Fixes for degenerate CAD edges can change the generated mesh.</li>
      <li>Geometry repairs change the model on purpose: Connect adds material,
Separate removes it. Check the repaired geometry, supports and loads before
re-solving.</li>
    </ul>

    <h2 id="known-limitations">Known limitations</h2>
    <ul>
      <li>Coarse linear tetrahedra can make thin-walled models too stiff. Use
quadratic elements or a shell body, and check convergence.</li>
      <li>Only one body per model can be a shell.</li>
      <li>Some geometry still needs correcting in CAD.</li>
    </ul>`,
};
