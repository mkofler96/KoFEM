// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Sources: the beam PRs listed in KOF-586, #756, #770 and #821, the Beams Theory
// Guide page and the two beam cantilever examples.

export default {
  slug: "beams",
  title: "Beams: a straight region solved on its axis",
  description:
    "How to model a straight extruded region of a part as a Timoshenko beam in KoFEM 0.8.0, joined to the solid regions around it, and what it does not do yet.",
  date: "2026-12-22",
  author: "Michael Kofler",
  body: `
    <p class="lede">A long, straight bar meshed as a solid needs many small
elements across its section. In KoFEM 0.8.0 you can solve such a region as a
beam on its axis instead and keep the solid mesh for the parts where the
stress is three-dimensional: corners, fillets, holes.</p>

    <h2 id="set-up">Setting a region to Beam</h2>
    <p>Select the body or region in the Mesh panel and set its element type
to <strong>Beam</strong>. KoFEM checks that the region is straight and
extruded, with two flat end faces facing away from each other, and says why
when it is not. Before meshing, the view shows the beam’s axis and section
outline, and the Mesh panel lists the section’s area, second moments of area
and torsion constant. KoFEM computes them from a mesh of the section, so any
section shape works, not only a table of standard ones.</p>

    <h2 id="joints">Joining beams to solids</h2>
    <p>Where a beam meets a solid region, its end node is joined to the solid
face, so the bending, shear, axial force and torsion pass between them. A
bolt modelled as a beam through a hole can also be tied to the hole’s inner
surface: in a coupling, choose <strong>Place at → Beam axis</strong>, and the
coupling grips the hole and carries the bolt’s load into it.</p>

    <h2 id="results">Results and the report</h2>
    <p>After solving, Results draws each beam region in its real shape,
coloured on the same scale as the solid regions, with the stress taken from
the beam’s section forces at points of its section. The analysis report lists
each beam body with its section. The report’s peak stress and safety factor
cover the solid regions only, and the report says so.</p>

    <h2 id="checked">How it is checked</h2>
    <p>The element is a two-node Timoshenko beam, described with its sources
on the <a href="/theory/beams/formulation/">Beams</a> Theory Guide page. Two
cantilevers compare it with beam theory: a
<a href="/examples/beam-cantilever-rectangle/">rectangular section</a> and an
<a href="/examples/beam-cantilever-i-section/">I-section</a>. The
<a href="/examples/angle-bracket/">angle bracket</a> solves its two arms as
beams and its filleted corner as a solid, and compares that with the part
meshed as a solid throughout.</p>

    <h2 id="limits">Limits</h2>
    <ul>
      <li>A beam joins solid regions only. A model of beams alone, or of
beams and shells, is refused with the reason.</li>
      <li>Topology optimization does not take beam regions.</li>
      <li>There is no section-force diagram yet.</li>
    </ul>

    <p>Try it with the cantilevers: <strong>Open in KoFEM</strong> on either
example page loads the model with its beam already set.</p>`,
};
