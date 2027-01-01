// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { sourceLink } from "../../source-links.mjs";
import { equation, tex } from "../operators/math.mjs";
import { figure } from "../figures/index.mjs";

export default {
  slug: "beams/formulation",
  description:
    "How KoFEM models a straight prismatic region as Timoshenko beam elements: the axis and section from the CAD, section properties and the torsion constant, the joint to solids, stress recovery, and the limits.",
  sections: [
    ["region", "From a CAD region to a beam"],
    ["kinematics", "Timoshenko kinematics and the element"],
    ["section", "Section properties"],
    ["joint", "Joining a beam to a solid"],
    ["stress", "Stress from the section forces"],
    ["verification", "Verification"],
    ["limits", "Limitations"],
    ["references", "Implementation and references"],
  ],
  body: `
    <p class="lede">How does KoFEM solve a straight region as a beam?</p>
    <p>A slender, straight part carries its load by bending, shear, stretch
      and twist of whole cross-sections. A beam element describes exactly
      that, with six unknowns per node instead of a volume mesh through the
      section. KoFEM makes the beam from the CAD region itself: it finds the
      axis and the section, so nobody draws a line or types an area.</p>

    <h2 id="region">From a CAD region to a beam</h2>
    <p>A region set to <strong>Beam</strong> must be a straight prism: two
      planar end faces with the same section, joined by side faces that all
      run along one direction (planes, cylinders or extrusions along it).
      The engine checks this on the CAD solid and refuses anything else with
      its reason, for example a tapered side or a curved axis. A region
      shorter than about five section depths gets a warning: there the
      section's own deformation matters and beam theory may not hold.</p>
    <p>The beam's axis runs from the centroid of one end face to the centroid
      of the other. Its section is the start face, meshed with triangles. The
      beam elements are two-node elements on the axis, spaced at the region's
      element size; the region's volume is not meshed. On the results the
      region is drawn as its own shape: the section swept along the axis,
      moved and coloured by the beam's displacement and stress.</p>
    ${figure("beam-region-joint", "A straight region as a beam, beside a solid region. Its beam elements lie on the centroidal axis; at the shared face, the beam's end node (open circle) is joined to the nodes of the solid's face. Schematic; node counts are illustrative.")}

    <h2 id="kinematics">Timoshenko kinematics and the element</h2>
    <p>Let ${tex("x")} run along the axis and ${tex("y, z")} be the
      section's principal axes. A section stays plane and rigid in its own
      plane; it moves by the translations ${tex("u, v, w")} of its centroid
      and turns by the rotations ${tex("θ_x, θ_y, θ_z")}. Unlike
      Euler–Bernoulli theory, the section need not stay square to the axis:
      in the ${tex("x")}–${tex("y")} plane the shear strain is
      ${tex("γ = v' - θ_z")}. Bending moment and shear force follow from
      the curvature and the shear strain:</p>
    ${equation("M_z = E I_z θ_z', \\quad V_y = G A_{s} (v' - θ_z), \\quad G = \\frac{E}{2(1 + ν)},", "Bending moment from the change of rotation; shear force from the shear strain through the shear area")}
    <p>with ${tex("E")} and ${tex("ν")} the material's Young's modulus
      and Poisson's ratio, ${tex("I_z")} the second moment and
      ${tex("A_{s}")} the shear area of the section for shear along
      ${tex("y")}. The other plane is the same with ${tex("w")},
      ${tex("θ_y")}, ${tex("I_y")}. Stretch carries ${tex("N = E A u'")}
      and twist the torque ${tex("T = G J θ_x'")}, with the Saint-Venant
      torsion constant ${tex("J")}.</p>
    <p>The element interpolates the deflection with a cubic and the rotation
      with a quadratic, tied together through the shear parameter</p>
    ${equation("Φ = \\frac{12 E I}{G A_{s} L^{2}},", "The shear parameter compares the bending to the shear flexibility of an element of length L")}
    <p>This interdependent interpolation solves the homogeneous Timoshenko
      equations exactly. The element is therefore exact for a prismatic beam
      loaded at its nodes, however few elements there are, and it does not
      lock in shear as the beam grows slender: as ${tex("Φ → 0")} it becomes
      the Euler–Bernoulli (Hermite) beam. The 12 × 12 stiffness combines
      this bending block in each principal plane with bar and torsion terms,
      and turns from the principal axes to the model's axes.</p>

    <h2 id="section">Section properties</h2>
    <p>KoFEM computes the section's properties from its triangle mesh
      (quadratic triangles), so they follow the real CAD shape, holes and
      flanges included:</p>
    <ul>
      <li><strong>Area, centroid and second moments</strong>
        ${tex("A, I_y, I_z, I_{yz}")}, and the principal axes. These are
        integrals of polynomials and exact for a section with straight
        edges.</li>
      <li><strong>Torsion constant</strong> ${tex("J")}, from the warping
        function ${tex("ω")}, which solves a Laplace problem on the
        section; then ${tex("J = I_y + I_z - ω^{T} K ω")}.</li>
      <li><strong>Shear areas</strong> ${tex("A_{s}")} along each principal
        axis, and the shear centre, from two shear functions that solve the
        same Laplace problem with Pilkey's loads. They depend on Poisson's
        ratio, so KoFEM solves them again when the material changes.</li>
    </ul>
    ${figure("beam-section", "A section, seen along the axis: its centroid C, where the beam axis passes, its principal axes y and z, and the extreme fibre at distance e from the centroid, where the bending stress peaks.", "narrow")}
    <p>The method follows Pilkey's elasticity approach as the open-source
      <cite>sectionproperties</cite> implements it. The shear area differs
      from textbook shear coefficients such as Cowper's by a few percent,
      as they average the shear stress differently; the
      <a href="/examples/beam-cantilever-rectangle/">cantilever examples</a>
      show by how much.</p>

    <h2 id="joint">Joining a beam to a solid</h2>
    <p>Where a beam region shares a face with a solid region, the beam's
      section forces enter that face as the stresses they cause inside a
      beam. KoFEM solves the <a href="#stress">section stresses</a> on the
      face's own triangles for each unit force and moment ${tex("k")} at the
      beam's end and integrates them with the face's shape functions
      ${tex("N_i")} to the force on node ${tex("i")}:</p>
    ${equation("\\mathbf{f}_{ik} = \\int N_i \\, \\mathbf{t}_k \\, dA, \\quad q_k = \\sum \\mathbf{f}_{ik} \\cdot \\mathbf{u}_i,", "Force on face node i for unit section force k: the integral of its shape function times the stress vector of k. The beam end's displacement or rotation k is the sum over the nodes of that force times the node's displacement")}
    <p>with ${tex("\\mathbf{t}_k")} the stress vector (normal stress and both
      shear stresses) under ${tex("k")}. The beam's end moves by
      ${tex("q_k")}, its three displacements and three rotations: the face's
      motion, weighted by the same forces. So forces and motions do the same
      work on both sides of the joint, every section force passes on whole,
      and a rigid motion of the face is the same rigid motion of the beam's
      end. The face itself stays free to deform and to warp.</p>
    <p>A <a href="/theory/numerical-methods/couplings/">distributing
      coupling</a> (RBE3 style) has the same resultants, but it spreads a
      torque like a rigid turn of the face. On a thin-walled tube that pushes
      across the walls and folds them, and no finer mesh removes the error.
      Inside a beam the shear stress runs along the walls.</p>
    ${figure("beam-joint-torque", "The same torque on a tube's face, as the force on each stretch of its walls. Left: spread evenly, as by a distributing coupling, it pushes across the walls. Right: as inside a beam, it runs along them. Thin-wall theory, on the walls' mid-line.")}
    <p>The joint needs a flat face across the beam's axis, with the beam's
      end at its centroid; anything else is refused with its reason. It works
      with linear and quadratic tetrahedra. Today the app solves beams
      together with solid regions only.</p>
    <p>A support or load picked on a beam's free end face acts on its end
      node. A clamp that holds all three translations holds the node's
      rotations too, as a built-in end does.</p>

    <h2 id="stress">Stress from the section forces</h2>
    <p>The solve returns six displacements per node. From them each element
      gives the section forces ${tex("N, V_y, V_z, T, M_y, M_z")} along its
      length. The stress at a point ${tex("(y, z)")} of the section follows
      from them: the normal stress is linear over the section, written in
      the principal axes</p>
    ${equation("σ_{x} = \\frac{N}{A} + \\frac{M_y z}{I_y} - \\frac{M_z y}{I_z},", "Normal stress from the axial force and the two bending moments")}
    <p>and the shear stresses come from the torque, through the warping
      function, and from the shear forces, through the shear functions. The
      von Mises stress ${tex("σ_{v} = \\sqrt{σ_{x}^{2} + 3 (τ_{xy}^{2} + τ_{xz}^{2})}")}
      shares one colour scale with the solid parts. The extreme fibre of the
      section, at distance ${tex("e")} from the centroid, carries
      ${tex("|M| e / I")} in bending.</p>

    <h2 id="verification">Verification</h2>
    <p>Two cantilevers check the beam against Timoshenko beam theory: one of
      <a href="/examples/beam-cantilever-rectangle/">rectangular section</a>
      and one of <a href="/examples/beam-cantilever-i-section/">I-section</a>.
      With the section's own shear area, the deflection, the clamp moment
      and the extreme-fibre stress agree to solver precision, as the element
      is exact for that case. The
      <a href="/examples/angle-bracket/">angle bracket</a> compares a bracket
      with beam arms and a solid corner against the all-solid bracket.</p>

    <h2 id="limits">Limitations</h2>
    <ul>
      <li><strong>Straight prismatic regions only.</strong> A tapered,
        curved or stepped region is refused; split it into prisms or keep it
        solid.</li>
      <li><strong>No warping torsion.</strong> Torsion is Saint-Venant
        torsion with the torsion constant ${tex("J")}; the section warps
        freely. An open thin-walled section (an I or a channel) restrained
        against warping, at a clamp or by the solid it joins, is stiffer in
        torsion than the beam says (Vlasov torsion). Between two solid parts
        such a beam can twist over 50 % too far. Keep a region with an open
        section solid, or make it a shell, where it carries torque.</li>
      <li><strong>Shear centre at the centroid.</strong> The element takes
        the shear centre at the centroid, so a shear force through the
        centroid of an unsymmetric section, such as a channel, does not twist
        it.</li>
      <li><strong>No loads on side faces yet.</strong> Supports and loads act
        on a beam's end faces; a line load along its side is not supported.</li>
      <li><strong>Linear, static, small deformation.</strong> Beams join
        solid regions; a beam beside a shell, and a model of beams only, are
        not solved by the app yet.</li>
      <li><strong>A beam must leave from a part that carries on its
        section.</strong> The joint assumes the stresses inside a long
        beam. Where a beam ends directly on a thin plate, the plate bends
        within the beam's outline, which the beam's own walls would hold, so
        the joint is too soft in pull and shear. On a plate 3 mm thick a
        50 mm steel tube is more than 50 % too soft; on one as deep as the
        root of the section's area it is within 5 %. The Solve panel warns of
        a shallower one that is free to bend, and says how much of the beam to
        keep solid: half its width. And a load or support that
        folds a thin-walled tube is felt some widths along it, which a beam
        cannot carry on, least of all a flat tube. Keep about two widths of
        the tube solid beside a connection, a load or a support.</li>
      <li><strong>Joints show no stress concentration.</strong> A beam's
        stress follows from its section forces. Where it meets another part,
        the real stress concentration at the joint is not in the beam. Keep
        such a joint solid, with the beam starting a little away from it: the
        angle bracket keeps its corner solid for this reason.</li>
    </ul>

    <h2 id="references">Implementation and references</h2>
    <ol class="refs">
      <li>${sourceLink("engine/cpp/beam_region.cpp", "val beam_region(int", "Straight-prism check, axis and end faces")}
        in the engine; ${sourceLink("web/src/lib/beamBodies.ts", "export function meshBeamBodies(", "section mesh and beam nodes")}
        in the app;
        ${sourceLink("crates/kofem-fem/src/beam/face_section.rs", "pub fn beam_face_section(", "section of a face")} and
        ${sourceLink("crates/kofem-fem/src/beam/cross_section.rs", "pub fn cross_section_properties(", "section properties")}
        in the Rust module.</li>
      <li>${sourceLink("crates/kofem-fem/src/beam/element.rs", "fn local_stiffness(", "element stiffness")} and
        ${sourceLink("crates/kofem-fem/src/beam/element.rs", "fn bending_plane(flexural:", "Timoshenko bending block")};
        ${sourceLink("web/src/lib/solve/beams.ts", "export function beamJointCouplings(", "beam–solid joints")} with
        ${sourceLink("crates/kofem-fem/src/beam/section_joint.rs", "pub(crate) fn section_joint(", "the forces on the face")},
        ${sourceLink("crates/kofem-fem/src/beam/plate_behind.rs", "pub fn plate_behind_joint(", "the check for a thin plate")} and
        ${sourceLink("web/src/lib/solve/beams.ts", "export function withBeamEndClamps(", "clamped beam ends")};
        ${sourceLink("crates/kofem-fem/src/beam/section_forces.rs", "pub fn beam_section_forces(", "section forces")},
        ${sourceLink("crates/kofem-fem/src/beam/section_stress.rs", "impl SectionStress", "section stress")} and
        ${sourceLink("crates/kofem-fem/src/beam/surface_display.rs", "pub fn beam_shape(input:", "the drawn shape")}.</li>
      <li>C. A. Felippa, <cite>Introduction to Finite Element Methods</cite>,
        University of Colorado Boulder, chapter 13, “Advanced one-dimensional
        elements”: the Timoshenko plane beam with interdependent
        interpolation. The course notes are no longer online at the
        university.</li>
      <li>R. van Leeuwen, <cite>sectionproperties</cite> (MIT licence),
        theory documentation: warping function, torsion constant, shear
        functions, shear areas and section stresses.
        <a href="https://sectionproperties.readthedocs.io/en/stable/user_guide/theory.html">Open documentation</a>
        and <a href="https://github.com/robbievanleeuwen/section-properties">code</a>.
        It follows W. D. Pilkey, <cite>Analysis and Design of Elastic
        Beams</cite>, Wiley, 2002, a closed book.</li>
      <li>G. R. Cowper, “The shear coefficient in Timoshenko’s beam theory”,
        <cite>Journal of Applied Mechanics</cite> 33 (1966) 335–340,
        <a href="https://doi.org/10.1115/1.3625046">doi:10.1115/1.3625046</a>
        (subscription only): the textbook shear coefficients the examples
        compare with.</li>
      <li>Equating the work on both sides of a joint between a beam and a
        solid is the idea of R. W. McCune, C. G. Armstrong and
        D. J. Robinson, “Mixed-dimensional coupling in finite element
        models”, <cite>International Journal for Numerical Methods in
        Engineering</cite> 49 (2000) 725–750 (subscription only). The
        stresses KoFEM uses are those of <cite>sectionproperties</cite>
        above.</li>
      <li>The distributing coupling is described in
        <a href="/theory/numerical-methods/couplings/">kinematic and distributing couplings</a>.</li>
    </ol>`,
};
