// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Page text: NAFEMS LE8, the axisymmetric shell under pressure.

import { meridianFigure } from "../lib/figures.mjs";
import { NAFEMS_TARGET } from "../cases/nafems-le8.mjs";
import { REF } from "./refs.mjs";

export default {
  description:
    "NAFEMS benchmark LE8: a shell of revolution with a toroidal knuckle and a dished end under internal pressure, the hoop stress at D against KoFEM's curved shells.",
  searchTitle: "NAFEMS LE8 axisymmetric shell under pressure",
  figure: () =>
    meridianFigure({
      start: [0.25, 0],
      segments: [
        { type: "line", to: [0.25, 0.5] },
        { type: "arc", to: [0.15, 0.55], center: [0.1875, 0.5], ccw: true },
        { type: "arc", to: [0, 0.5], center: [0, 0.75], ccw: false },
      ],
      closed: false,
      points: { A: [0.25, 0], B: [0.25, 0.5], D: [0.15, 0.55], E: [0, 0.5] },
      name: "knuckle-shell-diagram",
      label:
        "Meridian of the shell: a cylinder of radius 0.25 m from A to B, a toroidal knuckle of radius 62.5 mm from B to D, and a dished-in spherical end from D to the pole E",
      note: "internal pressure; A held axially",
    }),
  intro: ({ tex, n, row }) => `
        <p>A closed shell of revolution: a cylinder, a tight toroidal knuckle
        and a spherical end dished inward, under internal pressure. Where the
        knuckle meets the end, at D, the shell bends hard. NAFEMS gives the
        hoop stress on the outer surface there as
        ${tex(`σ_{θθ} = ${n(NAFEMS_TARGET)}\\text{ MPa}`)}; thin-shell
        theory gives ${tex(`σ_{θθ} = ${n(row.reference)}\\text{ MPa}`)}, the
        value KoFEM's shells are checked against.</p>`,
  theory: ({ tex, texBlock }) => `
        <p>A shell of revolution under pressure carries it as a membrane where
        its curvature changes slowly, with meridional and hoop forces set by
        the two radii of curvature ${tex("r_{1}")} and ${tex("r_{2}")}:</p>
        ${texBlock("\\frac{N_{φ}}{r_{1}} + \\frac{N_{θ}}{r_{2}} = p.")}
        <p>At a knuckle the meridian's radius jumps from the torus to the
        sphere, the membrane forces cannot follow, and the shell bends: the
        stress at D is mostly that bending.</p>`,
  model: ({ row }) => `
        <p>NAFEMS gives the dimensions in a figure: the cylinder radius, the
        height of the pole, the knuckle and end radii and an angle of about
        36°. With the knuckle tangent to the end and the end's centre on the
        axis, the knuckle arc spans 36.87°, which fixes every point. A 90°
        sector, its cut meridians held by symmetry, is imported as a
        10&nbsp;mm solid and marked Shell: the app collapses the cylinder,
        the torus and the sphere to one welded mid-surface, all kept on their
        outer faces. The pressure acts on the outer faces, pulling outward,
        and the probe reads <i>σyy</i>, the hoop stress on the cut
        <i>y</i>&nbsp;=&nbsp;0, on the top surface at D.</p>
        <p>${row.mesh.elements.toLocaleString("en-US")} flat triangles.</p>`,
  discussion: ({ row, pct }) => `
        <p>The reference is the thin-shell solution of this geometry, not the
        NAFEMS target: an axisymmetric Kirchhoff shell of the same meridian,
        solved with conical shell elements down to 0.125&nbsp;mm and
        extrapolated, gives ${row.reference.toFixed(1)}&nbsp;MPa at D, 7&nbsp;%
        below the target. Abaqus' axisymmetric shell elements read about
        4&nbsp;% below the target. KoFEM's facets are thin shells too, so the
        thin-shell value is what they converge to; the difference from the
        target most likely lies in the geometry, which NAFEMS gives only as a
        figure.</p>
        <p>KoFEM reads ${pct(row.errPct)} from the thin-shell value. Along the
        cut the facets follow its hoop stress closely, to 0.7&nbsp;% on
        average over the knuckle. D is harder: it sits on the steep flank of
        the knuckle's peak, where the stress falls by 3.6&nbsp;MPa per
        millimetre, and only two facets meet there on the cut, so the value at
        the node carries their straight-line extrapolation to the corner.
        The mid-surface node at D also lies a fraction of a millimetre past D
        along the meridian, which reads about 1&nbsp;% low. Both errors shrink
        as the mesh is refined, but the first depends on how the two facets
        are cut, so the convergence study does not fall monotonically.</p>`,
  references: [REF.nafems, REF.timoshenkoGoodier],
};
