// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Sources: CHANGELOG [0.4.0].
export default {
  version: "0.4.0",
  date: "2026-10-24",
  summary:
    "A model tree with a properties panel, and geometry editing in the app: split, Boolean bodies and suppression.",
  notes: [],
  body: `
    <h2 id="model-tree">A model tree</h2>
    <p>The app is organised as a model tree on the left and a properties panel
on the right, in place of the step tabs. Each group (Geometry, Materials, Mesh,
Boundary conditions, Studies, Results) lists its objects, and picking one opens
its editor. On small screens the tree and the panel share one drawer.</p>

    <h2 id="geometry-editing">Geometry editing</h2>
    <p>A plane can split a face, to give a support or a load its own pad, or a
body, which gives two bonded bodies. Bodies can be combined by union, subtract
and intersect. A body can be hidden, or suppressed to leave it out of the next
mesh without deleting it.</p>

    <h2 id="studies">Studies and result plots</h2>
    <p>A model holds several studies, static or topology optimization, and plots
of any result field. Supports and loads made on a whole CAD face survive a
re-mesh.</p>

    <h2 id="results-that-changed">Results that changed</h2>
    <ul>
      <li><strong>Shells are no longer detected automatically.</strong> Every
body imports as solid until you set its element type to Shell. A thin-walled
part that used to become a shell by itself now meshes and solves as solid, and
its results differ.</li>
      <li><strong>A shell body is shelled as a whole.</strong> A shell body with a
thick region its walls do not cover is refused, with how much would be lost.
Before, the thick region silently stayed solid. Split it into its own solid
body first.</li>
      <li>Saved analyses open unchanged, with their saved mesh and results.</li>
    </ul>

    <h2 id="known-limitations">Known limitations</h2>
    <ul>
      <li>Only one body per model can be a shell.</li>
      <li>A distributing coupling between a shell and a solid transmits the right
force and deflection, but leaves the stress in the solid at the joint about
seven times too low. Do not rely on junction stress from it.</li>
    </ul>`,
};
