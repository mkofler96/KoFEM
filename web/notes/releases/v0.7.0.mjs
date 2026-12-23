// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Sources: CHANGELOG [0.7.0].
import rustSolver from "./v0.7.0/rust-solver.mjs";

export default {
  version: "0.7.0",
  date: "2026-11-15",
  summary:
    "Every solve runs in Rust, solids solve with multigrid, and bodies can be tied together without a shared face.",
  notes: [rustSolver],
  body: `
    <h2 id="rust-solver">Every solve runs in Rust</h2>
    <p>Solid, shell and mixed shell/solid solves and topology optimization now
run in KoFEM’s Rust module. MFEM and the C++ solvers are gone; the C++ engine
only reads the CAD and meshes it. <a href="/notes/v0.7.0/rust-solver/">Rewriting KoFEM’s finite-element solver in Rust</a>
explains how we checked the new solver against the old one and where the
speed-up came from.</p>

    <h2 id="multigrid">Multigrid for solid models</h2>
    <p>Solid models solve with <a href="/theory/numerical-methods/multigrid/">algebraic multigrid</a>
by default. On the models we measured, this was 1.4 to 40 times faster than
the previous solver. Large models that did not converge before now solve: a
70,000-node crane hook converges in 146 iterations, where the previous solver
stopped after 5,000. Gauss–Seidel stays selectable in the Solve panel for
models multigrid refuses, such as a hinged mechanism.</p>

    <h2 id="ties">Constraint ties</h2>
    <p>A constraint tie joins bodies that touch without a shared face, such as a
pin in a hook eye, without moving any node. Three new examples check it: a
<a href="/examples/tie-patch-test/">patch test</a>, a
<a href="/examples/tie-lame-cylinder/">tied thick-walled cylinder</a> and a
<a href="/examples/tie-cantilever/">tied quadratic cantilever</a>.</p>

    <h2 id="regions">Regions</h2>
    <p>Splitting a body makes regions that stay connected. Each region has its
own material, element type, maximum element size and optimization role
(design, keep solid or keep empty), and can be promoted to a body of its
own.</p>

    <h2 id="shells">Shells</h2>
    <p>Shell models whose bodies use different materials now solve. I-beams
become their web and both flanges, welded at the T-junctions; before, only
the web was kept. A warning appears before the solve when linear elements are
too coarse for a thin wall.</p>

    <h2 id="results-that-changed">Results that changed</h2>
    <ul>
      <li>Every published example matches the previous solver within
<code>1e-3</code>, and most within <code>1e-6</code>.</li>
      <li>Analysis files saved with v0.6.0 re-solve to their saved displacements
within <code>3.4e-4</code>. Saved results do not update by themselves:
re-solve the models whose results you rely on.</li>
      <li>A topology optimization whose design keeps oscillating can stop at a
different iteration than in v0.6.0.</li>
      <li>Models a solver cannot handle correctly are now refused before the
solve, with the reason: a tie or element order 2 on a path that cannot apply
it, or a shell body that cannot be idealised. Before, some of these were
solved as solid, or with the tie or element order silently ignored.</li>
    </ul>

    <h2 id="known-limitations">Known limitations</h2>
    <ul>
      <li>Thin-walled models with quadratic elements can need thousands of
multigrid iterations and take minutes.</li>
      <li>The thin-wall warning can miss walls the wall detection does not
recognise.</li>
      <li>Constraint ties on quadratic elements do not use a mortar formulation
yet.</li>
      <li>The level-set method can fail to converge on some designs. Check its
history before using the result.</li>
    </ul>`,
};
