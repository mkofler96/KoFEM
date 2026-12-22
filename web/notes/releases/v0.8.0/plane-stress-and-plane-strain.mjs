// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Sources: KOF-408 and its PRs, #771 (2D topology optimization), #803
// (curved edges), #827 (2D STL export), the plane stress and plane strain
// Theory Guide page and the three 2D examples.

export default {
  slug: "plane-stress-and-plane-strain",
  title: "2D plane stress and plane strain",
  description:
    "How KoFEM 0.8.0 solves a face or a section of a part as a 2D plane stress or plane strain model, and how it is checked against Kirsch, Lamé and NAFEMS LE1.",
  date: "2026-12-22",
  author: "Michael Kofler",
  body: `
    <p class="lede">Many parts are a constant section extruded: a thin plate
loaded in its plane, or a long pipe or dam loaded the same along its length.
A 2D model of the section needs far fewer elements than the 3D part, so you
can mesh it finely where the stress peaks.</p>

    <h2 id="set-up">Setting a body to 2D</h2>
    <p>Set the body’s element type to <strong>2D (plane stress)</strong> or
<strong>2D (plane strain)</strong>, then pick the plane: a flat face of the
body, or a cut plane through it. Plane stress asks for the plate’s thickness,
plane strain for the body’s depth. The difference between the two is
explained on the
<a href="/theory/solid-mechanics/plane-stress-and-plane-strain/">plane stress and plane strain</a>
Theory Guide page.</p>
    <p>Supports and loads go on the section’s edges. Linear and quadratic
triangles are available; quadratic triangles follow curved edges, so a hole
stays round. After the solve, the view looks at the plane straight on and
Results shows the support reactions and the out-of-plane stress or strain.</p>

    <h2 id="optimization">Topology optimization in 2D</h2>
    <p>A 2D model can be optimized with SIMP like a solid one. The design can
be exported as an STL: the 2D shape is extruded through its thickness to a
closed solid, ready to print or to take back into CAD.</p>

    <h2 id="checked">How it is checked</h2>
    <p>Three examples compare 2D results with published solutions: a
<a href="/examples/plate-with-hole-2d/">plate with a hole</a> against Kirsch,
a <a href="/examples/lame-cylinder-2d/">thick-walled cylinder</a> against
Lamé, and the <a href="/examples/nafems-le1-2d/">NAFEMS LE1</a> elliptic
membrane. Each page opens its model in KoFEM.</p>

    <h2 id="limits">Limits</h2>
    <p>A 2D model takes no ties, couplings, contact, temperature change or
large deformation, and the level-set method and stress limits optimize solid
models only. A refinement study meshes 3D models only.</p>`,
};
