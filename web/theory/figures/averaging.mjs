// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Figures for the nodal and element results article.

import {
  arrow,
  circle,
  clampLeft,
  dot,
  doubleArrow,
  line,
  n,
  palette,
  polyline,
  scale,
  text,
} from "./svg.mjs";
import { bar, exactStress, worked } from "../results/averaging-example.mjs";

// A node of the plotted contour, in the contour line's colour.
const nodalDot = ([x, y], r) =>
  `<circle cx="${n(x)}" cy="${n(y)}" r="${n(r)}" style="fill:${palette.accent}"/>`;

const mpa = (value) => `${Number(value.toFixed(2))} MPa`;

// ── A stress jump between two bar elements and the averaged node ─────────────

function averagingJump() {
  const parts = [];
  const [x0, x1, x2] = bar.nodes;
  const X = scale([0, bar.length], [90, 560]);
  const Y = scale([0, 32], [400, 170]);
  // The bar, clamped at x = 0, under its axial load along the whole length.
  const top = 74;
  const bottom = 94;
  parts.push(
    clampLeft(X(0), top - 18, bottom + 18),
    `<rect x="${X(0)}" y="${top}" width="${X(bar.length) - X(0)}" height="${bottom - top}" class="body"/>`,
  );
  const arrows = 13;
  const span = 22;
  for (let k = 0; k < arrows; k++) {
    const tail =
      X(0) + 4 + (k * (X(bar.length) - X(0) - span - 4)) / (arrows - 1);
    parts.push(arrow([tail, 56], [tail + span, 56], "load"));
  }
  parts.push(
    text([X(bar.length) + 8, 60], "q", "sym load-text", "start"),
    text([X(bar.length) + 22, 60], `= ${bar.load} N/mm`, "small", "start"),
  );
  for (const x of bar.nodes) parts.push(dot([X(x), (top + bottom) / 2], 4.2));
  parts.push(
    text([X((x0 + x1) / 2), (top + bottom) / 2 + 4], "1", "small bold"),
    text([X((x1 + x2) / 2), (top + bottom) / 2 + 4], "2", "small bold"),
  );
  // Element lengths as dimensions below the bar.
  const dimY = 122;
  for (const x of bar.nodes)
    parts.push(line([X(x), bottom + 4], [X(x), dimY + 6], "dim"));
  worked.lengths.forEach((h, e) => {
    const a = X(bar.nodes[e]);
    const b = X(bar.nodes[e + 1]);
    parts.push(
      doubleArrow([a, dimY], [b, dimY]),
      text([(a + b) / 2, dimY - 6], `${h} mm`, "small lbl"),
    );
  });

  // The stress plot, sharing the bar's x axis.
  for (const v of [10, 20, 30])
    parts.push(
      line([X(0), Y(v)], [X(bar.length), Y(v)], "grid"),
      text([X(0) - 8, Y(v) + 4], String(v), "small lbl", "end"),
    );
  for (const x of [0, 100, 200, 300])
    parts.push(text([X(x), Y(0) + 18], String(x), "small lbl"));
  parts.push(
    line([X(0), Y(0)], [X(bar.length), Y(0)], "axis"),
    line([X(0), Y(0)], [X(0), Y(32)], "axis"),
    text(
      [X(bar.length / 2), Y(0) + 40],
      "position along the bar, x (mm)",
      "lbl",
    ),
    text(
      [44, Y(16)],
      "axial stress σ (MPa)",
      "lbl",
      "middle",
      `transform="rotate(-90 44 ${Y(16)})"`,
    ),
  );
  // Exact stress, falling linearly to zero at the free end.
  parts.push(line([X(0), Y(exactStress(0))], [X(bar.length), Y(0)], "dash"));
  // Element stresses: one constant per element, with a jump at the node.
  worked.stresses.forEach((s, e) =>
    parts.push(
      line(
        [X(bar.nodes[e]), Y(s)],
        [X(bar.nodes[e + 1]), Y(s)],
        "accent2",
        'style="stroke-width:3"',
      ),
    ),
  );
  parts.push(
    line(
      [X(x1), Y(worked.stresses[0])],
      [X(x1), Y(worked.stresses[1])],
      "accent2",
      'style="stroke-width:1.2;stroke-dasharray:2 3"',
    ),
  );
  // The plotted contour: nodal averages, interpolated linearly.
  parts.push(
    polyline(
      bar.nodes.map((x, a) => [X(x), Y(worked.nodal[a])]),
      "accent",
    ),
  );
  bar.nodes.forEach((x, a) =>
    parts.push(nodalDot([X(x), Y(worked.nodal[a])], 5)),
  );
  // Element centres, where each element's stress equals the exact one.
  worked.centres.forEach((x, e) =>
    parts.push(dot([X(x), Y(worked.stresses[e])], 4.2, "gauss")),
  );
  // The plain mean at the shared node, for comparison.
  parts.push(circle([X(x1), Y(worked.equalWeights)], 4.6, "node-open"));

  // Annotations, kept off the lines they describe. The shared node's three
  // values are called out to the right, where the plot is empty.
  const callout = X(165);
  [
    [exactStress(x1), `exact ${mpa(exactStress(x1))}`, "small lbl halo"],
    [
      worked.equalWeights,
      `plain mean ${mpa(worked.equalWeights)}`,
      "small halo",
    ],
    [
      worked.nodal[1],
      `volume-weighted average ${mpa(worked.nodal[1])}`,
      "small accent-text halo",
    ],
  ].forEach(([value, label, cls]) =>
    parts.push(
      line(
        [X(x1) + 6, Y(value)],
        [callout - 4, Y(value)],
        "dim",
        'style="stroke-width:0.7"',
      ),
      text([callout, Y(value) + 4], label, cls, "start"),
    ),
  );
  parts.push(
    text(
      [X(x1) - 8, Y(11) + 4],
      `jump ${mpa(worked.jump)}`,
      "small accent2-text halo",
      "end",
    ),
    text(
      [X(x0) + 8, Y(exactStress(0)) - 6],
      `exact peak ${mpa(exactStress(0))}`,
      "small lbl halo",
      "start",
    ),
    text(
      [X(85), Y(worked.stresses[0]) - 8],
      `element 1: ${mpa(worked.stresses[0])}`,
      "small accent2-text halo",
    ),
    text(
      [X(264), Y(worked.stresses[1]) + 18],
      `element 2: ${mpa(worked.stresses[1])}`,
      "small accent2-text halo",
    ),
  );
  // Legend in the empty upper right of the plot.
  const lx = 400;
  const ly = Y(31.2);
  const rows = [
    [line([lx, ly], [lx + 26, ly], "dash"), "exact stress"],
    [
      line([lx, ly], [lx + 26, ly], "accent2", 'style="stroke-width:3"'),
      "element stress",
    ],
    [dot([lx + 13, ly], 4.2, "gauss"), "element centre"],
    [
      line([lx, ly], [lx + 26, ly], "accent") + nodalDot([lx + 13, ly], 5),
      "nodal average (plotted)",
    ],
  ];
  rows.forEach(([mark, label], k) => {
    const dy = k * 20;
    parts.push(
      `<g transform="translate(0 ${dy})">${mark}</g>`,
      text([lx + 34, ly + dy + 4], label, "small", "start"),
    );
  });
  return parts.join("\n");
}

export default [
  {
    id: "averaging-jump",
    title: "A stress jump between two elements and the averaged node",
    alt: `A bar clamped at the left carries a uniform axial load. Two linear elements, ${worked.lengths[0]} and ${worked.lengths[1]} mm long, give constant stresses of ${mpa(worked.stresses[0])} and ${mpa(worked.stresses[1])}, each equal to the exact linear stress at the element centre. At the shared node the exact stress is ${mpa(exactStress(bar.nodes[1]))}; the volume-weighted nodal average is ${mpa(worked.nodal[1])} and a plain mean ${mpa(worked.equalWeights)}. At the clamp the exact peak is ${mpa(exactStress(0))}, while the node shows ${mpa(worked.nodal[0])}.`,
    width: 660,
    height: 460,
    body: averagingJump(),
  },
];
