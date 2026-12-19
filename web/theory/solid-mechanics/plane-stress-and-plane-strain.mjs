// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { sourceLink } from "../../source-links.mjs";
import { equation, matrixEquation, tex } from "../operators/math.mjs";
import { figure } from "../figures/index.mjs";
import { loadPlaneRecord } from "./plane-record.mjs";
import { kirschReference, lameReference } from "./plane-formulas.mjs";

const record = loadPlaneRecord();
// Negative values take a true minus sign, as in the equations.
const number = (value, digits = 5) =>
  Number(value.toPrecision(digits))
    .toLocaleString("en-US", { maximumFractionDigits: 12 })
    .replace(/^-/, "−");
const percent = (measured, reference) =>
  `${number(100 * Math.abs(measured / reference - 1), 2)} %`;
const exponent = (value, digits = 4) => {
  const [mantissa, power] = value.toExponential(digits - 1).split("e");
  return tex(`${mantissa.replace("-", "−")} × 10^{${Number(power)}}`);
};
const table = (caption, headings, rows) =>
  `<div class="table-wrap" tabindex="0" role="region" aria-label="${caption.replaceAll(/<[^>]+>/g, "")}; scroll horizontally if needed"><table>
    <caption>${caption}</caption><thead><tr>${headings.map((heading) => `<th scope="col">${heading}</th>`).join("")}</tr></thead>
    <tbody>${rows.map(([label, ...cells]) => `<tr><th scope="row">${label}</th>${cells.map((cell) => `<td>${cell}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;

const { young, poisson, thickness } = record.material;
const cells = (run) => `${run.cells[0]} × ${run.cells[1]}`;
const orderName = (run) => (run.order === 2 ? "Quadratic" : "Linear");

// Kirsch: refined runs first, then the quadratic convergence series.
const kirsch = kirschReference({
  tension: record.kirsch.tension,
  young,
  poisson,
});
const [kirschQuadratic, kirschLinear, kirschCoarse, kirschMedium] =
  record.kirsch.runs;
const kirschRows = [kirschQuadratic, kirschLinear].map((run) => [
  `${orderName(run)}, ${cells(run)} cells`,
  `${number(run.hoopAtTop)} (${percent(run.hoopAtTop, kirsch.hoopAtTop)})`,
  `${number(run.hoopAtSide)} (${percent(run.hoopAtSide, kirsch.hoopAtSide)})`,
  `${number(100 * run.displacementError, 2)} %`,
]);
const convergenceRows = [kirschCoarse, kirschMedium, kirschQuadratic].map(
  (run) => [
    `${cells(run)} cells, ${run.dofs.toLocaleString("en-US")} DOFs`,
    number(run.hoopAtTop),
    percent(run.hoopAtTop, kirsch.hoopAtTop),
    number(run.hoopAtSide),
    percent(run.hoopAtSide, kirsch.hoopAtSide),
  ],
);

// Lamé: plane strain quadratic and linear, then plane stress quadratic.
const lameInput = {
  inner: record.lame.inner,
  outer: record.lame.outer,
  pressure: record.lame.pressure,
  young,
  poisson,
};
const lame = lameReference(lameInput);
const lameRows = record.lame.runs.map((run) => {
  const strain = run.idealisation === "plane_strain";
  const ur = strain ? lame.urStrain : lame.urStress;
  return [
    `${strain ? "Plane strain" : "Plane stress"}, ${orderName(run).toLowerCase()}, ${cells(run)}`,
    `${number(run.hoop)} (${percent(run.hoop, lame.hoop)})`,
    `${number(run.radial)} (${percent(run.radial, lame.radial)})`,
    strain
      ? `${tex("σ_{zz}")} = ${number(run.szz)} (${percent(run.szz, lame.szz)})`
      : `${tex("ε_{zz}")} = ${exponent(run.ezz)} (${percent(run.ezz, lame.ezz)})`,
    `${exponent(run.ur, 5)} (${percent(run.ur, ur)})`,
  ];
});
const [lameStrain, , lameStress] = record.lame.runs;

// Locking: per ν, linear alternating, linear uniform, quadratic, reference.
const strip = record.locking.strip;
const poissons = [...new Set(strip.map((run) => run.poisson))];
const stripRun = (nu, pick) =>
  strip.find((run) => run.poisson === nu && pick(run));
const isReference = (run) => run.order === 2 && run.cells[0] === 80;
const lockingRows = poissons.map((nu) => {
  const reference = stripRun(nu, isReference).tipDeflection;
  const share = (pick) =>
    `${number((100 * stripRun(nu, pick).tipDeflection) / reference, 3)} %`;
  return [
    String(nu),
    number(reference, 5),
    share((run) => run.order === 2 && run.cells[0] === 20),
    share((run) => run.order === 1 && run.diagonals === "alternating"),
    share((run) => run.order === 1 && run.diagonals === "uniform"),
  ];
});
const lastNu = poissons.at(-1);
// Tip deflection at the last ν as a percentage of the reference.
const lastShare = (pick) =>
  (100 * stripRun(lastNu, pick).tipDeflection) /
  stripRun(lastNu, isReference).tipDeflection;
const uniformShare = lastShare(
  (run) => run.order === 1 && run.diagonals === "uniform",
);
const cylinderLinear = record.locking.cylinder.find(
  (run) => run.order === 1 && run.poisson === lastNu,
);
const cylinderExact = lameReference({ ...lameInput, poisson: lastNu });
const alternatingLoss =
  100 - lastShare((run) => run.order === 1 && run.diagonals === "alternating");
const quadraticLoss =
  100 - lastShare((run) => run.order === 2 && run.cells[0] === 20);
const [quadraticStrip] = strip.filter(
  (run) => run.order === 2 && run.cells[0] === 20,
);
const [linearStrip] = strip.filter((run) => run.order === 1);

export default {
  slug: "solid-mechanics/plane-stress-and-plane-strain",
  searchTitle: "Plane stress and plane strain: D matrices, limits",
  description:
    "When plane stress and plane strain hold, how 3D Hooke's law reduces to their D matrices, the 2D triangle stiffness, how KoFEM builds a 2D model, and Kirsch and Lamé checks.",
  sections: [
    ["assumptions", "Assumptions and scope"],
    ["idealisations", "Two ways to drop a dimension"],
    ["reduction", "From 3D Hooke's law to two D matrices"],
    ["weak-form", "The 2D weak form"],
    ["element-stiffness", "Triangle element stiffness"],
    ["kofem-model", "How KoFEM builds a 2D model"],
    ["worked-example", "Worked example: Kirsch and Lamé"],
    ["locking", "Plane strain near incompressibility"],
    ["edge-effects", "What plane stress ignores at edges"],
    ["implementation", "KoFEM implementation"],
    ["references", "Sources and further reading"],
  ],
  body: `
    <p class="lede">When can a 3D part be solved as a 2D model, and what does the 2D model leave out?</p>
    <p>Many parts have one direction along which nothing changes: a thin plate
      loaded in its own plane, or a long dam, pipe or gasket loaded the same way
      along its whole length. Such a part can be solved on one cross-section
      with two displacement components instead of three. The price is an
      assumption about the third direction. <strong>Plane stress</strong>
      assumes the stresses out of the plane are zero; <strong>plane
      strain</strong> assumes the strains out of the plane are zero. This page
      derives what each assumption does to the material law, the weak form and
      the element, then checks both against closed-form solutions. Units are N,
      mm and MPa (N/mm²), as in the <a href="/theory/foundations/consistent-units/">consistent-unit reference</a>.</p>

    <h2 id="assumptions">Assumptions and scope</h2>
    <ul>
      <li><strong>The 3D model of <a href="/theory/solid-mechanics/linear-elasticity/">Linear elasticity</a>:</strong>
        static loads, small displacement and strain, an isotropic linear-elastic
        material per body, no initial stress or thermal strain.</li>
      <li><strong>One plane:</strong> the model lies in a plane with in-plane
        axes ${tex("x")}, ${tex("y")} and normal ${tex("z")}. The unknowns are
        the in-plane <a href="/theory/notation/#displacement">displacements</a>
        ${tex("u_x(x, y)")} and ${tex("u_y(x, y)")}; nothing depends on ${tex("z")}.</li>
      <li><strong>In-plane loads and supports only:</strong> every load and
        support acts along ${tex("x")} or ${tex("y")} on the edge of the
        section. There are no body loads in the 2D model.</li>
      <li><strong>A thickness ${tex("t")} (mm):</strong> the plate thickness under
        plane stress, the depth of the slice the model stands for under plane
        strain.</li>
      <li><strong>Triangles:</strong> 3-node (linear) or 6-node (quadratic)
        triangles with two DOFs per node. A quadratic triangle's edge on a
        curved edge of the part has its mid-side node on the curve; every
        other edge is straight.</li>
    </ul>
    <p>Axisymmetric models, which also reduce a 3D part to a section, are not
      covered here. KoFEM does not solve them.</p>

    <h2 id="idealisations">Two ways to drop a dimension</h2>
    ${figure("plane-idealisations", "Plane stress: a thin plate loaded in its own plane, with stress-free faces. Plane strain: a long prism loaded the same way along its length, whose cross-sections cannot move along it; one slice of depth d stands for all of them.")}
    <p><strong>Plane stress</strong> holds for a plate that is thin compared
      with its other dimensions, loaded only by forces in its own plane, with
      both faces free. The faces carry no traction, so ${tex("σ_{zz}")},
      ${tex("τ_{xz}")} and ${tex("τ_{yz}")} are zero on them. Through a thin
      plate they cannot grow much, so the model sets them to zero everywhere:</p>
    ${equation("σ_{zz} = τ_{xz} = τ_{yz} = 0.", "Plane stress: the normal stress along z and both out-of-plane shear stresses are zero")}
    <p>The plate is still free to thicken or thin. Its strain ${tex("ε_{zz}")}
      is not zero; it follows from the in-plane stresses.</p>
    <p><strong>Plane strain</strong> holds for a long prismatic part whose
      cross-section, material and loads do not change along its axis, and whose
      cross-sections cannot move along that axis because its ends are held
      axially. Then</p>
    ${equation("ε_{zz} = γ_{xz} = γ_{yz} = 0.", "Plane strain: the normal strain along z and both out-of-plane engineering shear strains are zero")}
    <p>Holding the section against axial strain takes an axial stress:
      ${tex("σ_{zz}")} is not zero under plane strain. Dams, tunnels and
      retaining walls held by the ground around them, and pipes whose ends
      are restrained, are the usual examples.</p>
    <p>Length alone is not enough. A long prism whose ends are free carries no
      net axial force, so far from its ends it stretches or shortens uniformly
      along ${tex("z")} instead (generalised plane strain). Its ${tex("σ_{zz}")} and
      ${tex("ε_{zz}")} then differ from plane strain at every section, however long
      the part is.</p>
    <p>A short, thick part fits neither: its out-of-plane stress and strain
      are both significant and it needs a 3D model.</p>

    <h2 id="reduction">From 3D Hooke's law to two D matrices</h2>
    <p>Start from the inverse isotropic law of <a href="/theory/solid-mechanics/linear-elasticity/#isotropic-law">Linear elasticity</a>,
      with <a href="/theory/notation/#young-modulus">Young's modulus</a> ${tex("E")} (MPa)
      and <a href="/theory/notation/#poisson-ratio">Poisson's ratio</a> ${tex("ν")}.
      For the normal strains and the in-plane <a href="/theory/notation/#engineering-shear">engineering shear</a> ${tex("γ_{xy} = 2ε_{xy}")}:</p>
    ${equation("ε_{xx} = \\frac{σ_{xx} - ν(σ_{yy} + σ_{zz})}{E}, \\quad ε_{yy} = \\frac{σ_{yy} - ν(σ_{xx} + σ_{zz})}{E}, \\quad ε_{zz} = \\frac{σ_{zz} - ν(σ_{xx} + σ_{yy})}{E}, \\quad γ_{xy} = \\frac{2(1 + ν)}{E}τ_{xy}.", "Inverse isotropic law: each normal strain is its own normal stress minus nu times the other two, over E; the engineering shear strain is two times one plus nu over E times the shear stress")}
    <p>Each idealisation fixes one of ${tex("σ_{zz}")} and ${tex("ε_{zz}")}, and the
      third line then gives the other. Both relate the in-plane stress vector
      ${tex("(σ_{xx}, σ_{yy}, τ_{xy})")} to the in-plane strain vector
      ${tex("(ε_{xx}, ε_{yy}, γ_{xy})")} by a 3 × 3 matrix ${tex("\\mathbf{D}")}.</p>

    <h3 id="plane-stress-d">Plane stress</h3>
    <p>Set ${tex("σ_{zz} = 0")}. The first two lines then involve only
      ${tex("σ_{xx}")} and ${tex("σ_{yy}")}; solving them for the stresses gives</p>
    ${matrixEquation(
      "\\mathbf{D}_{σ} = \\frac{E}{1 - ν^2}",
      [
        ["1", "ν", "0"],
        ["ν", "1", "0"],
        ["0", "0", "(1 - ν)/2"],
      ],
      "Plane stress D: E over one minus nu squared, times the matrix with rows 1, nu, 0; nu, 1, 0; and 0, 0, one minus nu over 2",
    )}
    <p>and the third line gives the out-of-plane strain:</p>
    ${equation("ε_{zz} = -\\frac{ν}{E}(σ_{xx} + σ_{yy}).", "Plane stress: epsilon zz equals minus nu over E times the sum of the in-plane normal stresses")}
    <p>The same matrix follows from the 6 × 6 matrix of the 3D law by
      eliminating ${tex("ε_{zz}")} with the condition ${tex("σ_{zz} = 0")}. It is finite for every
      ${tex("ν")} up to and including ½: a thin plate can always thicken or thin
      to keep its volume.</p>

    <h3 id="plane-strain-d">Plane strain</h3>
    <p>Set ${tex("ε_{zz} = 0")}. The third line gives the stress that holds the
      section:</p>
    ${equation("σ_{zz} = ν(σ_{xx} + σ_{yy}).", "Plane strain: sigma zz equals nu times the sum of the in-plane normal stresses")}
    <p>Putting it into the first two lines and solving gives</p>
    ${matrixEquation(
      "\\mathbf{D}_{ε} = \\frac{E}{(1 + ν)(1 - 2ν)}",
      [
        ["1 - ν", "ν", "0"],
        ["ν", "1 - ν", "0"],
        ["0", "0", "(1 - 2ν)/2"],
      ],
      "Plane strain D: E over one plus nu times one minus two nu, times the matrix with rows one minus nu, nu, 0; nu, one minus nu, 0; and 0, 0, one minus two nu over 2",
    )}
    <p>This is the in-plane block of the 3D matrix: in Lamé terms its normal
      entries are ${tex("λ + 2μ")} and ${tex("λ")} and its shear entry ${tex("μ")}.
      Its factor ${tex("1/(1 - 2ν)")} grows without bound as ${tex("ν")} approaches ½. A
      section that may neither change its volume nor stretch along
      ${tex("z")} becomes rigid against any in-plane change of area.
      <a href="#locking">Plane strain near incompressibility</a> shows what that does
      to the elements.</p>
    <p>The two matrices share the shear modulus: in both, the shear entry is
      ${tex("E/[2(1 + ν)] = μ")}. They differ in the normal entries. For steel,
      ${tex("E = 210000")} MPa and ${tex("ν = 0.3")}, the first diagonal entry is
      ${number(young / (1 - poisson ** 2), 6)} MPa under plane stress and
      ${number((young * (1 - poisson)) / ((1 + poisson) * (1 - 2 * poisson)), 6)} MPa under plane strain:
      plane strain is stiffer, because the material cannot contract along
      ${tex("z")}.</p>

    <h2 id="weak-form">The 2D weak form</h2>
    <p>Nothing varies along ${tex("z")}, so the volume integrals of the
      <a href="/theory/solid-mechanics/equilibrium-and-weak-form/#derivation">3D weak form</a>
      become the thickness ${tex("t")} times integrals over the section area
      ${tex("A")}, and its surface integrals become ${tex("t")} times integrals along
      the loaded edges ${tex("Γ_N")}. With a <a href="/theory/notation/#test-function">test displacement</a>
      ${tex("\\mathbf{w}")} that is zero on the supported edges, and an edge
      <a href="/theory/notation/#traction">traction</a> ${tex("\\mathbf{t}_N")}:</p>
    ${equation("t\\int_A \\mathbf{ε}(\\mathbf{w})^T\\mathbf{D}\\,\\mathbf{ε}(\\mathbf{u})\\,dA = t\\int_{Γ_N} \\mathbf{w}\\cdot\\mathbf{t}_N\\,ds \\quad \\text{for every admissible } \\mathbf{w}.", "2D weak form: thickness times the area integral of the strain of w, transposed, times D times the strain of u, equals thickness times the integral along the loaded edges of w dotted with the edge traction, for every admissible w")}
    <p>Here ${tex("\\mathbf{ε}")} is the in-plane strain vector
      ${tex("(ε_{xx}, ε_{yy}, γ_{xy})")}, and ${tex("\\mathbf{D}")} is
      ${tex("\\mathbf{D}_{σ}")} or ${tex("\\mathbf{D}_{ε}")}. The out-of-plane component
      does no work in either idealisation: under plane stress ${tex("σ_{zz} = 0")},
      and under plane strain ${tex("ε_{zz} = 0")}. That is why the weak form needs
      only the 3 × 3 matrix, and why ${tex("σ_{zz}")} or ${tex("ε_{zz}")} can be computed
      after the solve.</p>
    <p>Both sides carry the factor ${tex("t")}. With a traction given per area,
      it cancels and the stresses do not depend on ${tex("t")}. With a total force
      ${tex("F")} given instead, the traction is ${tex("F")} over the edge length times
      ${tex("t")}, and the stresses scale with ${tex("1/t")}.</p>

    <h2 id="element-stiffness">Triangle element stiffness</h2>
    <p>Each triangle interpolates the displacement from its nodes with
      <a href="/theory/notation/#shape-functions">shape functions</a> ${tex("N_a")}, written
      in the area coordinates ${tex("L_1, L_2, L_3")} of
      <a href="/theory/numerical-methods/elements-and-quadrature/#shape-functions">Elements and quadrature</a>.
      The 3-node triangle uses ${tex("N_i = L_i")}. The 6-node triangle uses
      ${tex("N_i = L_i(2L_i - 1)")} at the corners and ${tex("N = 4L_iL_j")} at the
      midpoint of the edge from corner ${tex("i")} to corner ${tex("j")}. On a
      straight-sided triangle with corners ${tex("(x_i, y_i)")} and signed area
      ${tex("A_e")}, the area coordinates have constant gradients</p>
    ${equation("\\frac{∂L_i}{∂x} = \\frac{y_j - y_k}{2A_e}, \\quad \\frac{∂L_i}{∂y} = \\frac{x_k - x_j}{2A_e},", "The gradient of area coordinate L i: y j minus y k over twice the area, and x k minus x j over twice the area, for the cyclic triple i, j, k")}
    <p>for the cyclic triple ${tex("(i, j, k)")}. A 6-node triangle with an
      edge on a curved edge of the part has that edge's mid-side node on the
      curve, so its sides are no longer straight. It is mapped from the
      reference triangle by its own shape functions (isoparametric):
      ${tex("\\mathbf{x}(ξ, η) = \\sum_a N_a(ξ, η)\\,\\mathbf{x}_a")} with
      ${tex("ξ = L_2")} and ${tex("η = L_3")}. The gradients then follow from the
      Jacobian ${tex("J = ∂(x, y)/∂(ξ, η)")} at each point, as in
      <a href="/theory/operators/reference-mapping/#gradient-transform">Reference mapping</a>:</p>
    ${equation("∇N_a = J^{-T}\\,∇_{ξη} N_a, \\quad dA = |\\mathrm{det}J|\\,dξ\\,dη,", "The gradient of shape function a in x and y is the inverse transpose of the Jacobian times its gradient in xi and eta; the area element is the absolute Jacobian determinant times d xi d eta")}
    <p>and on a straight-sided triangle ${tex("J")} is constant with
      ${tex("\\mathrm{det}J = 2A_e")}, which gives the gradients above. A curve point
      that would turn the triangle inside out, so that ${tex("\\mathrm{det}J")} changes
      sign inside it, is refused with an error naming the triangle. The
      <a href="/theory/notation/#strain-displacement">strain–displacement matrix</a>
      has two columns per node:</p>
    ${matrixEquation(
      "\\mathbf{B}_a =",
      [
        ["∂N_a/∂x", "0"],
        ["0", "∂N_a/∂y"],
        ["∂N_a/∂y", "∂N_a/∂x"],
      ],
      "Strain-displacement block of node a: first row dN a by dx and 0, second row 0 and dN a by dy, third row dN a by dy and dN a by dx",
    )}
    <p>so that ${tex("\\mathbf{ε} = \\sum_a \\mathbf{B}_a(u_{x,a}, u_{y,a})^T")}. The element
      <a href="/theory/notation/#stiffness">stiffness</a> is the weak form's left side on
      one triangle:</p>
    ${equation("\\mathbf{K}_e = t\\int_{A_e} \\mathbf{B}^T\\mathbf{D}\\mathbf{B}\\,dA \\approx t\\sum_q w_q\\,\\frac{|\\mathrm{det}J(L_q)|}{2}\\,\\mathbf{B}(L_q)^T\\mathbf{D}\\,\\mathbf{B}(L_q).", "Element stiffness: thickness times the area integral of B transposed D B, evaluated as thickness times the weighted sum over quadrature points of half the absolute Jacobian determinant times B transposed D B; on a straight-sided triangle half the determinant is the area")}
    <ul>
      <li><strong>3-node triangle:</strong> ${tex("\\mathbf{B}")} is constant, so the strain
        and stress are constant in each element (the constant-strain triangle).
        One point at the centre integrates ${tex("\\mathbf{K}_e")} exactly.</li>
      <li><strong>6-node triangle:</strong> ${tex("\\mathbf{B}")} is linear, so
        ${tex("\\mathbf{B}^T\\mathbf{D}\\mathbf{B}")} is quadratic. Three points at area
        coordinates ${tex("(2/3, 1/6, 1/6)")} and its permutations, each with weight
        ⅓, integrate it exactly. On a curved triangle the integrand is no
        longer a polynomial, and the same rule integrates it approximately;
        a rule exact for the straight-sided element keeps the element's
        rate of convergence (Ciarlet and Raviart, 1972).</li>
    </ul>
    <p>A uniform edge load is shared among the edge's nodes by the integrals of
      their shape functions along it: half each on a 2-node edge, and
      ${tex("1/6")}, ${tex("1/6")} and ${tex("2/3")} (the midpoint) on a straight
      3-node edge. On a curved edge the integrals run along the parabola
      through its three nodes, by a 4-point Gauss–Legendre rule; a pressure
      acts along the parabola's normal at each point, so its total is the
      pressure times the chord, turned a quarter.
      <a href="/theory/numerical-methods/assembly/">Assembly</a> then adds the element
      matrices into the global system as in 3D, with DOFs ${tex("2a")} and
      ${tex("2a + 1")} for node ${tex("a")}.</p>

    <h2 id="kofem-model">How KoFEM builds a 2D model</h2>
    <p>A 2D model in KoFEM is made from a body of the 3D part. Three things
      turn the body into a 2D model: a plane, a thickness and an idealisation.</p>
    <ol>
      <li><strong>The 2D basis.</strong> The plane comes from a planar face of the
        body, or from a cut plane given by a point and a normal. For a face,
        the domain is the face itself. For a cut plane, it is the body's
        cross-section in that plane, which may have holes and several pieces.
        The domain is meshed with triangles, with the body's element size
        (${sourceLink("engine/cpp/plane_basis.h", "emscripten::val", "plane_basis.h")}).
        A plane that misses the body, lies on one of its faces, or a face that
        is not planar is refused with an error that names it.</li>
      <li><strong>The plane's frame.</strong> The basis also fixes an orthonormal
        frame: an origin, in-plane axes ${tex("u")} and ${tex("v")}, and the normal
        ${tex("u × v")}. For a face, the normal points out of the material; for a
        cut plane, it is the normal as given. The solver projects every mesh
        node onto ${tex("(u, v)")} and refuses a node that lies off the plane
        (${sourceLink("crates/kofem-fem/src/plane/mesh.rs", "fn project(vertices:", "mesh.rs")}). Displacements,
        stresses, loads and supports are all in this frame; on this page
        ${tex("x")} and ${tex("y")} stand for ${tex("u")} and ${tex("v")}.</li>
      <li><strong>Thickness and depth.</strong> Every 2D model needs
        ${tex("t > 0")} in mm: the plate thickness under plane stress, the depth of
        the slice under plane strain
        (${sourceLink("crates/kofem-fem/src/plane/mesh.rs", "if !(thickness.is_finite()", "mesh.rs")}). When the body
        is a prism along the plane's normal, the basis also reports its extent
        along the normal, which is the natural thickness or depth.</li>
      <li><strong>The idealisation.</strong> Plane stress or plane strain picks
        ${tex("\\mathbf{D}_{σ}")} or ${tex("\\mathbf{D}_{ε}")} for the whole model.
        The same body can be solved either way.</li>
    </ol>
    <p>Loads and supports act on groups of boundary edges of the section.
      The basis tags every boundary edge with the CAD face of the 3D body it
      lies on, so a face picked on the 3D part identifies the edges where that
      face meets the plane. A support holds ${tex("u_x")}, ${tex("u_y")} or both
      of every node on its edges. A load is a total in-plane force
      ${tex("(F_u, F_v)")} in N, spread over its edges by length, or a pressure in
      MPa normal to each edge, positive pushing into the part.</p>

    <h3 id="out-of-plane-loads">Why out-of-plane loads are refused</h3>
    <p>The 2D model has no displacement along the normal and no rotation. A
      load needs a degree of freedom to do work on, so the following have
      nothing to act on:</p>
    <ul>
      <li>a force component along the plane's normal;</li>
      <li>a moment about an in-plane axis, which would bend the section out of
        its plane; and</li>
      <li>a load or support on a face that does not cross the plane, so has no
        edge in the section.</li>
    </ul>
    <p>Dropping the out-of-plane part would solve a different load case from the
      one the user set, with no sign of the difference. The solver's loads
      therefore have only in-plane components, and a load with an out-of-plane
      part is a modelling error to correct, not something to discard. If the
      part really carries such a load, it needs a 3D model or a
      <a href="/theory/shells/formulation/">shell</a>.</p>

    <h3 id="results">Results</h3>
    <p>The solve returns ${tex("u_x")} and ${tex("u_y")} at every node, and the
      stresses ${tex("σ_{xx}")}, ${tex("σ_{yy}")} and ${tex("τ_{xy}")} at the centre and
      the corners of every triangle, from the triangle's own field as on the
      <a href="/theory/results/displacement-and-stress/">solid path</a>. With them it
      returns the out-of-plane component the idealisation implies:
      ${tex("σ_{zz} = ν(σ_{xx} + σ_{yy})")} under plane strain, and
      ${tex("ε_{zz} = -ν(σ_{xx} + σ_{yy})/E")} under plane stress. The
      <a href="/theory/notation/#von-mises">von Mises stress</a> and the principal
      stresses include ${tex("σ_{zz}")}, which is a principal stress because
      ${tex("τ_{xz} = τ_{yz} = 0")}. Displacements and the stress tensor are also
      mapped back to the 3D axes through the frame, so a 2D result can be shown
      on the 3D part.</p>

    <h2 id="worked-example">Worked example: Kirsch and Lamé</h2>
    <p>Two classical solutions test the two idealisations. Both models are
      quarter annuli held by rollers on their two symmetry edges, meshed with
      structured triangles graded towards the inner radius. Steel:
      ${tex(`E = ${young}`)} MPa, ${tex(`ν = ${poisson}`)}, ${tex(`t = ${thickness}`)} mm.
      Stresses at a node are the mean of the corner stresses of the triangles
      that meet there. Every number below comes from KoFEM's 2D solver, run on
      these models.</p>
    ${figure("plane-quarter-models", "The two quarter models on coarse versions of their meshes. Left: Kirsch, a hole of radius a = 10 mm with the exact traction of a remote tension S on the arc r = 100 mm. Right: Lamé, a cylinder with a = 50 mm and b = 100 mm under internal pressure p. The arrows are the nodal forces the solver receives: each edge’s load shared half to each of its nodes, so the end nodes of a loaded edge carry half. Rollers hold the symmetry edges.")}

    <h3 id="kirsch">Plate with a hole, plane stress</h3>
    <p>Kirsch's solution describes an infinite plate with a circular hole of
      radius ${tex("a")} under remote tension ${tex("S")} along ${tex("x")}. At the hole
      edge the hoop stress ${tex("σ_{θθ}")} reaches ${tex("3S")} on the ${tex("y")} axis and
      ${tex("-S")} on the ${tex("x")} axis. The model cuts the plate at ${tex("r = 10a")}
      and applies Kirsch's exact traction there, so the only remaining error is
      the discretisation's. Here ${tex(`a = ${record.kirsch.hole}`)} mm and
      ${tex(`S = ${record.kirsch.tension}`)} MPa.</p>
    ${table(
      `Hoop stress at the hole (MPa) against Kirsch: ${tex(`3S = ${kirsch.hoopAtTop}`)} at ${tex("(0, a)")} and ${tex(`-S = ${kirsch.hoopAtSide}`)} at ${tex("(a, 0)")}`,
      [
        "Mesh",
        `${tex("σ_{θθ}")} at ${tex("(0, a)")}`,
        `${tex("σ_{θθ}")} at ${tex("(a, 0)")}`,
        "Largest displacement error",
      ],
      kirschRows,
    )}
    <p>The displacement error is the largest nodal error over the largest
      displacement. Displacements agree far better than the peak stress, as
      they should: stress is a derivative of displacement, and at the hole it
      changes fastest. The linear triangles are further off at ${tex("(a, 0)")}
      than at ${tex("(0, a)")}. A linear triangle's stress is constant, so its corner value is
      really the value at its centre, a third of an element inside the hole;
      at ${tex("(a, 0)")} the hoop stress rises by ${tex("5S/a")} per mm, so that
      offset costs a few per cent.</p>
    <p>Refining the quadratic mesh shows that the error is the discretisation's:</p>
    ${table(
      "Quadratic triangles under refinement: hoop stress at the hole (MPa) and its error",
      [
        "Mesh",
        `${tex("σ_{θθ}")} at ${tex("(0, a)")}`,
        "Error",
        `${tex("σ_{θθ}")} at ${tex("(a, 0)")}`,
        "Error",
      ],
      convergenceRows,
    )}
    <p>The plate is under plane stress, so it thins at the hole:
      ${tex("ε_{zz}")} at ${tex("(0, a)")} is ${exponent(kirschQuadratic.ezzAtTop)} on the
      refined quadratic mesh, against ${tex("-3νS/E")} = ${exponent(kirsch.ezzAtTop)}.</p>

    <h3 id="lame">Thick cylinder, plane strain</h3>
    <p>Lamé's solution describes a thick cylinder, inner radius ${tex("a")}, outer
      radius ${tex("b")}, under internal pressure ${tex("p")}. With
      ${tex("A = pa^2/(b^2 - a^2)")} and ${tex("B = Ab^2")}, the stresses are
      ${tex("σ_{rr} = A - B/r^2")} and ${tex("σ_{θθ} = A + B/r^2")}. A pipe whose ends are held
      so that it cannot stretch is in plane strain; there, ${tex("σ_{zz} = 2νA")}.
      An open-ended pipe instead has ${tex("σ_{zz} = 0")}, and a pipe closed by end
      caps ${tex("σ_{zz} = A")}; both stretch along their axis, which a
      plane-strain model cannot show. Here
      ${tex(`a = ${record.lame.inner}`)} mm, ${tex(`b = ${record.lame.outer}`)} mm and
      ${tex(`p = ${record.lame.pressure}`)} MPa, so at the bore
      ${tex(`σ_{θθ} = ${number(lame.hoop)}`)} MPa, ${tex("σ_{rr} = -p")} and
      ${tex(`σ_{zz} = ${number(lame.szz)}`)} MPa. The last row solves the same ring as a
      thin disc under plane stress.</p>
    ${table(
      "Stresses (MPa) and radial displacement (mm) at the bore against Lamé",
      ["Model", tex("σ_{θθ}"), tex("σ_{rr}"), "Out of plane", tex("u_r")],
      lameRows,
    )}
    <p>The in-plane stresses are the same under both idealisations: Lamé's
      stresses do not depend on ${tex("ν")}. What changes is the third direction.
      Under plane strain the pipe carries an axial stress and the bore grows by
      ${exponent(lameStrain.ur, 4)} mm; under plane stress the disc carries none,
      thins by ${tex("ε_{zz}")}, and its bore grows more, by ${exponent(lameStress.ur, 4)} mm,
      because nothing holds it along ${tex("z")}. The depth ${tex("t")} drops out of
      every result here, since the load is a pressure.</p>

    <h2 id="locking">Plane strain near incompressibility</h2>
    <p>As ${tex("ν \\to 1/2")}, ${tex("\\mathbf{D}_{ε}")} penalises any change of area
      ever more strongly, and at ${tex("ν = 1/2")} it does not exist. KoFEM refuses
      ${tex("ν ≥ 1/2")} under plane strain. Plane stress has no such limit and
      accepts ${tex("ν")} up to ½.</p>
    <p>Below the limit, low-order elements can still <em>lock</em>: when the
      element cannot deform without changing area, the huge volumetric stiffness
      blocks the deformation, and the model comes out far too stiff. Whether
      that happens depends on how the load wants the part to deform and on the
      mesh. Two cases, both solved with the same nodes on each mesh, show the
      range.</p>
    <p><strong>A cantilever in bending.</strong> A strip
      ${tex(`${record.locking.length} × ${record.locking.height}`)} mm, clamped at one end and
      loaded by a shear force at the other, under plane strain. The reference is a
      fine quadratic mesh (${strip.find(isReference).dofs.toLocaleString("en-US")} DOFs);
      the three test meshes have ${quadraticStrip.dofs} DOFs each: quadratic
      triangles on ${cells(quadraticStrip)} cells, and linear triangles on
      ${cells(linearStrip)} cells, cut either with alternating diagonals or all
      along the same diagonal.</p>
    ${figure("plane-locking", "Tip deflection of a plane-strain cantilever as a share of a fine quadratic reference, on three meshes with the same nodes. Linear triangles cut along one diagonal lock as Poisson’s ratio approaches ½.")}
    ${table(
      "Tip deflection of the plane-strain cantilever: reference (mm) and each mesh as a share of it",
      ["ν", "Reference", "Quadratic", "Linear, alternating", "Linear, uniform"],
      lockingRows,
    )}
    <p>The linear triangles cut along one diagonal lock: at ${tex(`ν = ${lastNu}`)} they
      deflect only ${number(uniformShare, 2)} % of the reference. The constant
      strain of each triangle must have almost no area change, and on that mesh
      the constraints leave almost no bending mode. On the same nodes, the
      linear triangles with alternating diagonals come out
      ${number(alternatingLoss, 2)} % too stiff and the quadratic triangles
      ${number(quadraticLoss, 2)} %, at about the same shares as at
      ${tex(`ν = ${poissons[0]}`)}: they do not lock.</p>
    <p><strong>The pressurised cylinder.</strong> The Lamé cylinder does not lock,
      even on linear triangles: at ${tex(`ν = ${lastNu}`)} the bore displacement is
      within ${percent(cylinderLinear.ur, cylinderExact.urStrain)} of Lamé's. Its exact
      deformation changes no area as ${tex("ν \\to 1/2")}, and the mesh can
      represent that.</p>
    <p>So for rubber, gaskets, seals or other nearly incompressible materials
      under plane strain, use quadratic triangles, and check that the result
      does not change when the mesh is refined. A mesh from a CAD body is
      unstructured, so it can fall anywhere between the two linear meshes above.
      The 3D view of the same problem is on
      <a href="/theory/numerical-methods/elements-and-quadrature/#incompressible">Elements and quadrature</a>.</p>

    <h2 id="edge-effects">What plane stress ignores at edges</h2>
    <p>Plane stress is exact only on average through the thickness, and only
      where in-plane stresses change slowly compared with the thickness.
      Near a hole, notch or free edge whose size is comparable with the plate
      thickness, the real stress state is three-dimensional:</p>
    <ul>
      <li>${tex("σ_{zz}")} is not zero inside the plate near the hole, even though the
        faces are free. The material near the mid-plane is held by the material
        around it, so it is closer to plane strain there.</li>
      <li>The stress concentration varies through the thickness. At a hole it is
        higher at the mid-plane than at the faces; the plane-stress model gives one
        value for the whole thickness.</li>
      <li>Out-of-plane shear stresses appear near free edges and where the
        thickness changes.</li>
    </ul>
    <p>Plane strain has the matching limit at the ends of a prism whose ends are
      held. The way an end is held is not the uniform restraint of plane
      strain, and that difference reaches about one cross-section size into
      the part (Saint-Venant's principle); plane strain describes the sections
      beyond. A prism with free ends is not in plane strain anywhere, as
      <a href="#idealisations">Two ways to drop a dimension</a> explains.</p>
    <p>When the peak stress at a hole or notch matters and the plate is not thin
      compared with the feature, or a prism is short, compare with a 3D model of
      the region.</p>

    <h2 id="implementation">KoFEM implementation</h2>
    <ul>
      <li>The two D matrices are in
        ${sourceLink("crates/kofem-fem/src/plane/mesh.rs", "pub fn d_matrix(&self,", "PlaneMaterial::d_matrix")}.
        The material check refuses ${tex("E ≤ 0")}, and ${tex("ν")} outside
        ${tex("(-1, 0.5]")} under plane stress or outside ${tex("(-1, 0.5)")} under plane
        strain (${sourceLink("crates/kofem-fem/src/plane/mesh.rs", "impl PlaneMaterial {", "mesh.rs")}).</li>
      <li>The area-coordinate gradients, ${tex("\\mathbf{B}")}, the quadrature rules and
        ${tex("t\\int\\mathbf{B}^T\\mathbf{D}\\mathbf{B}\\,dA")} are in
        ${sourceLink("crates/kofem-fem/src/plane/element.rs", "pub(crate) fn triangle_stiffness(mesh:", "element.rs")}; assembly
        is in ${sourceLink("crates/kofem-fem/src/plane/solve.rs", "pub fn assemble_plane_stiffness(mesh:", "solve.rs")}.</li>
      <li>Edge forces, pressures and their nodal shares are in
        ${sourceLink("crates/kofem-fem/src/plane/load_case.rs", "fn forces(&self,", "load_case.rs")}.</li>
      <li>Stress recovery, ${tex("σ_{zz}")} and ${tex("ε_{zz}")}, von Mises and the principal
        stresses are in ${sourceLink("crates/kofem-fem/src/plane/stress.rs", "fn state_at(mesh:", "stress.rs")}.</li>
      <li>The system is solved by conjugate gradients with an incomplete-Cholesky
        preconditioner, to a relative residual of ${exponent(1e-10, 1)}
        (${sourceLink("web/src/lib/solve/planeRust.ts", "const RELATIVE_TOLERANCE", "planeRust.ts")}); the
        <a href="/theory/numerical-methods/linear-solve/">Linear solve</a> page explains the
        stopping rule.</li>
      <li>The 2D basis, its frame and the prism depth come from the geometry
        engine (${sourceLink("engine/cpp/plane_basis.cpp", "Frame frame_of(const", "plane_basis.cpp")}).</li>
    </ul>
    <p>The geometry engine places each curved boundary edge's mid-side node
      where the chord's midpoint projects onto the part's edge. A support
      reaction is reported at the vertices: a mid-side node's share goes half
      to each end, and on a curved edge the moment of that share about the
      chord's middle is kept as a moment about the plane's normal, so the
      reactions balance the loads. KoFEM has no axisymmetric elements, no quadrilaterals in 2D, no
      body loads in 2D, and no generalised plane strain (a section that may
      stretch uniformly along ${tex("z")}).</p>

    <h2 id="references">Sources and further reading</h2>
    <ol class="refs">
      <li>Timoshenko and Goodier, <cite>Theory of Elasticity</cite> (3rd ed., 1970),
        plane stress and plane strain, the plate with a hole and the thick cylinder.</li>
      <li>Sadd, <cite>Elasticity: Theory, Applications, and Numerics</cite> (3rd ed., 2014),
        the two formulations, the Kirsch and Lamé solutions and their displacements.</li>
      <li>Zienkiewicz, Taylor and Zhu, <cite>The Finite Element Method: Its Basis and
        Fundamentals</cite> (7th ed., 2013), plane triangles, consistent edge loads
        and nearly incompressible materials.</li>
      <li>Ciarlet and Raviart, “The combined effect of curved boundaries and
        numerical integration in isoparametric finite element methods”, in
        <cite>The Mathematical Foundations of the Finite Element Method with
        Applications to Partial Differential Equations</cite> (1972), the
        quadrature a curved element needs (not openly available).</li>
      <li><a href="https://dlmf.nist.gov/3.5.v">NIST Digital Library of
        Mathematical Functions, §3.5(v)</a>, Gauss–Legendre rules.</li>
      <li>Hughes, <cite>The Finite Element Method: Linear Static and Dynamic Finite
        Element Analysis</cite> (2000), volumetric locking and the constraint count of
        linear triangles.</li>
      <li>Sternberg and Sadowsky, “Three-dimensional solution for the stress
        concentration around a circular hole in a plate of arbitrary thickness”,
        <cite>Journal of Applied Mechanics</cite> 16 (1949), how the hole stress
        varies through the thickness.</li>
    </ol>
    <p>The D matrices and closed-form values on this page are checked by exact
      arithmetic against the 3D law. Related pages:
      <a href="/theory/solid-mechanics/linear-elasticity/">Linear elasticity</a>,
      <a href="/theory/solid-mechanics/equilibrium-and-weak-form/">Equilibrium and weak form</a>
      and <a href="/theory/numerical-methods/elements-and-quadrature/">Elements and quadrature</a>.</p>`,
};
