// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { equation, tex } from "../operators/math.mjs";
import { recoverySource } from "./sources.mjs";

const field = "crates/kofem-fem/src/field_statistics.rs";
const patch = "crates/kofem-fem/src/patch_recovery.rs";
const stress = "crates/kofem-fem/src/stress.rs";

export default {
  slug: "results/nodal-and-element-results",
  description:
    "Why displacement is read at the nodes and stress in the elements, where element stress is most accurate, and how KoFEM recovers element stresses at the nodes it plots.",
  sections: [
    ["displacement-at-nodes", "Displacement lives at the nodes"],
    ["stress-in-elements", "Stress belongs to the element"],
    ["sampling-points", "Where element stress is most accurate"],
    ["kofem", "What KoFEM computes and plots"],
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
      such points are guaranteed. Averaging element values at the nodes is
      least accurate on a boundary, where the peak usually is; patch recovery,
      below, fits the element values around a node instead.</p>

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
        <caption>Where each element type is sampled, and its weight in the fit</caption>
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
    <p>To plot a field, each node takes a least-squares fit, linear in
      position, to the samples of a patch of elements around it, each sample
      weighted by its element’s weight from the table, and evaluates the fit
      at the node (patch recovery). A node on a free surface takes the union
      of the patches of its interior neighbours, so a surface value is not
      just an average of values read inside its elements. An element without
      a positive volume is refused rather than given another weight.</p>
    ${equation("σ_a = p_a(x_a), \\quad p_a \\text{ the linear } p \\text{ that minimises } \\sum_{e} \\sum_{k} V_e (p(x_{e,k}) - σ_{e,k})^2", "The plotted value at node a is the fit p_a evaluated at the node; p_a is the linear polynomial that minimises the volume-weighted squared misfit to the samples of the elements in the node's patch")}
    <p>Here ${tex("e")} runs over the patch of node ${tex("a")}, ${tex("V_e")} the
      element’s weight from the table and ${tex("σ_{e,k}")} its samples at
      the points ${tex("x_{e,k}")}. Some consequences:</p>
    <ul>
      <li>Von Mises is taken of a recovered tensor: each element enters with
        its stress tensor at its centroid, each of the six components is
        fitted, and the von Mises stress follows from the fitted tensor at
        the node. It is never below zero. A fit to the von Mises values
        themselves, which are not linear in the components, undershoots where
        the stress passes through zero and can return negative stresses.</li>
      <li>The components and principal stresses are fitted to samples along
        each element’s corner field; principal stresses are found at each
        corner, then fitted. In quadratic tetrahedra and hexahedra, von Mises
        and the components so come from different samples of the same
        element.</li>
      <li>A patch follows shared node numbers. It does not stop at a body or
        material boundary, so where two materials share nodes, two real and
        different stresses are blended. Nodes that merely coincide, such as
        the two sides of a tie, are not fitted together.</li>
      <li>The contour colours, the legend range, the result summary, probes,
        percentiles and the safety factor all read this one nodal field.</li>
    </ul>
    <p>What the recovered plot can hide:</p>
    <ul>
      <li>The jumps between elements disappear, and with them the sign of a
        mesh that is too coarse.</li>
      <li>A peak at a fillet or a notch is still read from elements around
        it: on a mesh too coarse to resolve it, the fit reads it low.</li>
      <li>Volume weighting keeps a sliver element from dominating a fit, but
        where neighbouring elements differ in size it pulls the fit towards
        the larger element.</li>
    </ul>

    <h2 id="not-yet-available">Not yet available in KoFEM</h2>
    <p>Unaveraged element plots, extrapolation from Gauss points, an averaging
      threshold and a fit limited to each body are not yet available. Until they are, judge a stress peak by refining the mesh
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
      <li>Patch recovery: ${recoverySource(patch, 34, "the patches")},
        ${recoverySource(patch, 94, "the fit to corner samples")},
        ${recoverySource(patch, 131, "von Mises of the recovered tensor")},
        ${recoverySource(field, 470, "element volumes and the refusal of elements without volume")}
        and ${recoverySource(field, 328, "the safety factor’s fit per body")};
        the app calls it in ${recoverySource("web/src/lib/resultField.ts", 51, "the von Mises")}
        and ${recoverySource("web/src/lib/resultField.ts", 117, "the component and principal-stress fields")}.</li>
      <li>Zienkiewicz and Zhu, “The superconvergent patch recovery and a
        posteriori error estimates”, <cite>International Journal for
        Numerical Methods in Engineering</cite> 33 (1992), patch recovery of
        the stress components; not openly available. Guo and Zhang,
        “Recovery techniques for finite element methods” (2024),
        <a href="https://arxiv.org/abs/2412.03787">arXiv:2412.03787</a>,
        Section 1 and Eqs. 3.1–3.3, an open description of the patch and its
        fit at boundary nodes.</li>
      <li>Bathe, <cite>Finite Element Procedures</cite>, second edition (2014),
        displacement interpolation, stress calculation and its accuracy;
        <a href="https://web.mit.edu/kjb/www/Books/FEP_2nd_Edition_4th_Printing.pdf">open copy from the author</a>.
        Hughes, <cite>The Finite Element Method: Linear Static and Dynamic
        Finite Element Analysis</cite> (2000), Lagrange shape functions; not
        openly available.</li>
      <li>Barlow, “Optimal stress locations in finite element models”,
        <cite>International Journal for Numerical Methods in Engineering</cite>
        10 (1976) 243–251, the optimal sampling points; not openly
        available.</li>
      <li>González-Estrada, Nadal, Ródenas, Kerfriden, Bordas and Fuenmayor,
        “Mesh adaptivity driven by goal-oriented locally equilibrated
        superconvergent patch recovery” (2013),
        <a href="https://arxiv.org/abs/1209.3102">arXiv:1209.3102</a>,
        an open summary of nodal averaging and of why it is inaccurate on
        boundaries.</li>
    </ul>`,
};
