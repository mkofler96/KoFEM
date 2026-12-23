// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Schematic figures for the example pages, written as SVG markup styled by
// the CSS classes of docs-layout.mjs. The page generator publishes each as
// SVG and PNG files (web/figure-assets.mjs), named <page>-<name> from the
// `name` option (default "diagram"). Sketches, not to scale: they show the
// model, supports, load and measured quantity; no mesh, as every example is
// meshed by Netgen.

const f = (v) => (Math.round(v * 10) / 10).toString();

const DEFS = `<defs>
      <marker id="arr-load" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" class="m-load"/></marker>
      <marker id="arr-dim" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 1L10 5L0 9z" class="m-dim"/></marker>
      <marker id="arr-def" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 1L10 5L0 9z" class="m-def"/></marker>
      <pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="6" class="hatch"/></pattern>
    </defs>`;

const svg = (w, h, label, body, { defs = true, cls = "fig", name } = {}) =>
  `<svg class="${cls}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${label}"${name ? ` data-name="${name}"` : ""}>
    ${defs ? DEFS : ""}
    ${body}
  </svg>`;

const line = (x1, y1, x2, y2, cls) =>
  `<line class="${cls}" x1="${f(x1)}" y1="${f(y1)}" x2="${f(x2)}" y2="${f(y2)}"/>`;

const arrow = (x1, y1, x2, y2, kind = "load") =>
  `<line class="${kind}" x1="${f(x1)}" y1="${f(y1)}" x2="${f(x2)}" y2="${f(y2)}" marker-end="url(#arr-${kind})"/>`;

/** Dimension line with arrowheads at both ends. */
const dim = (x1, y1, x2, y2) =>
  `<line class="dim" x1="${f(x1)}" y1="${f(y1)}" x2="${f(x2)}" y2="${f(y2)}" marker-start="url(#arr-dim)" marker-end="url(#arr-dim)"/>`;

/** A label; `sym` labels are set in italic like the symbols in the text. */
const label = (x, y, s, { anchor = "middle", cls = "lbl" } = {}) =>
  `<text class="${cls}" x="${f(x)}" y="${f(y)}" text-anchor="${anchor}">${s}</text>`;

// Mathematical italic code points, so symbols are set in the math font's
// italic as in LaTeX rather than slanted by the browser. Planck's h has its
// own code point (U+210E); the slot in the italic block is reserved.
export function italic(c) {
  const code = c.codePointAt(0);
  if (c === "h") return "\u210E";
  if (code >= 0x41 && code <= 0x5a)
    return String.fromCodePoint(0x1d434 + code - 0x41);
  if (code >= 0x61 && code <= 0x7a)
    return String.fromCodePoint(0x1d44e + code - 0x61);
  if (code >= 0x391 && code <= 0x3a9)
    return String.fromCodePoint(0x1d6e2 + code - 0x391);
  if (code >= 0x3b1 && code <= 0x3c9)
    return String.fromCodePoint(0x1d6fc + code - 0x3b1);
  return c;
}

/**
 * Math text for a label: single letters become math italic, words of two or
 * more letters stay upright (as \text would), everything else is kept.
 */
const mathText = (s) =>
  s.replace(/[A-Za-zΑ-Ωα-ω]+/g, (w) => (w.length === 1 ? italic(w) : w));

/** Math inside a plain label, set in the math font. */
const math = (s) => `<tspan class="m">${mathText(s)}</tspan>`;

/** A symbol label; `sub` adds an upright subscript (rᵢ: sym(…, "r", …, "i")). */
const sym = (x, y, s, anchor = "middle", sub = null) =>
  label(
    x,
    y,
    mathText(s) + (sub ? `<tspan class="sub" dy="4">${sub}</tspan>` : ""),
    { anchor, cls: "sym" },
  );

/** Clamped support: a hatched strip to the left of x, from y1 to y2. */
const clamp = (x, y1, y2) =>
  `<rect class="clamp" x="${f(x - 14)}" y="${f(y1 - 6)}" width="14" height="${f(y2 - y1 + 12)}"/>${line(x, y1 - 6, x, y2 + 6, "wall")}`;

const poly = (pts, cls) =>
  `<polygon class="${cls}" points="${pts.map(([x, y]) => `${f(x)},${f(y)}`).join(" ")}"/>`;
const polyline = (pts, cls) =>
  `<polyline class="${cls}" points="${pts.map(([x, y]) => `${f(x)},${f(y)}`).join(" ")}"/>`;

/** x–y axis triad at (x, y). */
const triad = (x, y, [a, b] = ["x", "y"]) =>
  [
    arrow(x, y, x + 26, y, "dim"),
    arrow(x, y, x, y - 26, "dim"),
    label(x + 32, y + 4, mathText(a), { anchor: "start", cls: "axis-lbl" }),
    label(x, y - 32, mathText(b), { cls: "axis-lbl" }),
  ].join("");

// ── Axial bar: point loads, surface traction or end pressure ────────────────

/**
 * Side view of the prismatic bar. `load`: "traction" (a uniform traction, how
 * the app applies a force to a face) or "pressure" (pressure on the end face).
 */
export function barFigure({ load }) {
  const x0 = 90,
    x1 = 410,
    yc = 112,
    hh = 34,
    d = load === "pressure" ? -22 : 22;
  const top = yc - hh,
    bot = yc + hh;
  const parts = [
    `<rect class="body" x="${x0}" y="${top}" width="${x1 - x0}" height="${2 * hh}"/>`,
    clamp(x0, top, bot),
    // Deformed outline: the end face moves by δ, the section contracts (or,
    // in compression, bulges) away from the clamp.
    polyline(
      [
        [x0, top],
        [x1 + d, top + (d > 0 ? 3 : -3)],
        [x1 + d, bot - (d > 0 ? 3 : -3)],
        [x0, bot],
      ],
      "deformed",
    ),
  ];
  const face = x1 + d;
  if (load === "traction") {
    for (let j = 0; j <= 8; j++) {
      const y = top + 3 + ((2 * hh - 6) * j) / 8;
      parts.push(arrow(face, y, face + 30, y));
    }
    parts.push(sym(face + 40, yc + 5, "t = P / A", "start"));
  } else if (load === "pressure") {
    // Drawn on the undeformed face, clear of the shortened (dashed) bar.
    for (let j = 0; j <= 6; j++) {
      const y = top + 4 + ((2 * hh - 8) * j) / 6;
      parts.push(arrow(x1 + 40, y, x1 + 4, y));
    }
    parts.push(sym(x1 + 50, yc + 5, "p", "start"));
  } else throw new Error(`bar figure: unknown load "${load}"`);
  // δ at the top, L below.
  const dy = top - 16;
  parts.push(
    line(x1, top - 4, x1, dy - 6, "ext"),
    line(face, top - 4, face, dy - 6, "ext"),
    dim(Math.min(x1, face), dy, Math.max(x1, face), dy),
    sym((x1 + face) / 2, dy - 8, load === "pressure" ? "|u|" : "δ"),
    dim(x0, bot + 24, x1, bot + 24),
    sym((x0 + x1) / 2, bot + 18, "L"),
    triad(30, 196),
  );
  // Cross-section inset, far enough right to leave the load's label whole.
  const sx = 610,
    s = 54;
  parts.push(
    `<rect class="body" x="${sx - s / 2}" y="${yc - s / 2}" width="${s}" height="${s}"/>`,
    dim(sx - s / 2, yc + s / 2 + 14, sx + s / 2, yc + s / 2 + 14),
    sym(sx, yc + s / 2 + 30, "W"),
    dim(sx + s / 2 + 14, yc - s / 2, sx + s / 2 + 14, yc + s / 2),
    sym(sx + s / 2 + 26, yc + 5, "H", "start"),
    label(sx, yc - s / 2 - 12, `section ${math("A = W H")}`),
  );
  return svg(
    690,
    214,
    `Prismatic bar clamped at the left end and loaded axially at the right end`,
    parts.join("\n    "),
  );
}

// ── Cantilever ───────────────────────────────────────────────────────────────

export function cantileverFigure() {
  const x0 = 90,
    x1 = 470,
    yc = 92,
    hh = 19,
    dv = 52;
  const w = (x) => {
    const s = (x - x0) / (x1 - x0);
    return (dv * s * s * (3 - s)) / 2;
  };
  const xs = Array.from({ length: 41 }, (_, i) => x0 + ((x1 - x0) * i) / 40);
  const parts = [
    `<rect class="body" x="${x0}" y="${yc - hh}" width="${x1 - x0}" height="${2 * hh}"/>`,
    clamp(x0, yc - hh, yc + hh),
    polyline(
      xs.map((x) => [x, yc - hh + w(x)]),
      "deformed",
    ),
    polyline(
      xs.map((x) => [x, yc + hh + w(x)]),
      "deformed",
    ),
    line(x1, yc - hh + dv, x1, yc + hh + dv, "deformed"),
    arrow(x1, yc - hh - 52, x1, yc - hh - 2),
    sym(x1 + 10, yc - hh - 34, "P", "start"),
    line(x1 + 4, yc, x1 + 34, yc, "ext"),
    line(x1 + 4, yc + dv, x1 + 34, yc + dv, "ext"),
    dim(x1 + 28, yc, x1 + 28, yc + dv),
    sym(x1 + 38, yc + dv / 2 + 5, "δ", "start"),
    dim(x0, yc + hh + dv + 34, x1, yc + hh + dv + 34),
    sym((x0 + x1) / 2, yc + hh + dv + 28, "L"),
    triad(30, 236),
  ];
  const sx = 575,
    b = 30,
    h = 30;
  parts.push(
    `<rect class="body" x="${sx - b / 2}" y="${yc - h / 2}" width="${b}" height="${h}"/>`,
    dim(sx - b / 2, yc + h / 2 + 14, sx + b / 2, yc + h / 2 + 14),
    sym(sx, yc + h / 2 + 30, "b"),
    dim(sx + b / 2 + 14, yc - h / 2, sx + b / 2 + 14, yc + h / 2),
    sym(sx + b / 2 + 24, yc + 5, "h", "start"),
    label(sx, yc - h / 2 - 12, "section"),
  );
  return svg(
    640,
    260,
    "Cantilever beam clamped at the left end with a downward tip load; the deflected shape is dashed",
    parts.join("\n    "),
  );
}

// ── Prismatic shafts under torsion (oblique view) ────────────────────────────

function torqueArc(cx, cy, rx, ry) {
  // Three-quarter elliptical arc with an arrowhead: the sense of T about +x.
  const a0 = -0.6 * Math.PI,
    a1 = 0.9 * Math.PI;
  const pts = Array.from({ length: 31 }, (_, i) => {
    const a = a0 + ((a1 - a0) * i) / 30;
    return [cx + rx * Math.cos(a), cy + ry * Math.sin(a)];
  });
  return `<polyline class="load" points="${pts.map(([x, y]) => `${f(x)},${f(y)}`).join(" ")}" marker-end="url(#arr-load)"/>`;
}

export function squareTorsionFigure() {
  const x0 = 100,
    x1 = 420,
    yc = 120,
    s = 60,
    dx = 26,
    dy = -20;
  const top = yc - s / 2,
    bot = yc + s / 2;
  const parts = [
    // Side face, top face, end face.
    `<rect class="body" x="${x0}" y="${top}" width="${x1 - x0}" height="${s}"/>`,
    poly(
      [
        [x0, top],
        [x0 + dx, top + dy],
        [x1 + dx, top + dy],
        [x1, top],
      ],
      "body top",
    ),
    poly(
      [
        [x1, top],
        [x1 + dx, top + dy],
        [x1 + dx, bot + dy],
        [x1, bot],
      ],
      "body end",
    ),
    clamp(x0, top + dy, bot),
    line(x0 - 30, yc + dy / 2, x0 + 12, yc + dy / 2, "axis"),
    line(x1 + dx / 2 + 4, yc + dy / 2, x1 + 92, yc + dy / 2, "axis"),
    label(x1 + 98, yc + dy / 2 + 4, mathText("x"), {
      anchor: "start",
      cls: "axis-lbl",
    }),
    torqueArc(x1 + dx / 2, yc + dy / 2, 22, 52),
    sym(x1 + dx / 2 + 30, top - 30, "T", "start"),
    dim(x0, bot + 26, x1, bot + 26),
    sym((x0 + x1) / 2, bot + 20, "L"),
  ];
  // Section inset: warping w(y, z) of a square section alternates in sign
  // from quadrant to quadrant.
  const sx = 560,
    q = 64;
  parts.push(
    `<rect class="body" x="${sx - q / 2}" y="${yc - q / 2}" width="${q}" height="${q}"/>`,
    line(sx - q / 2, yc, sx + q / 2, yc, "mesh"),
    line(sx, yc - q / 2, sx, yc + q / 2, "mesh"),
    label(sx - q / 4, yc - q / 4 + 5, "+", { cls: "warp" }),
    label(sx + q / 4, yc - q / 4 + 5, "−", { cls: "warp" }),
    label(sx - q / 4, yc + q / 4 + 5, "−", { cls: "warp" }),
    label(sx + q / 4, yc + q / 4 + 5, "+", { cls: "warp" }),
    dim(sx - q / 2, yc + q / 2 + 14, sx + q / 2, yc + q / 2 + 14),
    sym(sx, yc + q / 2 + 30, "b"),
    label(sx, yc - q / 2 - 12, "warping sign"),
  );
  return svg(
    640,
    230,
    "Square bar clamped at the left end and twisted by a torque at the right end; inset shows the sign of the out-of-plane warping over the section",
    parts.join("\n    "),
  );
}

/**
 * The shaft and its section; the inset shows the true circles with a coarse
 * inscribed polygon, a sketch of what straight element edges do to them.
 */
export function hollowShaftFigure() {
  const nth = 10;
  const x0 = 100,
    x1 = 400,
    yc = 112,
    ro = 50,
    ri = 30,
    ex = 16;
  const ell = (cx, r, cls) =>
    `<ellipse class="${cls}" cx="${cx}" cy="${yc}" rx="${f((ex * r) / ro)}" ry="${r}"/>`;
  const parts = [
    `<path class="body" d="M${x0} ${yc - ro} H${x1} A${ex} ${ro} 0 0 1 ${x1} ${yc + ro} H${x0} A${ex} ${ro} 0 0 1 ${x0} ${yc - ro} Z"/>`,
    ell(x1, ro, "body end"),
    ell(x1, ri, "hole"),
    clamp(x0 - ex, yc - ro, yc + ro),
    line(x1 + 6, yc, x1 + 100, yc, "axis"),
    label(x1 + 106, yc + 4, mathText("z"), {
      anchor: "start",
      cls: "axis-lbl",
    }),
    torqueArc(x1, yc, 30, 74),
    sym(x1 + 26, yc - ro - 24, "T", "start"),
    dim(x0, yc + ro + 26, x1, yc + ro + 26),
    sym((x0 + x1) / 2, yc + ro + 20, "L"),
  ];
  // Section inset: a 10-gon over the true circles — straight element edges
  // turn the circle into a polygon.
  const sx = 560,
    Ro = 56,
    Ri = (Ro * ri) / ro;
  const ring = (r) =>
    Array.from({ length: nth }, (_, k) => {
      const a = (2 * Math.PI * k) / nth;
      return [sx + r * Math.cos(a), yc + r * Math.sin(a)];
    });
  const outer = ring(Ro),
    inner = ring(Ri);
  parts.push(
    `<path class="body" fill-rule="evenodd" d="M${outer.map(([x, y]) => `${f(x)} ${f(y)}`).join("L")}Z M${inner.map(([x, y]) => `${f(x)} ${f(y)}`).join("L")}Z"/>`,
  );
  parts.push(
    arrow(sx, yc, sx + Ri * Math.cos(-2.2), yc + Ri * Math.sin(-2.2), "dim"),
    sym(sx - 18, yc - 2, "r", "end", "i"),
    arrow(sx, yc, sx + Ro * Math.cos(0.5), yc + Ro * Math.sin(0.5), "dim"),
    sym(sx + Ro * 0.62, yc + Ro * 0.62 + 18, "r", "start", "o"),
    label(sx, yc - Ro - 12, "straight edges: a polygon"),
    `<circle class="axis" cx="${sx}" cy="${yc}" r="${f(Ro)}" fill="none"/>`,
    `<circle class="axis" cx="${sx}" cy="${yc}" r="${f(Ri)}" fill="none"/>`,
  );
  return svg(
    640,
    230,
    "Hollow circular shaft clamped at the left end and twisted by a torque at the right end; inset shows how straight element edges turn the circles into polygons",
    parts.join("\n    "),
  );
}

// ── Plate with a hole, and the Kirsch stress along the transverse axis ───────

// A long strip with a central hole, pulled at both ends: the quarter x, y ≥ 0
// the model keeps is shaded, the symmetry lines are dash-dotted.
function stripDiagram() {
  const px = 46,
    py = 60,
    w = 214,
    h = 130,
    a = 13,
    cx = px + w / 2,
    cy = py + h / 2;
  const parts = [
    `<path class="body" fill-rule="evenodd" d="M${px} ${py}h${w}v${h}h${-w}Z M${cx + a} ${cy}A${a} ${a} 0 1 0 ${cx - a} ${cy}A${a} ${a} 0 1 0 ${cx + a} ${cy}Z"/>`,
    `<path class="body top" d="M${cx + a} ${cy}H${px + w}V${py}H${cx}V${cy - a}A${a} ${a} 0 0 1 ${cx + a} ${cy}Z"/>`,
    line(cx, py - 12, cx, py + h + 12, "axis"),
    line(px - 30, cy, px + w + 30, cy, "axis"),
    label(cx + (px + w - cx) / 2, py + 24, "model"),
  ];
  for (let j = 0; j <= 5; j++) {
    const y = py + 6 + ((h - 12) * j) / 5;
    parts.push(
      arrow(px + w + 2, y, px + w + 28, y),
      arrow(px - 2, y, px - 28, y),
    );
  }
  parts.push(
    sym(px + w + 36, cy - 6, "σ", "start"),
    sym(px - 36, cy - 6, "σ", "end"),
    `<circle class="pt" cx="${cx}" cy="${cy - a}" r="3.5"/>`,
    `<circle class="pt" cx="${cx}" cy="${cy + a}" r="3.5"/>`,
    label(cx - 8, cy - a - 6, "A", { anchor: "end" }),
    label(cx - 8, cy + a + 16, "A", { anchor: "end" }),
    dim(cx, cy, cx + a * Math.cos(2.4), cy + a * Math.sin(2.4)),
    sym(cx - a - 6, cy + a + 4, "a", "end"),
    dim(px, py + h + 24, px + w, py + h + 24),
    sym(cx + 40, py + h + 18, "2L"),
    dim(px + 16, py, px + 16, py + h),
    sym(px + 22, py + h - 12, "2b", "start"),
  );
  return svg(
    310,
    270,
    "Long strip with a central hole pulled at both ends; dash-dotted symmetry lines through the hole centre, the modelled quarter x, y ≥ 0 shaded; points A at the top and bottom of the hole carry the peak stress",
    parts.join("\n    "),
    { cls: "fig half", name: "plate-diagram" },
  );
}

/**
 * Left: the plate — `model` "clamped" (default), a square plate fixed on the
 * left and pulled on the right, or "strip", a long strip pulled at both ends
 * with the modelled quarter shaded. Right: Kirsch's stress along the
 * transverse axis.
 */
export function plateFigure({ model = "clamped" } = {}) {
  if (model !== "clamped" && model !== "strip")
    throw new Error(
      `plateFigure: model must be "clamped" or "strip", got "${model}"`,
    );
  const px = 50,
    py = 30,
    side = 200,
    a = 24,
    cx = px + side / 2,
    cy = py + side / 2;
  const parts = [
    `<path class="body" fill-rule="evenodd" d="M${px} ${py}h${side}v${side}h${-side}Z M${cx + a} ${cy}A${a} ${a} 0 1 0 ${cx - a} ${cy}A${a} ${a} 0 1 0 ${cx + a} ${cy}Z"/>`,
    clamp(px, py, py + side),
  ];
  for (let j = 0; j <= 6; j++) {
    const y = py + 6 + ((side - 12) * j) / 6;
    parts.push(arrow(px + side + 2, y, px + side + 32, y));
  }
  parts.push(
    sym(px + side + 40, cy + 5, "σ", "start"),
    `<circle class="pt" cx="${cx}" cy="${cy - a}" r="3.5"/>`,
    `<circle class="pt" cx="${cx}" cy="${cy + a}" r="3.5"/>`,
    label(cx, cy - a - 10, "A"),
    label(cx, cy + a + 20, "A"),
    dim(cx, cy, cx + a * Math.cos(-0.7), cy + a * Math.sin(-0.7)),
    sym(cx + 4, cy + 14, "a", "start"),
    dim(px, py + side + 22, px + side, py + side + 22),
    sym(cx, py + side + 16, "2b"),
  );
  const plate =
    model === "strip"
      ? stripDiagram()
      : svg(
          310,
          270,
          "Plate with a central hole under tension, clamped on the left; points A at the top and bottom of the hole carry the peak stress",
          parts.join("\n    "),
          { cls: "fig half", name: "plate-diagram" },
        );

  // σxx / σ along the transverse axis (x = 0), y / a from 1 to 5.
  const g = [];
  const gx0 = 50,
    gx1 = 290,
    gy0 = 214,
    gy1 = 40;
  const X = (s) => gx0 + ((s - 1) / 4) * (gx1 - gx0);
  const Y = (v) => gy0 - (v / 3.2) * (gy0 - gy1);
  const kirsch = (s) => 1 + 1 / (2 * s * s) + 3 / (2 * s ** 4);
  const pts = Array.from({ length: 81 }, (_, i) => {
    const s = 1 + (4 * i) / 80;
    return [X(s), Y(kirsch(s))];
  });
  g.push(
    line(gx0, gy0, gx1, gy0, "chart-axis"),
    line(gx0, gy0, gx0, gy1, "chart-axis"),
  );
  for (let s = 1; s <= 5; s++)
    g.push(label(X(s), gy0 + 16, String(s), { cls: "tick" }));
  for (let v = 0; v <= 3; v++)
    g.push(
      line(gx0, Y(v), gx1, Y(v), "chart-grid"),
      label(gx0 - 8, Y(v) + 4, String(v), { anchor: "end", cls: "tick" }),
    );
  g.push(
    polyline(pts, "curve"),
    `<circle class="pt" cx="${X(1)}" cy="${Y(3)}" r="3.5"/>`,
    label(X(1) + 10, Y(3) + 4, `A: ${math("3σ")}`, { anchor: "start" }),
    label(gx1, gy0 + 32, mathText("y/a"), { anchor: "end", cls: "axis-lbl" }),
    label(
      gx0,
      gy1 - 12,
      `${italic("σ")}<tspan class="sub" dy="4">${italic("x")}${italic("x")}</tspan><tspan dy="-4">/${mathText("σ")}  ${mathText("on x = 0")}</tspan>`,
      { anchor: "start", cls: "axis-lbl" },
    ),
  );
  const graph = svg(
    310,
    270,
    "The Kirsch stress along the transverse axis falls from 3σ at the hole edge towards σ",
    g.join("\n    "),
    { defs: false, cls: "fig half", name: "kirsch-stress-distribution" },
  );
  return `<div class="fig-row">${plate}${graph}</div>`;
}

/**
 * The quarter x, y ≥ 0 of the long strip with a hole that the shell model
 * keeps, to scale (L = 3b, a = b/5): symmetry supports (rollers) on the cut
 * edges x = 0 and y = 0, the tension σ on the edge x = L, and the peak at A,
 * where the hole meets x = 0.
 */
export function quarterPlateFigure() {
  const px = 52,
    py = 62,
    w = 228,
    hgt = w / 3,
    a = hgt / 5,
    bottom = py + hgt;
  const rollers = [];
  for (let k = 0; k < 3; k++) {
    const y = py + 10 + ((hgt - a - 20) * k) / 2;
    rollers.push(`<circle class="hole" cx="${f(px - 6)}" cy="${f(y)}" r="5"/>`);
  }
  for (let k = 0; k < 9; k++) {
    const x = px + a + 12 + ((w - a - 24) * k) / 8;
    rollers.push(
      `<circle class="hole" cx="${f(x)}" cy="${f(bottom + 6)}" r="5"/>`,
    );
  }
  const parts = [
    `<path class="body" d="M${f(px + a)} ${f(bottom)}H${px + w}V${py}H${px}V${f(bottom - a)}A${f(a)} ${f(a)} 0 0 1 ${f(px + a)} ${f(bottom)}Z"/>`,
    ...rollers,
    line(px - 12, py + 4, px - 12, bottom - a - 4, "wall"),
    line(px + a + 4, bottom + 12, px + w - 4, bottom + 12, "wall"),
  ];
  for (let j = 0; j <= 3; j++) {
    const y = py + 6 + ((hgt - 12) * j) / 3;
    parts.push(arrow(px + w + 2, y, px + w + 28, y));
  }
  parts.push(
    sym(px + w + 36, py + hgt / 2 + 5, "σ", "start"),
    `<circle class="pt" cx="${px}" cy="${f(bottom - a)}" r="3.5"/>`,
    label(px + 10, bottom - a - 6, "A", { anchor: "start" }),
    dim(px - 26, py, px - 26, bottom),
    sym(px - 32, py + hgt / 2 + 5, "b", "end"),
    dim(px, bottom + 30, px + w, bottom + 30),
    sym(px + w / 2, bottom + 24, "L"),
    triad(px + 4, py - 16),
  );
  return svg(
    330,
    200,
    "Quarter of a long strip with a central hole under tension σ, with symmetry supports on the cut edges; point A, where the hole meets the vertical cut, carries the peak stress",
    parts.join("\n    "),
    { cls: "fig half", name: "quarter-plate-diagram" },
  );
}

// ── Symmetry: the whole strip and its quarter (KOF-427) ────────────────────

/** Rollers along a cut edge: they hold the displacement normal to it. */
function cutRollers(x1, y1, x2, y2, count, side) {
  const out = [];
  for (let k = 0; k < count; k++) {
    const t = count === 1 ? 0.5 : k / (count - 1);
    const x = x1 + (x2 - x1) * t + side[0] * 6;
    const y = y1 + (y2 - y1) * t + side[1] * 6;
    out.push(`<circle class="hole" cx="${f(x)}" cy="${f(y)}" r="5"/>`);
  }
  out.push(
    line(
      x1 + side[0] * 12,
      y1 + side[1] * 12,
      x2 + side[0] * 12,
      y2 + side[1] * 12,
      "wall",
    ),
  );
  return out.join("");
}

/**
 * The whole strip in plan view, to scale in its proportions (L = 3b,
 * a = b/5), with the pads its supports hold drawn as rollers, and the pull on
 * both ends: `pull` "centred" (σ over each whole end) or "off-centre" (2σ on
 * each end's upper half). Arrows run end to end over the loaded length.
 */
function wholeStrip(pull) {
  const px = 50,
    py = 56,
    w = 228,
    h = w / 3,
    a = h / 10,
    cx = px + w / 2,
    cy = py + h / 2;
  const parts = [
    `<path class="body" fill-rule="evenodd" d="M${px} ${py}h${w}v${h}h${-w}Z M${cx + a} ${cy}A${a} ${a} 0 1 0 ${cx - a} ${cy}A${a} ${a} 0 1 0 ${cx + a} ${cy}Z"/>`,
    line(cx, py - 10, cx, py + h + 10, "axis"),
    line(px - 8, cy, px + w + 8, cy, "axis"),
    line(cx - 4, py, cx + 4, py, "wall"),
    line(cx - 4, py + h, cx + 4, py + h, "wall"),
    line(px, cy - 4, px, cy + 4, "wall"),
    line(px + w, cy - 4, px + w, cy + 4, "wall"),
  ];
  // SVG y runs down: the upper half of an end is py ≤ y ≤ cy.
  const [top, bottom, n, value] =
    pull === "centred" ? [py, py + h, 6, "σ"] : [py, cy, 3, "2σ"];
  for (let j = 0; j <= n; j++) {
    const y = top + ((bottom - top) * j) / n;
    parts.push(
      arrow(px + w + 2, y, px + w + 26, y),
      arrow(px - 2, y, px - 26, y),
    );
  }
  parts.push(
    sym(px + w + 14, top - 8, value),
    sym(px - 14, top - 8, value),
    label(cx + 8, py - 8, math("Ux = 0"), { anchor: "start" }),
    label(cx + 8, py + h + 16, math("Ux = 0"), { anchor: "start" }),
    dim(px, py + h + 34, px + w, py + h + 34),
    sym(cx - 50, py + h + 28, "2L"),
    triad(px + 4, py - 14),
  );
  parts.push(
    label(px + w - 6, cy + 16, math("Uy = 0"), { anchor: "end" }),
    label(px + 6, cy + 16, math("Uy = 0"), { anchor: "start" }),
  );
  if (pull === "centred")
    parts.push(
      line(px + w + 30, py, px + w + 52, py, "ext"),
      line(px + w + 30, py + h, px + w + 52, py + h, "ext"),
      dim(px + w + 44, py, px + w + 44, py + h),
      sym(px + w + 50, cy + 5, "2b", "start"),
    );
  return parts;
}

/**
 * Left: the whole strip under the centred pull, held by small pads (Ux across
 * x = 0 on the long edges, Uy at the middle of each end). Right: the quarter
 * x, y ≥ 0 with symmetry supports on its cuts and its share of the pull.
 * Uz on the bottom face holds both; a plan view does not show it.
 */
export function symmetryStripFigure() {
  const whole = svg(
    350,
    200,
    "The whole strip with a central hole pulled by σ at both ends, held by small pads: Ux across x = 0 on both long edges, Uy at the middle of each end",
    wholeStrip("centred").join("\n    "),
    { cls: "fig half", name: "whole-strip-diagram" },
  );
  const px = 76,
    py = 62,
    w = 200,
    h = w / 3,
    a = h / 5,
    bottom = py + h;
  const parts = [
    `<path class="body" d="M${f(px + a)} ${f(bottom)}H${px + w}V${py}H${px}V${f(bottom - a)}A${f(a)} ${f(a)} 0 0 1 ${f(px + a)} ${f(bottom)}Z"/>`,
    cutRollers(px, py + 6, px, bottom - a - 6, 3, [-1, 0]),
    cutRollers(px + a + 8, bottom, px + w - 8, bottom, 8, [0, 1]),
  ];
  for (let j = 0; j <= 4; j++) {
    const y = py + (h * j) / 4;
    parts.push(arrow(px + w + 2, y, px + w + 26, y));
  }
  parts.push(
    sym(px + w + 32, py + h / 2 + 5, "σ", "start"),
    label(px - 18, py + (h - a) / 2 + 4, math("Ux = 0"), { anchor: "end" }),
    label(px + w / 2, bottom + 32, math("Uy = 0")),
    line(px, py - 4, px, py - 36, "ext"),
    line(px + w, py - 4, px + w, py - 36, "ext"),
    dim(px, py - 30, px + w, py - 30),
    sym(px + w / 2, py - 36, "L"),
    line(px + w + 30, py, px + w + 56, py, "ext"),
    line(px + w + 30, bottom, px + w + 56, bottom, "ext"),
    dim(px + w + 50, py, px + w + 50, bottom),
    sym(px + w + 56, py + h / 2 + 5, "b", "start"),
  );
  const quarter = svg(
    350,
    200,
    "The quarter x, y ≥ 0 of the strip pulled by σ on its end, with symmetry supports: Ux = 0 on the cut x = 0, Uy = 0 on the cut y = 0",
    parts.join("\n    "),
    { cls: "fig half", name: "quarter-strip-diagram" },
  );
  return `<div class="fig-row">${whole}${quarter}</div>`;
}

/**
 * The off-centre pull on the whole strip: 2σ on each end's upper half, the
 * same total force as the centred pull. Symmetric about x = 0, not about
 * y = 0.
 */
export function offCentrePullFigure() {
  return svg(
    350,
    200,
    "The whole strip pulled by 2σ on the upper half of each end only, the same total force as the centred pull",
    wholeStrip("off-centre").join("\n    "),
    { cls: "fig half", name: "off-centre-pull-diagram" },
  );
}

// ── Cook's membrane ──────────────────────────────────────────────────────────

/**
 * The panel, its clamp and shear load, the point M where the deflection is
 * read (the middle of the loaded edge) and the corner C.
 */
/**
 * Cook's membrane. `at` names the measured point: "M", the middle of the
 * loaded edge (the plane-stress benchmark), or "C", its top corner (the
 * nearly incompressible one).
 */
export function cookFigure({ at = "M" } = {}) {
  if (at !== "M" && at !== "C")
    throw new Error(
      `cookFigure: at must be "M" or "C", got ${JSON.stringify(at)}`,
    );
  const k = 3.4,
    ox = 150,
    oy = 236;
  const P = ([x, y]) => [ox + k * x, oy - k * y];
  const A = [0, 0],
    B = [48, 44],
    C = [48, 60],
    D = [0, 44],
    M = [48, 52];
  const parts = [poly([A, B, C, D].map(P), "body")];
  const [lx, ly0] = P(A),
    [, ly1] = P(D);
  parts.push(clamp(lx, ly1, ly0));
  const [rx, ry0] = P(B),
    [, ry1] = P(C);
  for (let j = 0; j < 4; j++) {
    const y = ry0 - 4 - ((ry0 - ry1 - 8) * j) / 4;
    parts.push(arrow(rx + 14, y, rx + 14, y - 11));
  }
  const measured = at === "M" ? M : C;
  parts.push(
    sym(rx + 26, (ry0 + ry1) / 2 + 5, "F", "start"),
    `<circle class="pt" cx="${f(P(measured)[0])}" cy="${f(P(measured)[1])}" r="3.5"/>`,
    ...(at === "M"
      ? [
          label(P(M)[0] - 8, P(M)[1] + 4, "M (48, 52)", { anchor: "end" }),
          label(P(C)[0] + 10, P(C)[1] - 8, "C (48, 60)", {
            anchor: "start",
            cls: "coord",
          }),
        ]
      : [label(P(C)[0] - 8, P(C)[1] - 6, "C (48, 60)", { anchor: "end" })]),
    label(P(A)[0] - 20, P(A)[1] + 4, "(0, 0)", { anchor: "end", cls: "coord" }),
    label(P(D)[0] - 20, P(D)[1] + 4, "(0, 44)", {
      anchor: "end",
      cls: "coord",
    }),
    label(P(B)[0] + 10, P(B)[1] + 16, "(48, 44)", {
      anchor: "start",
      cls: "coord",
    }),
    triad(30, 236),
  );
  return svg(
    640,
    260,
    at === "M"
      ? "Cook's membrane: a tapered panel clamped on its left edge with a uniform shear load F on its right edge; M, the middle of the loaded edge, is where the deflection is measured, C the top-right corner"
      : "Cook's membrane: a tapered panel clamped on its left edge with a uniform shear load F on its right edge; the deflection is measured at C, the top-right corner",
    parts.join("\n    "),
  );
}

// ── MBB beam (topology optimization) ─────────────────────────────────────────

/** Pin: a triangle under the point, on a hatched ground line. */
const pin = (x, y) =>
  `${poly(
    [
      [x, y],
      [x - 9, y + 14],
      [x + 9, y + 14],
    ],
    "body",
  )}${line(x - 14, y + 15, x + 14, y + 15, "wall")}`;

/** Roller: the triangle on two wheels, free to slide along the ground. */
const roller = (x, y) =>
  `${poly(
    [
      [x, y],
      [x - 9, y + 12],
      [x + 9, y + 12],
    ],
    "body",
  )}<circle class="body" cx="${f(x - 5)}" cy="${f(y + 15)}" r="3"/><circle class="body" cx="${f(x + 5)}" cy="${f(y + 15)}" r="3"/>${line(x - 14, y + 19, x + 14, y + 19, "wall")}`;

export function mbbFigure() {
  const x0 = 60,
    x1 = 540,
    y0 = 50,
    y1 = 130;
  const xm = (x0 + x1) / 2;
  const parts = [
    `<rect class="body" x="${x0}" y="${y0}" width="${x1 - x0}" height="${y1 - y0}"/>`,
    pin(x0 + 4, y1),
    roller(x1 - 4, y1),
    arrow(xm, y0 - 44, xm, y0 - 2),
    sym(xm + 10, y0 - 26, "F", "start"),
    dim(x0, y1 + 44, x1, y1 + 44),
    sym(xm, y1 + 38, "L"),
    dim(x1 + 26, y0, x1 + 26, y1),
    sym(x1 + 36, (y0 + y1) / 2 + 5, "H", "start"),
    triad(24, 236),
  ];
  return svg(
    620,
    260,
    "MBB beam: a block on a pin at the bottom left and a roller at the bottom right, with a downward load F at the top of mid-span",
    parts.join("\n    "),
  );
}

// ── Angle bracket ───────────────────────────────────────────────────────────

/**
 * The angle bracket of the example dataset: two arms of length L and square
 * section a, the bottom arm's end clamped, the upright's top pushed back
 * towards the clamp with F, and the inner corner rounded with radius r.
 */
export function angleBracketFigure() {
  const s = 2.8; // px per mm
  const X = (x) => 60 + x * s;
  const Y = (y) => 330 - y * s;
  const outline = [
    [0, 0],
    [100, 0],
    [100, 100],
    [90, 100],
    [90, 10],
    [0, 10],
  ].map(([x, y]) => [X(x), Y(y)]);
  const parts = [
    poly(outline, "body"),
    clamp(X(0), Y(10), Y(0)),
    arrow(X(100) + 44, Y(100) + 6, X(100) + 4, Y(100) + 6),
    sym(X(100) + 26, Y(100) + 24, "F"),
    dim(X(0), Y(0) + 30, X(100), Y(0) + 30),
    sym((X(0) + X(100)) / 2, Y(0) + 24, "L"),
    dim(X(100) + 60, Y(0), X(100) + 60, Y(100)),
    sym(X(100) + 70, (Y(0) + Y(100)) / 2 + 5, "L", "start"),
    dim(X(90), Y(100) - 14, X(100), Y(100) - 14),
    sym(X(95), Y(100) - 22, "a"),
    sym(X(90) - 8, Y(10) - 10, "r", "end"),
    triad(24, 388),
  ];
  return svg(
    450,
    400,
    "Angle bracket: an L of two arms of length L and section a, clamped at the end of the bottom arm, with a force F at the top of the upright pointing back towards the clamp, and a fillet of radius r in the inner corner",
    parts.join("\n    "),
  );
}

// ── Hook interlock (contact) ────────────────────────────────────────────────

// The clip of the hook interlock (GitHub #654, KOF-660) cut through one tab
// (y = 5 mm), in mm, x forward and z up: its plate, upright, the tab's arm
// over the slot floor and the tip behind the wall. Fillets are left out.
const INTERLOCK_CLIP = [
  [1.2, 3],
  [11.2, 3],
  [11.2, 4],
  [2.2, 4],
  [2.2, 11.2],
  [-1.2, 11.2],
  [-1.2, 8.2],
  [-0.2, 8.2],
  [-0.2, 10.2],
  [1.2, 10.2],
];

/** Arrows spread end to end over the plate's top, x from 2.2 to 11.2 mm. */
const plateLoad = (X, Z, top) => {
  const xs = [0, 1, 2, 3, 4, 5].map((k) => 2.2 + 0.25 + (8.5 * k) / 5);
  return xs.map((x) => arrow(X(x), Z(top) - 44, X(x), Z(top) - 3)).join("");
};

/**
 * The hook interlock cut through one tab: the L-bracket, its base clamped,
 * its wall cut by the slot between z = 10 and 18; the clip hung in it, F
 * spread over the top of its plate. The 0.2 mm gaps are drawn wider than to
 * scale so they show.
 */
export function hookInterlockFigure() {
  const s = 15; // px per mm
  const g = 0.3; // each 0.2 mm gap drawn 0.5 mm wide
  const X = (x) => 60 + x * s;
  const Z = (z) => 350 - z * s;
  const pts = (list) => list.map(([x, z]) => [X(x), Z(z)]);
  const clip = pts(
    INTERLOCK_CLIP.map(([x, z]) => [x < 0.5 ? x - g : x + g, z + g]),
  );
  const parts = [
    poly(
      pts([
        [0, 0],
        [16, 0],
        [16, 1],
        [1, 1],
        [1, 10],
        [0, 10],
      ]),
      "body",
    ),
    poly(
      pts([
        [0, 18],
        [1, 18],
        [1, 20],
        [0, 20],
      ]),
      "body",
    ),
    // The slot's far side, behind the cut.
    line(X(0), Z(10), X(0), Z(18), "ext"),
    line(X(1), Z(10), X(1), Z(18), "ext"),
    poly(clip, "body"),
    `<rect class="clamp" x="${f(X(0) - 6)}" y="${f(Z(0))}" width="${f(16 * s + 12)}" height="14"/>`,
    line(X(0) - 6, Z(0), X(16) + 6, Z(0), "wall"),
    plateLoad((x) => X(x + g), Z, 4 + g),
    sym(X(7.2 + g), Z(4 + g) - 50, "F"),
    label(X(13), Z(1) - 8, "bracket", { anchor: "middle" }),
    label(X(9), Z(3 + g) + 16, "clip", { anchor: "middle" }),
    triad(24, 400, ["x", "z"]),
  ];
  return svg(
    330,
    420,
    "Hook interlock cut through one tab: an L-bracket clamped at its base, its wall cut by a slot; the clip's tab hooked through the slot just above the slot floor, its upright in front of the wall and its tip behind it, and the load F spread over the top of the clip's plate",
    parts.join("\n    "),
  );
}

/**
 * The clip as a free body, for the hand check: F spread over its plate, the
 * slot floor pushing its arm up with N at the floor's front edge, the wall
 * pushing the upright forward at its lowest flat point and the tab tip back
 * at its highest, the pair H, with the lever arms a (from the floor's edge
 * to the load's line) and h (between the H).
 */
export function hookInterlockFreeBodyFigure({ loadX }) {
  const s = 32;
  const X = (x) => 150 + x * s;
  const Z = (z) => 400 - z * s;
  const parts = [
    poly(
      INTERLOCK_CLIP.map(([x, z]) => [X(x), Z(z)]),
      "body",
    ),
    plateLoad(X, Z, 4),
    sym(X(loadX) + 5, Z(4) - 46, "F", "start"),
    // N on the arm's underside at the floor's front edge, from below.
    arrow(X(1), Z(8.6), X(1), Z(10.2) + 3, "dim"),
    sym(X(1), Z(8.6) + 17, "N"),
    // H on the tip's front at its top, pushing it back.
    arrow(X(0.75), Z(9.95), X(-0.2) + 3, Z(9.95), "dim"),
    sym(X(0.3), Z(9.95) + 20, "H"),
    // H on the upright's back at z = 4, pushing it forward.
    arrow(X(1.2) - 50, Z(4.4), X(1.2) - 3, Z(4.4), "dim"),
    sym(X(1.2) - 56, Z(4.4) + 5, "H", "end"),
    // a: from the floor's front edge to the load's line.
    line(X(1), Z(8.6) + 26 + 6, X(1), Z(1.5), "ext"),
    line(X(loadX), Z(4) - 56, X(loadX), Z(1.5), "ext"),
    dim(X(1), Z(1.8), X(loadX), Z(1.8)),
    sym((X(1) + X(loadX)) / 2, Z(1.8) - 6, "a"),
    // h: between the two H.
    line(X(-1.2) - 4, Z(9.95), X(-3.4), Z(9.95), "ext"),
    line(X(1.2) - 80, Z(4.4), X(-3.4), Z(4.4), "ext"),
    dim(X(-3.2), Z(9.95), X(-3.2), Z(4.4)),
    sym(X(-3.2) - 8, Z(7.2) + 5, "h", "end"),
    triad(24, 440, ["x", "z"]),
  ];
  return svg(
    540,
    460,
    "The clip as a free body: F spread over its plate; the slot floor pushes the tab's arm up with N at the floor's front edge; the wall pushes the upright forward at its bottom and the tab tip back at its top with a pair H; a is the distance from the floor's edge to the load's line, h the height between the two H",
    parts.join("\n    "),
    { name: "free-body" },
  );
}

// ── Tied bodies ──────────────────────────────────────────────────────────────

/** Short dashed links across a gap from x1 to x2 at the heights `ys`. */
const tieLinks = (x1, x2, ys) =>
  ys.map((y) => line(x1, y, x2, y, "ext")).join("");

/**
 * Side view of the tie patch test: two blocks a small gap apart (drawn
 * wider than to scale), symmetry rollers on x = 0 and y = 0, the tension σ on
 * the far end, and the tie across the gap.
 */
export function tiePatchFigure() {
  const x0 = 80,
    xa = 250,
    xb = 266,
    x1 = 520,
    top = 70,
    bot = 160;
  const parts = [
    `<rect class="body" x="${x0}" y="${top}" width="${xa - x0}" height="${bot - top}"/>`,
    `<rect class="body" x="${xb}" y="${top}" width="${x1 - xb}" height="${bot - top}"/>`,
    tieLinks(
      xa,
      xb,
      [0, 1, 2, 3, 4].map((k) => top + 10 + ((bot - top - 20) * k) / 4),
    ),
  ];
  for (let k = 0; k < 3; k++)
    parts.push(
      `<circle class="hole" cx="${f(x0 - 6)}" cy="${f(top + 15 + ((bot - top - 30) * k) / 2)}" r="5"/>`,
    );
  for (const [from, to] of [
    [x0, xa],
    [xb, x1],
  ])
    for (let k = 0; k < 4; k++)
      parts.push(
        `<circle class="hole" cx="${f(from + 14 + ((to - from - 28) * k) / 3)}" cy="${f(bot + 6)}" r="5"/>`,
      );
  parts.push(
    line(x0 - 12, top + 6, x0 - 12, bot - 6, "wall"),
    line(x0 + 6, bot + 12, x1 - 6, bot + 12, "wall"),
  );
  for (let j = 0; j <= 4; j++) {
    const y = top + 6 + ((bot - top - 12) * j) / 4;
    parts.push(arrow(x1 + 2, y, x1 + 30, y));
  }
  parts.push(
    sym(x1 + 38, (top + bot) / 2 + 5, "σ", "start"),
    label((xa + xb) / 2, top - 22, "tie"),
    dim(xa, top - 10, xb, top - 10),
    sym((xa + xb) / 2, top - 36, "g"),
    dim(x0, bot + 30, xa, bot + 30),
    sym((x0 + xa) / 2, bot + 24, "L", "middle", "1"),
    dim(xb, bot + 30, x1, bot + 30),
    sym((xb + x1) / 2, bot + 24, "L", "middle", "2"),
    triad(24, 232),
  );
  return svg(
    600,
    250,
    "Two blocks a small gap apart, tied across the gap, with symmetry supports on the left end and the bottom and a uniform tension σ on the right end",
    parts.join("\n    "),
  );
}

/**
 * The quarter cylinder in two rings with a radial gap (drawn wider than to
 * scale): symmetry rollers on both cut edges, the pressure p in the bore, the
 * tie across the gap and the measured radial displacement of the bore.
 */
export function tieLameFigure() {
  const ox = 70,
    oy = 250,
    s = 1.9;
  const [a, c, c2, b] = [50, 75, 83, 100].map((r) => r * s);
  const ring = (r1, r2) =>
    `<path class="body" d="M${f(ox + r1)} ${oy}H${f(ox + r2)}A${f(r2)} ${f(r2)} 0 0 0 ${ox} ${f(oy - r2)}V${f(oy - r1)}A${f(r1)} ${f(r1)} 0 0 1 ${f(ox + r1)} ${oy}Z"/>`;
  const at = (r, angle) => [ox + r * Math.cos(angle), oy - r * Math.sin(angle)];
  const parts = [ring(a, c), ring(c2, b)];
  for (const angle of [0.3, 0.55, 0.8, 1.05, 1.3]) {
    const [x1, y1] = at(c, angle);
    const [x2, y2] = at(c2, angle);
    parts.push(line(x1, y1, x2, y2, "ext"));
  }
  for (const angle of [0.2, 0.5, 0.8, 1.1, 1.4]) {
    const [x1, y1] = at(a - 26, angle);
    const [x2, y2] = at(a - 2, angle);
    parts.push(arrow(x1, y1, x2, y2));
  }
  for (const [r1, r2] of [
    [a, c],
    [c2, b],
  ])
    for (let k = 0; k < 2; k++) {
      const r = r1 + 8 + ((r2 - r1 - 16) * k) / 1;
      parts.push(
        `<circle class="hole" cx="${f(ox + r)}" cy="${f(oy + 6)}" r="4"/>`,
        `<circle class="hole" cx="${f(ox - 6)}" cy="${f(oy - r)}" r="4"/>`,
      );
    }
  parts.push(
    line(ox + a, oy + 12, ox + b, oy + 12, "wall"),
    line(ox - 12, oy - a, ox - 12, oy - b, "wall"),
    sym(...at(a - 34, 0.8), "p"),
    label(...at((c + c2) / 2 + 26, 1.25), "tie", { anchor: "start" }),
    sym(ox + a / 2, oy + 26, "a"),
    sym(ox + (a + c) / 2, oy + 26, "c"),
    sym(ox + (c2 + b) / 2, oy + 26, "b"),
    `<circle class="pt" cx="${f(ox + a)}" cy="${oy}" r="3.5"/>`,
    triad(ox + b + 20, oy),
  );
  return svg(
    330,
    290,
    "A quarter of a thick-walled cylinder made of two rings with a radial gap, tied across the gap, with symmetry supports on the cut edges and pressure p in the bore; the radial displacement is read where the bore meets the horizontal cut",
    parts.join("\n    "),
    { cls: "fig half", name: "tie-lame-diagram" },
  );
}

/**
 * Lamé's thick-walled cylinder as a 2D section: a quarter ring a ≤ r ≤ b on
 * rollers along both cut edges, the pressure p on the whole bore from one cut
 * edge to the other, the radii as dimensions below the part, and the bore
 * point on y = 0 where the hoop stress is read.
 */
export function lameFigure() {
  const ox = 46,
    oy = 230,
    s = 1.8;
  const [a, b] = [50, 100].map((r) => r * s);
  const at = (r, angle) => [ox + r * Math.cos(angle), oy - r * Math.sin(angle)];
  const parts = [
    `<path class="body" d="M${f(ox + a)} ${oy}H${f(ox + b)}A${f(b)} ${f(b)} 0 0 0 ${ox} ${f(oy - b)}V${f(oy - a)}A${f(a)} ${f(a)} 0 0 1 ${f(ox + a)} ${oy}Z"/>`,
  ];
  // The pressure pushes the bore outward: every arrow's head on the bore,
  // from θ = 0 to θ = 90°.
  for (let k = 0; k <= 6; k++) {
    const angle = (Math.PI / 2) * (k / 6);
    const [x1, y1] = at(a - 24, angle);
    const [x2, y2] = at(a - 2, angle);
    parts.push(arrow(x1, y1, x2, y2));
  }
  // Rollers: Uy held on y = 0, Ux held on x = 0.
  for (let k = 0; k < 4; k++) {
    const r = a + 8 + ((b - a - 16) * k) / 3;
    parts.push(
      `<circle class="hole" cx="${f(ox + r)}" cy="${f(oy + 6)}" r="4"/>`,
      `<circle class="hole" cx="${f(ox - 6)}" cy="${f(oy - r)}" r="4"/>`,
    );
  }
  parts.push(
    line(ox + a, oy + 12, ox + b, oy + 12, "wall"),
    line(ox - 12, oy - a, ox - 12, oy - b, "wall"),
    // The radii, measured from the axis, below the rollers.
    line(ox, oy + 2, ox, oy + 50, "ext"),
    line(ox + a, oy + 16, ox + a, oy + 32, "ext"),
    line(ox + b, oy + 16, ox + b, oy + 50, "ext"),
    dim(ox, oy + 28, ox + a, oy + 28),
    sym(ox + a / 2, oy + 24, "a"),
    dim(ox, oy + 46, ox + b, oy + 46),
    sym(ox + (a + b) / 2, oy + 42, "b"),
    sym(...at(a - 34, Math.PI / 4), "p"),
    `<circle class="pt" cx="${f(ox + a)}" cy="${oy}" r="3.5"/>`,
    sym(ox + a + 6, oy - 8, "σ", "start", "θ"),
    triad(ox + b + 20, oy),
  );
  return svg(
    330,
    300,
    "A quarter of a thick-walled cylinder in its cross-section, inner radius a and outer radius b, on rollers along both cut edges, with the internal pressure p on the whole bore; the hoop stress is read where the bore meets the horizontal cut",
    parts.join("\n    "),
    { cls: "fig half", name: "lame-diagram" },
  );
}

/**
 * The cantilever cut at mid-span into two bodies a small gap apart (drawn
 * wider than to scale), tied across the gap: clamp, tip load and deflection.
 */
export function tieCantileverFigure() {
  const x0 = 90,
    xm = 280,
    xn = 296,
    x1 = 486,
    yc = 92,
    hh = 19;
  const parts = [
    `<rect class="body" x="${x0}" y="${yc - hh}" width="${xm - x0}" height="${2 * hh}"/>`,
    `<rect class="body" x="${xn}" y="${yc - hh}" width="${x1 - xn}" height="${2 * hh}"/>`,
    clamp(x0, yc - hh, yc + hh),
    tieLinks(xm, xn, [yc - hh + 6, yc, yc + hh - 6]),
    arrow(x1, yc - hh - 52, x1, yc - hh - 2),
    sym(x1 + 10, yc - hh - 34, "P", "start"),
    label((xm + xn) / 2, yc - hh - 10, "tie"),
    dim(x0, yc + hh + 34, x1, yc + hh + 34),
    sym((x0 + x1) / 2, yc + hh + 28, "L + g"),
    triad(30, 196),
  ];
  return svg(
    560,
    214,
    "Cantilever beam cut at mid-span into two bodies a small gap apart and tied across the gap, clamped at the left end with a downward tip load",
    parts.join("\n    "),
  );
}

/**
 * The cantilever of examples/validation/cases/mixed-cantilever.mjs, side
 * view: the clamped half a solid, the free half a shell, drawn as the wall the
 * STEP file holds and the mid-surface the app meshes it to. The tip load acts
 * on the free end's edge, which this view shows end-on.
 */
export function mixedCantileverFigure() {
  const x0 = 90,
    xm = 288,
    x1 = 486,
    yc = 96,
    hh = 16;
  const top = yc - hh,
    bot = yc + hh;
  const parts = [
    `<rect class="body" x="${x0}" y="${top}" width="${xm - x0}" height="${2 * hh}"/>`,
    `<rect class="hole" x="${xm}" y="${top}" width="${x1 - xm}" height="${2 * hh}"/>`,
    line(xm, yc, x1, yc, "wall"),
    clamp(x0, top, bot),
    label((x0 + xm) / 2, yc + 5, "solid"),
    label((xm + x1) / 2, yc - 6, "shell mid-surface"),
    arrow(x1, top - 52, x1, yc - 2),
    sym(x1 + 10, top - 34, "P", "start"),
    // t: the wall, beside the free end.
    line(x1 + 6, top, x1 + 40, top, "ext"),
    line(x1 + 6, bot, x1 + 40, bot, "ext"),
    dim(x1 + 32, top, x1 + 32, bot),
    sym(x1 + 40, yc + 5, "t", "start"),
    // L/2 and L below.
    line(xm, bot + 4, xm, bot + 30, "ext"),
    line(x1, bot + 4, x1, bot + 58, "ext"),
    line(x0, bot + 20, x0, bot + 58, "ext"),
    dim(x0, bot + 24, xm, bot + 24),
    sym((x0 + xm) / 2, bot + 18, "L/2"),
    dim(x0, bot + 52, x1, bot + 52),
    sym((x0 + x1) / 2, bot + 46, "L"),
    triad(30, 204),
  ];
  return svg(
    560,
    222,
    "Cantilever strip clamped at the left end with a downward tip load: the clamped half is a solid, the free half a shell meshed on its mid-surface",
    parts.join("\n    "),
  );
}

/**
 * The beam cantilevers of examples/validation/lib/beam-cantilever.mjs, side
 * view along x: the beam region from the clamp at z = 0 to the joint at
 * z = L, drawn with its centroidal axis (dash-dotted), where the beam
 * elements lie; the solid cap from L to L + c, whose end face carries the
 * load P in −y, drawn as a row of arrows over the whole face. The section
 * (`section`: "rectangle" or "i") on the right, seen along z.
 */
export function beamCantileverFigure({ section }) {
  const x0 = 90,
    xm = 400,
    x1 = 440,
    yc = 96,
    hh = 22;
  const top = yc - hh,
    bot = yc + hh;
  const faceArrows = [top, yc, bot].map((y) =>
    arrow(x1 + 14, y - 16, x1 + 14, y),
  );
  const parts = [
    `<rect class="body" x="${x0}" y="${top}" width="${xm - x0}" height="${2 * hh}"/>`,
    `<rect class="body top" x="${xm}" y="${top}" width="${x1 - xm}" height="${2 * hh}"/>`,
    line(x0 - 20, yc, xm + 6, yc, "axis"),
    clamp(x0, top, bot),
    label((x0 + xm) / 2, top - 10, "beam"),
    label((xm + x1) / 2, bot + 18, "solid cap"),
    ...faceArrows,
    sym(x1 + 24, top - 8, "P", "start"),
    // L and c below.
    line(x0, bot + 24, x0, bot + 58, "ext"),
    line(xm, bot + 24, xm, bot + 58, "ext"),
    line(x1, bot + 4, x1, bot + 58, "ext"),
    dim(x0, bot + 52, xm, bot + 52),
    sym((x0 + xm) / 2, bot + 46, "L"),
    dim(xm, bot + 52, x1, bot + 52),
    sym((xm + x1) / 2, bot + 46, "c"),
    triad(30, 204, ["z", "y"]),
  ];
  const sx = 570,
    h = 64,
    b = 34,
    ys = yc - h / 2;
  if (section === "rectangle") {
    const w = h / 2;
    parts.push(
      `<rect class="body" x="${sx - w / 2}" y="${ys}" width="${w}" height="${h}"/>`,
      dim(sx - w / 2, ys + h + 14, sx + w / 2, ys + h + 14),
      sym(sx, ys + h + 30, "b"),
      dim(sx + w / 2 + 14, ys, sx + w / 2 + 14, ys + h),
      sym(sx + w / 2 + 24, yc + 5, "h", "start"),
    );
  } else if (section === "i") {
    const tf = 6,
      tw = 5;
    const outline = [
      [b / 2, 0],
      [b / 2, tf],
      [tw / 2, tf],
      [tw / 2, h - tf],
      [b / 2, h - tf],
      [b / 2, h],
      [-b / 2, h],
      [-b / 2, h - tf],
      [-tw / 2, h - tf],
      [-tw / 2, tf],
      [-b / 2, tf],
      [-b / 2, 0],
    ].map(([x, y]) => [sx + x, ys + h - y]);
    parts.push(
      poly(outline, "body"),
      dim(sx - b / 2, ys + h + 14, sx + b / 2, ys + h + 14),
      sym(sx, ys + h + 30, "b"),
      dim(sx + b / 2 + 14, ys, sx + b / 2 + 14, ys + h),
      sym(sx + b / 2 + 24, yc + 5, "h", "start"),
      label(
        sx - b / 2 - 6,
        ys + tf,
        mathText("t") + '<tspan class="sub" dy="4">f</tspan>',
        { anchor: "end", cls: "sym" },
      ),
      label(
        sx - tw / 2 - 6,
        yc + 4,
        mathText("t") + '<tspan class="sub" dy="4">w</tspan>',
        { anchor: "end", cls: "sym" },
      ),
    );
  } else throw new Error(`beamCantileverFigure: unknown section "${section}"`);
  parts.push(label(sx, ys - 12, "section"), triad(sx - 60, 204, ["x", "y"]));
  return svg(
    660,
    222,
    `Cantilever clamped at the left end: a beam of length L on its centroidal axis, joined to a solid cap of length c whose end face carries the downward load P; on the right its ${section === "i" ? "I-section" : "rectangular section"}`,
    parts.join("\n    "),
  );
}

/**
 * The bimetallic strip of examples/validation/cases/bimetallic-strip.mjs, side
 * view: two bonded layers of thickness t, the lower one steel and the upper
 * one brass, clamped over the whole end face of both, heated uniformly by ΔT.
 * The brass grows more, so the strip curls towards the steel; the deflected
 * shape (dashed) is the arc of uniform curvature, w = −κ·x²/2. A cross-section
 * on the right gives the width b. The temperature change acts on the whole
 * strip and has no arrows.
 */
export function bimetalFigure() {
  const x0 = 90,
    x1 = 470,
    yc = 92,
    t = 15,
    dv = 52;
  const top = yc - t,
    bot = yc + t;
  const w = (x) => dv * ((x - x0) / (x1 - x0)) ** 2;
  const xs = Array.from({ length: 41 }, (_, i) => x0 + ((x1 - x0) * i) / 40);
  // Near the clamp the deflected shape still lies on the outline, so the
  // layer names there stay clear of it.
  const nameAt = x0 + 52;
  const parts = [
    `<rect class="body top" x="${x0}" y="${top}" width="${x1 - x0}" height="${t}"/>`,
    `<rect class="body" x="${x0}" y="${yc}" width="${x1 - x0}" height="${t}"/>`,
    clamp(x0, top, bot),
    label(nameAt, top + 11, "brass"),
    label(nameAt, yc + 11, "steel"),
    label((x0 + x1) / 2, top - 14, `uniform temperature change ${math("ΔT")}`),
    ...[top, yc, bot].map((y) =>
      polyline(
        xs.map((x) => [x, y + w(x)]),
        "deformed",
      ),
    ),
    line(x1, top + dv, x1, bot + dv, "deformed"),
    // δ: the interface at the free end, before and after.
    line(x1 + 4, yc, x1 + 34, yc, "ext"),
    line(x1 + 4, yc + dv, x1 + 34, yc + dv, "ext"),
    dim(x1 + 28, yc, x1 + 28, yc + dv),
    sym(x1 + 38, yc + dv / 2 + 5, "δ", "start"),
    dim(x0, bot + dv + 30, x1, bot + dv + 30),
    sym((x0 + x1) / 2, bot + dv + 24, "L"),
    triad(30, 236),
  ];
  // The section: the two layers' thickness t and the width b.
  const sx = 590,
    b = 30;
  parts.push(
    `<rect class="body top" x="${sx - b / 2}" y="${top}" width="${b}" height="${t}"/>`,
    `<rect class="body" x="${sx - b / 2}" y="${yc}" width="${b}" height="${t}"/>`,
    dim(sx - b / 2, bot + 14, sx + b / 2, bot + 14),
    sym(sx, bot + 30, "b"),
    dim(sx + b / 2 + 14, top, sx + b / 2 + 14, yc),
    sym(sx + b / 2 + 24, top + 12, "t", "start"),
    dim(sx + b / 2 + 14, yc, sx + b / 2 + 14, bot),
    sym(sx + b / 2 + 24, yc + 12, "t", "start"),
    label(sx, top - 12, "section"),
  );
  return svg(
    660,
    260,
    "Bimetallic strip of a brass layer bonded on a steel layer, each of thickness t, clamped at the left end and heated uniformly; the strip curls towards the steel, the deflected shape is dashed",
    parts.join("\n    "),
  );
}

// ── NAFEMS linear-elastic benchmarks (KOF-446) ───────────────────────────────

/**
 * The NAFEMS LE1 / LE10 quarter of an elliptic ring, to scale: inner ellipse
 * (x/2)² + y² = 1 and outer (x/3.25)² + (y/2.75)² = 1 (m), rollers on the
 * edges AB (x = 0) and CD (y = 0), the read-out point D. `load` "outward" draws
 * LE1's outward pressure on the outer edge; "top" LE10's pressure on the upper
 * face, shown as a note.
 */
export function ellipticMembraneFigure({ load }) {
  if (load !== "outward" && load !== "top")
    throw new Error(
      `ellipticMembraneFigure: load must be "outward" or "top", got "${load}"`,
    );
  const s = 52; // px per metre
  const ox = 56,
    oy = 200;
  const P = (x, y) => [ox + s * x, oy - s * y];
  const [ax, ay] = P(0, 1),
    [bx, by] = P(0, 2.75),
    [cx, cy] = P(3.25, 0),
    [dx, dy] = P(2, 0);
  const parts = [
    `<path class="body" d="M${f(dx)} ${f(dy)}L${f(cx)} ${f(cy)}A${f(3.25 * s)} ${f(2.75 * s)} 0 0 0 ${f(bx)} ${f(by)}L${f(ax)} ${f(ay)}A${f(2 * s)} ${f(s)} 0 0 1 ${f(dx)} ${f(dy)}Z"/>`,
  ];
  for (let k = 0; k < 4; k++) {
    const y = ay - 8 - ((ay - by - 16) * k) / 3;
    parts.push(`<circle class="hole" cx="${f(ax - 6)}" cy="${f(y)}" r="5"/>`);
  }
  for (let k = 0; k < 4; k++) {
    const x = dx + 8 + ((cx - dx - 16) * k) / 3;
    parts.push(`<circle class="hole" cx="${f(x)}" cy="${f(dy + 6)}" r="5"/>`);
  }
  parts.push(
    line(ax - 12, by + 2, ax - 12, ay - 2, "wall"),
    line(dx + 2, dy + 12, cx - 2, dy + 12, "wall"),
  );
  if (load === "outward")
    for (let k = 1; k <= 5; k++) {
      const t = (Math.PI / 2) * (k / 6);
      const [px, py] = P(3.25 * Math.cos(t), 2.75 * Math.sin(t));
      // The outward normal of the ellipse at parameter t.
      const nx = Math.cos(t) / 3.25,
        ny = Math.sin(t) / 2.75;
      const len = Math.hypot(nx, ny);
      parts.push(arrow(px, py, px + (26 * nx) / len, py - (26 * ny) / len));
    }
  parts.push(
    `<circle class="pt" cx="${f(dx)}" cy="${f(dy)}" r="3.5"/>`,
    label(ax + 8, ay + 4, "A", { anchor: "start" }),
    label(bx + 8, by + 14, "B", { anchor: "start" }),
    label(cx + 4, cy - 8, "C", { anchor: "start" }),
    label(dx - 4, dy - 8, "D", { anchor: "end" }),
    triad(ox + 200, oy - 150),
  );
  if (load === "top")
    parts.push(
      label(ox + 196, oy - 98, "pressure on the", { anchor: "start" }),
      label(ox + 196, oy - 82, "upper face, 600 mm thick", {
        anchor: "start",
      }),
    );
  return svg(
    360,
    240,
    load === "outward"
      ? "Quarter of an elliptic ring, held on the edges AB and CD by rollers, pulled by an outward pressure on its outer edge; D is where the inner ellipse is sharpest"
      : "Quarter of a thick elliptic plate, held on the faces x = 0 and y = 0 and on its outer face, with a pressure on its upper face; D lies on the upper face where the inner ellipse meets y = 0",
    parts.join("\n    "),
    { cls: "fig half", name: "elliptic-membrane-diagram" },
  );
}

/**
 * The NAFEMS LE2 cylindrical panel seen along its axis: the 30° arc of the
 * mid-surface, clamped at A (θ = 0), with the edge moment m at D (θ = 30°).
 */
export function cylindricalPanelFigure() {
  const R = 520,
    ox = 20,
    oy = 560;
  const P = (deg) => [
    ox + R * Math.cos((deg * Math.PI) / 180),
    oy - R * Math.sin((deg * Math.PI) / 180),
  ];
  const [x0, y0] = P(52),
    [x1, y1] = P(82);
  const parts = [
    `<path class="curve" d="M${f(x0)} ${f(y0)}A${R} ${R} 0 0 0 ${f(x1)} ${f(y1)}"/>`,
    `<rect class="clamp" x="${f(x0 - 6)}" y="${f(y0 - 7)}" width="18" height="14"/>`,
    `<path class="load" d="M${f(x1 + 20)} ${f(y1 + 6)}A16 16 0 1 0 ${f(x1 - 12)} ${f(y1 - 12)}" marker-end="url(#arr-load)" fill="none"/>`,
    sym(x1 - 30, y1 - 14, "m", "end"),
    label(x0 + 18, y0 + 4, "A, B (clamped)", { anchor: "start" }),
    label(x1 - 6, y1 + 22, "D, C", { anchor: "end" }),
    `<circle class="pt" cx="${f(P(72)[0])}" cy="${f(P(72)[1])}" r="3.5"/>`,
    label(P(72)[0] + 8, P(72)[1] - 6, "E", { anchor: "start" }),
  ];
  return svg(
    330,
    150,
    "The 30° cylindrical panel seen along its axis: clamped along AB, loaded by an edge moment m along DC; E is an interior point",
    parts.join("\n    "),
    { cls: "fig half", name: "cylindrical-panel-diagram" },
  );
}

/**
 * The Scordelis–Lo roof seen along its axis: the 80° arc of radius R, free
 * at both straight edges, its weight q pointing down, the angle φ = 40° on
 * each side of the crown and A, the read-out point, at the middle of a free
 * edge. The diaphragms close the two ends, in the plane of the drawing.
 */
export function scordelisRoofFigure() {
  const R = 150,
    ox = 165,
    oy = 196;
  const P = (deg, r = R) => [
    ox + r * Math.cos((deg * Math.PI) / 180),
    oy - r * Math.sin((deg * Math.PI) / 180),
  ];
  const [x0, y0] = P(130),
    [x1, y1] = P(50);
  const parts = [
    `<path class="curve" d="M${f(x0)} ${f(y0)}A${R} ${R} 0 0 1 ${f(x1)} ${f(y1)}"/>`,
    line(ox, oy, x0, y0, "ext"),
    line(ox, oy, x1, y1, "ext"),
    line(ox, oy, ox, oy - R - 14, "axis"),
    `<path class="dim" d="M${f(P(90, 46)[0])} ${f(P(90, 46)[1])}A46 46 0 0 1 ${f(P(50, 46)[0])} ${f(P(50, 46)[1])}" fill="none"/>`,
    sym(P(70, 58)[0], P(70, 58)[1] + 4, "φ"),
    sym((ox + x1) / 2 + 10, (oy + y1) / 2 + 12, "R", "start"),
  ];
  for (const deg of [62, 76, 90, 104, 118]) {
    const [x, y] = P(deg);
    parts.push(arrow(x, y - 30, x, y - 4));
  }
  parts.push(
    sym(P(90)[0] + 6, P(90)[1] - 34, "q", "start"),
    `<circle class="pt" cx="${f(x1)}" cy="${f(y1)}" r="3.5"/>`,
    label(x1 + 8, y1 + 4, "A (free edge)", { anchor: "start" }),
    label(x0 - 8, y0 + 4, "free edge", { anchor: "end" }),
    label(ox, oy + 18, "rigid diaphragms at both ends, L apart"),
  );
  return svg(
    330,
    220,
    "The Scordelis–Lo roof seen along its axis: an arc of radius R spanning φ = 40° each side of the crown, free along both straight edges, loaded by its weight q; A is the middle of a free edge",
    parts.join("\n    "),
    { cls: "fig half", name: "roof-diagram" },
  );
}

/**
 * The pinched cylinder: its section at mid-length with the two opposite
 * point loads P, and beside it the side view between the two rigid
 * diaphragms, L apart, the loads at mid-length.
 */
export function pinchedCylinderFigure() {
  const r = 62,
    cx = 80,
    cy = 100;
  const sx0 = 200,
    sx1 = 360;
  const parts = [
    `<circle class="curve" cx="${cx}" cy="${cy}" r="${r}" fill="none"/>`,
    arrow(cx, cy - r - 34, cx, cy - r - 3),
    arrow(cx, cy + r + 34, cx, cy + r + 3),
    sym(cx + 8, cy - r - 18, "P", "start"),
    sym(cx + 8, cy + r + 26, "P", "start"),
    line(cx, cy, cx + r * Math.cos(-0.6), cy + r * Math.sin(-0.6), "ext"),
    sym(cx + 26, cy - 22, "R", "start"),
    `<rect class="body" x="${sx0}" y="${cy - r}" width="${sx1 - sx0}" height="${2 * r}"/>`,
    line(sx0, cy - r - 8, sx0, cy + r + 8, "wall"),
    line(sx1, cy - r - 8, sx1, cy + r + 8, "wall"),
    arrow((sx0 + sx1) / 2, cy - r - 34, (sx0 + sx1) / 2, cy - r - 3),
    arrow((sx0 + sx1) / 2, cy + r + 34, (sx0 + sx1) / 2, cy + r + 3),
    dim(sx0, cy + r + 44, sx1, cy + r + 44),
    sym((sx0 + sx1) / 2 + 30, cy + r + 38, "L"),
    label(sx0, cy - r - 14, "diaphragm"),
    label(sx1, cy - r - 14, "diaphragm"),
  ];
  return svg(
    400,
    224,
    "The pinched cylinder: its section of radius R with two opposite point loads P, and its side view between two rigid diaphragms L apart, the loads at mid-length",
    parts.join("\n    "),
    { name: "pinched-cylinder-diagram" },
  );
}

/**
 * A meridian section (r, z) of a body of revolution, to scale: the closed
 * profile of a solid or the mid-surface of a shell (`closed` false), its
 * points labelled, the axis dashed. Segments as in examples/gallery/
 * step-revolve.mjs: { type: "line", to } or { type: "arc", to, center, ccw }.
 *
 * @param {{ start: [number, number], segments: object[], closed: boolean,
 *           points: Record<string, [number, number]>, name: string,
 *           label: string, note?: string }} options  coordinates in metres
 */
export function meridianFigure({
  start,
  segments,
  closed,
  points,
  name,
  label: aria,
  note,
}) {
  const all = [start, ...segments.map((seg) => seg.to)];
  const rMax = Math.max(...all.map((p) => p[0]));
  const zMin = Math.min(0, ...all.map((p) => p[1]));
  const zMax = Math.max(...all.map((p) => p[1]));
  const s = Math.min(220 / (rMax || 1), 190 / (zMax - zMin || 1));
  const ox = 40,
    oy = 30 + s * zMax;
  const P = ([r, z]) => [ox + s * r, oy - s * z];
  let d = `M${f(P(start)[0])} ${f(P(start)[1])}`;
  let from = start;
  for (const seg of segments) {
    const [x, y] = P(seg.to);
    if (seg.type === "line") d += `L${f(x)} ${f(y)}`;
    else {
      const rad = Math.hypot(from[0] - seg.center[0], from[1] - seg.center[1]);
      const a0 = Math.atan2(from[1] - seg.center[1], from[0] - seg.center[0]);
      const a1 = Math.atan2(
        seg.to[1] - seg.center[1],
        seg.to[0] - seg.center[0],
      );
      let sweep = seg.ccw ? a1 - a0 : a0 - a1;
      sweep = ((sweep % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
      // (r, z) counter-clockwise is clockwise on screen (y down).
      d += `A${f(rad * s)} ${f(rad * s)} 0 ${sweep > Math.PI ? 1 : 0} ${seg.ccw ? 0 : 1} ${f(x)} ${f(y)}`;
    }
    from = seg.to;
  }
  if (closed) d += "Z";
  const parts = [
    line(ox, oy - s * zMax - 14, ox, oy - s * zMin + 14, "axis"),
    `<path class="${closed ? "body" : "curve"}" d="${d}"/>`,
    sym(ox - 6, oy - s * zMax - 18, "z", "end"),
    sym(ox + s * rMax + 18, oy + 4, "r", "start"),
    line(ox, oy, ox + s * rMax + 12, oy, "dim"),
  ];
  for (const [key, p] of Object.entries(points)) {
    const [x, y] = P(p);
    parts.push(
      `<circle class="pt" cx="${f(x)}" cy="${f(y)}" r="3"/>`,
      label(x + 7, y - 5, key, { anchor: "start" }),
    );
  }
  if (note) parts.push(label(ox + 4, oy + 26, note, { anchor: "start" }));
  return svg(320, Math.ceil(oy - s * zMin + 40), aria, parts.join("\n    "), {
    cls: "fig half",
    name,
  });
}

/**
 * The NAFEMS LE5 Z cross-section seen along the beam: web, two flanges, the
 * end shears S on the flanges and the read-out point A on the lower flange's
 * free edge.
 */
export function zSectionFigure() {
  const s = 70,
    ox = 165,
    oy = 120;
  const P = (x, y) => [ox + s * x, oy - s * y];
  const t = 0.1;
  const pts = [
    [-1 - t / 2, -1],
    [-1 + t / 2, -1],
    [-1 + t / 2, -t / 2],
    [1 + t / 2, -t / 2],
    [1 + t / 2, 1],
    [1 - t / 2, 1],
    [1 - t / 2, t / 2],
    [-1 - t / 2, t / 2],
  ].map(([x, y]) => P(x, y));
  const [ax, ay] = P(-1, -1);
  const [u0x, u0y] = P(1, 0.25),
    [l0x, l0y] = P(-1, -0.25);
  const parts = [
    poly(pts, "body"),
    arrow(u0x + 14, u0y + 20, u0x + 14, u0y - 22),
    sym(u0x + 22, u0y, "S", "start"),
    arrow(l0x - 14, l0y - 20, l0x - 14, l0y + 22),
    sym(l0x - 22, l0y + 8, "S", "end"),
    `<circle class="pt" cx="${f(ax)}" cy="${f(ay)}" r="3.5"/>`,
    label(ax + 10, ay + 4, "A", { anchor: "start" }),
  ];
  return svg(
    330,
    240,
    "The Z cross-section: a horizontal web and two flanges running to opposite sides, each end flange loaded by a shear S; A sits on the free edge of the lower flange",
    parts.join("\n    "),
    { cls: "fig half", name: "z-section-diagram" },
  );
}

/**
 * The NAFEMS LE6 skew plate from above, to scale: the 30° rhombus ABCD with
 * 1 m sides, simply supported on every edge, and its centre E.
 */
export function skewPlateFigure() {
  const s = 130,
    ox = 30,
    oy = 120;
  const c = Math.cos(Math.PI / 6),
    sn = Math.sin(Math.PI / 6);
  const P = (x, y) => [ox + s * x, oy - s * y];
  const A = P(0, 0),
    B = P(1, 0),
    C = P(1 + c, sn),
    D = P(c, sn),
    E = P((1 + c) / 2, sn / 2);
  const parts = [
    poly([A, B, C, D], "body"),
    `<circle class="pt" cx="${f(E[0])}" cy="${f(E[1])}" r="3.5"/>`,
    label(A[0] - 4, A[1] + 16, "A"),
    label(B[0], B[1] + 16, "B"),
    label(C[0] + 6, C[1] - 4, "C", { anchor: "start" }),
    label(D[0] - 6, D[1] - 6, "D", { anchor: "end" }),
    label(E[0] + 8, E[1] - 6, "E", { anchor: "start" }),
    label(ox, oy + 36, "simply supported on all edges; uniform pressure", {
      anchor: "start",
    }),
  ];
  return svg(
    330,
    170,
    "The 30° skew plate ABCD with 1 m sides, simply supported on every edge under a uniform pressure; E is its centre",
    parts.join("\n    "),
    { cls: "fig half", name: "skew-plate-diagram" },
  );
}
