// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Sources: KOF-484, KOF-485, KOF-487, KOF-502 and KOF-505 (the contact
// stages), PRs #775, #796, #802, #825, #828 and #830, the "Bodies held only
// by contact" Theory Guide page and the hook interlock example.

export default {
  slug: "contact-and-large-deformation",
  title: "Contact and large deformation",
  description:
    "How KoFEM 0.8.0 lets solid bodies touch without being joined, finds contact between all bodies, follows large deformation and reports contact forces and pressure, and where it stops.",
  date: "2026-12-22",
  author: "Michael Kofler",
  body: `
    <p class="lede">Until v0.8.0, bodies that touched in KoFEM were either
joined or ignored each other. Now solid bodies can press on each other and
separate, without being glued: a clip in its slot, a bolt head on a plate, a
part resting on a support.</p>

    <h2 id="contact">Two ways to set up contact</h2>
    <ul>
      <li><strong>Picked contact:</strong> under Boundary conditions, add a
Contact and pick the two surfaces that may touch. It works with linear and
quadratic tetrahedra.</li>
      <li><strong>Contact between all bodies:</strong> add it once, and KoFEM
searches every solid body for surfaces that face each other within the search
distance, including two parts of one body that fold onto each other. Nothing
needs picking.</li>
    </ul>
    <p>Contact is frictionless: the surfaces push and may slide, but do not
pull or grip. A body held by contact alone solves too, with no support of its
own; how KoFEM keeps it from floating away during the solve is on the
<a href="/theory/numerical-methods/bodies-held-by-contact/">bodies held only by contact</a>
Theory Guide page.</p>

    <h2 id="sliding">Small sliding, finite sliding and large deformation</h2>
    <p>By default a contact pairs each point with what it faced before the
load. That is right when the surfaces barely move along each other. Where
they slide further, tick <strong>Finite sliding</strong> on the contact: the
pairs then follow the surfaces as they move. For large displacements and
rotations, turn on <strong>Large deformation</strong> in the solver settings;
it applies the load in increments, follows the deformed shape, and always
slides finitely. Each material can be linear elastic or Neo-Hookean.</p>

    <h2 id="results">Contact results</h2>
    <p>After a contact solve, the Solve panel shows how many nodes touch and
the contact force; for contact between all bodies it also names bodies that
started out overlapping. Results adds
the contact pressure and a contact status field, and the analysis report
lists each contact with its normal force, touching nodes and peak pressure.</p>

    <h2 id="example">Try it: the hook interlock</h2>
    <p>The <a href="/examples/hook-interlock/">hook interlock</a> is a sheet-metal
clip hung in a slotted bracket and held by frictionless contact alone, solved
with large deformation. Its page checks each contact force against the clip’s
statics: the slot floors carry 100.6 N of the 100 N load. <strong>Open in
KoFEM</strong> loads the whole analysis.</p>

    <h2 id="limits">Limits</h2>
    <ul>
      <li>Contact is frictionless and between solids only.</li>
      <li>Contact between all bodies finds its pairs on the surfaces as they
start, so it is meant for small sliding. It runs on linear elements and cannot
be combined with large deformation, couplings or shells.</li>
      <li>Large deformation with contact needs linear tetrahedra on the
contact surfaces, and takes no constraint ties or temperature change.</li>
      <li>The contact pressure at a sharp edge has no finite limit: its peak
grows as the mesh is refined. Read the contact force there, or the pressure
away from the edge.</li>
      <li>With contact between all bodies, a body held only by contact on a
curved surface that fits it closely, such as a ball in a groove or a pin in a
hole, may not converge.</li>
    </ul>`,
};
