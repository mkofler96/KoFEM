// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { sourceLink } from "../../source-links.mjs";
import { equation, tex } from "../operators/math.mjs";
import { evidence, number, table } from "./evidence.mjs";
import { figure } from "../figures/index.mjs";

const { mbb, meshIndependence: mi } = evidence;
const count = (value) => value.toLocaleString("en-US");

export default {
  slug: "optimization/constraints-and-convergence",
  description:
    "What happens in each SIMP iteration: reused analysis objects, the radius filter and mesh dependence, the projection that makes a design crisp, MMA updates and move limits, stress constraints, and what convergence does and does not establish, checked on the MBB and cantilever benchmarks.",
  sections: [
    ["iteration", "One iteration, step by step"],
    ["in-engine", "Why the loop runs in the solver module"],
    ["filtering", "Filtering, radius and mesh dependence"],
    ["projection", "A crisp design: the Heaviside projection"],
    ["mma", "Updating densities with MMA"],
    ["stress-constraint", "Maximum-stress constraints"],
    ["termination", "When a run stops"],
    ["benchmarks", "Check the MBB beam and mesh independence"],
    ["references", "Implementation and references"],
  ],
  body: `
    <p class="lede">How do filtering, constraints and convergence shape an optimized design?</p>
    <p><a href="/theory/optimization/simp/">SIMP</a> defines the design
      problem: element densities, a penalized stiffness and compliance or
      volume as the objective. This page follows the loop that solves it, and
      explains what a reported “converged” run means.</p>

    <h2 id="iteration">One iteration, step by step</h2>
    <p>Before the first iteration the optimizer builds, once per run: the order-1
      finite element model, the supported degrees of freedom, the assembled
      load vector ${tex("\\mathbf{f}")}, every full-material element matrix
      ${tex("\\mathbf{K}_e^0")} with its volume and centroid, the filter’s
      neighbour weights, and the optimizer state. A minimum-compliance run
      starts with every density equal to ${tex("v_{\\mathrm{f}}")}; a
      minimum-volume run starts from full material. Each iteration then:</p>
    <ol>
      <li><strong>Analyses</strong> the current design. It scales the cached
        ${tex("\\mathbf{K}_e^0")} by ${tex("s(ρ_e)")}, assembles
        ${tex("\\mathbf{K}(ρ)")} and solves ${tex("\\mathbf{K}\\mathbf{d}=\\mathbf{f}")}
        with conjugate gradients. Nothing is re-meshed or re-integrated. On
        solid models the multigrid hierarchy is rebuilt only every third
        iteration; in between, only its finest matrix is replaced.</li>
      <li><strong>Evaluates</strong> compliance, volume and their
        sensitivities from that one displacement field.</li>
      <li><strong>Filters</strong> the compliance sensitivities over a radius
        ${tex("r_{\\mathrm{min}}")}, or, in a <a href="#projection">crisp
        design</a> run, filters and projects the densities and chains every
        sensitivity back through both.</li>
      <li><strong>Updates</strong> all active densities with one step of the
        method of moving asymptotes (MMA).</li>
      <li><strong>Reports</strong> the analysed design: compliance, volume
        fraction and largest density change are logged, and the density is
        streamed to the viewport. Then it tests the stopping rule.</li>
    </ol>
    <p>Each iteration is therefore a full static
      <a href="/theory/numerical-methods/linear-solve/">linear solve</a> of a
      model with a different stiffness distribution. A run of 50–100
      iterations costs roughly that many static solves, each typically harder
      than the original because void elements create large stiffness contrasts.
      The returned density, the last history entry and the returned
      displacements always describe the same analysed design.</p>

    <h2 id="in-engine">Why the loop runs in the solver module</h2>
    <p>KoFEM’s optimizer is Rust compiled to WebAssembly and runs in a browser
      worker. The run is one object inside that module, which the worker
      advances one iteration per call. Keeping the state there reuses the
      mesh, element matrices, supports, load, filter weights and optimizer
      state for every iteration; only the iteration report and, when asked,
      the density cross into JavaScript.</p>
    <p>The tradeoff is control. The worker steps the run to its end without
      pausing, so cancelling a run terminates the worker; the app keeps the
      last streamed design, marked as cancelled and not converged.
      Progress is visible because each iteration is logged and its analysed
      density is streamed to the viewport.</p>

    <h2 id="filtering">Filtering, radius and mesh dependence</h2>
    <p>Unfiltered SIMP has two well-known failures. Checkerboards — alternating
      solid and void elements — look artificially stiff to low-order elements.
      And refining the mesh lets ever thinner members appear, so the answer
      changes with the mesh instead of converging to one design.</p>
    ${figure("density-filter", "Filter weights around element e: they fall linearly with distance and vanish at the radius r<sub>min</sub>. Features thinner than about the radius cannot form.")}
    <p>KoFEM’s filter introduces a physical length, the
      <a href="/theory/notation/#filter-radius">filter radius</a>
      ${tex("r_{\\mathrm{min}}")}. Elements whose centroids
      ${tex("\\mathbf{x}_e,\\mathbf{x}_i")} are closer than it are neighbours,
      with linear “cone” weights:</p>
    ${equation("H_{ei}=\\mathrm{max}(0,\\,r_{\\mathrm{min}}-|\\mathbf{x}_e-\\mathbf{x}_i|),\\quad g_e^{\\mathrm{f}}=\\frac{1}{\\mathrm{max}(ρ_e,10^{-3})\\sum_i H_{ei}}\\sum_i H_{ei}ρ_ig_i,\\quad g_i=\\frac{∂c}{∂ρ_i}.", "Cone weights fall linearly to zero at the filter radius; the filtered sensitivity is a density-weighted neighbour average of the raw sensitivities")}
    <p>This is Sigmund’s sensitivity filter in the form of Andreassen et al.,
      used for compliance and volume runs. It smooths the information the
      optimizer acts on, not the densities themselves. It is a heuristic: the
      filtered value is not the exact derivative of any function, which works
      well for compliance but not for stress. Stress-constrained runs therefore
      filter densities instead; see <a href="#stress-constraint">maximum-stress constraints</a>.</p>
    <p>Members thinner than about ${tex("2r_{\\mathrm{min}}")} are
      discouraged, so ${tex("r_{\\mathrm{min}}")} acts as a minimum length
      scale only if it spans several elements. In the app,
      <strong>Filter r_min is an absolute length in model units</strong>
      (mm). Left empty, it follows the mesh: 1.5 mean element sizes, or 2 for
      a <a href="#projection">crisp design</a>, where the mean element size is
      the cube root of the mean element volume (on a 2D model, the square root
      of the mean triangle area). A radius you type stays as typed. Compare it
      with your mesh size: a radius smaller than one element leaves each
      element as its own only neighbour and disables the filter.</p>
    <p>Keeping ${tex("r_{\\mathrm{min}}")} fixed while refining the mesh is
      what can make designs mesh-independent: the resolution improves, but the
      admissible member size does not shrink. Changing
      ${tex("r_{\\mathrm{min}}")} changes the problem and therefore the design.
      Mesh independence is a property to check, not a guarantee; see the
      <a href="#benchmarks">two-resolution benchmark</a>.</p>

    <h2 id="projection">A crisp design: the Heaviside projection</h2>
    <p>A filter leaves a band of gray elements about ${tex("r_{\\mathrm{min}}")}
      wide along every member boundary, and where a member is thin compared
      with the radius it can stay gray throughout. <strong>Crisp design</strong>,
      on by default for SIMP, removes that band. The design variables
      ${tex("x")} are first averaged with the cone weights of the
      <a href="#filtering">filter</a>, ${tex("ρ_e^{\\mathrm{f}}=\\sum_i H_{ei}v_ix_i/\\sum_i H_{ei}v_i")},
      with ${tex("v_i")} the element volumes, and the analysed density
      ${tex("ρ_e")} is that average pushed towards 0 or 1 by a
      smoothed step at ${tex("η=0.5")}:</p>
    ${equation("ρ_e=\\frac{\\mathrm{tanh}(βη)+\\mathrm{tanh}\\left(β(ρ_e^{\\mathrm{f}}-η)\\right)}{\\mathrm{tanh}(βη)+\\mathrm{tanh}\\left(β(1-η)\\right)}.", "The tanh projection of Wang, Lazarov and Sigmund in the form of Ferrari and Sigmund, eq. (9): β sets the sharpness, η the density the step is centred on")}
    <p>At ${tex("β=1")} the projection is nearly the identity; as ${tex("β")}
      grows it approaches a step, so every analysed element is close to solid
      or void. Starting sharp traps the design in its first layout, so the
      run starts at ${tex("β=1")} and doubles it, up to 32, each time the
      design settles at the current ${tex("β")} or after 10 iterations at it.
      Ferrari and Sigmund raise ${tex("β")} by a fixed step on a fixed
      schedule instead; doubling reaches the final sharpness in five steps on
      any mesh. MMA keeps its asymptotes across a change of ${tex("β")}:
      restarting them let the first steps at a sharper projection flip whole
      members between void and solid.</p>
    <p>Each sensitivity is chained exactly through the projection and the
      filter. The change that ends a stage, and the run, is measured on the
      analysed density, as Ferrari and Sigmund do: near ${tex("β=32")} a design
      variable can still move while its projected density no longer does. A
      crisp run takes more iterations, which is why the app allows 100. In the
      same mesh the design also comes out stiffer: on the 3D cantilever
      benchmark (30 × 10 × 10 elements) the mean of ${tex("4ρ(1-ρ)")} fell from
      0.26 to 0.013 and the compliance from 348 to 249.</p>
    <p>The gray band also held a plain design’s members together. Without it,
      a mesh only a few elements across a member can give a design whose
      elements touch only at an edge or a corner: linear elements pass force
      through the shared node, so the compliance stays low, but the shape
      falls apart. A crisp run therefore widens the radius it picks from the
      mesh to 2 element sizes; on a beam four cells deep, the design held
      together at 2 and not at 1.5. After a converged run,
      KoFEM checks the design at ${tex("ρ≥0.5")}: every load must reach a support
      through elements that share whole faces (or through a coupling). If one
      does not, the run says the design falls apart and asks for a larger
      radius or a finer mesh. A run stopped at its iteration limit is still
      gray at a lower β, so it is not checked: the limit is what it
      reports.</p>
    <p>A load spread over the whole design domain, such as a pressure on
      every node of a shell, makes a thinner plate everywhere the true optimum.
      The projection then has no member boundary to sharpen and the design
      stays gray. The level-set method draws a sharp boundary by construction
      and does not use the projection.</p>

    <h2 id="mma">Updating densities with MMA</h2>
    <p>The method of moving asymptotes (Svanberg 1987) is KoFEM’s only
      optimizer. At each iterate it replaces the objective and each constraint
      by a separable convex approximation built from the current values and
      gradients, bounded by moving asymptotes either side of each variable,
      and solves that subproblem exactly. The asymptotes widen while a variable
      keeps moving in one direction and contract when it oscillates.</p>
    <p>Each variable stays within ${tex("[ρ_{\\mathrm{min}},1]")} and may
      change by at most the move limit per iteration (default 0.2). Objective
      and constraints are normalized so they are of order one; compliance, for
      example, is divided by its first-iteration value. MMA was chosen over the
      simpler optimality-criteria update because one method then covers
      minimum compliance, minimum volume and stress constraints alike.</p>
    <p>Topology optimization problems are nonconvex. MMA finds a design that
      stops improving locally; it does not prove a global optimum. A different
      starting density, penalty, filter radius, move limit or mesh can produce
      a different layout of similar stiffness.</p>

    <h2 id="stress-constraint">Maximum-stress constraints</h2>
    <p>On all-solid models, either formulation can also require that the
      element-centre von Mises stress not exceed ${tex("σ_{\\mathrm{allow}}")}.
      Three standard devices make that tractable:</p>
    <ul>
      <li><strong>Relaxation.</strong> The constrained stress is
        ${tex("ρ_e^{p-q}σ_{\\mathrm{vm},e}^{0}")}, where ${tex("σ_{\\mathrm{vm},e}^{0}")}
        is the full-material stress of the element’s displacement and
        ${tex("q=p-0.5")} by default. Without it, vanishing elements
        create “singular” optima the optimizer cannot reach.</li>
      <li><strong>Aggregation.</strong> One P-norm (default ${tex("P=8")}) or
        Kreisselmeier–Steinhauser function (default ${tex("P=40")}) replaces
        one constraint per element. An adaptive factor scales it towards the
        true maximum, with a lag of one iteration.</li>
      <li><strong>Adjoint sensitivity.</strong> Stress is not self-adjoint, so
        each iteration adds a second linear solve.</li>
    </ul>
    <p>With several <a href="/theory/optimization/simp/#load-cases">load
      cases</a>, each has its own aggregate and its own constraint, so the
      limit holds in every case.</p>
    <p>These runs use a density filter: the analysed density is the
      ${tex("H")}-weighted average of the design variables, and every gradient
      is chained back exactly. The density lower bound is
      ${tex("ρ_{\\mathrm{min}}=10^{-3}")} rather than 0. The constraint
      controls a relaxed, element-centre, aggregated measure. It does not
      bound the peak stress of a smoothed, re-meshed part, and it is not
      available for shell, coupled or 2D models.</p>

    <h2 id="termination">When a run stops</h2>
    <p>A run is reported as <em>converged</em> when the largest density change
      of an MMA step is below the tolerance (default 0.01), in a crisp design
      run at the final ${tex("β=32")}, <em>and</em> the
      analysed design meets its limits within small slack: 0.5% on a
      compliance limit and on a volume cap that accompanies a stress limit, and
      2% on the true maximum relaxed stress. Otherwise it stops at the
      iteration limit (app default 100). A minimum-volume, crisp design or
      stress-constrained run that ends above its limits returns its last
      design that met them. If no
      iteration ever met a stress limit, the run fails with an explicit error.</p>
    <p>A minimum-compliance run without a stress limit or projection meets
      its volume constraint through MMA itself, so the stopping test there is
      the density change alone. Convergence therefore means “this design stopped moving
      and meets the stated limits”. It does not mean:</p>
    <ul>
      <li>the design is a global optimum, or that small densities have become
        exactly 0 or 1;</li>
      <li>the compliance has converged with mesh refinement;</li>
      <li>the part is strong, stable or manufacturable: compliance concerns
        stiffness under the chosen loads only.</li>
    </ul>
    <p>Satisfying the volume fraction says only how much material was used.
      Judge adequacy by re-analysing the interpreted shape; see
      <a href="/theory/optimization/interpreting-designs/#reanalysis">reanalysis</a>.</p>

    <h2 id="benchmarks">Check the MBB beam and mesh independence</h2>
    <p>The existing topology benchmarks run the shipped WebAssembly optimizer
      on structured hexahedral meshes. Their inputs are normalized:
      ${tex("E_0=1")}, ${tex("ν=0.3")} and a unit total load, so compliance
      is in the matching normalized work unit. They compare a run with
      published layouts and with itself under refinement; there is no
      closed-form optimum.</p>
    <p>The <strong>MBB beam</strong> is half of a simply supported beam with a
      central load, ${mbb.meshDims.L} long and ${mbb.meshDims.W} high and one
      element thick with out-of-plane motion fixed, so it behaves as a planar
      problem. It uses ${mbb.meshDims.nx} × ${mbb.meshDims.ny} elements,
      ${tex(`v_{\\mathrm{f}}=${mbb.settings.constraints.volumeFraction}`)},
      ${tex(`p=${mbb.settings.penalty}`)} and
      ${tex(`r_{\\mathrm{min}}=${mbb.settings.filterRadius}`)}
      (about 1.8 element widths). The <strong>cantilever</strong> is a
      ${mi.box.L} × ${mi.box.H} × ${mi.box.D} box fixed at one end, loaded along
      the bottom edge of the free end, optimized at
      ${tex(`v_{\\mathrm{f}}=${mi.coarse.settings.constraints.volumeFraction}`)}
      on two grids with the same ${tex(`r_{\\mathrm{min}}=${mi.coarse.settings.filterRadius}`)}.</p>
    ${table(
      "Executed topology-optimization benchmarks",
      [
        "Case",
        "Elements",
        "Iterations",
        "Compliance: start → end",
        "Final volume fraction",
      ],
      [
        [
          "MBB half-beam",
          count(mbb.elements),
          `${mbb.iterations}${mbb.converged ? ", converged" : ""}`,
          `${number(mbb.initialCompliance)} → ${number(mbb.finalCompliance)}`,
          number(mbb.finalVolumeFraction, 4),
        ],
        [
          "Cantilever, 10 × 5 × 5",
          count(mi.coarse.elements),
          `${mi.coarse.iterations}${mi.coarse.converged ? ", converged" : ""}`,
          `${number(mi.coarse.initialCompliance)} → ${number(mi.coarse.finalCompliance)}`,
          number(mi.coarse.finalVolumeFraction, 4),
        ],
        [
          "Cantilever, 20 × 10 × 10",
          count(mi.fine.elements),
          `${mi.fine.iterations}${mi.fine.converged ? ", converged" : ""}`,
          `${number(mi.fine.initialCompliance)} → ${number(mi.fine.finalCompliance)}`,
          number(mi.fine.finalVolumeFraction, 4),
        ],
      ],
    )}
    ${figure("mbb-half-beam-layout", "The recorded MBB half-beam densities, one square per element: black above 0.5, grey 0.25–0.5, white below 0.25. The symmetry plane is on the left, the load at its top and the roller at bottom right.")}
    <p>The MBB run reproduces the published layout: a compression chord along
      the top, a tension tie along the bottom and diagonals between them. Its
      compliance falls to ${number((100 * mbb.finalCompliance) / mbb.initialCompliance, 3)}%
      of the uniform start, and ${count(mbb.solidElements)} of
      ${count(mbb.elements)} elements end above 0.9 and
      ${count(mbb.voidElements)} below 0.1. The rest are gray.</p>
    <p>For the cantilever, the fine grid’s density is averaged onto the coarse
      grid. The two converged compliances differ by
      ${number(mi.complianceDifferencePercent, 3)}%, the density fields
      correlate at ${number(mi.densityCorrelation, 4)}, and the regions above
      0.5 overlap with an intersection-over-union of ${number(mi.solidIoU, 4)}.
      This shows the filter holding the layout fixed across one factor-2
      refinement of one problem on structured hexahedra. It does not establish
      mesh independence for unstructured Netgen tetrahedra, other filter radii,
      shells or stress-constrained runs.</p>
    <p>KoFEM’s automated tests rerun both benchmarks with their tolerance
      bands and compare them with the <a href="/theory/optimization.json">recorded numbers</a>. The public
      <a href="/examples/mbb-beam-topopt/">MBB beam example</a> solves the full
      beam from a STEP model on a Netgen mesh in the app.</p>

    <h2 id="references">Implementation and references</h2>
    <ol class="refs">
      <li>Sigmund (2001), <cite>A 99 line topology optimization code written in Matlab</cite>, Structural and Multidisciplinary Optimization 21, 120–127; and Andreassen et al. (2011), <cite>Efficient topology optimization in MATLAB using 88 lines of code</cite>, Structural and Multidisciplinary Optimization 43, 1–16.</li>
      <li>Wang, Lazarov and Sigmund (2011), <cite>On projection methods, convergence and robust formulations in topology optimization</cite>, Structural and Multidisciplinary Optimization 43, 767–784 (no open copy reached), in the form given by Ferrari and Sigmund (2020), <cite>A new generation 99 line Matlab code for compliance topology optimization and its extension to 3D</cite>, Structural and Multidisciplinary Optimization, eqs. (1) and (9) and section 3 (<a href="https://arxiv.org/abs/2005.05436">arXiv:2005.05436</a>).</li>
      <li>Svanberg (1987), <cite>The method of moving asymptotes — a new method for structural optimization</cite>, International Journal for Numerical Methods in Engineering 24, 359–373.</li>
      <li>Le, Norato, Bruns, Ha and Tortorelli (2010), <cite>Stress-based topology optimization for continua</cite>, Structural and Multidisciplinary Optimization 41, 605–620; and Bruggi (2008), <cite>On an alternative approach to stress constraints relaxation in topology optimization</cite>, Structural and Multidisciplinary Optimization 36, 125–141.</li>
      <li>${sourceLink("crates/kofem-fem/src/topology/optimize.rs", "pub fn step(&mut", "iteration loop")},
        ${sourceLink("crates/kofem-fem/src/topology/optimize.rs", "let converged =", "stopping rule")},
        ${sourceLink("crates/kofem-fem/src/topology/filter.rs", "pub fn filter_sensitivity(&self,", "sensitivity filter")},
        ${sourceLink("crates/kofem-fem/src/topology/filter.rs", "pub fn default_filter_radius(volumes:", "default radius")},
        ${sourceLink("crates/kofem-fem/src/topology/projection.rs", "pub struct HeavisideProjection", "projection")},
        ${sourceLink("crates/kofem-fem/src/topology/projection.rs", "pub struct BetaContinuation", "β continuation")},
        ${sourceLink("crates/kofem-fem/src/topology/load_path.rs", "pub fn load_path_joined(", "load-path check")},
        ${sourceLink("crates/kofem-fem/src/topology/mma.rs", "pub struct Mma", "MMA optimizer")},
        ${sourceLink("crates/kofem-fem/src/topology/stress.rs", "pub fn evaluate_stress(", "relaxed, aggregated stress and adjoint")},
        ${sourceLink("web/src/lib/solve/topOptRust.ts", "const STRESS_RHO_MIN", "stress density floor")} and
        ${sourceLink("web/src/lib/solve/topOptRust.ts", "function runToCompletion(", "the worker’s step loop")}.</li>
      <li>${sourceLink("web/src/store/topOptSlice.ts", "export const DEFAULT_TOPOPT_SETTINGS:", "app defaults")} and
        ${sourceLink("examples/validation/topopt/README.md", "# KoFEM topology-optimization", "benchmark descriptions and bands")}.</li>
    </ol>`,
};
