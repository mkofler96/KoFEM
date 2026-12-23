// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Sources: the v0.8.0 release plan (KOF-586), the PRs merged into develop
// since v0.7.0 (#592–#833), the gate B record of results that changed since
// v0.7.0 (KOF-587), measured on develop 9055f4d, and
// examples/validation/REPORT.md.

import analysisReport from "./v0.8.0/analysis-report.mjs";
import beams from "./v0.8.0/beams.mjs";
import contact from "./v0.8.0/contact-and-large-deformation.mjs";
import plane from "./v0.8.0/plane-stress-and-plane-strain.mjs";

const read = (note) =>
  `<a href="/notes/v0.8.0/${note.slug}/">${note.title}</a>`;

export default {
  version: "0.8.0",
  date: "2026-12-23",
  summary:
    "Beams, 2D plane stress and plane strain, contact and large deformation, crisper topology designs, shells built on the CAD mid-surface, and the numbers an analyst checks, in a report.",
  notes: [beams, plane, contact, analysisReport],
  body: `
    <h2 id="beams">Beams</h2>
    <p>A straight extruded region can be solved as a beam on its axis: set its
element type to Beam in the Mesh panel. KoFEM computes the section’s area,
inertias and torsion constant from a mesh of the section and shows them, with
the axis and section outline, before meshing. Beam ends join the solid regions
next to them, and a bolt modelled as a beam can be tied to the hole it passes
through. Results draws each beam in its real shape. Two cantilevers check it,
with a <a href="/examples/beam-cantilever-rectangle/">rectangular</a> and an
<a href="/examples/beam-cantilever-i-section/">I-section</a>; the
<a href="/theory/beams/formulation/">Beams</a> Theory Guide page explains the
Timoshenko element. Read more: ${read(beams)}.</p>

    <h2 id="2d">2D plane stress and plane strain</h2>
    <p>A planar face, or a section cut through a body, can be solved as a 2D
model in <a href="/theory/solid-mechanics/plane-stress-and-plane-strain/">plane stress or plane strain</a>.
Quadratic triangles follow curved edges, support reactions are shown after the
solve, and a 2D model can be topology-optimized. Three examples check it: a
<a href="/examples/plate-with-hole-2d/">plate with a hole</a>, a
<a href="/examples/lame-cylinder-2d/">thick-walled cylinder</a> and
<a href="/examples/nafems-le1-2d/">NAFEMS LE1</a>. Read more: ${read(plane)}.</p>

    <h2 id="contact">Contact and large deformation</h2>
    <p>Solid bodies can touch without being joined. Pick the surfaces that may
come into contact, or add contact between all bodies to have KoFEM find where
bodies, or two parts of one body, touch. Finite sliding lets contacts follow
surfaces that slide far along each other, and large deformation follows big
displacements and rotations, linear elastic or Neo-Hookean per material. A
body held only by contact solves too. The Solve panel shows the contact force,
Results the contact pressure, and the report each contact’s force and peak
pressure. The <a href="/examples/hook-interlock/">hook interlock</a> shows a
sheet-metal clip held in its bracket by contact alone. Read more:
${read(contact)}.</p>

    <h2 id="topology-optimization">Topology optimization</h2>
    <ul>
      <li><strong>Crisp design</strong>, on by default for SIMP, gives black
and white designs instead of grey ones.</li>
      <li><strong>Keep loads and supports solid</strong> stops a design from
cutting off its own load.</li>
      <li>A cancelled run keeps its last design, marked as not converged
wherever it is shown or saved.</li>
      <li>2D models can be optimized, and their design exports as a closed
solid STL.</li>
      <li>The filter radius is sized from the mesh, and models of several
materials can be optimized.</li>
    </ul>
    <p>The <a href="/theory/optimization/simp/">SIMP</a> Theory Guide page
explains the method, and the <a href="/examples/mbb-beam-topopt/">MBB beam</a>
example shows a design.</p>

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

    <h2 id="analyst-numbers">The numbers an analyst checks, in a report</h2>
    <p>Results now shows where the peak stress is and says when it sits on a
support or load, the 95th and 99th percentile of von Mises, the safety factor
against yield, and each support’s reaction against the applied load. Click
the model to read a value, cut it with a section plane, and plot stresses
unaveraged, averaged or <a href="/theory/results/nodal-and-element-results/">patch-recovered</a>.
A one-click mesh refinement study shows how far the result is from
converging. The thin-wall warning is read from the solved result, so it
appears only where a wall bends more than its elements can follow.
<strong>Save report</strong> writes the whole analysis into one HTML file to
keep or print to PDF. Read more: ${read(analysisReport)}.</p>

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
Portuguese, and reads and writes numbers in the language’s format.</li>
      <li>Once loaded, it works offline and can be installed as an app.</li>
      <li>Hexahedra and tetrahedra meet through transition elements, so the
displacement stays continuous across the interface.</li>
      <li>Faces and bodies can be meshed finer than the rest of the part.
Narrow fillet faces that cannot be meshed are repaired with one button, and a
running mesh can be cancelled.</li>
      <li>A support can hold each direction at its own value.</li>
      <li>Every support, load, tie and contact can be hidden, renamed or
deleted from the model tree. An interface between two bodies can be renamed
from its panel or removed, and the report lists it by that name.</li>
      <li>Results are cleared, and a running solve is stopped, when the model
they come from changes. Reloading or closing a tab with unsaved work asks
first.</li>
      <li>Before the first solve, KoFEM asks you to accept its
<a href="/terms/">Terms of Use</a>. The site has an
<a href="/impressum/">Impressum</a>.</li>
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
+22 %, Cook’s membrane +33 %. Displacements are unchanged.</li>
      <li><strong>A moment on a face</strong> is now spread as the traction it
causes, by the area each node carries; v0.7.0 split it by distance from the
axis alone, which roughly doubled the stress at the loaded face. The torsion
examples’ twist moves closer to theory (<a href="/examples/beam-torsion/">square beam</a>
+0.74 % → +0.30 %, <a href="/examples/shaft-torsion/">hollow shaft</a>
+1.97 % → +0.80 %), and their plotted peaks drop by 17 % and 33 % now that
they no longer sit at the loaded face’s corners. Any model with a face moment
changes when solved again.</li>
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
goes from 0.284 to 0.490 mm. Supports, loads and results on a Shell body now
go to the truly nearest mid-surface node, which could differ where the
nearest one lay across a search-grid cell.</li>
      <li><strong>Quadratic elements.</strong> Supports hold only the nodes on
the supported faces; a clamped order-2 hexahedron face now holds its centre
node (up to 2.9 % in displacement). Where two supported faces meet, order-2
tetrahedra move by about 0.3 % in displacement.</li>
      <li><strong>Mixed hexahedra and tetrahedra</strong> move by 0.5–2.3 % at
their interface, now joined through transition elements.</li>
      <li><strong>Bodies that touch only along an edge or at a point</strong>
now have their own nodes there. v0.7.0 joined them at those nodes, a bond no
interface listed. A tie, a contact or a shared face still joins them.</li>
      <li><strong>Topology optimization.</strong> A new optimization starts with
Crisp design and Keep loads and supports solid on and the filter radius sized
from the mesh. A v0.7.0 file keeps its own settings and re-optimizes to the
same design. The <a href="/examples/mbb-beam-topopt/">MBB beam</a> now runs on
a finer mesh with both options: compliance 47.45 → 37.38 N·mm.</li>
    </ul>
    <p>Some models v0.7.0 solved are now refused with the reason, because the
solve could not apply them correctly: a surface load on faces off the mesh
boundary, a load group that spans no face, a moment on a solid node of a model
with shells, an edge load on a wall idealised as a shell at solve time, a tie
across a gap whose master nodes lie on one line, a tie whose two surfaces are
the same faces, and a support that holds no direction.</p>

    <h2 id="known-limitations">Known limitations</h2>
    <ul>
      <li>Contact is frictionless and between solids only.</li>
      <li>Contact between all bodies finds its pairs on the surfaces as they
start, so it is meant for small sliding. It runs on linear elements and
cannot be combined with large deformation, couplings or shells. For contacts
that slide far, pick them and turn on large deformation.</li>
      <li>With contact between all bodies, a body held only by contact on a
curved surface that fits it closely, such as a ball in a groove or a pin in a
hole, may not converge.</li>
      <li>The contact pressure at a sharp edge grows as the mesh is refined.
Read the contact force there, or the pressure away from the edge.</li>
      <li>Large deformation is solved on all-solid models. With contact it
needs linear tetrahedra on the contact surfaces, and it takes no constraint
ties or temperature change.</li>
      <li>Beams join solid regions only: a model of beams alone, or of beams
and shells, is refused, and topology optimization does not take beams.</li>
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
