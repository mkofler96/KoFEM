// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The interactive 3D view on an example page. Every example's analysis file
// opens unsolved, so run.mjs --report (and a showcase's generator) writes the
// solved boundary surface next to the page's figure, as
// examples/gallery/site/<id>.result.json, served at /examples/<id>.result.json.
// web/public/theory/viewer.js draws it with three.js in place of the static
// figure, which stays for readers without JavaScript or WebGL. The Theory
// Guide's viewers of the same examples read it too (web/theory/viewers).
//
// The payload holds the surface vertices only, numbered in the order the
// triangles first use them, with every field the reader can switch between,
// the figure's field first, and the view and enlargement of the figure.

import { join } from "node:path";

/** Field names and units, as the page's figure caption names them. */
export const FIELDS = {
  displacement: { name: "Displacement magnitude |u|", unit: "mm" },
  vonMises: { name: "Von Mises stress", unit: "MPa" },
  density: { name: "Element density", unit: "" },
};

export const viewerFile = (dir, id) => join(dir, `${id}.result.json`);
export const viewerUrl = (id) => `/examples/${id}.result.json`;

const round = (v, digits) => Number(v.toPrecision(digits));

/**
 * The payload as JSON text.
 *
 * `surface` is { positions, displacements?, triangles }: flat xyz per node
 * and vertex-index triples. `fields` maps a field key to one value per node.
 * `figure` is the static figure's { field, deform, view, focus?, caps? }:
 * `caps` maps a field key to the value its colours stop at, as the static
 * figure's (lib/render.mjs resultFigure `cap`).
 */
export function viewerPayload(id, surface, fields, figure) {
  const nodes = surface.positions.length / 3;
  const keys = Object.keys(fields);
  for (const key of keys) {
    if (!FIELDS[key]) throw new Error(`${id}: no name for field "${key}"`);
    if (fields[key].length !== nodes)
      throw new Error(
        `${id}: ${key} has ${fields[key].length} values for ${nodes} nodes`,
      );
  }
  if (!keys.includes(figure.field))
    throw new Error(
      `${id}: the figure shows ${figure.field}, the view has ${keys.join(", ")}`,
    );
  const order = [figure.field, ...keys.filter((k) => k !== figure.field)];

  const index = new Map();
  const positions = [];
  const displacements = surface.displacements ? [] : undefined;
  const values = order.map(() => []);
  const triangles = surface.triangles.map((v) => {
    if (!index.has(v)) {
      index.set(v, index.size);
      for (let k = 0; k < 3; k++) {
        positions.push(round(surface.positions[3 * v + k], 7));
        displacements?.push(round(surface.displacements[3 * v + k], 5));
      }
      order.forEach((key, f) => values[f].push(round(fields[key][v], 5)));
    }
    return index.get(v);
  });

  const view = { direction: figure.view };
  if (figure.focus) {
    view.target = figure.focus.center;
    view.half = figure.focus.half;
  }
  return (
    JSON.stringify({
      id,
      deformScale: figure.deform,
      view,
      positions,
      displacements,
      triangles,
      fields: order.map((key, f) => ({
        key,
        ...FIELDS[key],
        values: values[f],
        ...(figure.caps?.[key] === undefined ? {} : { cap: figure.caps[key] }),
      })),
    }) + "\n"
  );
}

// ── An optimized design ───────────────────────────────────────────────────────
//
// A topology optimization's page shows the design as the app's "Smooth
// boundary (isosurface)" view draws it (KOF-315): the surface of
// web/src/lib/densityField.ts buildSmoothDensitySurface, one colour, no
// element edges and no field.

const NORMAL_DIGITS = 3;

/**
 * The app's smooth surface (a triangle soup: three vertices, a normal per
 * vertex and a colour per vertex for every triangle) as an indexed surface.
 * Two triangles share a vertex where the position and the normal agree, so
 * the isosurface stays smooth across its triangles and keeps its crease where
 * it meets a flat cap of the design domain's boundary. Throws on a surface of
 * more than one colour: a design is drawn in one.
 *
 * @returns {{ positions: number[], normals: number[], triangles: number[], colour: number[] }}
 */
export function weldSurface(surface) {
  const { positions: soup, normals: soupNormals, colors } = surface;
  const colours = new Set();
  for (let i = 0; i < colors.length; i += 3)
    colours.add(`${colors[i]},${colors[i + 1]},${colors[i + 2]}`);
  if (colours.size !== 1)
    throw new Error(
      `design surface has ${colours.size} colours, expected one: ${[...colours].slice(0, 3).join(" | ")}`,
    );
  const index = new Map();
  const positions = [];
  const normals = [];
  const triangles = [];
  for (let v = 0; v < soup.length / 3; v++) {
    const p = [0, 1, 2].map((k) => round(soup[3 * v + k], 7));
    const n = [0, 1, 2].map((k) => round(soupNormals[3 * v + k], 7));
    const key = `${p.join(",")}|${n.map((c) => c.toFixed(NORMAL_DIGITS)).join(",")}`;
    let at = index.get(key);
    if (at === undefined) {
      at = positions.length / 3;
      index.set(key, at);
      positions.push(...p);
      normals.push(...n);
    }
    triangles.push(at);
  }
  return {
    positions,
    normals,
    triangles,
    colour: [colors[0], colors[1], colors[2]].map((c) => round(c, 5)),
  };
}

/**
 * The view's payload of a design (weldSurface's result): the surface in its
 * one colour, without element edges, undeformed, seen along `view`.
 */
export function designPayload(id, design, view) {
  return (
    JSON.stringify({
      id,
      deformScale: 0,
      view: { direction: view },
      positions: design.positions,
      triangles: design.triangles,
      edges: [],
      colour: design.colour,
    }) + "\n"
  );
}
