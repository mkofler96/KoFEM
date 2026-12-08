// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Sources: CHANGELOG [0.5.0].
export default {
  version: "0.5.0",
  date: "2026-11-01",
  summary:
    "A guided first simulation, public example pages with reference solutions, and corrected surface loads and shell/solid joints.",
  notes: [],
  body: `
    <h2 id="sample-simulation">A guided first simulation</h2>
    <p><strong>Try a sample simulation</strong> opens a wall bracket as CAD
geometry and walks you through meshing, supports, loads and the solve.</p>

    <h2 id="examples">Example pages</h2>
    <p>The <a href="/examples/">example pages</a> show models you can open in
KoFEM, each with its reference calculation, convergence study and
limitations.</p>

    <h2 id="feedback">Feedback and engine loading</h2>
    <p><strong>Feedback</strong> sends problem reports and suggestions, with
optional diagnostics that leave out geometry, files and results. The engine
starts loading as soon as the app opens, and the status bar shows its
progress.</p>

    <h2 id="results-that-changed">Results that changed</h2>
    <ul>
      <li><strong>Shell/solid joints.</strong> Shell meshing keeps three wall
thicknesses of solid at planar joints and connects the shell through its real
footprint. In the tension and bending cases tested, peak junction stress stayed
within 0.36 % of an all-solid model on the same mesh. Re-mesh and re-solve shell
models to get the new joints.</li>
      <li><strong>Surface loads on coupled and shell models.</strong> Total forces
are now spread by area or edge length, traction acts per unit area, and
pressure is applied. Before, pressure could be left out. In one test on a
graded face the moment changed from 257.14 to 240 N·mm, and the pressure that
had been missing now adds the intended −120 N. Re-solve affected analyses,
including coupled topology optimizations.</li>
      <li><strong>Example results.</strong> The examples now use the same loads as
the app. The published values became 0.47358 mm axial extension, a
plate-with-hole stress concentration of 2.7750 and a Cook’s membrane
deflection of 24.042. The tolerances stayed the same.</li>
      <li>Conflicting displacement constraints, such as a component fixed at zero
and also prescribed to a non-zero value, now stop the solve with an error.</li>
    </ul>

    <h2 id="known-limitations">Known limitations</h2>
    <ul>
      <li>Only one body per model can be a shell.</li>
      <li>Coarse linear tetrahedra can make thin-walled solids too stiff: in a
reported 3 mm bracket, linear elements gave 0.0275 mm where quadratic elements
gave 0.0560 mm. Use quadratic elements or a shell body, and check
convergence.</li>
    </ul>`,
};
