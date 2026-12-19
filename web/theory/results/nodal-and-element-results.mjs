// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { sourceLink } from "../../source-links.mjs";
import { equation, tex } from "../operators/math.mjs";
import { figure } from "../figures/index.mjs";
import { kirschReference } from "../solid-mechanics/plane-formulas.mjs";
import { loadPlaneRecord } from "../solid-mechanics/plane-record.mjs";

const stress = "crates/kofem-fem/src/stress.rs";
const recovery = "crates/kofem-fem/src/patch_recovery.rs";
const plotted = "web/src/lib/resultField.ts";
// The finest level of the recorded Kirsch read-out study: each element order
// and averaging, as a relative error of σθθ at the top of the hole.
const plane = loadPlaneRecord();
const kirschExact = kirschReference({
  ...plane.kirsch,
  young: plane.material.young,
  poisson: plane.material.poisson,
}).hoopAtTop;
const finest = Math.max(...plane.recovery.runs.map((run) => run.dofs));
const finestError = (order, key) => {
  const run = plane.recovery.runs.find(
    (candidate) => candidate.order === order && candidate.dofs === finest,
  );
  return `${((100 * Math.abs(run[key] - kirschExact)) / kirschExact).toFixed(2)} %`;
};
const abaqus = (page, label, guide = "SIMACAECAERefMap") =>
  `<a href="https://docs.software.vt.edu/abaqusv2026/English/${guide}/${page}.htm">${label}</a>`;

export default {
  slug: "results/nodal-and-element-results",
  description:
    "Why displacement is read at the nodes and stress in the elements, where element stress is most accurate, and how KoFEM turns element stresses into the plotted field: by element type, a plain average, patch recovery or unaveraged element values, with a threshold and body boundaries.",
  sections: [
    ["displacement-at-nodes", "Displacement lives at the nodes"],
    ["stress-in-elements", "Stress belongs to the element"],
    ["sampling-points", "Where element stress is most accurate"],
    ["kofem", "Each element’s values at its corners"],
    ["averaging", "Settling the values at a node"],
    ["threshold", "Averaging threshold and bodies"],
    ["readers", "What reads the plotted field"],
    ["jumps", "Reading the jumps"],
    ["other-programs", "How other programs do it"],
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
      such points are guaranteed. Recovering values at the nodes is least
      accurate on a boundary, where the peak usually is: a node there has
      elements on one side only (Guo and Zhang, Remark 3.4).</p>

    <h2 id="kofem">Each element’s values at its corners</h2>
    <p>After the solve, KoFEM computes the full stress tensor of every element
      at each of its corners, from that element’s own displacement field.
      Every plotted stress field starts from these corner tensors: the six
      components, the principal stresses ${tex("σ_1")} and ${tex("σ_3")}, and
      von Mises. Each scalar is computed from the tensor at the corner,
      before any averaging:</p>
    ${equation("σ_{\\mathrm{vm},e,a} = \\sqrt{\\frac{1}{2}\\left((σ_{xx}-σ_{yy})^2+(σ_{yy}-σ_{zz})^2+(σ_{zz}-σ_{xx})^2\\right)+3(τ_{xy}^2+τ_{yz}^2+τ_{zx}^2)}", "The von Mises value of element e at its corner a, computed from the components of that element’s own stress tensor at that corner")}
    <p>So an average of +100 and −100 MPa uniaxial stress at a node is
      100 MPa von Mises, as each element reports, not the zero stress of an
      averaged tensor. Abaqus computes invariants the same way by default
      (${abaqus("simacae-c-resconceptcompute", "how results are computed")}).
      Patch recovery of von Mises is the exception: it fits the components
      (<a href="#von-mises-fit">below</a>).</p>
    <p>How the corner tensor is found depends on the element:</p>
    <div class="table-wrap" tabindex="0" role="region" aria-label="How KoFEM finds each element's stress at its corners, by element type; scroll horizontally if needed">
      <table>
        <caption>Each element type’s corner stress, and its weight at a node</caption>
        <thead><tr><th scope="col">Element</th><th scope="col">Corner stress</th><th scope="col">Weight at a node</th></tr></thead>
        <tbody>
          <tr><th scope="row">Linear tetrahedron</th><td>constant: every corner equals the centre</td><td>volume</td></tr>
          <tr><th scope="row">Quadratic tetrahedron</th><td>read at the corner from its linearly varying stress; its 4 Gauss points determine that field, so this equals extrapolating from them</td><td>volume of the straight-sided tetrahedron on its corners</td></tr>
          <tr><th scope="row">Hexahedron</th><td>extrapolated from its 2 × 2 × 2 Gauss points, see below</td><td>volume, as six tetrahedra</td></tr>
          <tr><th scope="row">Transition element (pyramid and others built of pieces)</th><td>mean of the pieces that meet at the corner</td><td>volume</td></tr>
          <tr><th scope="row">Shell facet</th><td>its membrane strain and curvature at the corner, on the chosen surface: top, middle or bottom; von Mises takes the worse of top and bottom</td><td>area × thickness</td></tr>
          <tr><th scope="row">2D triangle (plane stress or plane strain)</th><td>read at the corner from its own field: constant in a linear triangle, linear in a quadratic one; with the out-of-plane ${tex("σ_{zz}")} or ${tex("ε_{zz}")}</td><td>area × thickness</td></tr>
        </tbody>
      </table>
    </div>
    <p>A hexahedron’s stress is most accurate at its 2 × 2 × 2 Gauss points,
      at ${tex("ξ, η, ζ = \\pm 1/\\sqrt{3}")} in the reference cube. KoFEM fits the
      trilinear field through those eight values and evaluates it at the
      corner, where ${tex("ξ, η, ζ = \\pm 1")}:</p>
    ${equation("σ_{e,a} = \\sum_{g=1}^{8} L_g(ξ_a, η_a, ζ_a)\\,σ_e(ξ_g, η_g, ζ_g), \\quad L_g = φ_{g,1}(ξ)\\,φ_{g,2}(η)\\,φ_{g,3}(ζ), \\quad φ_{\\pm}(ξ) = \\frac{1 \\pm \\sqrt{3}\\,ξ}{2}", "The corner value is a weighted sum of the eight Gauss-point values; each weight is the product of three linear functions, one per axis, each one at the Gauss point’s side of that axis and zero at the other")}
    <p>At a corner the nearest Gauss point weighs
      ${tex("((1+\\sqrt{3})/2)^3 \\approx 2.549")} and the farthest
      ${tex("((1-\\sqrt{3})/2)^3 \\approx -0.049")}; these are the entries of
      CalculiX’s extrapolation matrix for its C3D8 and C3D20R elements. A
      field trilinear over the element comes back unchanged. What the eight
      points cannot see, the curvature of a quadratic hexahedron’s stress or
      the extra terms of a distorted one, is smoothed out.</p>

    <h2 id="averaging">Settling the values at a node</h2>
    <p>The elements around a node now each give a value there, and in general
      they differ. The Results panel’s <strong>Nodal averaging</strong>
      setting decides what the plot shows, for every stress field:</p>
    <ul>
      <li><strong>By element type</strong> (the default): solid elements and
        quadratic 2D triangles by Average, shell facets and linear 2D
        triangles by Patch recovery. Where a shell meets a solid, the two
        values are weighted by their elements’ volumes.</li>
      <li><strong>Average</strong>: each node takes the volume-weighted mean
        of the elements’ corner values.</li>
      <li><strong>Patch recovery</strong>: each node takes a least-squares
        fit to accurate samples of the elements around it, evaluated at the
        node.</li>
      <li><strong>Unaveraged</strong>: every element keeps its own corner
        values, and the plot jumps between elements.</li>
    </ul>
    <p>Neither method reads every element best, which is why the default
      depends on the element type. A linear tetrahedron’s stress is constant,
      and patch recovery extrapolates a fit through those constants to the
      free surface: on the plate with a hole in 2 mm linear tetrahedra it
      reads the peak 16.5 % high, where the average reads it 6.5 % high. A
      triangle’s stress is linear, so its corner value on a free edge is an
      extrapolation, and along a free edge the nodes alternate between one or
      two triangles and three or four. The average alternates with them: on
      the shell plate with a hole it zigzags by about 3.5 % from node to node
      along the hole and puts the peak one node off the symmetry line. Patch
      recovery reads the same edge smoothly, with the peak 0.2 % from
      Howland’s value. A quadratic 2D triangle’s stress is linear as well,
      but its corner values carry that variation themselves, and a linear fit
      through its samples smooths it away: on the 2D plate with a hole in
      2 mm quadratic triangles, patch recovery reads the peak 6.5 % low and
      the average 2.0 % low, and along the hole edge the average stays within
      0.08 σ of a fine-mesh reference where patch recovery is off by up to
      0.3 σ.</p>
    ${figure("plane-recovery", `The peak hoop stress of the <a href="/theory/solid-mechanics/plane-stress-and-plane-strain/#kirsch">Kirsch plate</a>, read four ways. At each count the linear and the quadratic mesh have the same nodes. On the finest meshes (${finest.toLocaleString("en-US")} unknowns) the quadratic average is off by ${finestError(2, "hoopAtTopMean")}, quadratic patch recovery by ${finestError(2, "hoopAtTopPatch")}, linear patch recovery by ${finestError(1, "hoopAtTopPatch")} and the linear average by ${finestError(1, "hoopAtTopMean")}.`)}
    <p>The average weighs each element by the weight in the table above:</p>
    ${equation("σ_a = \\frac{\\sum_{e∋a} V_e\\,σ_{e,a}}{\\sum_{e∋a} V_e}", "The averaged value at node a is the sum over elements containing a of weight times that element's corner value, divided by the sum of their weights")}
    <p>Here ${tex("e ∋ a")} runs over the elements containing node
      ${tex("a")}, ${tex("V_e")} is the element’s weight and
      ${tex("σ_{e,a}")} its value at node ${tex("a")}. Volume weighting keeps
      a sliver element from dominating a node, but where neighbouring elements
      differ in size it pulls the node towards the larger element. An element
      without a positive volume is refused rather than given another
      weight.</p>
    <p>Superconvergent patch recovery (Zienkiewicz and Zhu, 1992) instead
      fits a linear polynomial ${tex("p_a")} to samples at points
      ${tex("x_{e,g}")} where element stress is accurate, over a patch
      ${tex("Ω_a")} of elements around the node:</p>
    ${equation("p_a = \\mathrm{argmin}_{p ∈ P_1} \\sum_{e ∈ Ω_a} V_e \\sum_{g} \\left(p(x_{e,g}) - σ_e(x_{e,g})\\right)^2, \\quad σ_a = p_a(x_a)", "The recovered value at node a is the linear polynomial that best fits, in a volume-weighted least-squares sense, the element samples over the patch around the node, evaluated at the node")}
    <ul>
      <li>An element with a constant field is sampled at its centroid. An
        element whose corner values differ is sampled along the field they
        define, at the points of a rule exact for quadratics over it.</li>
      <li>The patch is the elements at the node, grown ring by ring until the
        fit is unique. At a node on a free surface it is the union of the
        patches of its interior neighbours, so the surface value is a fit to
        interior samples, not an average of the extrapolations nearest the
        surface (Guo and Zhang, Eqs. 3.1–3.3). A corner on one element whose
        neighbours all lie on the surface too, such as where a hole meets a
        symmetry cut, merges its neighbours’ patches (Remark 3.4): a fit to
        that one element would only return its own corner value.</li>
      <li id="small-bodies">A whole body or sheet can be too small for a
        unique fit: two or three linear tetrahedra, two triangles of constant
        stress, or four linear tetrahedra around one edge. Patch recovery then
        takes the Average at each node, and a single tetrahedron or triangle
        keeps its own corner values. A fit that is level in the directions the
        samples do not span would extrapolate from too little: of two equal
        regular tetrahedra with constant stresses ${tex("σ_e")} and
        ${tex("σ_f")}, the far corner of the first would read
        ${tex("2.5\\,σ_e - 1.5\\,σ_f")}, outside both. With
        <a href="#threshold">Average across bodies</a> on, a small body that
        shares nodes with a larger one is fitted with it. CalculiX, too,
        averages a patch of fewer than five elements.</li>
      <li>Solids are fitted in ${tex("x, y, z")}; shell facets and 2D
        triangles in the tangent plane of their sheet. A sheet ends at a fold,
        so a fit never reaches across one.</li>
      <li>A higher-order fit is not used: for quadratic elements it is not
        stable when extrapolated to a surface node (Guo and Zhang,
        Remark 4.12).</li>
      <li id="von-mises-fit">Von Mises is recovered through its components:
        each of the six is fitted, and the node takes the von Mises stress of
        the fitted tensor. A von Mises value is never negative and has a
        kink where the stress changes sign, so a linear fit to the values
        themselves can run below zero where it is extrapolated to a surface,
        a stress no state has. The von Mises stress of a tensor cannot. On a
        shell, top and bottom are fitted separately and the node takes the
        worse of the two.</li>
    </ul>

    <h2 id="threshold">Averaging threshold and bodies</h2>
    <p>Two further settings limit where averaging applies, for the average
      and for patch recovery alike. Both follow the result averaging of
      Abaqus/CAE (${abaqus("simacae-c-resconceptaverage", "result value averaging")}).</p>
    <p>The <strong>averaging threshold</strong> leaves a node unaveraged
      where its elements disagree too much. A node is averaged only if the
      spread of the elements’ values there is at most a share ${tex("t")} of
      the field’s range:</p>
    ${equation("\\mathrm{max}_{e∋a} σ_{e,a} - \\mathrm{min}_{e∋a} σ_{e,a} \\; \\le \\; t\\,\\left(\\mathrm{max}_R σ - \\mathrm{min}_R σ\\right)", "A node is averaged when the difference between the largest and smallest element values there is at most the threshold share of the range of the field over the region R")}
    <p>The range is taken over the region ${tex("R")}: the whole model when
      averaging reaches across bodies, otherwise the node’s body. At 100 %
      every node is averaged; at 0 % only nodes where the elements already
      agree. KoFEM’s default is 100 %; Abaqus/CAE defaults to 75 %
      (${abaqus("simaker-c-basicoptionspyc", "averagingThreshold", "SIMACAEKERRefMap")}).</p>
    <p><strong>Average across bodies</strong>, shown when the model has more
      than one body, decides whether elements of different bodies are averaged
      together at nodes they share. It is on by default. Turn it off where
      bodies of different materials share nodes: the stress really jumps
      there, and averaging would blend two correct values into one wrong one.
      A recovery that respects material interfaces fits each side separately
      (González-Estrada et al., Section 3.2.1). Nodes that merely coincide,
      such as the two sides of a tie, are never averaged together.</p>

    <h2 id="readers">What reads the plotted field</h2>
    <ul>
      <li>The contour colours each boundary face with its own element’s
        values at its corners, so an unaveraged or thresholded plot shows the
        jumps on the surface.</li>
      <li>The section cut fills its cap from the values of each cut element,
        and joins neighbouring elements only where their corner values agree,
        so a jump stays visible inside the part too.</li>
      <li>The legend range is the range over all element corners. The
        result summary, the peak marker, probes and the hand check read the
        largest value at each node: where the elements there disagree, the
        worst of them.</li>
      <li>Percentiles weigh each element’s corner values by its share of the
        volume.</li>
      <li>The safety factor reads the same field. A factor per body averages
        within that body even where the plot averages across bodies, so a
        stiff body’s stress does not leak into a soft neighbour.</li>
    </ul>

    <h2 id="jumps">Reading the jumps</h2>
    <p>An averaged plot looks smooth whether or not the mesh is fine enough.
      The jumps between elements are the cheap check it hides: where
      neighbouring elements disagree strongly, the discretization error is
      still large there. Switch to <strong>Unaveraged</strong> and look at
      the peak:</p>
    <ul>
      <li>If neighbouring elements agree to within a few per cent, the mesh
        resolves the stress there, and the averaged value is a fair
        reading.</li>
      <li>If they differ strongly, refine around the peak and solve again, as
        <a href="/theory/results/interpretation-and-convergence/#convergence">interpretation and convergence</a>
        describes. ESRD recommends plotting stress without averaging for any
        detailed stress analysis for this reason, and Keating, Felippa and
        Park describe the jump between elements as a standard measure of
        solution quality.</li>
      <li>A jump at a material interface or a fold is physical and does not
        shrink with refinement; it does not mean the mesh is too coarse.</li>
    </ul>
    <p>Neither the jumps nor a recovered field prove a value is correct: a
      singular stress at a sharp re-entrant corner grows without bound as the
      mesh is refined, however smooth each plot looks.</p>

    <h2 id="other-programs">How other programs do it</h2>
    <div class="table-wrap" tabindex="0" role="region" aria-label="How Abaqus/CAE, code_aster and CalculiX turn element stresses into a nodal field; scroll horizontally if needed">
      <table>
        <caption>Element stress to nodal field in three open-documented programs</caption>
        <thead><tr><th scope="col">Program</th><th scope="col">To the corners</th><th scope="col">At a node</th></tr></thead>
        <tbody>
          <tr><th scope="row">Abaqus/CAE</th><td>extrapolated from the integration points with weights for the element type; extrapolated values are less accurate than integration-point values</td><td>averaged within result regions, with a threshold (default 75 %), invariants before averaging by default; averaging can be switched off, and a discontinuity plot shows the spread at each node</td></tr>
          <tr><th scope="row">code_aster</th><td>a least-squares fit over the element’s linear support (HE8 for H20, TE4 for T10) gives the vertex values, field <code>SIGM_ELNO</code>; midside nodes take the mean of their vertices</td><td><code>SIGM_NOEU</code> is the arithmetic mean of the elements at the node, over the cells the user selects</td></tr>
          <tr><th scope="row">CalculiX</th><td>trilinear extrapolation from the 2 × 2 × 2 points for C3D8 and C3D20R, linear for C3D10, constant for C3D4</td><td>the mean of the elements at the node; an optional Zienkiewicz–Zhu recovery fits a patch around each vertex</td></tr>
        </tbody>
      </table>
    </div>

    <h2 id="sources">Implementation and references</h2>
    <ul class="refs">
      <li>Corner stress: ${sourceLink(stress, "pub fn corner_stress_tensors(", "corner stress tensors")},
        ${sourceLink("crates/kofem-fem/src/piece.rs", "pub(crate) fn corner_samples(", "the Gauss-point extrapolation of hexahedra and the corners of transition elements")},
        ${sourceLink("crates/kofem-fem/src/shell/stress.rs", "pub fn shell_corner_stress_tensors(", "shell corner tensors per surface")},
        ${sourceLink("crates/kofem-fem/src/plane/stress.rs", "pub fn plane_corner_stresses(", "2D corner stresses")}
        and ${sourceLink(stress, "pub fn tensor_von_mises(", "von Mises from each corner tensor")}.</li>
      <li>Plotted field: ${sourceLink(recovery, "pub fn element_nodal_field(", "the averaging methods, threshold and bodies")},
        ${sourceLink(recovery, "pub fn nodal_recovery_corners(", "patch recovery from corner values")};
        the app calls them in ${sourceLink(plotted, "export function elementNodeVonMises(", "the von Mises field")}
        and ${sourceLink(plotted, "export function plottedField(", "the plotted field")}.
        Safety factor: ${sourceLink("crates/kofem-fem/src/safety_factor.rs", "let averaging =", "the averaging it reads")}.</li>
      <li>Dassault Systèmes, Abaqus/CAE User’s Guide (2026):
        ${abaqus("simacae-c-resconceptcompute", "Understanding how results are computed")},
        ${abaqus("simacae-c-resconceptaverage", "Understanding result value averaging")},
        ${abaqus("simacae-t-resaverage", "Controlling result averaging")} and
        ${abaqus("simacae-t-resquantity", "Displaying field output values or discontinuities")};
        Abaqus Scripting Reference Guide (2026),
        ${abaqus("simaker-c-basicoptionspyc", "BasicOptions object", "SIMACAEKERRefMap")};
        openly readable on the Virginia Tech documentation server.</li>
      <li>EDF, code_aster source (GPL):
        <a href="https://gitlab.com/codeaster/src/-/blob/main/bibfor/elements/inmat6.F90"><code>inmat6.F90</code></a>
        (Gauss points to vertices) and
        <a href="https://gitlab.com/codeaster/src/-/blob/main/bibfor/calculel/cescns.F90"><code>cescns.F90</code></a>
        (the nodal mean).</li>
      <li>Dhondt, CalculiX CrunchiX source (GPL):
        <a href="https://github.com/Dhondtguido/CalculiX/blob/master/src/extrapolate.f"><code>extrapolate.f</code></a>
        (extrapolation and the nodal mean) and
        <a href="https://github.com/Dhondtguido/CalculiX/blob/master/src/zienzhu.f"><code>zienzhu.f</code></a>
        (patch recovery, and the average for a patch of fewer than five
        hexahedra or quadratic tetrahedra).</li>
      <li>Bathe, <cite>Finite Element Procedures</cite>, second edition (2014),
        displacement interpolation, stress calculation and its accuracy; no
        open copy is currently available.
        Hughes, <cite>The Finite Element Method: Linear Static and Dynamic
        Finite Element Analysis</cite> (2000), Lagrange shape functions; not
        openly available.</li>
      <li>Barlow, “Optimal stress locations in finite element models”,
        <cite>International Journal for Numerical Methods in Engineering</cite>
        10 (1976) 243–251, the optimal sampling points; not openly
        available.</li>
      <li>Zienkiewicz and Zhu, “The superconvergent patch recovery and a
        posteriori error estimates”, <cite>International Journal for
        Numerical Methods in Engineering</cite> 33 (1992) 1331–1364 and
        1365–1382; not openly available. Guo and Zhang, “Recovery techniques
        for finite element methods” (2024),
        <a href="https://arxiv.org/abs/2412.03787">arXiv:2412.03787</a>,
        an open account of patch recovery, its patches at the boundary
        (Section 3.1, Remark 3.4) and its limits for quadratic elements
        (Remark 4.12).</li>
      <li>González-Estrada, Nadal, Ródenas, Kerfriden, Bordas and Fuenmayor,
        “Mesh adaptivity driven by goal-oriented locally equilibrated
        superconvergent patch recovery” (2013),
        <a href="https://arxiv.org/abs/1209.3102">arXiv:1209.3102</a>,
        Sections 3.1 and 3.2.1: why recovery loses accuracy on boundaries, and
        separate fits on either side of a material interface.</li>
      <li>Keating, Felippa and Park, “Error estimation and adaptive mesh
        refinement for parallel analysis of shell structures”, University of
        Colorado report CU-CAS-94-23 (1994),
        <a href="https://ntrs.nasa.gov/api/citations/19950011077/downloads/19950011077.pdf">NASA Technical Reports Server</a>,
        Sections 1 and 2.3: stress jumps between elements as a measure of
        solution quality, and jumps that are physical.</li>
      <li>ESRD, “<a href="https://www.esrd.com/what-are-the-key-quality-checks-for-fea-solution-verification/">What are the key quality checks for FEA solution verification?</a>”
        (2019), quality check 3: plot stress without averaging.</li>
    </ul>`,
};
