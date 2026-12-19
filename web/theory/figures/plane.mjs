// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Figures for the plane stress and plane strain article: the two
// idealisations, the quarter models of the worked example (meshes computed
// from the same graded quarter annulus the evidence solves, coarsened), and
// the locking study and the stress read-out study from the recorded solves
// (public/theory/plane.json).

import {
  kirschArcForce,
  kirschReference,
  nodalForces,
} from "../solid-mechanics/plane-formulas.mjs";
import { quarterAnnulus } from "../solid-mechanics/plane-meshes.mjs";
import { loadPlaneRecord } from "../solid-mechanics/plane-record.mjs";
import {
  arrow,
  doubleArrow,
  nodalLoadArrows,
  line,
  palette,
  polygon,
  polyline,
  radiusDimension,
  rollerSupport,
  scale,
  text,
} from "./svg.mjs";

const record = loadPlaneRecord();

// ── The two idealisations ────────────────────────────────────────────────

// Oblique projection: x right, y up, z back and up at 30°, foreshortened.
const project =
  ([ox, oy], depthScale = 0.5) =>
  ([x, y, z]) => [
    ox + x + depthScale * z * Math.cos(Math.PI / 6),
    oy - y - depthScale * z * Math.sin(Math.PI / 6),
  ];

function box(P, [w, h, d], frontClass = "body") {
  const c = (x, y, z) => P([x, y, z]);
  return [
    polygon([c(0, h, 0), c(w, h, 0), c(w, h, d), c(0, h, d)], "side"),
    polygon([c(w, 0, 0), c(w, 0, d), c(w, h, d), c(w, h, 0)], "side"),
    polygon([c(0, 0, 0), c(w, 0, 0), c(w, h, 0), c(0, h, 0)], frontClass),
  ].join("");
}

function idealisations() {
  const parts = [];
  // Plane stress: a thin plate pulled in its own plane.
  const P = project([70, 210]);
  const [w, h, t] = [220, 130, 40];
  parts.push(box(P, [w, h, t]));
  for (let k = 0; k <= 4; k++) {
    const y = 15 + (k * (h - 30)) / 4;
    const at = P([w, y, t / 2]);
    const from = P([0, y, t / 2]);
    parts.push(
      arrow([at[0] + 4, at[1]], [at[0] + 34, at[1]], "load"),
      arrow([from[0] - 4, from[1]], [from[0] - 34, from[1]], "load"),
    );
  }
  const [t0, t1] = [P([0, h, 0]), P([0, h, t])];
  parts.push(
    doubleArrow([t0[0] - 10, t0[1] - 6], [t1[0] - 10, t1[1] - 6]),
    text([t0[0] - 6, t0[1] - 22], "t", "sym", "end"),
    text([P([w / 2, h, 0])[0], 30], "Plane stress", "title"),
    text([P([w / 2, 0, 0])[0], 236], "σ_{zz} = τ_{xz} = τ_{yz} = 0", "sym"),
    text([P([w / 2, 0, 0])[0], 258], "thin plate, loaded in its plane", "lbl"),
  );

  // Plane strain: a long prism loaded the same way along its length; one
  // slice of depth d stands for the whole.
  const Q = project([470, 214], 0.62);
  const [W, H, L] = [150, 90, 210];
  parts.push(box(Q, [W, H, L]));
  const slice = [L * 0.42, L * 0.42 + 26];
  const c = (x, y, z) => Q([x, y, z]);
  parts.push(
    polygon(
      [
        c(0, 0, slice[0]),
        c(W, 0, slice[0]),
        c(W, H, slice[0]),
        c(0, H, slice[0]),
      ],
      "dash",
    ),
    polygon(
      [
        c(0, 0, slice[1]),
        c(W, 0, slice[1]),
        c(W, H, slice[1]),
        c(0, H, slice[1]),
      ],
      "dash",
    ),
    polygon(
      [
        c(0, H, slice[0]),
        c(W, H, slice[0]),
        c(W, H, slice[1]),
        c(0, H, slice[1]),
      ],
      "body",
    ),
    polygon(
      [
        c(W, 0, slice[0]),
        c(W, 0, slice[1]),
        c(W, H, slice[1]),
        c(W, H, slice[0]),
      ],
      "body",
    ),
  );
  for (let k = 0; k <= 6; k++) {
    const z = 12 + (k * (L - 24)) / 6;
    const top = c(W / 2, H, z);
    parts.push(arrow([top[0], top[1] - 30], [top[0], top[1] - 3], "load"));
  }
  const [d0, d1] = [c(W, 0, slice[0]), c(W, 0, slice[1])];
  parts.push(
    doubleArrow([d0[0] + 10, d0[1] + 10], [d1[0] + 10, d1[1] + 10]),
    text([d1[0] + 18, d1[1] + 20], "d", "sym", "start"),
    text([c(W / 2, H, 0)[0] + 60, 30], "Plane strain", "title"),
    text([c(W / 2, 0, 0)[0] + 40, 236], "ε_{zz} = γ_{xz} = γ_{yz} = 0", "sym"),
    text([c(W / 2, 0, 0)[0] + 40, 258], "long prism, ends held along z", "lbl"),
  );
  // Axis triad shared by both panels.
  const o = [360, 196];
  const z = [o[0] + 22, o[1] - 13];
  parts.push(
    arrow(o, [o[0] + 30, o[1]]),
    arrow(o, [o[0], o[1] - 30]),
    arrow(o, z),
    text([o[0] + 36, o[1] + 5], "x", "sym", "start"),
    text([o[0], o[1] - 36], "y", "sym"),
    text([z[0] + 5, z[1] - 3], "z", "sym", "start"),
  );
  return parts.join("\n");
}

// ── The quarter models of the worked example ─────────────────────────────

function meshLines(rings, map) {
  const parts = [];
  const radial = rings.length - 1;
  const around = rings[0].length - 1;
  for (const ring of rings) parts.push(polyline(ring.map(map), "mesh"));
  for (let i = 0; i <= around; i++)
    parts.push(
      polyline(
        rings.map((ring) => map(ring[i])),
        "mesh",
      ),
    );
  for (let j = 0; j < radial; j++)
    for (let i = 0; i < around; i++) {
      const [a, b] =
        (i + j) % 2 === 0
          ? [rings[j][i], rings[j + 1][i + 1]]
          : [rings[j][i + 1], rings[j + 1][i]];
      parts.push(line(map(a), map(b), "mesh"));
    }
  return parts.join("");
}

function region(rings, map) {
  return polygon(
    [...rings.at(-1), ...[...rings[0]].reverse()].map(map),
    "body",
  );
}

function symmetryRollers(map, start, end, side) {
  const parts = [];
  for (let k = 0; k < 3; k++) {
    const t = 0.2 + 0.3 * k;
    const p = [
      start[0] + t * (end[0] - start[0]),
      start[1] + t * (end[1] - start[1]),
    ];
    const [x, y] = map(p);
    parts.push(
      side === "below"
        ? rollerSupport([x, y + 1], 10)
        : `<g transform="rotate(90 ${x - 1} ${y})">${rollerSupport([x - 1, y], 10)}</g>`,
    );
  }
  return parts.join("");
}

function quarterModels() {
  const parts = [];
  // Kirsch: a = 10, b = 100 mm, drawn 1.8 px/mm.
  const kirsch = record.kirsch;
  const k = 1.8;
  const K = ([u, v]) => [70 + k * u, 250 - k * v];
  // The evidence's quarter annulus on a coarse 6 × 8 grid.
  const kirschRings = quarterAnnulus(
    kirsch.hole,
    kirsch.outer,
    6,
    8,
    kirsch.grading,
  ).rings;
  parts.push(
    region(kirschRings, K),
    meshLines(kirschRings, K),
    symmetryRollers(K, [kirsch.hole, 0], [kirsch.outer, 0], "below"),
    symmetryRollers(K, [0, kirsch.hole], [0, kirsch.outer], "left"),
  );
  // The nodal forces of the exact Kirsch traction on the outer arc, as the
  // evidence applies them: each edge's integral, half to each of its nodes.
  // The largest is drawn 30 mm long.
  const { thickness } = record.material;
  const arc = kirschRings.at(-1);
  const arcForces = nodalForces(
    arc.slice(1).map((end, k) => {
      const start = arc[k];
      const angle = ([u, v]) => Math.atan2(v, u);
      return kirschArcForce(
        kirsch,
        kirsch.outer,
        angle(start),
        angle(end),
        thickness,
      );
    }),
  );
  const kirschScale = 30 / Math.max(...arcForces.map((f) => Math.hypot(...f)));
  parts.push(
    nodalLoadArrows(
      arc,
      ([u, v], k) => {
        const [fx, fy] = arcForces[k];
        return [K([u, v]), K([u + kirschScale * fx, v + kirschScale * fy])];
      },
      { touch: "tail" },
    ),
  );
  parts.push(
    text(
      [K([50, 0])[0], 345],
      "Kirsch: plate with a hole, plane stress",
      "title",
    ),
    text(
      [
        K([kirsch.outer + kirschScale * arcForces[0][0], 0])[0] + 6,
        K([0, 0])[1] + 5,
      ],
      "S",
      "sym load-text",
      "start",
    ),
    radiusDimension(K, kirsch.hole, "a", 34),
    text(
      [K([0, kirsch.outer])[0] + 22, K([0, kirsch.outer])[1] - 4],
      "exact traction on r = 10a",
      "small lbl",
      "start",
    ),
  );

  // Lamé: a = 50, b = 100 mm, drawn 1.8 px/mm.
  const lame = record.lame;
  const L = ([u, v]) => [480 + k * u, 250 - k * v];
  const lameRings = quarterAnnulus(
    lame.inner,
    lame.outer,
    4,
    8,
    lame.grading,
  ).rings;
  parts.push(
    region(lameRings, L),
    meshLines(lameRings, L),
    symmetryRollers(L, [lame.inner, 0], [lame.outer, 0], "below"),
    symmetryRollers(L, [0, lame.inner], [0, lame.outer], "left"),
  );
  // The pressure at every node of the bore, pushing outward.
  // The nodal forces of the pressure on the bore's edges, as the solver
  // shares them: p·t·length along each edge's normal into the part, half to
  // each node, so the two end nodes take half. The largest is drawn 14 mm.
  const bore = lameRings[0];
  const boreForces = nodalForces(
    bore.slice(1).map(([u1, v1], k) => {
      const [u0, v0] = bore[k];
      // (dv, −du) is normal to the edge and as long as it; from the bore it
      // points away from the centre, into the part.
      const normal = [v1 - v0, -(u1 - u0)];
      const outward =
        normal[0] * (u0 + u1) + normal[1] * (v0 + v1) > 0 ? 1 : -1;
      return normal.map(
        (value) => outward * value * lame.pressure * record.material.thickness,
      );
    }),
  );
  const lameScale = 14 / Math.max(...boreForces.map((f) => Math.hypot(...f)));
  parts.push(
    nodalLoadArrows(
      bore,
      ([u, v], k) => {
        const [fx, fy] = boreForces[k];
        return [L([u - lameScale * fx, v - lameScale * fy]), L([u, v])];
      },
      { touch: "head" },
    ),
  );
  parts.push(
    text(
      [L([50, 0])[0] + 10, 345],
      "Lamé: thick cylinder, plane strain",
      "title",
    ),
    text(
      [
        L([lame.inner * 0.5, lame.inner * 0.5])[0] - 4,
        L([0, lame.inner * 0.5])[1] + 4,
      ],
      "p",
      "sym load-text",
    ),
    radiusDimension(L, lame.inner, "a", 34),
    radiusDimension(L, lame.outer, "b", 54, 0.75),
  );
  return parts.join("\n");
}

// ── Locking study ─────────────────────────────────────────────────────────

// Tip deflection over the 80 × 8 quadratic reference, per ν, for the three
// meshes with the same 41 × 9 nodes.
function lockingSeries() {
  const runs = record.locking.strip;
  const ratios = (pick) =>
    runs
      .filter((run) => run.order === 2 && run.cells[0] === 80)
      .map((reference) => {
        const run = runs.find(
          (candidate) =>
            candidate.poisson === reference.poisson && pick(candidate),
        );
        return [reference.poisson, run.tipDeflection / reference.tipDeflection];
      });
  return [
    {
      label: "quadratic, 20 × 4 cells",
      name: "Quadratic triangles",
      cls: "accent",
      colour: palette.accent,
      points: ratios((run) => run.order === 2 && run.cells[0] === 20),
    },
    {
      label: "linear, alternating diagonals",
      name: "Linear triangles with alternating diagonals",
      cls: "accent3",
      colour: palette.accent3,
      points: ratios(
        (run) => run.order === 1 && run.diagonals === "alternating",
      ),
    },
    {
      label: "linear, uniform diagonals",
      name: "Linear triangles with every cell cut the same way",
      cls: "accent2",
      colour: palette.accent2,
      points: ratios((run) => run.order === 1 && run.diagonals === "uniform"),
    },
  ];
}

// The chart's alt text, from the same recorded ratios as the chart.
function lockingAlt() {
  const series = lockingSeries();
  const poissons = series[0].points.map(([poisson]) => poisson);
  const share = (ratio) => `${Math.round(100 * ratio)} percent`;
  const trends = series.map(
    ({ name, points }) =>
      `${name} go from ${share(points[0][1])} to ${share(points.at(-1)[1])}.`,
  );
  return `Tip deflection of a plane-strain cantilever strip, as a share of a fine quadratic reference, for Poisson's ratios ${poissons.join(", ")}, on three meshes with the same nodes. ${trends.join(" ")} Only the last mesh locks.`;
}

function locking() {
  const series = lockingSeries();
  const poissons = series[0].points.map(([poisson]) => poisson);
  const X = (index) => 100 + (index * 430) / (poissons.length - 1);
  const Y = scale([0, 1], [290, 50]);
  const parts = [];
  for (let value = 0; value <= 1.0001; value += 0.2) {
    parts.push(
      line([100, Y(value)], [530, Y(value)], "grid"),
      text(
        [92, Y(value) + 4],
        `${Math.round(value * 100)} %`,
        "small lbl",
        "end",
      ),
    );
  }
  poissons.forEach((poisson, index) =>
    parts.push(
      line([X(index), 290], [X(index), 295], "thin"),
      text([X(index), 311], String(poisson), "small lbl"),
    ),
  );
  parts.push(
    line([100, 290], [530, 290], "axis"),
    line([100, 50], [100, 290], "axis"),
    text([315, 336], "Poisson’s ratio ν", "lbl"),
    text(
      [34, 170],
      "tip deflection / reference",
      "lbl",
      "middle",
      'transform="rotate(-90 34 170)"',
    ),
  );
  for (const { cls, colour, points, label } of series) {
    const pts = points.map(([, ratio], index) => [X(index), Y(ratio)]);
    parts.push(polyline(pts, cls));
    for (const [x, y] of pts)
      parts.push(
        `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4" style="fill:${colour}"/>`,
      );
    const [x, y] = pts.at(-1);
    parts.push(
      text([x + 10, y + 4], label, "small", "start", `style="fill:${colour}"`),
    );
  }
  return parts.join("\n");
}

// ── Reading the peak stress ───────────────────────────────────────────────

// The relative error of σθθ at the top of the hole, for each element order
// and nodal averaging, against the number of unknowns. Linear 2n × 2m and
// quadratic n × m meshes have the same nodes, so each level is one count.
function recoverySeries() {
  const exact = kirschReference({
    ...record.kirsch,
    young: record.material.young,
    poisson: record.material.poisson,
  }).hoopAtTop;
  const runs = record.recovery.runs;
  const series = (order, key) =>
    runs
      .filter((run) => run.order === order)
      .map((run) => ({ dofs: run.dofs, error: (run[key] - exact) / exact }));
  return [
    {
      name: "Linear triangles, patch recovery",
      label: "linear, patch recovery",
      colour: palette.accent,
      dashed: true,
      square: false,
      points: series(1, "hoopAtTopPatch"),
    },
    {
      name: "Linear triangles, average",
      label: "linear, average",
      colour: palette.accent,
      dashed: false,
      square: false,
      points: series(1, "hoopAtTopMean"),
    },
    {
      name: "Quadratic triangles, patch recovery",
      label: "quadratic, patch recovery",
      colour: palette.accent2,
      dashed: true,
      square: true,
      points: series(2, "hoopAtTopPatch"),
    },
    {
      name: "Quadratic triangles, average",
      label: "quadratic, average",
      colour: palette.accent2,
      dashed: false,
      square: true,
      points: series(2, "hoopAtTopMean"),
    },
  ];
}

const percent = (error) => `${(100 * error).toFixed(error < 0.01 ? 2 : 1)} %`;

// The chart's alt text, from the same recorded runs as the chart.
function recoveryAlt() {
  const series = recoverySeries();
  const counts = series[0].points.map(({ dofs }) =>
    dofs.toLocaleString("en-US"),
  );
  const trends = series.map(
    ({ name, points }) =>
      `${name}: ${points.map(({ error }) => `${error > 0 ? "+" : "−"}${percent(Math.abs(error))}`).join(", ")}.`,
  );
  return `Error of the hoop stress at the hole of the Kirsch plate, at the top of the hole, against the number of unknowns (${counts.join(", ")}), on log scales, for linear and quadratic triangles on the same nodes, each read by the average and by patch recovery. ${trends.join(" ")}`;
}

function recovery() {
  const series = recoverySeries();
  const counts = series[0].points.map(({ dofs }) => dofs);
  const [left, right, top, bottom] = [100, 470, 30, 290];
  const X = scale([counts[0] / 1.5, counts.at(-1) * 1.5], [left, right], true);
  const Y = scale([0.001, 0.3], [bottom, top], true);
  const parts = [];
  for (const value of [0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2])
    parts.push(
      line([left, Y(value)], [right, Y(value)], "grid"),
      text(
        [left - 8, Y(value) + 4],
        `${Math.round(100000 * value) / 1000} %`,
        "small lbl",
        "end",
      ),
    );
  for (const count of counts)
    parts.push(
      line([X(count), bottom], [X(count), bottom + 5], "thin"),
      text([X(count), bottom + 21], count.toLocaleString("en-US"), "small lbl"),
    );
  parts.push(
    line([left, bottom], [right, bottom], "axis"),
    line([left, top], [left, bottom], "axis"),
    text([(left + right) / 2, bottom + 46], "unknowns", "lbl"),
    text(
      [30, (top + bottom) / 2],
      "|error| of the hoop stress at (0, a)",
      "lbl",
      "middle",
      `transform="rotate(-90 30 ${(top + bottom) / 2})"`,
    ),
  );
  const ends = [];
  for (const { colour, dashed, square, points, label } of series) {
    const pts = points.map(({ dofs, error }) => [
      X(dofs),
      Y(Math.abs(error)),
      error > 0,
    ]);
    parts.push(
      polyline(
        pts,
        "",
        `style="fill:none;stroke:${colour};stroke-width:2${dashed ? ";stroke-dasharray:6 4" : ""}"`,
      ),
    );
    // A run that reads above the exact value has an open marker: the log
    // scale shows the size of the error, not its sign.
    for (const [x, y, above] of pts) {
      const fill = above ? "#ffffff" : colour;
      parts.push(
        square
          ? `<rect x="${(x - 4.5).toFixed(1)}" y="${(y - 4.5).toFixed(1)}" width="9" height="9" style="fill:${fill};stroke:${colour};stroke-width:2"/>`
          : `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4.5" style="fill:${fill};stroke:${colour};stroke-width:2"/>`,
      );
    }
    const [x, y] = pts.at(-1);
    ends.push({ x, y, label, colour });
  }
  // Labels at the line ends, spread apart where the lines end close together.
  ends.sort((a, b) => a.y - b.y);
  for (let i = 1; i < ends.length; i++)
    ends[i].y = Math.max(ends[i].y, ends[i - 1].y + 16);
  for (const { x, y, label, colour } of ends)
    parts.push(
      text([x + 12, y + 4], label, "small", "start", `style="fill:${colour}"`),
    );
  parts.push(
    `<circle cx="${left + 8}" cy="${bottom + 66}" r="4.5" style="fill:#ffffff;stroke:${palette.muted};stroke-width:2"/>`,
    text(
      [left + 20, bottom + 70],
      "open marker: reads above the exact value",
      "small lbl",
      "start",
    ),
  );
  return parts.join("\n");
}

export default [
  {
    id: "plane-idealisations",
    title: "Plane stress and plane strain",
    alt: "Left: a thin plate of thickness t pulled by forces along its edges in its own plane; the stresses on its faces, sigma zz and the out-of-plane shears, are zero. Right: a long prism loaded the same way along its whole length, with a slice of depth d marked; its strain along the length, epsilon zz, and the out-of-plane shear strains are zero.",
    width: 760,
    height: 275,
    body: idealisations(),
  },
  {
    id: "plane-quarter-models",
    title: "Quarter models of the Kirsch plate and the Lamé cylinder",
    alt: "Two quarter annuli with coarse graded triangle meshes, each held by rollers on its two straight symmetry edges. Left: the Kirsch model, a hole of radius a in a plate, with the exact traction of a remote tension S on the outer arc, at ten times the hole radius, drawn as the force at every node of that arc; the two end nodes carry half; a dimension below gives the hole radius a. Right: the Lamé model, a cylinder with a pressure p drawn as the force it puts on every node of the bore, half at the two end nodes, and dimensions below for its inner radius a and outer radius b.",
    width: 800,
    height: 360,
    body: quarterModels(),
  },
  {
    id: "plane-locking",
    title:
      "Tip deflection of a plane-strain cantilever as ν approaches one half",
    alt: lockingAlt(),
    width: 720,
    height: 345,
    body: locking(),
  },
  {
    id: "plane-recovery",
    title:
      "Error of the hoop stress at the hole by element order and nodal averaging",
    alt: recoveryAlt(),
    width: 600,
    height: 375,
    body: recovery(),
  },
];
