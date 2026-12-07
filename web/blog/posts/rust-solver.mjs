// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Rust solver article (KOF-301). First drafted for PR #534 on 8 November
// 2026 and rewritten after the migration finished. Its numbers come from the
// sources it links: PR #534's benchmark report (the first comparison), the
// v0.7.0 CHANGELOG entry (the switch-over) and benchmarks/solver-speed/
// (the controlled speed study, PR #625). None was remeasured for the article.

const GITHUB = "https://github.com/mkofler96/KoFEM";

export default {
  slug: "rewriting-kofem-solver-in-rust",
  title: "Rewriting KoFEM’s finite-element solver in Rust",
  description:
    "How KoFEM moved every solve from C++ and MFEM to Rust: how the new solver was checked against the old one, where the speed-up came from, and what it solves now.",
  date: "2026-12-07",
  author: "Michael Kofler",
  body: `
    <p class="lede">Every solve in KoFEM now runs in Rust. Version 0.7.0 replaced the
C++ solvers and MFEM with a Rust finite-element module compiled to WebAssembly.
This article describes how we checked the new solver against the old one, where
the speed-up came from, and what the Rust module solves today.</p>

    <p>The work started with <a href="${GITHUB}/pull/534">pull request #534</a> on 8 November
2026: a first Rust module for linear-elastic tetrahedra, run beside the existing
solver but not yet used by the app. One week later, v0.7.0 switched every solver
path over to Rust.</p>

    <p>The starting point was <a href="https://mfem.org/">MFEM</a>, the C++ finite-element library
that was KoFEM’s solid solver until v0.6.0. The Rust work reimplemented part of
its numerical approach, with MFEM as the upstream reference and as the solver to
compare against. We credit MFEM and its contributors for that foundation. Its BSD
3-Clause copyright notice, licence conditions and disclaimer stay with the Rust
source (<a href="${GITHUB}/blob/develop/crates/kofem-fem/NOTICE.md">NOTICE.md</a>) and with
the app’s <a href="/licenses/mfem.txt">licence notices</a>.</p>

    <h2 id="a-separate-module-for-the-numerical-work">A separate module for the numerical work</h2>

    <p>KoFEM runs its analysis pipeline in the browser. The C++ engine now does two
things: OpenCASCADE reads the CAD geometry and Netgen meshes it. Everything
after the mesh is Rust.</p>

    <p>The division is simple. The C++ engine provides the mesh, TypeScript passes the
mesh, supports and loads to Rust, and Rust returns the displacements and stresses.
The two WebAssembly modules exchange typed arrays.</p>

    <figure class="blog-pipeline">
      <div role="group" aria-label="Pipeline from CAD and mesh through typed arrays to finite elements">
        <div><strong>CAD and mesh</strong><small>C++ · OCCT · Netgen</small></div>
        <span class="blog-arrow" aria-hidden="true">→</span>
        <div><strong>Typed arrays</strong><small>TypeScript worker</small></div>
        <span class="blog-arrow" aria-hidden="true">→</span>
        <div><strong>Finite elements</strong><small>Rust · WebAssembly</small></div>
      </div>
      <figcaption>The module boundary the app has run on since v0.7.0.</figcaption>
    </figure>

    <p><code>kofem-fem</code> holds the elements, sparse assembly, constraints and solvers;
<code>kofem-shellize</code> turns thin walls into shells; <code>kofem-wasm</code> is the
browser interface. The numerical core has no browser dependency, so the same code
runs in native tests and through WebAssembly.</p>

    <h2 id="establishing-numerical-agreement">Establishing numerical agreement</h2>

    <p>For a static linear-elastic problem, the assembled system relates nodal forces
to displacements:</p>

    <div class="equation" tabindex="0" role="region" aria-label="Static equilibrium: K times u equals f">
      <math display="block"><mi mathvariant="bold">K</mi><mi mathvariant="bold">u</mi><mo>=</mo><mi mathvariant="bold">f</mi></math>
    </div>

    <p>Here, <code>K</code> is the stiffness matrix, <code>u</code> holds the nodal
displacements and <code>f</code> the applied forces. Supports modify this system
before it is solved. Each of these steps had to give the same answer as the C++
implementation.</p>

    <p>The first comparison, in PR #534, gave both solvers the same mesh, supports and
loads, and the same method: conjugate gradients with one symmetric Gauss–Seidel
sweep as preconditioner, stopped at a relative tolerance of <code>1e-6</code> in the
preconditioned residual. Keeping the method fixed tested the implementation
alone. Where both converged, the largest displacement differences were between
<code>3e-10</code> and <code>2e-7</code> of the largest MFEM displacement.</p>

    <p>Before the app switched over, every published example was solved both ways.
All matched the previous solver within <code>1e-3</code>, and most within
<code>1e-6</code>. Analysis files saved with v0.6.0 re-solve to their saved
displacements within <code>3.4e-4</code>. What the C++ solvers computed is kept as
stored results, so the tests still compare the Rust solver against them.</p>

    <p>Agreement between two solvers is not accuracy. Two solvers can agree closely on
the same mesh and share its discretisation error. That is why every
<a href="/examples/">example</a> is also checked against an analytical solution or a
NAFEMS benchmark, and why native tests check element symmetry, rigid-body
modes, an exact patch test and a bar against Hooke’s law.</p>

    <h2 id="where-the-speed-up-came-from">Where the speed-up came from</h2>

    <p>The v0.7.0 release notes measured the new solver as 1.4 to 40 times faster.
That figure combines two changes: a new implementation and a new preconditioner.
A <a href="${GITHUB}/tree/develop/benchmarks/solver-speed">controlled study</a> separated
them, changing one factor at a time on the same meshes and loads.</p>

    <div class="table-wrap" tabindex="0" role="region" aria-label="Benchmark comparison; scroll horizontally for all columns">
      <table><caption>Time of the first configuration over the second, in Node (V8). Geometric mean over the models, with its 95 % bootstrap interval</caption>
        <thead><tr><th scope="col">Compared</th><th scope="col" class="num">Ratio</th><th scope="col" class="num">95 % interval</th></tr></thead>
        <tbody><tr><th scope="row">C++/MFEM against Rust, same Gauss–Seidel</th><td class="num">1.25×</td><td class="num">1.11–1.46</td></tr>
          <tr><th scope="row">Assembly, same algorithm</th><td class="num">8.5×</td><td class="num">7.3–9.9</td></tr>
          <tr><th scope="row">Time per iteration, same algorithm</th><td class="num">1.05×</td><td class="num">0.99–1.14</td></tr>
          <tr><th scope="row">Gauss–Seidel against AMG, both Rust</th><td class="num">3.4×</td><td class="num">2.5–5.0</td></tr>
          <tr><th scope="row">Shipped C++ against Rust with AMG</th><td class="num">4.2×</td><td class="num">3.4–5.8</td></tr></tbody>
      </table>
    </div>

    <p>With the same algorithm, Rust assembles the stiffness matrix about eight times
faster: it uses specialised tetrahedron kernels where MFEM uses a general
integrator. Each solver iteration, however, takes about as long as before. The
iterations are sparse matrix products and a sequential Gauss–Seidel sweep, and
both are limited by memory bandwidth, not by the language. So the
implementation alone made the whole solve only 1.25 times faster.</p>

    <p>Most of the speed-up came from the preconditioner. Over 29 models, the change
users saw, from the shipped C++ solver to Rust with algebraic multigrid (AMG),
is 4.3 times [3.4, 5.3], from 2.0 on the coarsest bracket to 16.5 on the finest
quadratic Cook’s membrane. In V8, compiler settings, Asyncify and SIMD made no
detectable difference.</p>

    <p>On a real part, the app’s wall bracket, the largest displacement comes within 5 % of
its value on the finest quadratic mesh in 8.7 s with v0.6.0 and 2.5 s with v0.7.0; within
about 1 %, 102 s against 11 s.</p>

    <h2 id="convergence-determined-the-next-step">Convergence determined the next step</h2>

    <p>The first comparison had already pointed at the preconditioner. Two
thin-walled models reached MFEM’s limit of 5,000 iterations, and the Rust solver
needed about 7,300 iterations to converge with the same Gauss–Seidel
preconditioner. A faster iteration does not help much when thousands of
iterations are needed.</p>

    <p>So v0.7.0 made <a href="/theory/numerical-methods/multigrid/">algebraic multigrid</a>
the default for solid models. A 70,000-node crane hook now converges in 146
iterations, where the previous solver stopped at a residual of 0.048 after 5,000.
Gauss–Seidel stays selectable for models AMG refuses, such as a hinged
mechanism. The solver now stops when the out-of-balance force is
<code>1e-6</code> of the load, which means the same accuracy whatever the
preconditioner. One limit remains: thin-walled models with quadratic elements
can still need thousands of AMG iterations.</p>

    <h2 id="real-meshes-also-test-error-handling">Real meshes also test error handling</h2>

    <p>The first model comparisons found vertices that Netgen generated but no
tetrahedron used. Their stiffness rows were empty, and the first Rust version
trapped when the preconditioner read a missing diagonal entry.</p>

    <p>The solver now holds these unused vertices at zero displacement, as MFEM did,
and reports how many there are. A support or load on one is refused with an
error. An unused vertex is not connected to any element, so a load there would
silently drop out of the structural problem.</p>

    <h2 id="what-the-rust-module-solves-now">What the Rust module solves now</h2>

    <p>Since the switch, new analysis features are written in Rust from the start. In
v0.8.0 the module solves:</p>

    <ul>
      <li>linear and quadratic tetrahedra, hexahedra, and transition elements that join them;</li>
      <li>shells, alone or joined to solids, and Timoshenko beams joined to solids;</li>
      <li><a href="/theory/solid-mechanics/plane-stress-and-plane-strain/">2D plane stress and plane strain</a>;</li>
      <li>ties, couplings, frictionless contact and temperature loads;</li>
      <li>large deformation with a Neo-Hookean material;</li>
      <li>topology optimization with SIMP or level sets.</li>
    </ul>

    <p>The numbers shown after a solve, such as stress recovery, the safety factor and
the summary in the analysis report, are computed in Rust too. The
<a href="/theory/">Theory Guide</a> describes this code and links to it.</p>

    <h2 id="what-stays">What stays</h2>

    <p>MFEM is no longer part of the app, but it remains the foundation we credit,
and the C++ results remain the record we test against. Each new feature is
checked the same way the migration was: against stored results, against
analytical solutions, and against the published benchmarks on the
<a href="/examples/">example pages</a>.</p>

    <p class="meta">Sources: <a href="${GITHUB}/pull/534">PR #534</a>, the first Rust module and its benchmark report;
      <a href="${GITHUB}/blob/develop/CHANGELOG.md">CHANGELOG</a>, v0.7.0;
      <a href="${GITHUB}/tree/develop/benchmarks/solver-speed">solver-speed study</a> (PR #625);
      <a href="${GITHUB}/blob/develop/crates/kofem-fem/NOTICE.md">MFEM attribution and retained licence notices</a>.</p>`,
};
