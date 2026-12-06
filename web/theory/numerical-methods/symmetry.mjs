// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { equation, tex } from "../operators/math.mjs";

export default {
  slug: "numerical-methods/symmetry",
  description:
    "When a part can be cut at a mirror plane and only a half, quarter or eighth solved: the supports a symmetry plane needs in KoFEM, how loads and results scale, and the cases where symmetry gives a wrong answer.",
  sections: [
    ["mirror-plane", "What a symmetry plane is"],
    ["in-kofem", "Setting a symmetry plane in KoFEM"],
    ["scaling", "Loads and results on the cut"],
    ["when-not", "When symmetry does not apply"],
    ["antisymmetry", "Antisymmetry and load splitting"],
    ["cyclic", "Cyclic symmetry"],
    ["example", "Worked example: a plate with a hole"],
    ["references", "Sources and further reading"],
  ],
  body: `
    <p class="lede">When can a model be cut at a mirror plane, and what must the cut part carry?</p>
    <p>A part that is a mirror image of itself, under loads and supports that
      are mirror images too, deforms as a mirror image. Its half, quarter or
      eighth then holds all the information, and solving only that piece takes
      a fraction of the unknowns. The cut face needs the right supports, the
      loads on it need to be shared, and some results need to be scaled back.
      Getting any of these wrong gives a result that looks plausible and is
      wrong.</p>

    <h2 id="mirror-plane">What a symmetry plane is</h2>
    <p>Take the plane ${tex("x = 0")} as a mirror. A displacement field
      ${tex("\\mathbf{u} = (u_x, u_y, u_z)")} is symmetric about it when the mirror
      image of every point moves as the mirror image of that point's motion:</p>
    ${equation("u_x(-x, y, z) = -u_x(x, y, z), \\quad u_y(-x, y, z) = u_y(x, y, z), \\quad u_z(-x, y, z) = u_z(x, y, z).", "Mirrored across x = 0, the x displacement changes sign and the y and z displacements keep theirs")}
    <p>On the plane itself, ${tex("x = 0")}, the first condition reads
      ${tex("u_x = -u_x")}, so the displacement normal to the plane is zero.
      The other two are mirrored onto themselves and stay free: material on the
      plane can slide in it. The strains follow: the shear strains
      ${tex("ε_{xy}")} and ${tex("ε_{xz}")} change sign under the mirror and vanish on
      the plane, so the shear tractions on the plane are zero too. The normal
      stress ${tex("σ_{xx}")} on the plane is not zero; it is the force the two
      halves pass to each other.</p>
    <p>So a symmetry plane is a sliding support: the normal displacement held,
      the in-plane displacements free, no shear across it. That is exactly
      what a per-component support does, which is why the
      <a href="/theory/numerical-methods/loads-and-constraints/#supports">Loads and constraints</a>
      page lists the symmetry plane as its typical use.</p>

    <h2 id="in-kofem">Setting a symmetry plane in KoFEM</h2>
    <p>Import or cut the geometry so the plane is a face of the part, then add
      a support on that face with only the normal component checked:</p>
    <div class="table-wrap">
      <table>
        <thead><tr><th scope="col">Cut face</th><th scope="col">Solid: hold</th><th scope="col">Shell: also hold</th></tr></thead>
        <tbody>
          <tr><td>${tex("x = 0")}</td><td>Ux</td><td>Ry, Rz</td></tr>
          <tr><td>${tex("y = 0")}</td><td>Uy</td><td>Rx, Rz</td></tr>
          <tr><td>${tex("z = 0")}</td><td>Uz</td><td>Rx, Ry</td></tr>
        </tbody>
      </table>
    </div>
    <p>A shell node also has rotations. A rotation is an axial vector: under a
      mirror its component normal to the plane keeps its sign, and the two in
      the plane change sign. On the plane they must equal their own mirror
      image, so the two rotations about axes <em>in</em> the plane are held,
      and the rotation about the plane's normal stays free. On a shell cut at
      ${tex("x = 0")} that means Ux, Ry and Rz. Holding Ux alone would leave the
      shell free to kink at the cut.</p>
    <p>The plane must be a face of the model. If the part does not end there,
      import the cut part, or split the body with a plane in the Geometry
      step. A plane that is not along an axis needs no special treatment in
      principle, but KoFEM's per-component supports act on the global
      components, so place symmetry planes on ${tex("x")}, ${tex("y")} or ${tex("z")} = const.</p>

    <h2 id="scaling">Loads and results on the cut</h2>
    <p>Let ${tex("n")} be the number of copies of the model that make up the
      whole part: 2 for a half, 4 for a quarter, 8 for an eighth.</p>
    <ul>
      <li><strong>Loads away from the planes</strong> are applied as they act on
        the part's piece the model keeps. A face force given as a total is the
        total on the kept faces, not the whole part's.</li>
      <li><strong>Loads on a plane are split.</strong> A force on a symmetry
        plane acts half on each side, so the model carries ${tex("F/2")}. On the
        line where two planes meet it carries ${tex("F/4")}, and at the point
        where three meet ${tex("F/8")}. A pressure is per area and needs no
        change: the model's share of the face carries its share of the force
        by itself.</li>
      <li><strong>Totals scale by ${tex("n")}.</strong> The reaction force of a
        real support, the mass, the strain energy and the compliance of the
        whole part are ${tex("n")} times the model's. Displacements and stresses at a
        point are the same as in the whole part.</li>
      <li><strong>The symmetry supports carry no external load.</strong> Their
        reactions are the force the removed part passed across the cut: the
        section force, not a support force of the real part.</li>
    </ul>

    <h2 id="when-not">When symmetry does not apply</h2>
    <p>A symmetric model can only produce a symmetric answer. It is wrong
      whenever the answer of the whole part is not symmetric:</p>
    <ul>
      <li><strong>Everything must be symmetric</strong>: geometry, material,
        supports <em>and</em> loads. A symmetric bracket with an off-centre
        load needs the whole model, or the load split described below. The
        symmetry supports are added on top of the real supports, which must be
        mirror images of each other too.</li>
      <li><strong>Anisotropic material.</strong> KoFEM's materials are
        isotropic. An orthotropic or anisotropic material is symmetric about a
        plane only when one of its material axes is normal to it; a fibre at
        30° couples stretching to shear and breaks the mirror.</li>
      <li><strong>Unsymmetric modes.</strong> Buckling, vibration and
        non-linear analyses can have solutions that are not symmetric even
        when the part and its loads are. A symmetric portal frame buckles by
        swaying sideways, a mode antisymmetric about its middle; a half model
        with symmetry conditions cannot show it and reports a higher, wrong
        critical load. A symmetric beam's second vibration mode is
        antisymmetric, and its half model skips it.
        KoFEM's static solve is linear by default; with large deformations
        switched on, the same caution applies to a path that can branch.</li>
      <li><strong>Topology optimization</strong> on a symmetric model gives a
        symmetric design. That is often what you want, but an optimum of the
        whole part need not be symmetric, and the model cannot find one that
        is not.</li>
      <li><strong>Rigid-body motion.</strong> Symmetry planes hold only the
        normal component, so they may not hold the model on their own. Two
        planes ${tex("x = 0")} and ${tex("y = 0")} leave the translation along
        ${tex("z")} free; a third support must take it without holding anything
        else. Count the six modes as on the
        <a href="/theory/numerical-methods/loads-and-constraints/#rigid-body-modes">Loads and constraints</a>
        page.</li>
    </ul>

    <h2 id="antisymmetry">Antisymmetry and load splitting</h2>
    <p>A field is antisymmetric about ${tex("x = 0")} when the mirror image of a
      point moves as the negative of the mirror image: the opposite conditions
      hold on the plane. The normal displacement ${tex("u_x")} is free, the
      in-plane displacements ${tex("u_y")} and ${tex("u_z")} are zero, and on a shell
      the rotation about the plane's normal (Rx) is held and the two in-plane
      rotations are free.</p>
    <p>Any load on a symmetric part is the sum of a symmetric part and an
      antisymmetric part, ${tex("\\mathbf{f} = \\frac{1}{2}(\\mathbf{f} + \\mathbf{f}^{m}) + \\frac{1}{2}(\\mathbf{f} - \\mathbf{f}^{m})")},
      where ${tex("\\mathbf{f}^{m}")} is the mirror image of ${tex("\\mathbf{f}")}. In a
      linear analysis the half model can solve each with its own plane
      conditions, and the two results add up to the whole part's on one side
      and subtract on the other. This saves unknowns only when the two solves
      are cheaper than the whole model; for one load case, solving the whole
      part is simpler and less error-prone.</p>

    <h2 id="cyclic">Cyclic symmetry</h2>
    <p>A part made of identical sectors around an axis, such as a fan, a
      flange with bolt holes or a gear, has cyclic symmetry: rotating it by
      one sector maps it onto itself. A single sector can then be solved with
      conditions that tie the displacements of one cut face to those of the
      other, rotated by the sector angle. KoFEM does not support cyclic
      symmetry: it has no constraint that ties two faces with a rotation.
      Solve the whole part, or a mirror-symmetric piece of it when the sector
      itself has mirror planes.</p>

    <h2 id="example">Worked example: a plate with a hole</h2>
    <p>The <a href="/examples/plate-with-hole-symmetry/">plate with a hole,
      full and quarter model</a> solves one strip twice: whole, and as the
      quarter ${tex("x, y \\ge 0")} with Ux held on ${tex("x = 0")} and Uy on ${tex("y = 0")}.
      Both are held in ${tex("z")} on the bottom face, the support the two planes
      leave missing. The quarter reads the same peak stress and the same
      displacements with about a quarter of the unknowns. The page then pulls
      the strip off-centre, which the quarter cannot represent, and shows the
      error that follows. The
      <a href="/examples/plate-with-hole/">plate with a hole</a> validation
      case goes further and models one eighth, with a third plane through the
      plate's mid-thickness.</p>

    <h2 id="references">Sources and further reading</h2>
    <ol class="refs">
      <li>Cook, Malkus, Plesha and Witt, <cite>Concepts and Applications of
        Finite Element Analysis</cite> (2002), the modelling chapter: symmetry
        and antisymmetry conditions, splitting a load into symmetric and
        antisymmetric parts, and cyclic symmetry. A book without an open
        copy.</li>
      <li>Zienkiewicz, Taylor and Zhu, <cite>The Finite Element Method: Its
        Basis and Fundamentals</cite> (2013), on repeatable and cyclically
        symmetric structures. A book without an open copy.</li>
    </ol>
    <p>The mirror conditions above follow from the definition of a symmetric
      field and need no source beyond it. Related pages:
      <a href="/theory/numerical-methods/loads-and-constraints/">Loads and constraints</a>
      and <a href="/theory/shells/formulation/">Shell formulation</a> for the
      shell rotations.</p>`,
};
