// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Figures for the plane stress and plane strain article: the two
// idealisations, the quarter models of the worked example (meshes computed
// from the same graded quarter annulus the evidence solves, coarsened), and
// the locking study from the recorded solves (public/theory/plane.json).

import { readFileSync } from "node:fs";
import {
  arrow,
  doubleArrow,
  line,
  palette,
  polygon,
  polyline,
  rollerSupport,
  scale,
  text,
} from "./svg.mjs";

const record = JSON.parse(
  readFileSync(
    new URL("../../public/theory/plane.json", import.meta.url),
    "utf8",
  ),
);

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

// The graded quarter annulus of plane-evidence.mjs, as (u, v) points by
// radius index j and angle index i.
function quarterAnnulus(inner, outer, radial, around, grading) {
  const ratio = grading ** (1 / Math.max(radial - 1, 1));
  const first = ((outer - inner) * (ratio - 1)) / (ratio ** radial - 1);
  const radii = [inner];
  for (let k = 0; k < radial; k++) radii.push(radii[k] + first * ratio ** k);
  radii[radial] = outer;
  return radii.map((radius) =>
    Array.from({ length: around + 1 }, (_, i) => {
      const angle = ((Math.PI / 2) * i) / around;
      return [radius * Math.cos(angle), radius * Math.sin(angle)];
    }),
  );
}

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
  const kirschRings = quarterAnnulus(
    kirsch.hole,
    kirsch.outer,
    6,
    8,
    kirsch.grading,
  );
  parts.push(
    region(kirschRings, K),
    meshLines(kirschRings, K),
    symmetryRollers(K, [kirsch.hole, 0], [kirsch.outer, 0], "below"),
    symmetryRollers(K, [0, kirsch.hole], [0, kirsch.outer], "left"),
  );
  // The exact Kirsch traction σ·n on the outer arc, drawn to scale.
  for (let i = 0; i <= 8; i++) {
    const angle = ((Math.PI / 2) * i) / 8;
    const ratio = (kirsch.hole / kirsch.outer) ** 2;
    const half = kirsch.tension / 2;
    const [s2, c2] = [Math.sin(2 * angle), Math.cos(2 * angle)];
    const srr =
      half * (1 - ratio) + half * (1 - 4 * ratio + 3 * ratio ** 2) * c2;
    const srt = -half * (1 + 2 * ratio - 3 * ratio ** 2) * s2;
    const [s, c] = [Math.sin(angle), Math.cos(angle)];
    const traction = [srr * c - srt * s, srr * s + srt * c];
    const base = [kirsch.outer * c, kirsch.outer * s];
    const length = Math.hypot(...traction);
    if (length < 0.08 * kirsch.tension) continue;
    const tip = [base[0] + 0.3 * traction[0], base[1] + 0.3 * traction[1]];
    parts.push(arrow(K(base), K(tip), "load"));
  }
  parts.push(
    text(
      [K([50, 0])[0], 300],
      "Kirsch: plate with a hole, plane stress",
      "title",
    ),
    text(
      [K([kirsch.outer, 0])[0] + 40, K([kirsch.outer, 0])[1] - 6],
      "S",
      "sym load-text",
      "start",
    ),
    text([K([kirsch.hole / 2, 0])[0], K([0, 0])[1] + 18], "a", "sym"),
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
  const lameRings = quarterAnnulus(lame.inner, lame.outer, 4, 8, lame.grading);
  parts.push(
    region(lameRings, L),
    meshLines(lameRings, L),
    symmetryRollers(L, [lame.inner, 0], [lame.outer, 0], "below"),
    symmetryRollers(L, [0, lame.inner], [0, lame.outer], "left"),
  );
  for (let i = 1; i < 8; i++) {
    const angle = ((Math.PI / 2) * i) / 8;
    const [c, s] = [Math.cos(angle), Math.sin(angle)];
    const from = [(lame.inner - 14) * c, (lame.inner - 14) * s];
    const to = [(lame.inner - 1) * c, (lame.inner - 1) * s];
    parts.push(arrow(L(from), L(to), "load"));
  }
  parts.push(
    text(
      [L([50, 0])[0] + 10, 300],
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
    text([L([lame.inner, 0])[0] + 2, L([0, 0])[1] - 26], "a", "sym", "start"),
    text([L([lame.outer, 0])[0] - 8, L([0, 0])[1] - 26], "b", "sym", "end"),
  );
  return parts.join("\n");
}

// ── Locking study ─────────────────────────────────────────────────────────

function locking() {
  const runs = record.locking.strip;
  const ratios = (pick) =>
    record.locking.strip
      .filter((run) => run.order === 2 && run.cells[0] === 80)
      .map((reference) => {
        const run = runs.find(
          (candidate) =>
            candidate.poisson === reference.poisson && pick(candidate),
        );
        return [reference.poisson, run.tipDeflection / reference.tipDeflection];
      });
  const series = [
    {
      label: "quadratic, 20 × 4 cells",
      cls: "accent",
      colour: palette.accent,
      points: ratios((run) => run.order === 2 && run.cells[0] === 20),
    },
    {
      label: "linear, alternating diagonals",
      cls: "accent3",
      colour: palette.accent3,
      points: ratios(
        (run) => run.order === 1 && run.diagonals === "alternating",
      ),
    },
    {
      label: "linear, uniform diagonals",
      cls: "accent2",
      colour: palette.accent2,
      points: ratios((run) => run.order === 1 && run.diagonals === "uniform"),
    },
  ];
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
    alt: "Two quarter annuli with coarse graded triangle meshes, each held by rollers on its two straight symmetry edges. Left: the Kirsch model, a hole of radius a in a plate, with the exact traction of a remote tension S drawn as arrows on the outer arc at ten times the hole radius. Right: the Lamé model, a cylinder of inner radius a and outer radius b, with a pressure p pushing outward on the bore.",
    width: 800,
    height: 315,
    body: quarterModels(),
  },
  {
    id: "plane-locking",
    title:
      "Tip deflection of a plane-strain cantilever as ν approaches one half",
    alt: "Tip deflection of a plane-strain cantilever strip, as a share of a fine quadratic reference, for Poisson's ratios 0.3, 0.45, 0.49, 0.499 and 0.4999, on three meshes with the same nodes. Quadratic triangles stay near 97 to 100 percent. Linear triangles with alternating diagonals fall slowly from about 92 to 90 percent. Linear triangles with every cell cut the same way fall from about 90 percent to under 4 percent: they lock.",
    width: 720,
    height: 345,
    body: locking(),
  },
];
