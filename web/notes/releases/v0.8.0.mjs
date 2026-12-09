// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Sources: the v0.8.0 release plan (KOF-586), the PRs merged into develop
// since v0.7.0 (#592–#767), the gate B record of results that changed since
// v0.7.0 (KOF-587) and examples/validation/REPORT.md.
//
// The date stays null until the release PR sets it (docs/notes/README.md).

export default {
  version: "0.8.0",
  date: null,
  summary:
    "Beams, 2D plane stress and plane strain, contact and large deformation, shells built on the CAD mid-surface, and the numbers an analyst checks, in a report.",
  notes: [],
  body: `
    <h2 id="beams">Beams</h2>
    <p>A straight extruded region can be solved as a beam on its centroidal
axis: set its element type to Beam in the Mesh panel. KoFEM computes the
section’s area, inertias and torsion constant from a mesh of the section and
shows them, with the axis and section outline, before meshing. Beam ends join
the solid regions next to them, and Results shows the section forces and the
stress on the region’s own shape. The <a href="/theory/beams/formulation/">Beams</a>
Theory Guide page explains the Timoshenko element; two cantilevers check it,
with a <a href="/examples/beam-cantilever-rectangle/">rectangular</a> and an
<a href="/examples/beam-cantilever-i-section/">I-section</a>. The
<a href="/examples/angle-bracket/">angle bracket</a> compares beam arms with
a fully meshed part.</p>

    <h2 id="2d">2D plane stress and plane strain</h2>
    <p>A planar face, or a section cut through a body, can be solved as a 2D
model in <a href="/theory/solid-mechanics/plane-stress-and-plane-strain/">plane stress or plane strain</a>.
Support reactions are shown after the solve, and the view looks at the plane
straight on. Three examples check it: a
<a href="/examples/plate-with-hole-2d/">plate with a hole</a>, a
<a href="/examples/lame-cylinder-2d/">thick-walled cylinder</a> and
<a href="/examples/nafems-le1-2d/">NAFEMS LE1</a>.</p>

    <h2 id="contact">Contact and large deformation</h2>
    <p>Solid bodies can touch without being joined. Pick the surfaces that may
come into contact, or turn on contact between all bodies to have KoFEM find
where they touch. A body held only by contact solves too. Contact is
frictionless and works with linear and quadratic tetrahedra. Solids can also
be solved with large deformation, linear elastic or Neo-Hookean per material,
with picked contacts as well.</p>

    <h2 id="shells">Shells</h2>
    <p>A Shell body is meshed on the mid-surface built from its CAD faces, for
walls of constant thickness that are flat or cylindrical. Shell walls are
now welded at L-corners too, curved shells converge to the thin-shell results,
and a Shell body can sit among solid bodies of other materials. New
benchmarks check them: the <a href="/examples/scordelis-lo-roof/">Scordelis–Lo roof</a>,
the <a href="/examples/pinched-cylinder/">pinched cylinder</a>, NAFEMS
<a href="/examples/nafems-le3/">LE3</a> and
<a href="/examples/nafems-le8/">LE8</a>, and a
<a href="/examples/mixed-cantilever/">cantilever that is half solid and half shell</a>.</p>

    <h2 id="analyst-numbers">The numbers an analyst checks</h2>
    <p>Results now shows where the peak stress is and says when it sits on a
support or load, the 95th and 99th percentile of von Mises, the safety factor
against yield, and each support’s reaction against the applied load. Click
the model to read a value, cut it with a section plane, and plot stresses
unaveraged, averaged or <a href="/theory/results/nodal-and-element-results/">patch-recovered</a>.
A one-click mesh refinement study shows how far the result is from
converging. <strong>Save report</strong> writes the whole analysis into one
HTML file to keep or print to PDF. Load and support cards show their area,
total force and mean traction; the Mesh panel shows element size, volume and
mass per body.</p>

    <h2 id="validation">More validation</h2>
    <p>The <a href="/examples/">examples</a> now include the NAFEMS
linear-elastic benchmarks LE1 to LE8, LE10 and LE11, with stress components
and temperature loads, a <a href="/examples/bimetallic-strip/">bimetallic strip</a>,
nearly incompressible <a href="/examples/cooks-membrane-incompressible/">Cook’s membrane</a>,
and a <a href="/examples/plate-with-hole-symmetry/">full-versus-quarter plate with a hole</a>
for the new <a href="/theory/numerical-methods/symmetry/">symmetry</a> page.
Each example page shows the solved model in 3D.</p>

    <h2 id="app">In the app</h2>
    <ul>
      <li>KoFEM is available in German, French, Italian, Spanish and
Portuguese.</li>
      <li>Once loaded, it works offline and can be installed as an app.</li>
      <li>Hexahedra and tetrahedra meet through transition elements, so the
displacement stays continuous across the interface.</li>
      <li>Faces and bodies can be meshed finer than the rest of the part.</li>
      <li>Topology optimization runs models of several materials.</li>
      <li>Every support, load, tie and contact can be hidden, renamed or deleted
from the model tree, and a bonded interface between two bodies can be
removed.</li>
    </ul>

    <h2 id="results-that-changed">Results that changed</h2>
    <p>Saved analyses keep their v0.7.0 results until you solve them again.
We re-solved one v0.7.0 analysis file per solve path; none was refused. These
results moved on purpose:</p>
    <ul>
      <li><strong>Plotted stress.</strong> Each element’s own corner stresses are
now averaged to the nodes by element volume (solids) or patch-recovered
(shell triangles); v0.7.0 averaged one value per element. Peaks on quadratic
tetrahedra rise: plate with a hole +2.4 % (Kt 3.127 → 3.203), cantilever
+22 %, Cook’s membrane +33 %, and the torsion examples show point peaks where
the torque enters. Displacements are unchanged.</li>
      <li><strong>Distributing couplings</strong> whose reference point is off the
centroid of the coupled surface now keep the lever arm: a saved file moves
from 1.905 to 2.523 mm (beam theory: 2.533 mm). v0.7.0 was wrong here.</li>
      <li><strong>Constraint ties across a gap</strong> now carry the master
surface’s rotation, so the supports react exactly the load: the
<a href="/examples/tie-cantilever/">tied cantilever’s</a> tip deflection error
falls from −0.46 % to −0.01 %, and an all-solid crane hook with a 6 mm tie
moves +10.9 %.</li>
      <li><strong>Shells.</strong> A real drilling rotation replaced the
constant-strain membrane, and edge loads carry its moments. In-plane loaded
shells move, by up to 36 % on coarse meshes; the
<a href="/examples/plate-with-hole-shell/">shell plate with a hole</a> moves
from Kt 3.177 to 3.133, closer to the reference. Shells joined to solids no
longer pass a moment at the seam: the coupled crane hook’s peak displacement
goes from 0.284 to 0.490 mm.</li>
      <li><strong>Quadratic elements.</strong> Supports hold only the nodes on
the supported faces; a clamped order-2 hexahedron face now holds its centre
node (up to 2.9 % in displacement). Where two supported faces meet, order-2
tetrahedra move by about 0.3 % in displacement.</li>
      <li><strong>Mixed hexahedra and tetrahedra</strong> move by 0.5–2.3 % at
their interface, now joined through transition elements.</li>
    </ul>
    <p>Some models v0.7.0 solved are now refused with the reason, because the
solve could not apply them correctly: a surface load on faces off the mesh
boundary, a load group that spans no face, a moment on a solid node of a model
with shells, an edge load on a wall idealised as a shell at solve time, and a
tie across a gap whose master nodes lie on one line.</p>

    <h2 id="known-limitations">Known limitations</h2>
    <ul>
      <li>Beams join solid regions only: a model of beams alone, or of beams
and shells, is refused, and topology optimization does not take beams.</li>
      <li>Contact is frictionless and between solids only. Contact between all
bodies cannot be combined with large deformation, couplings or shells.</li>
      <li>Contact assumes small sliding: where a body slides and tilts against
an edge, the edge can sink about 5 % of the gap into the other body.</li>
      <li>2D models cannot take ties, couplings, contact, temperature changes or
large deformation.</li>
      <li>Temperature changes are solved on all-solid models only.</li>
      <li>Shell mid-surfaces are built for flat and cylindrical walls of
constant thickness; flat shell elements on strongly curved walls stay a few
percent off thin-shell theory.</li>
      <li>Linear tetrahedra lock on nearly incompressible materials; the app
warns and quadratic elements avoid it.</li>
    </ul>`,
};
