// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { sourceLink } from "../../source-links.mjs";
import { equation, tex } from "../operators/math.mjs";
import { table } from "./evidence.mjs";

import {
  barStiffness,
  gray,
  inputs,
  linearGray,
  solidVoid,
} from "./simp-example.mjs";
import { figure } from "../figures/index.mjs";

const n = (value) => Number(value.toPrecision(6)).toString().replace("-", "−");

export default {
  slug: "optimization/simp",
  description:
    "How SIMP topology optimization turns a linear-elastic FEM model into a density design problem: element densities, the penalized stiffness with a floor, compliance and volume objectives, and the self-adjoint sensitivity, with a two-bar worked calculation.",
  sections: [
    ["design-variables", "One density per element"],
    ["interpolation", "Penalized stiffness and its floor"],
    ["problems", "Objectives and constraints"],
    ["sensitivities", "Compliance sensitivity without an extra solve"],
    ["load-cases", "Several load cases"],
    ["worked-example", "Two bars sharing one load"],
    ["domains", "Solid, shell, coupled and 2D design domains"],
    ["references", "Implementation and references"],
  ],
  body: `
    <p class="lede">How does SIMP turn a solid FEM problem into a density optimization problem?</p>
    <p>A static analysis answers “how does this part deform?”. Topology
      optimization asks a different question: “where should material be,
      inside a given design space, so the part is as stiff as possible for a
      given amount of it?”. SIMP (solid isotropic material with penalization)
      answers it by giving every finite element a material density and letting
      an optimizer adjust those densities, one linear-elastic analysis at a time.</p>

    <h2 id="design-variables">One density per element</h2>
    <p>Mesh the whole design space once. Each element ${tex("e")} gets a
      <a href="/theory/notation/#design-density">design density</a>
      ${tex("ρ_e")} between 0 (void) and 1 (solid material). It is a
      dimensionless fraction, not the mass density of the material.
      The mesh, supports and loads stay fixed for the whole run; only the
      element densities change.</p>
    <p>Because ${tex("ρ_e")} is constant over an element, the element is
      also the smallest feature the design can describe. KoFEM’s solid
      optimizer always uses linear (order 1) tetrahedra or hexahedra with one
      density per element, whatever order a static solve of the same model
      uses. The resulting shape is therefore a pattern of elements, not a CAD
      surface; <a href="/theory/optimization/interpreting-designs/">interpreting optimized designs</a>
      explains how to read and export it.</p>

    <h2 id="interpolation">Penalized stiffness and its floor</h2>
    <p>The analysis needs a stiffness for every density. With
      ${tex("E_0")} the full-material
      <a href="/theory/notation/#young-modulus">Young’s modulus</a> of the
      element’s own body, KoFEM uses the modified SIMP interpolation:</p>
    ${equation("E(ρ_e)=E_{\\mathrm{min}}+ρ_e^{p}(E_0-E_{\\mathrm{min}}),\\quad s(ρ_e)=\\frac{E(ρ_e)}{E_0}=\\frac{E_{\\mathrm{min}}}{E_0}+ρ_e^{p}\\left(1-\\frac{E_{\\mathrm{min}}}{E_0}\\right).", "Young's modulus is a stiffness floor plus density to the power p times the remaining modulus; s is its ratio to the full-material modulus")}
    <p>The <a href="/theory/notation/#simp-penalty">penalty</a> ${tex("p")}
      (default 3) makes intermediate density poor value: at ${tex("ρ_e=0.5")}
      an element costs half its volume but provides only
      ${tex("0.5^3=0.125")} of its stiffness. A stiffness-seeking optimizer
      is therefore pushed towards 0 or 1. With ${tex("p=1")}, stiffness and
      volume are proportional and a gray “half-material” region is as good
      as solid and void; the worked example below shows this. KoFEM uses the
      power law as a numerical device for reaching a solid–void layout; a
      gray element is not a validated porous material.</p>
    ${figure("simp-interpolation", "SIMP stiffness against density for several penalties. With p = 3, half density gives only one eighth of the stiffness, so intermediate densities are poor value and the optimizer drives elements towards 0 or 1.")}
    <p>The <a href="/theory/notation/#stiffness-floor">stiffness floor</a>
      ${tex("E_{\\mathrm{min}}/E_0=10^{-9}")} is fixed in the optimizer and is
      not a user input. Without it a void element would contribute zero
      stiffness, and a node surrounded by void would leave the global
      stiffness matrix singular. The floor keeps it positive definite for
      a supported model, at the price of very large stiffness contrasts that make the
      <a href="/theory/numerical-methods/linear-solve/">iterative solve</a> harder.</p>
    <p>Element stiffness is linear in ${tex("E")}, so the full-material
      element matrix ${tex("\\mathbf{K}_e^0")} is integrated once and only
      scaled afterwards:</p>
    ${equation("\\mathbf{K}(ρ)=\\sum_e s(ρ_e)\\,\\mathbf{K}_e^0.", "The global stiffness is the assembly of each full-material element matrix scaled by its stiffness ratio")}
    <p>Assembly follows the same rules as a static solve; see
      <a href="/theory/numerical-methods/assembly/">assembly</a>.</p>

    <h2 id="problems">Objectives and constraints</h2>
    <p>Let ${tex("\\mathbf{d}(ρ)")} solve ${tex("\\mathbf{K}(ρ)\\mathbf{d}=\\mathbf{f}")}
      for a fixed load vector ${tex("\\mathbf{f}")}. The
      <a href="/theory/notation/#compliance">compliance</a> is the work done
      by the load, twice the stored strain energy:</p>
    ${equation("c(ρ)=\\mathbf{f}^{\\mathrm{T}}\\mathbf{d}(ρ)=\\mathbf{d}^{\\mathrm{T}}\\mathbf{K}(ρ)\\mathbf{d}.", "Compliance is the load vector dotted with the displacement, equal to displacement times stiffness times displacement")}
    <p>Lower compliance means a stiffer structure under <em>that</em> load
      case. It is measured in work units (N·mm with N and mm). With element
      volume ${tex("V_e")}, the material volume is
      ${tex("V(ρ)=\\sum_e ρ_eV_e")}. KoFEM offers two formulations, both
      with ${tex("ρ_{\\mathrm{min}}≤ρ_e≤1")}:</p>
    ${equation("\\text{minimum compliance:}\\quad \\mathrm{min}_{ρ}\\; c(ρ)\\quad \\text{subject to}\\quad V(ρ)≤v_{\\mathrm{f}}\\sum_e V_e,", "Minimize compliance subject to the volume being at most the target volume fraction of the design space")}
    ${equation("\\text{minimum volume:}\\quad \\mathrm{min}_{ρ}\\; V(ρ)\\quad \\text{subject to}\\quad c(ρ)≤c_{\\mathrm{allow}}.", "Minimize volume subject to compliance at most an allowed value")}
    <p>The <a href="/theory/notation/#volume-fraction">volume fraction</a>
      ${tex("v_{\\mathrm{f}}")} is a fraction of the meshed design space.
      The compliance limit ${tex("c_{\\mathrm{allow}}")} is in the model’s
      own work units, so it has no universal default. A minimum-volume run
      starts from full material; if even that design exceeds
      ${tex("c_{\\mathrm{allow}}")}, the optimizer stops with an explicit error.
      Either formulation can also carry a maximum von Mises stress limit on
      all-solid models; <a href="/theory/optimization/constraints-and-convergence/#stress-constraint">stress-constrained runs</a>
      change several details of the loop.</p>
    <p>Both formulations need a load and at least one fixed support. The
      optimizer rejects non-zero prescribed displacements, for the reason given
      in the next section.</p>

    <h2 id="sensitivities">Compliance sensitivity without an extra solve</h2>
    <p>A gradient-based optimizer needs ${tex("∂c/∂ρ_e")} for every element.
      Differentiate the equilibrium equation with a design-independent load:</p>
    ${equation("\\frac{∂\\mathbf{K}}{∂ρ_e}\\mathbf{d}+\\mathbf{K}\\frac{∂\\mathbf{d}}{∂ρ_e}=\\mathbf{0}\\quad⇒\\quad \\frac{∂c}{∂ρ_e}=\\mathbf{f}^{\\mathrm{T}}\\frac{∂\\mathbf{d}}{∂ρ_e}=-\\mathbf{d}^{\\mathrm{T}}\\frac{∂\\mathbf{K}}{∂ρ_e}\\mathbf{d}.", "Differentiating K d equals f gives the derivative of compliance as minus d transpose times the stiffness derivative times d")}
    <p>The last step uses ${tex("\\mathbf{f}^{\\mathrm{T}}\\mathbf{K}^{-1}=\\mathbf{d}^{\\mathrm{T}}")},
      valid because ${tex("\\mathbf{K}")} is symmetric. Only element
      ${tex("e")} depends on ${tex("ρ_e")}, so with the
      <a href="/theory/notation/#element-strain-energy">element strain-energy measure</a>
      ${tex("q_e=\\mathbf{d}_e^{\\mathrm{T}}\\mathbf{K}_e^0\\mathbf{d}_e")}:</p>
    ${equation("\\frac{∂c}{∂ρ_e}=-s'(ρ_e)\\,q_e=-pρ_e^{p-1}\\left(1-\\frac{E_{\\mathrm{min}}}{E_0}\\right)q_e≤0,\\quad \\frac{∂V}{∂ρ_e}=V_e.", "The compliance sensitivity is minus the interpolation slope times the element strain energy and is never positive; the volume sensitivity is the element volume")}
    <p>The problem is <em>self-adjoint</em>: the displacement already solved
      for gives every sensitivity, with no second solve. Adding material never
      makes this structure more compliant. Two assumptions carry the result:
      the load does not depend on ${tex("ρ")}, and supports hold
      ${tex("\\mathbf{d}=\\mathbf{0}")}. A non-zero prescribed displacement would make
      ${tex("\\mathbf{f}^{\\mathrm{T}}\\mathbf{d}")} differ from the strain-energy
      expression and need a separate adjoint, which KoFEM does not implement;
      it rejects such models rather than follow a wrong gradient. Body loads
      that scale with density, such as self-weight, are not part of the
      current formulation.</p>
    <p class="note">The solid loop solves every SIMP analysis with multigrid
      conjugate gradients to a relative residual ${tex("|\\mathbf{r}|_2/|\\mathbf{f}|_2")}
      of ${tex("10^{-8}")}, tighter than the static solid solve. The
      sensitivity is quadratic in the displacement, so a loose solve would
      bias it. Shell and coupled runs stop at ${tex("10^{-5}")}, because thin-wall
      systems with void regions condition poorly.</p>

    <h2 id="load-cases">Several load cases</h2>
    <p>Loads that act at different times are <em>load cases</em>
      ${tex("k")}: each has its own load vector ${tex("\\mathbf{f}_k")} on the
      same supports. The stiffness does not depend on the load, so every
      design is analysed once per case,
      ${tex("\\mathbf{K}(ρ)\\mathbf{d}_k=\\mathbf{f}_k")}, and case
      ${tex("k")} has the compliance ${tex("c_k=\\mathbf{f}_k^{\\mathrm{T}}\\mathbf{d}_k")}.
      Minimum compliance then minimizes their weighted mean,</p>
    ${equation("c_{\\mathrm{mean}}(ρ)=\\frac{\\sum_k w_k\\,c_k(ρ)}{\\sum_k w_k},\\quad \\frac{∂c_{\\mathrm{mean}}}{∂ρ_e}=\\frac{1}{\\sum_k w_k}\\sum_k w_k\\frac{∂c_k}{∂ρ_e}.", "The mean compliance is the sum of weight times compliance over the load cases, divided by the sum of the weights; its sensitivity is the same mean of the sensitivities of the cases")}
    <p>with the weights ${tex("w_k>0")} set per case, 1 by default. Only their
      ratios matter. A limit is not averaged: in a minimum-volume run
      ${tex("c_k≤c_{\\mathrm{allow}}")} holds for every case, and so does a
      stress limit, each as a constraint of its own. The reported compliance is
      then the largest of the cases.</p>
    <p>This is not the same as applying all loads together. Two opposite loads
      in one case cancel and need no material; in two cases each has to be
      carried.</p>

    <h2 id="worked-example">Two bars sharing one load</h2>
    <p>Two parallel bars connect a fixed support to one loaded node, so they
      share the same extension ${tex("u")}. Each has
      ${tex(`E_0=${inputs.young}\\text{ MPa}`)}, area
      ${tex(`A=${inputs.area}\\text{ mm}^2`)} and length
      ${tex(`L=${inputs.length}\\text{ mm}`)}, so its full-material stiffness
      is ${tex(`k_0=E_0A/L=${barStiffness}\\text{ N/mm}`)}. The load is
      ${tex(`P=${inputs.load}\\text{ N}`)}. The volume budget is one bar:
      ${tex("ρ_1+ρ_2=1")}. Then:</p>
    ${equation("k(ρ)=k_0[s(ρ_1)+s(ρ_2)],\\quad u=\\frac{P}{k},\\quad c=Pu,\\quad q_e=k_0u^2,\\quad \\frac{∂c}{∂ρ_e}=-s'(ρ_e)q_e.", "Parallel stiffness is the sum of scaled bar stiffnesses; extension, compliance, element energy and sensitivity follow")}
    ${table(
      "Two-bar SIMP calculation (N, mm; E_min/E_0 = 1e-9 is negligible here)",
      ["Design", "Stiffness k (N/mm)", "u (mm)", "c (N·mm)", "∂c/∂ρ (N·mm)"],
      [
        [
          `${tex("p=3")}, ${tex("ρ=(0.5,0.5)")}`,
          n(gray.stiffness),
          n(gray.extension),
          n(gray.compliance),
          `${n(gray.sensitivity[0])} each`,
        ],
        [
          `${tex("p=3")}, ${tex("ρ=(1,0)")}`,
          n(solidVoid.stiffness),
          n(solidVoid.extension),
          n(solidVoid.compliance),
          `${n(solidVoid.sensitivity[0])} and ${n(Math.abs(solidVoid.sensitivity[1]))}`,
        ],
        [
          `${tex("p=1")}, ${tex("ρ=(0.5,0.5)")}`,
          n(linearGray.stiffness),
          n(linearGray.extension),
          n(linearGray.compliance),
          `${n(linearGray.sensitivity[0])} each`,
        ],
      ],
    )}
    <p>For the gray design, ${tex("s(0.5)=0.125")}, so
      ${tex("k=1000(0.125+0.125)=250\\text{ N/mm}")},
      ${tex("u=100/250=0.4\\text{ mm}")} and
      ${tex("c=100×0.4=40\\text{ N·mm}")}. Each bar’s
      ${tex("q_e=1000×0.4^2=160\\text{ N·mm}")} and
      ${tex("s'(0.5)=3×0.5^2=0.75")}, giving
      ${tex("∂c/∂ρ_e=-0.75×160=-120\\text{ N·mm}")}.</p>
    <p>With the penalty, putting all material into one bar is four times
      stiffer than splitting it. With ${tex("p=1")} the split design is as stiff as the solid–void
      one, so nothing drives the optimizer to a crisp answer. The solid–void
      row also shows a weakness of the gradient: at ${tex("ρ_e=0")},
      ${tex("s'(0)=0")}, so a void element receives no direct
      signal to return. Filtering spreads neighbouring information into it;
      see <a href="/theory/optimization/constraints-and-convergence/#filtering">filtering</a>.
      Every number above was checked by script, and each sensitivity was
      compared with a central finite difference of the compliance. That
      verifies the arithmetic and the sensitivity formula, not the production
      optimizer, which has its own finite-difference tests.</p>

    <h2 id="domains">Solid, shell, coupled and 2D design domains</h2>
    <p>The app routes an optimization the same way as a static solve: by the
      element mix of the FEM discretisation. Each element in the model is a
      design variable unless it is kept solid or empty (below); there is no
      separate design-space selection yet.</p>
    ${table(
      "Design domains in KoFEM",
      ["Model", "Design variables and current rules"],
      [
        [
          "All solid",
          "One density per tetrahedron or hexahedron, order 1. Each element keeps its own body’s material, and the density scales that element’s stiffness. Optional maximum-stress constraint. A separate level-set method is also available for minimum compliance; it is not described here.",
        ],
        [
          "All shell",
          "One density per triangular shell facet. Element volume is facet area × thickness, so per-facet thickness is respected. Each facet keeps its own body’s material. No stress constraint.",
        ],
        [
          "Mixed shell and solid, or any coupling",
          "One density field over the tetrahedra followed by the facets. Couplings are geometric constraints, not design variables, and remain intact. Every body keeps its own material, so the relative stiffness of the bodies is kept. No stress constraint.",
        ],
        [
          "2D plane stress or plane strain",
          "One density per triangle, linear or quadratic: a quadratic triangle’s stiffness scales as a whole. Element volume is triangle area × thickness, and the default filter radius is 1.5 times the square root of the mean triangle area, so the depth of a plane strain slice does not widen it. Supports and loads are the 2D solve’s, on the section’s edges. SIMP only, without a stress constraint.",
        ],
      ],
    )}
    <p>Bodies marked Shell must already be idealised into shell elements by
      re-meshing; the optimizer refuses to idealise them itself. The shell
      element and coupling mechanics are explained in
      <a href="/theory/shells/formulation/">shell formulation</a> and
      <a href="/theory/shells/solid-coupling/">solid–shell coupling</a>, the
      2D triangles in
      <a href="/theory/solid-mechanics/plane-stress-and-plane-strain/">plane stress and plane strain</a>.
      A region’s optimization role can keep it solid or empty. Its elements
      are then not design variables, but they count toward the volume and
      take part in the filter.</p>
    <p>By default the elements of a design region at a support or a load are
      kept solid in the same way, with both methods. Where a load enters a
      part the bending moment, and with it the strain energy, can be nearly
      zero, as at the loaded end of a cantilever, so an update driven by
      strain energy removes that material first and cuts the load off the
      design. On a 2D model these are the triangles at a supported or loaded
      edge. On a shell, a pressure or a force spread over the facets acts
      across the whole design and keeps no facet; an edge or a point load
      keeps the facets it touches. A support or load on a coupling’s
      reference point keeps the elements of the surface the coupling grips.
      A region kept empty stays empty. Clear <em>Keep loads and supports
      solid</em> in the Optimize panel to leave these elements to the design;
      an analysis saved before the option existed opens with it cleared.</p>

    <h2 id="references">Implementation and references</h2>
    <ol class="refs">
      <li>Bendsøe and Sigmund, <cite>Topology Optimization: Theory, Methods and Applications</cite>, Springer (2003); and Bendsøe and Sigmund (1999), <cite>Material interpolation schemes in topology optimization</cite>, Archive of Applied Mechanics 69, 635–654.</li>
      <li>Andreassen, Clausen, Schevenels, Lazarov and Sigmund (2011), <cite>Efficient topology optimization in MATLAB using 88 lines of code</cite>, Structural and Multidisciplinary Optimization 43, 1–16. Source of the modified SIMP form used here.</li>
      <li>Sigmund (2001), <cite>A 99 line topology optimization code written in Matlab</cite>, Structural and Multidisciplinary Optimization 21, 120–127: the sum over several load cases, here with weights, in
        ${sourceLink("crates/kofem-fem/src/topology/load_cases.rs", "pub struct LoadCases", "the load cases of a design")}.</li>
      <li>${sourceLink("crates/kofem-fem/src/topology/simp.rs", "pub fn simp_scale(rho:", "interpolation and slope")},
        ${sourceLink("crates/kofem-fem/src/topology/simp.rs", "pub fn new(", "once-per-run element stiffness cache")},
        ${sourceLink("crates/kofem-fem/src/topology/simp.rs", "pub fn evaluate_compliance(", "compliance and self-adjoint sensitivity")},
        ${sourceLink("crates/kofem-fem/src/topology/formulation.rs", "pub fn formulate(inputs:", "objective and constraint rows")} and
        ${sourceLink("crates/kofem-wasm/src/topology.rs", "fn check_homogeneous(fixed_dofs:", "prescribed-displacement guard")}.</li>
      <li>${sourceLink("crates/kofem-fem/src/topology/mixed.rs", "pub struct MixedSimpModel", "shell and coupled SIMP")},
        ${sourceLink("crates/kofem-fem/src/topology/plane.rs", "pub struct PlaneSimpModel", "2D SIMP")},
        ${sourceLink("web/src/lib/solve/route.ts", "export function routeTopOpt(payload:", "design-domain routing")},
        ${sourceLink("crates/kofem-fem/src/topology/simp.rs", "each has its own material, so a", "per-element materials")} and
        ${sourceLink("web/src/lib/regions.ts", "export function passiveElements(", "solid and empty regions")}, and the
        elements kept solid at loads and supports:
        ${sourceLink("crates/kofem-fem/src/topology/mod.rs", "fn elements_touching<", "the elements touching them")} and
        ${sourceLink("web/src/lib/solve/keepSolid.ts", "export function keepSolidNodeIds(", "the nodes of shell and coupled models")}.</li>
      <li>Checks of the per-iteration math, including finite-difference
        sensitivities: ${sourceLink("crates/kofem-fem/tests/topology_simp.rs", "fn assert_sensitivities_match_finite_differences(mut", "solid SIMP")},
        ${sourceLink("crates/kofem-fem/tests/topology_mixed.rs", "fn assert_sensitivities(model:", "shell and coupled SIMP")} and
        ${sourceLink("crates/kofem-fem/tests/topology_plane.rs", "fn linear_triangle_sensitivity_matches_central_differences()", "2D SIMP")}.</li>
    </ol>`,
};
