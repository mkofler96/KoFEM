// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Figures for the beams article: a region modelled as a beam, joined to a
// solid region, and the section the beam takes from the CAD face.

import { arrow, circle, dot, line, path, polygon, text } from "./svg.mjs";

/**
 * Side view of a straight region set to Beam next to a solid region. The
 * solid keeps its tetrahedra (its joint face's nodes drawn); the beam region
 * is drawn as its outline only, with the beam elements on its centroidal
 * axis. The beam's end node at the joint is tied to the joint face's nodes,
 * drawn as legs. Schematic: node counts are
 * illustrative.
 */
function beamJoint() {
  const top = 70,
    bottom = 150,
    mid = (top + bottom) / 2;
  const x0 = 40, // solid's free edge
    xj = 190, // the joint face
    x1 = 560; // beam's far end face
  const faceNodes = [0, 1, 2, 3, 4].map((k) => [
    xj,
    top + ((bottom - top) * k) / 4,
  ]);
  const axisNodes = Array.from({ length: 8 }, (_, k) => [
    xj + ((x1 - xj) * k) / 7,
    mid,
  ]);
  return [
    polygon(
      [
        [x0, top],
        [xj, top],
        [xj, bottom],
        [x0, bottom],
      ],
      "body",
    ),
    text([(x0 + xj) / 2, top - 12], "solid", "lbl", "middle"),
    polygon(
      [
        [xj, top],
        [x1, top],
        [x1, bottom],
        [xj, bottom],
      ],
      "dash",
    ),
    text([(xj + x1) / 2, top - 12], "beam", "lbl", "middle"),
    // The beam elements on the centroidal axis.
    line(axisNodes[0], axisNodes[axisNodes.length - 1], "accent"),
    ...axisNodes.slice(1).map((p) => dot(p, 3.4)),
    text(
      [(xj + x1) / 2 + 20, mid + 24],
      "beam elements",
      "accent-text",
      "middle",
    ),
    // The joint: legs from the end node to the face nodes.
    ...faceNodes.map((p) => line(axisNodes[0], p, "accent2")),
    ...faceNodes.map((p) => dot(p, 3.2)),
    circle(axisNodes[0], 5, "node-open"),
    // The shared face seen along x: the legs from the end node to every
    // node of the face.
    ...faceInset([xj, bottom + 70]),
    // The section's local axes at the far end.
    arrow([x1, mid], [x1 + 44, mid]),
    text([x1 + 48, mid + 5], "x", "sym", "start"),
    arrow([x1, mid], [x1, mid - 44]),
    text([x1 + 6, mid - 44], "y", "sym", "start"),
  ].join("");
}

// The joint face of beamJoint seen along the axis, centred at `centre`: the
// end node at the centroid, legs to a grid of face nodes.
function faceInset([cx, cy]) {
  const halfWidth = 50,
    halfHeight = 32;
  const nodes = [];
  for (let i = -2; i <= 2; i++)
    for (let j = -2; j <= 2; j++)
      if (Math.abs(i) === 2 || Math.abs(j) === 2 || (i + j) % 2 === 0)
        if (i !== 0 || j !== 0)
          nodes.push([cx + (halfWidth * i) / 2, cy + (halfHeight * j) / 2]);
  return [
    polygon(
      [
        [cx - halfWidth, cy - halfHeight],
        [cx + halfWidth, cy - halfHeight],
        [cx + halfWidth, cy + halfHeight],
        [cx - halfWidth, cy + halfHeight],
      ],
      "body",
    ),
    ...nodes.map((p) => line([cx, cy], p, "accent2")),
    ...nodes.map((p) => dot(p, 3)),
    circle([cx, cy], 5, "node-open"),
    text([cx + halfWidth + 14, cy + 5], "joint face", "accent2-text", "start"),
  ];
}

// The equal stretches of a square tube's mid-line, `count` to a side, with
// the force of a unit torque on each: spread evenly (a rigid turn of the
// face, each force square to its radius and proportional to it) or as
// Bredt's constant shear flow 1/(2·A) along the walls, A the area the
// mid-line encloses.
function torqueForces(half, count, spread) {
  const length = (2 * half) / count;
  const flow = 1 / (2 * (2 * half) ** 2);
  const turn = ([x, y]) => [-y, x];
  let side = Array.from({ length: count }, (_, k) => ({
    at: [half, -half + length * (k + 0.5)],
    force: [0, flow * length],
  }));
  const stretches = [];
  for (let k = 0; k < 4; k++) {
    stretches.push(...side);
    side = side.map(({ at, force }) => ({ at: turn(at), force: turn(force) }));
  }
  if (spread === "beam") return stretches;
  const inertia = stretches.reduce(
    (sum, { at: [x, y] }) => sum + x * x + y * y,
    0,
  );
  return stretches.map(({ at }) => ({
    at,
    force: turn(at).map((component) => component / inertia),
  }));
}

/**
 * The same torque on a square tube's face, spread evenly and as inside a
 * beam. Both panels share one force scale.
 */
function beamJointTorque() {
  const half = 75,
    wall = 12,
    perForce = 32_000;
  const square = (size, [cx, cy]) =>
    `M ${cx - size} ${cy - size} h ${2 * size} v ${2 * size} h ${-2 * size} Z`;
  const panel = (centre, spread, label) => [
    path(
      `${square(half + wall / 2, centre)} ${square(half - wall / 2, centre)}`,
      "body",
      'fill-rule="evenodd"',
    ),
    ...torqueForces(half, 5, spread).flatMap(({ at, force }) => {
      // y points down in the drawing.
      const from = [centre[0] + at[0], centre[1] - at[1]];
      const to = [from[0] + perForce * force[0], from[1] - perForce * force[1]];
      return [arrow(from, to, "load"), dot(from, 2.6)];
    }),
    text([centre[0], centre[1] + half + 52], label, "lbl", "middle"),
  ];
  return [
    ...panel([150, 125], "even", "spread evenly"),
    ...panel([450, 125], "beam", "as inside a beam"),
  ].join("");
}

/**
 * An I-section with its centroid C, principal axes y and z, and the
 * extreme fibre e from the centroid, where the bending stress peaks.
 */
function beamSection() {
  const cx = 160,
    cy = 130,
    h = 160,
    b = 110,
    tf = 18,
    tw = 14;
  const X = (x) => cx + x,
    Y = (y) => cy - y;
  const outline = [
    [b / 2, -h / 2],
    [b / 2, -h / 2 + tf],
    [tw / 2, -h / 2 + tf],
    [tw / 2, h / 2 - tf],
    [b / 2, h / 2 - tf],
    [b / 2, h / 2],
    [-b / 2, h / 2],
    [-b / 2, h / 2 - tf],
    [-tw / 2, h / 2 - tf],
    [-tw / 2, -h / 2 + tf],
    [-b / 2, -h / 2 + tf],
    [-b / 2, -h / 2],
  ].map(([x, y]) => [X(x), Y(y)]);
  const ex = X(b / 2) + 40;
  return [
    polygon(outline, "body"),
    arrow([cx, cy], [cx, cy - h / 2 - 34]),
    text([cx + 8, cy - h / 2 - 30], "y", "sym", "start"),
    arrow([cx, cy], [cx - b / 2 - 44, cy]),
    text([cx - b / 2 - 48, cy + 5], "z", "sym", "end"),
    dot([cx, cy], 3.6),
    text([cx + 10, cy + 18], "C", "sym", "start"),
    // e: centroid to the extreme fibre.
    line([X(b / 2) + 6, Y(h / 2)], [ex + 8, Y(h / 2)], "dim"),
    line([X(tw / 2) + 6, cy], [ex + 8, cy], "dim"),
    `<line x1="${ex}" y1="${cy}" x2="${ex}" y2="${Y(h / 2)}" class="dim" marker-start="url(#a-muted)" marker-end="url(#a-muted)"/>`,
    text([ex + 8, (cy + Y(h / 2)) / 2 + 5], "e", "sym", "start"),
  ].join("");
}

export default [
  {
    id: "beam-region-joint",
    title: "A region modelled as a beam, joined to a solid",
    alt: "Side view: a solid region on the left, meshed with tetrahedra; a straight region on the right whose CAD outline is dashed, with a row of beam elements on its centroidal axis. At the face the two regions share, the beam's end node is joined to the nodes of the solid's face, drawn as legs. Below, the shared face seen along the axis: legs run from the end node at its centroid to every node of the face. The beam's local x axis runs along the axis, y across it.",
    width: 640,
    height: 270,
    body: beamJoint(),
  },
  {
    id: "beam-joint-torque",
    title: "A torque on a tube's face: spread evenly, and as inside a beam",
    alt: "Two square tubes seen along the axis, each with a force arrow on every stretch of its walls, all turning the same way round. Left, spread evenly: each arrow is square to the line from the centre, so near the corners the arrows point across the walls. Right, as inside a beam: every arrow points along its wall.",
    width: 600,
    height: 270,
    body: beamJointTorque(),
  },
  {
    id: "beam-section",
    title: "A beam section: centroid, principal axes and extreme fibre",
    alt: "An I-section with its centroid C at the crossing of its principal axes y (up) and z (left), and a dimension e from the centroid to the top flange, the extreme fibre.",
    width: 320,
    height: 230,
    body: beamSection(),
  },
];
