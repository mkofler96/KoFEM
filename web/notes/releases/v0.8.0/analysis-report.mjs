// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Sources: KOF-276, KOF-391 and KOF-428 and their PRs, #770, #802, #815,
// #820 and #828, and the report's own sections (web/src/lib/report/).

export default {
  slug: "analysis-report",
  title: "The analysis report",
  description:
    "What KoFEM 0.8.0’s one-click analysis report holds: the model, boundary conditions, mesh and solver, the key results with their reading, reactions, contacts, studies and optimizations, in one HTML file.",
  date: "2026-12-22",
  author: "Michael Kofler",
  body: `
    <p class="lede">A result you cannot hand on is only half done. In KoFEM
0.8.0, <strong>Save report</strong> in the Results panel writes the whole
analysis into one HTML file. It opens in any browser, needs no network and
prints to PDF from the browser’s print dialog.</p>

    <h2 id="contents">What it holds</h2>
    <ul>
      <li><strong>Model:</strong> each body with its material, element type and
its counts of elements and nodes; beam bodies with their section.</li>
      <li><strong>Boundary conditions:</strong> each support and load by name,
with its faces, held directions or value, and the total applied force; ties,
interfaces between bodies by name, and contacts.</li>
      <li><strong>Mesh and solver:</strong> element order and sizes, the solve
path, small or large deformation, and the solver settings.</li>
      <li><strong>Results:</strong> the largest displacement, the largest von
Mises stress and its 99th percentile by volume, and the safety factor against
yield on both. The report says how the stresses were read (unaveraged,
averaged or patch-recovered), the drawing scale, and every warning the app
showed. Figures of the model and the result are drawn from the 3D view, with
any probes labelled.</li>
      <li><strong>Reactions:</strong> each support’s reaction forces and its
moments about the support’s centroid, and whether the reactions balance the
applied load.</li>
      <li><strong>Contacts:</strong> each contact’s normal force, touching
nodes and peak pressure, and the interfaces that contact between all bodies
found.</li>
      <li><strong>Studies:</strong> a mesh refinement study’s levels and
charts, and a topology optimization’s settings and history. A design whose
run was cancelled is marked as not converged.</li>
    </ul>

    <h2 id="same-numbers">The same numbers as the app</h2>
    <p>The report’s 99th percentile and safety factors are the ones the
Results panel shows. Where a number covers only part of the model, the report
says so, for example that the stress numbers leave out beam regions. How the
stresses are averaged or recovered is explained on the
<a href="/theory/results/nodal-and-element-results/">nodal and element results</a>
Theory Guide page.</p>

    <h2 id="try">Try it</h2>
    <p>Open any <a href="/examples/">example</a> in KoFEM, solve it, and press
<strong>Save report</strong>.</p>`,
};
