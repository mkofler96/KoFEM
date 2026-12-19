// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { sourceLink } from "../../source-links.mjs";
import { equation, matrixEquation, tex } from "../operators/math.mjs";
import { gradient, worked } from "./stress-example.mjs";
import { figure } from "../figures/index.mjs";
import { resultViewer } from "../viewers/index.mjs";

export default {
  slug: "results/displacement-and-stress",
  description:
    "Follow displacement through strain and stress to von Mises, then distinguish KoFEM's element corner stresses from the recovered or averaged contour, its colours and the deformation scale.",
  sections: [
    ["recovery", "From displacement to stress"],
    ["von-mises", "What von Mises measures"],
    ["worked-example", "Worked example: recover a stress tensor"],
    ["sampling", "What the solid solver returns"],
    ["averaging", "From element samples to a contour"],
    ["display", "Fields, units and deformation scale"],
    ["verification", "A public stress verification case"],
    ["sources", "Implementation and references"],
  ],
  body: `
    <p class="lede">How are nodal displacement and element von Mises stress produced and displayed?</p>
    <p>The linear solve finds displacement coefficients. Differentiating the
      displacement field gives strain; a material law gives stress. A contour
      plot adds averaging, colours and a deformed display shape. Each step
      changes what a reported value means.</p>
    <p>This page covers static, small-strain, isotropic linear-elastic solids.
      KoFEM details below refer to the ordinary solid solve. Shell surface
      stress and optimization results require their own interpretation.</p>

    <h2 id="recovery">From displacement to stress</h2>
    <p>The <a href="/theory/numerical-methods/elements-and-quadrature/">finite element approximation</a>
      reconstructs displacement ${tex("u_h")} from shape functions ${tex("N_a")}
      and solved vector coefficients ${tex("d_a")}. The subscript ${tex("h")}
      marks the discrete field and ${tex("a")} indexes its basis functions.</p>
    ${equation("u_h(x) = \\sum_a N_a(x)d_a, \\quad ∇u_h(x) = \\sum_a d_a⊗∇N_a(x).", "Displacement is the shape-function interpolation of solved coefficients; differentiating the shape functions gives its spatial gradient")}
    <p>Here ${tex("x")} is the original position. In the app’s N–mm convention,
      ${tex("u_h")} and ${tex("d_a")} are in mm; ${tex("N_a")} is dimensionless
      and ${tex("∇N_a")} has units 1/mm. Thus the gradient and strain are dimensionless.
      See <a href="/theory/notation/#discrete-displacement">discrete notation</a>
      and the <a href="/theory/operators/gradient-divergence/#symmetric-gradient">symmetric gradient</a>.</p>
    ${equation("ε_{ij} = \\frac{1}{2}(∂u_i/∂x_j + ∂u_j/∂x_i), \\quad σ_{ij} = λ ε_{kk}δ_{ij} + 2μ ε_{ij}.", "Small strain is the symmetric displacement gradient; isotropic stress is lambda times the strain trace on the diagonal plus twice mu times strain")}
    <p>${tex("ε_{ij}")} and ${tex("σ_{ij}")} are the
      <a href="/theory/notation/#strain">strain</a> and
      <a href="/theory/notation/#stress">Cauchy stress</a> components.
      Repeated ${tex("k")} sums the three diagonal strains, and
      ${tex("δ_{ij}")} is 1 on the diagonal and 0 elsewhere. The
      <a href="/theory/notation/#lame-parameters">Lamé material relations</a>
      give ${tex("μ = E/[2(1+ν)]")} and
      ${tex("λ = Eν/[(1+ν)(1-2ν)]")} from Young’s modulus ${tex("E")}
      and Poisson’s ratio ${tex("ν")}. Stress and both moduli have units MPa.
      Tensor shear strain is half engineering shear; stress shear is not doubled.</p>
    <p>Stress recovery evaluates these derivatives and the material law after
      the solve. Continuous displacement across element boundaries does not
      require continuous derivatives there. Adjacent elements can therefore
      predict different stresses at a shared location.</p>

    <h2 id="von-mises">What von Mises measures</h2>
    <p>Remove the mean normal stress to form the deviatoric tensor ${tex("s")};
      ${tex("σ_{\\mathrm{vm}}")} is its non-negative equivalent stress:</p>
    ${equation("s_{ij} = σ_{ij} - \\frac{σ_{kk}}{3}δ_{ij}, \\quad σ_{\\mathrm{vm}} = \\sqrt{\\frac{3}{2}s_{ij}s_{ij}}.", "Deviatoric stress subtracts the mean normal stress; von Mises is the square root of three halves times its double contraction")}
    ${equation("σ_{\\mathrm{vm}}^2 = \\frac{(σ_{xx}-σ_{yy})^2+(σ_{yy}-σ_{zz})^2+(σ_{zz}-σ_{xx})^2}{2} + 3(σ_{xy}^2+σ_{yz}^2+σ_{xz}^2).", "The squared von Mises stress combines half the squared normal-stress differences with three times the squared shear stresses")}
    <p>The double sum counts both symmetric off-diagonal entries. Von Mises
      has stress units and is independent of coordinate rotation. Uniaxial
      tension and compression of the same magnitude give the same value;
      hydrostatic stress alone gives zero. It discards signs and directions.</p>
    <p>Comparing it with a uniaxial yield stress is useful for a material that
      follows a von Mises yield criterion, commonly an isotropic ductile metal.
      It does not by itself assess brittle fracture, fatigue, buckling or a
      pressure-sensitive material. KoFEM’s linear-elastic calculation does not
      simulate yielding or stress redistribution after yield.</p>

    <h2 id="worked-example">Worked example: recover a stress tensor</h2>
    <p>Use ${tex("E = 200000")} MPa and ${tex("ν = 0.25")}, so
      ${tex("λ = μ = 80000")} MPa. With coordinates in mm, prescribe the
      affine displacement field ${tex("u_x = 0.000525x + 0.000375y")},
      ${tex("u_y = 0.000150y")} and ${tex("u_z = -0.000225z")}, in mm.</p>
    ${matrixEquation("∇u =", gradient, "Displacement gradient of the affine worked example, dimensionless")}
    <p>The diagonal strains are 0.000525, 0.000150 and −0.000225;
      their trace is 0.000450. Tensor shear ${tex("ε_{xy} = 0.0001875")}
      gives ${tex("σ_{xy} = 2 × 80000 × 0.0001875 = 30")} MPa.
      The volumetric contribution is ${tex("λ ε_{kk} = 36")} MPa:</p>
    ${matrixEquation(
      "σ =",
      worked.stress.map((row) => row.map((value) => Math.round(value))),
      "Recovered stress tensor in MPa",
    )}
    <p>The mean normal stress is 60 MPa, so the deviatoric diagonal is
      (60, 0, −60) MPa. The shear terms contribute twice:</p>
    ${equation("σ_{\\mathrm{vm}} = \\sqrt{\\frac{3}{2}(60^2+0^2+(-60)^2+2 × 30^2)} = \\sqrt{13500} \\approx 116.19\\,\\mathrm{MPa}.", "The example has von Mises stress square root of 13500, approximately 116.19 MPa")}
    <p>A ${sourceLink("web/theory/results/stress-example.mjs", undefined, "checkable calculation")}
      verifies the tensor, shear factor and invariant, including hydrostatic,
      pure-shear and reversed-sign checks.</p>

    <h2 id="sampling">What the solid solver returns</h2>
    <p>The ordinary solid solve exports three translations per mesh vertex
      in vertex order and, for every element, the stress tensor at each of its
      corners, computed from the full solved displacement gradient there and
      that element’s material law. It also keeps one von Mises value per
      element at the reference-element centre, the point of a one-point rule.
      A hexahedron’s corner stress is extrapolated from its 2 × 2 × 2 Gauss
      points, where its stress is most accurate;
      <a href="/theory/results/nodal-and-element-results/#kofem">nodal and element results</a>
      lists how every element type finds its corners.</p>
    <p>On a straight-sided linear tetrahedron the displacement gradient is
      constant, so its corners equal its centre. In a trilinear hexahedron or a
      quadratic element, stress varies within the element, and the corners
      carry that variation to the element’s surface. The quadratic solve uses
      its higher-order displacement field for recovery, but the returned
      displacement array contains only vertex values. The viewer does not
      reconstruct the complete quadratic field.</p>
    <p>The static result selector provides displacement magnitude,
      ${tex("U_x")}, ${tex("U_y")}, ${tex("U_z")}, von Mises stress, the six
      stress components and the principal stresses ${tex("σ_1")} and
      ${tex("σ_3")}. Every stress field is computed at each element corner
      from that corner’s tensor: von Mises and the principal stresses too.
      The centre value is read only from an analysis file saved before corner
      tensors existed, where each element then shows it at every corner.
      Strain and reaction forces are not contour fields, apart from the
      out-of-plane strain of a 2D plane-stress model.</p>

    <h2 id="averaging">From element samples to a contour</h2>
    <p>Elements that share a node each give their own corner value there.
      The Results panel’s <strong>Nodal averaging</strong> setting decides
      what the contour shows: <strong>Average</strong>, the weighted mean of
      the corner values; <strong>Patch recovery</strong>, a least-squares fit
      at each node to accurate samples of the elements around it;
      <strong>By element type</strong>, the default, which takes the average
      for solid elements and quadratic 2D triangles and patch recovery for
      shell facets and linear 2D triangles; or
      <strong>Unaveraged</strong>, every element’s own values, with the jumps
      between them. The average at node ${tex("a")} is</p>
    ${equation("σ_a^{\\mathrm{avg}} = \\frac{\\sum_{e∋a} w_e σ_{e,a}}{\\sum_{e∋a} w_e}.", "A displayed node takes the weighted mean of the corner values of the elements sharing that node")}
    <p>${tex("e")} indexes adjacent elements, ${tex("σ_{e,a}")} is element
      ${tex("e")}’s value at node ${tex("a")} and ${tex("w_e")} its averaging
      weight: the volume of every solid element, and area times thickness for
      shell facets and 2D triangles.
      <a href="/theory/results/nodal-and-element-results/#averaging">Nodal and element results</a>
      explains patch recovery, the averaging threshold and averaging within
      bodies, and what averaging can hide at a peak.</p>
    ${figure("stress-averaging", "Four elements share a node: one at 100 MPa and three at 150 MPa. Equal weights give the same 137.5 MPa as the volume-weighted example below. The contour interpolates the averaged nodal values and hides the jump between elements.")}
    <p>For two tetrahedra of volumes 1 and 3 mm³ with values 100 and
      150 MPa, the average at a shared node is ${tex("(1 × 100 + 3 × 150)/4")}, or
      <strong>137.5 MPa</strong>. This is an average of equivalent stresses,
      not von Mises computed from an averaged tensor. Equal-volume uniaxial
      tensors of +100 and −100 MPa would average to zero stress, but their
      von Mises values average to 100 MPa.</p>
    <p>By default averaging reaches across bodies at the nodes they share;
      where two materials meet, turn <strong>Average across bodies</strong>
      off to keep the real jump. Coincident but distinct nodes, such as the
      two sides of a tie, never average together. Smoothing can hide element
      jumps and reduce or raise a local peak. It provides no error
      estimate: the unaveraged plot shows where the elements still
      disagree.</p>
    <p>The automatic legend range spans the field over all element corners.
      The result summary reads the largest value at each node over all model
      nodes, including interior nodes. The viewport draws boundary faces,
      splits quads into triangles and colours each face corner from its own
      element’s value there. The renderer interpolates vertex colours over
      each triangle. A smooth-looking surface is a display of averaged
      values, not additional stress samples or proof of accuracy.</p>

    <h2 id="display">Fields, units and deformation scale</h2>
    <p>Displacement components keep their global-axis signs; magnitude is
      ${tex("|u| = \\sqrt{u_x^2+u_y^2+u_z^2}")}. The app labels them in mm and
      von Mises in MPa (N/mm²). The solver does no dimensional conversion:
      geometry, material inputs and loads must already be coherent. See
      <a href="/theory/foundations/consistent-units/#material-values">consistent units and modulus/stress conversion</a>.</p>
    <p>The shape uses original position plus scaled displacement. The UI’s
      “1×” multiplies an <em>automatic</em> scale, not physical displacement
      at true scale. For non-negligible displacement, KoFEM sets the largest
      absolute displacement component to 20% of the model’s largest bounding-box
      span, then multiplies by the slider value. At 0× the shape is undeformed.
      Scaling changes positions on screen; it does not change solved displacement,
      strain, stress or the small-strain assumptions.</p>
    <p>Automatic legend limits rescale for each result. Identical red regions
      in two plots can represent different stresses. Manual limits affect
      colours and saturate values outside the chosen range; the numerical
      result summary still uses the computed field extrema.</p>

    <h2 id="verification">A public stress verification case</h2>
    <p>The <a href="/examples/plate-with-hole/">plate-with-hole verification case</a>
      compares the largest nodal von Mises stress on the hole face, divided by
      nominal tension, with the concentration factor of its strip, 3.14
      (Kirsch’s infinite plate gives 3). At the free edge’s peak the remaining
      tangential stress is uniaxial, so its magnitude equals von Mises.</p>
    ${figure("plate-hole-concentration", "Kirsch’s solution for a circular hole in an infinite plate under remote tension. The stress along the line above the hole is three times the remote stress at the hole edge and falls quickly with distance.")}
    <p>The public case explains its discretization error; its tolerance
      applies to that benchmark. Its measured peak is the app’s default
      plotted field, averaged at the nodes: the value the
      Results panel’s hand check shows, so you compare like with like when
      you open the case in the app.</p>
    ${resultViewer("plate-with-hole", {
      caption:
        "Von Mises stress of the plate-with-hole case, averaged at the nodes as the app displays it by default. The peak sits at the hole edge, on the line across the plate perpendicular to the load.",
    })}
    <p>Continue with <a href="/theory/results/interpretation-and-convergence/">interpretation and convergence</a>
      before using a peak for a design decision.</p>

    <h2 id="sources">Implementation and references</h2>
    <p>KoFEM’s solid solve runs in its Rust finite-element module.</p>
    <ul class="refs">
      <li>${sourceLink("crates/kofem-fem/src/stress.rs", "pub fn corner_stress_tensors(", "Element corner stresses")},
        ${sourceLink("crates/kofem-fem/src/stress.rs", "pub fn von_mises(mesh:", "element-centre recovery")}
        and ${sourceLink("web/src/lib/solve/amg.ts", "const readSolution = (solution: ElasticSolution) => {", "vertex displacements and result arrays after the linear solve")}.</li>
      <li>${sourceLink("crates/kofem-fem/src/patch_recovery.rs", "pub fn element_nodal_field(", "Nodal averaging and patch recovery")},
        ${sourceLink("web/src/lib/resultField.ts", "export function plottedField(", "plotted field")},
        ${sourceLink("web/src/components/viewport/ResultsColormap.tsx", "const nodeColor", "legend mapping and boundary colours per element")},
        ${sourceLink("web/src/lib/deformScale.ts", "const TARGET_DEFORM_FRACTION", "automatic deformation scaling")},
        ${sourceLink("web/src/components/viewport/useMeshTopology.ts", "const modelSize = useMemo(", "model span")},
        ${sourceLink("web/src/components/panel/ResultsPanel.tsx", "export function ResultsPanel(", "summary and display controls")}
        and ${sourceLink("web/src/store/resultsSlice.ts", "export interface SolverResult", "static result interface")}.</li>
      <li>Shells use membrane-plus-bending stress at the worse of their two
        surfaces: ${sourceLink("crates/kofem-fem/src/shell/stress.rs", "pub fn shell_von_mises(mesh:", "shell result")}
        and ${sourceLink("crates/kofem-wasm/src/mixed.rs", "#[wasm_bindgen(js_name = vonMisesTets)]", "coupled result")}. Auto-shell
        additionally ${sourceLink("web/src/lib/solve/autoShell.ts", "// Von Mises per ORIGINAL", "maps shell stresses onto original elements")}.
        These are different measures from solid centre samples; see the
        <a href="/theory/shells/formulation/">shell chapter</a>.</li>
      <li>Malvern, <cite>Introduction to the Mechanics of a Continuous Medium</cite>
        (1969), small strain, isotropic elasticity and stress invariants;
        Timoshenko and Goodier, <cite>Theory of Elasticity</cite>, third edition
        (1970), the circular-hole solution.</li>
    </ul>`,
};
