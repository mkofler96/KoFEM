// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { equation, tex } from "../operators/math.mjs";
import { bar, exactStress, worked } from "./averaging-example.mjs";
import { recoverySource } from "./sources.mjs";
import { figure } from "../figures/index.mjs";

const mpa = (value) => `${Number(value.toFixed(2))} MPa`;
const [h1, h2] = worked.lengths;
const [s1, s2] = worked.stresses;
const shared = bar.nodes[1];

const field = "crates/kofem-fem/src/field_statistics.rs";
const stress = "crates/kofem-fem/src/stress.rs";

export default {
  slug: "results/nodal-and-element-results",
  description:
    "Why displacement is read at the nodes and stress in the elements, where element stress is most accurate, and how KoFEM averages element stresses to the nodes it plots.",
  sections: [
    ["displacement-at-nodes", "Displacement lives at the nodes"],
    ["stress-in-elements", "Stress belongs to the element"],
    ["sampling-points", "Where element stress is most accurate"],
    ["worked-example", "Worked example: a jump between two elements"],
    ["kofem", "What KoFEM computes and plots"],
    ["other-choices", "Averaged, unaveraged and grid-point plots"],
    ["not-yet-available", "Not yet available in KoFEM"],
    ["sources", "Implementation and references"],
  ],
  body: `
    <p class="lede">Why is displacement read at the nodes, stress in the elements, and what does the stress contour show?</p>
    <p>A finite element solve returns one displacement per node. Stress is
      computed afterwards, element by element, from derivatives of that
      displacement. Neighbouring elements then disagree about the stress at
      the node they share, and any smooth stress contour is a choice about how
      to settle that disagreement.</p>
    <p>This page covers static, linear-elastic solid, shell and 2D models.
      It builds on <a href="/theory/results/displacement-and-stress/">displacement and stress</a>,
      which derives strain, stress and von Mises from the displacement.</p>

    <h2 id="displacement-at-nodes">Displacement lives at the nodes</h2>
    <p>The <a href="/theory/numerical-methods/elements-and-quadrature/">finite element approximation</a>
      writes displacement ${tex("u_h")} as shape functions ${tex("N_a")} times
      solved nodal coefficients ${tex("d_a")}. KoFEM’s solid and 2D elements
      use Lagrange shape functions: each is 1 at its own node and 0 at every
      other node. Shell facets interpolate their bending differently, but their
      translations are nodal unknowns too.</p>
    ${equation("u_h(x) = \\sum_a N_a(x)\\,d_a, \\quad N_a(x_b) = δ_{ab}, \\quad u_h(x_b) = d_b.", "Displacement is the sum of shape functions times nodal coefficients; each shape function is one at its own node and zero at the others, so the displacement at a node equals that node's coefficient")}
    <p>So the displacement at a node is not an estimate made after the solve:
      it is the unknown the solve found. Elements that share a node share its
      coefficient, and their shape functions agree along the shared edge or
      face, so ${tex("u_h")} is continuous across element boundaries. This is
      called ${tex("C^0")} continuity. Its slope is not continuous: the
      displacement has kinks at element boundaries.</p>

    <h2 id="stress-in-elements">Stress belongs to the element</h2>
    <p>Strain is the symmetric gradient of displacement, and stress follows
      from strain through the material law:</p>
    ${equation("ε_h = \\frac{1}{2}(∇u_h + ∇u_h^{\\mathrm{T}}), \\quad ∇u_h(x) = \\sum_a d_a ⊗ ∇N_a(x), \\quad σ_h = \\mathbf{C} : ε_h.", "Strain is the symmetric displacement gradient, built from the shape-function gradients; stress is the elasticity tensor applied to strain")}
    <p>The gradients ${tex("∇N_a")} are computed inside each element and jump
      across its boundary, because the displacement has kinks there. Strain and
      stress are therefore piecewise fields: each element has its own, and at a
      shared node every element gives its own value. A linear tetrahedron or
      triangle has constant strain; a quadratic one has strain that varies
      linearly; a trilinear hexahedron’s strain varies inside it.</p>
    <p>The jumps shrink as the mesh is refined, but stress converges one order
      more slowly than displacement, since it is a derivative. The
      <a href="/theory/results/interpretation-and-convergence/#figure-convergence-rates">interpretation and convergence page</a>
      shows the rates.</p>

    <h2 id="sampling-points">Where element stress is most accurate</h2>
    <p>Inside an element the stress error is not uniform. For many elements
      there are points where the computed derivatives are more accurate than
      elsewhere, often by one order: the midpoint of a linear bar element, and
      on regular meshes the Gauss points of a reduced rule in quadrilaterals and
      hexahedra. Corners and edges are usually the least accurate places. Barlow
      called these the optimal stress locations; they are also named
      superconvergent points.</p>
    <p>For a linear tetrahedron no point is better than another, since its
      strain is constant, and on general unstructured meshes of tetrahedra no
      such points are guaranteed. Recovery methods use the better points where
      they exist: superconvergent patch recovery fits a smooth polynomial
      stress through the sampling points of a patch of elements around each
      node, instead of averaging the element values there. Simple averaging is
      known to be least accurate on a boundary, where the peak usually is.</p>

    <h2 id="worked-example">Worked example: a jump between two elements</h2>
    <p>A bar of length ${tex(`L = ${bar.length}`)} mm and cross-section
      ${tex(`A = ${bar.area}`)} mm² is clamped at ${tex("x = 0")} and carries
      a uniform axial load ${tex(`q = ${bar.load}`)} N/mm along its whole
      length, with ${tex(`E = ${bar.young}`)} MPa. The exact stress falls
      linearly to zero at the free end:</p>
    ${equation("σ(x) = \\frac{q\\,(L - x)}{A}.", "The exact axial stress is the load per length times the remaining length, divided by the area")}
    <p>Two linear elements of lengths ${h1} and ${h2} mm, with consistent
      nodal loads, reproduce the exact nodal displacements. Each element’s
      stress is constant: ${tex("σ_e = E\\,(u_{j} - u_{i})/h_e")}. Element 1
      gives <strong>${mpa(s1)}</strong> and element 2 <strong>${mpa(s2)}</strong>,
      each exactly the exact stress at its own centre (x = ${worked.centres[0]}
      and ${worked.centres[1]} mm).</p>
    ${figure("averaging-jump", `The two element stresses (orange) jump by ${mpa(worked.jump)} at the shared node, where the exact stress (dashed) is ${mpa(exactStress(shared))}. The plotted contour (blue) interpolates the volume-weighted nodal averages. At the clamp the node shows ${mpa(worked.nodal[0])} against an exact peak of ${mpa(exactStress(0))}.`)}
    <p>At the shared node ${tex(`x = ${shared}`)} mm the exact stress is
      <strong>${mpa(exactStress(shared))}</strong>, and the elements jump from
      ${mpa(s1)} to ${mpa(s2)}. Averaging them with their volumes ${tex("A h_e")}
      as weights, as KoFEM does, gives</p>
    ${equation(`σ_{\\mathrm{node}} = \\frac{${h1} × ${s1} + ${h2} × ${s2}}{${h1} + ${h2}} = ${worked.nodal[1]}\\,\\mathrm{MPa}.`, `The volume-weighted average at the shared node is ${mpa(worked.nodal[1])}`)}
    <p>A plain mean gives <strong>${mpa(worked.equalWeights)}</strong>. Both
      are below the exact value: the larger element pulls the node towards its
      own value, read at a centre that lies farther away. Volume weighting
      keeps a sliver element from dominating a node; it does not make the node
      value more accurate where neighbouring elements differ in size.</p>
    <p>At the clamp only element 1 touches the node, so the plot shows
      ${mpa(worked.nodal[0])}. The exact peak there is
      <strong>${mpa(exactStress(0))}</strong>: equilibrium requires the clamp
      to carry the whole load, ${tex("qL = σ(0)\\,A")}. The averaged and the
      unaveraged plots both read this boundary peak low, because no stress is
      evaluated at the boundary itself.</p>
    <p>A <a href="https://github.com/mkofler96/KoFEM/blob/develop/web/theory/results/averaging-example.mjs">checkable calculation</a>
      solves the two elements and verifies every number above.</p>

    <h2 id="kofem">What KoFEM computes and plots</h2>
    <p>After the solve, KoFEM recovers two things in each element from that
      element’s own displacement field:</p>
    <ul>
      <li><strong>von Mises stress</strong>, one value per element, from the
        stress at one interior point;</li>
      <li><strong>the stress tensor at each corner</strong>, from which the
        components ${tex("σ_{xx}")} … ${tex("τ_{zx}")} and the principal
        stresses ${tex("σ_1")} and ${tex("σ_3")} are read.</li>
    </ul>
    <div class="table-wrap" tabindex="0" role="region" aria-label="Where KoFEM reads element stress, by element type; scroll horizontally if needed">
      <table>
        <caption>Where each element type is sampled, and its averaging weight</caption>
        <thead><tr><th scope="col">Element</th><th scope="col">Von Mises</th><th scope="col">Components and principal stresses</th><th scope="col">Weight at a node</th></tr></thead>
        <tbody>
          <tr><th scope="row">Linear tetrahedron</th><td>centre; strain is constant, so this is the whole element</td><td>4 corners, all equal to the centre</td><td>volume</td></tr>
          <tr><th scope="row">Quadratic tetrahedron</th><td>centre of its linearly varying strain</td><td>4 corners, from the element’s own quadratic field</td><td>volume of the straight-sided tetrahedron on its corners</td></tr>
          <tr><th scope="row">Hexahedron</th><td>reference-element centre</td><td>8 corners</td><td>volume, as six tetrahedra</td></tr>
          <tr><th scope="row">Transition element (pyramid and others built of pieces)</th><td>volume mean of its pieces’ centres</td><td>mean of the pieces that meet at the corner</td><td>volume</td></tr>
          <tr><th scope="row">Shell facet</th><td>the worse of the top and bottom surfaces, at the facet centroid</td><td>3 corners, on the chosen surface: top, middle or bottom</td><td>area × thickness</td></tr>
          <tr><th scope="row">2D triangle (plane stress or plane strain)</th><td>centre, with the out-of-plane ${tex("σ_{zz}")}</td><td>3 corners, with ${tex("σ_{zz}")} or ${tex("ε_{zz}")}</td><td>area × thickness</td></tr>
        </tbody>
      </table>
    </div>
    <p>To plot a field, each node takes the volume-weighted mean of the
      values of all elements that use it: the element’s von Mises value, or
      the element’s corner value at that node for a component or principal
      stress. An element without a positive volume is refused rather than
      given another weight.</p>
    ${equation("σ_a = \\frac{\\sum_{e∋a} V_e\\,σ_{e,a}}{\\sum_{e∋a} V_e}", "The plotted value at node a is the sum over elements containing a of volume times that element's value, divided by the sum of their volumes")}
    <p>Here ${tex("e ∋ a")} runs over the elements containing node
      ${tex("a")}, ${tex("V_e")} is the element’s weight from the table and
      ${tex("σ_{e,a}")} its value for node ${tex("a")}. Some consequences:</p>
    <ul>
      <li>Von Mises is averaged as a scalar, not computed from an averaged
        tensor; principal stresses are found at each corner, then averaged.</li>
      <li>In quadratic tetrahedra and hexahedra, von Mises is read at the
        centre and the components at the corners. The two plots of one result
        come from different points of the same element.</li>
      <li>Averaging follows shared node numbers only. It does not stop at a
        body or material boundary, so where two materials share nodes, two real
        and different stresses are blended. Nodes that merely coincide, such as
        the two sides of a tie, are not averaged together.</li>
      <li>The contour colours, the legend range, the result summary, probes,
        percentiles and the safety factor all read this one nodal field.</li>
    </ul>

    <h2 id="other-choices">Averaged, unaveraged and grid-point plots</h2>
    <p>Finite element post-processors differ mainly in where they sample each
      element and whether, and where, they average. Each choice can hide or
      exaggerate a peak:</p>
    <ul>
      <li><strong>Unaveraged element values.</strong> Each element is coloured
        with its own values, so the jumps stay visible. Large jumps show where
        the mesh is too coarse. The peak is the largest single element value,
        which at a singularity grows without limit as the mesh is refined, and
        corner values extrapolated from the interior can overshoot.</li>
      <li><strong>Nodal averaging</strong>, as KoFEM plots. The field looks
        smooth and the jumps are hidden. A peak at a free surface, a fillet or
        a support is read low, and a real jump at a material interface is
        smeared.</li>
      <li><strong>Averaging with a threshold.</strong> Element values are
        averaged at a node only where they agree to within a chosen fraction
        of the field’s range; elsewhere they are shown unaveraged. A smooth
        plot then signals that the elements agree, and the unaveraged patches
        point to where they do not.</li>
      <li><strong>Averaging within regions.</strong> Averaging stops at
        boundaries between bodies, materials or sections, so a real jump
        between them stays visible.</li>
      <li><strong>Grid-point stresses.</strong> Element corner stresses are
        averaged at each node, often transformed to a chosen output
        coordinate system or to a surface first. This is nodal averaging of
        corner values, as KoFEM does for the components.</li>
      <li><strong>Patch recovery.</strong> A smooth stress is fitted over the
        elements around each node, through their most accurate sampling
        points. It is usually more accurate than plain averaging, and the
        difference between the recovered and the element stress is a common
        error estimate.</li>
    </ul>
    <p>Commercial codes offer several of these under their own names and
      defaults. Before comparing a peak with another code, check which point
      each code samples and how it averages: two correct models can show
      different peaks for that reason alone.</p>

    <h2 id="not-yet-available">Not yet available in KoFEM</h2>
    <p>Unaveraged element plots, extrapolation from Gauss points, an averaging
      threshold, averaging limited to bodies and patch recovery are not yet
      available. Until they are, judge a stress peak by refining the mesh
      around it and watching whether it settles, as the
      <a href="/theory/results/interpretation-and-convergence/">interpretation and convergence</a>
      page describes.</p>

    <h2 id="sources">Implementation and references</h2>
    <ul class="refs">
      <li>Element recovery: ${recoverySource(stress, 76, "von Mises at the centre")},
        ${recoverySource(stress, 121, "corner stress tensors")} and
        ${recoverySource("crates/kofem-fem/src/piece.rs", 290, "the centre and corner samples of transition elements")};
        shells: ${recoverySource("crates/kofem-fem/src/shell/stress.rs", 25, "von Mises at the worse surface")}
        and ${recoverySource("crates/kofem-fem/src/shell/stress.rs", 86, "corner tensors per surface")};
        2D: ${recoverySource("crates/kofem-fem/src/plane/stress.rs", 98, "centre")}
        and ${recoverySource("crates/kofem-fem/src/plane/stress.rs", 113, "corner")} stresses.</li>
      <li>Nodal averaging: ${recoverySource(field, 449, "the volume-weighted nodal average")},
        ${recoverySource(field, 74, "element volumes")} and
        ${recoverySource(field, 384, "the refusal of elements without volume")};
        the app calls it in ${recoverySource("web/src/lib/resultField.ts", 45, "the von Mises")}
        and ${recoverySource("web/src/lib/resultField.ts", 76, "the component and principal-stress fields")}.</li>
      <li>Bathe, <cite>Finite Element Procedures</cite>, second edition (2014),
        displacement interpolation, stress calculation and its accuracy;
        <a href="https://web.mit.edu/kjb/www/Books/FEP_2nd_Edition_4th_Printing.pdf">open copy from the author</a>.
        Hughes, <cite>The Finite Element Method: Linear Static and Dynamic
        Finite Element Analysis</cite> (2000), Lagrange shape functions; not
        openly available.</li>
      <li>Barlow, “Optimal stress locations in finite element models”,
        <cite>International Journal for Numerical Methods in Engineering</cite>
        10 (1976) 243–251, the optimal sampling points; Zienkiewicz and Zhu,
        “The superconvergent patch recovery and a posteriori error estimates.
        Part 1: The recovery technique”, same journal, 33 (1992) 1331–1364.
        Neither is openly available.</li>
      <li>González-Estrada, Nadal, Ródenas, Kerfriden, Bordas and Fuenmayor,
        “Mesh adaptivity driven by goal-oriented locally equilibrated
        superconvergent patch recovery” (2013),
        <a href="https://arxiv.org/abs/1209.3102">arXiv:1209.3102</a>,
        an open summary of nodal averaging and patch recovery, and of why
        simple averaging is inaccurate on boundaries.</li>
    </ul>`,
};
