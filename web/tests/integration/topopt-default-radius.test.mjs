// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-629: the filter radius a new optimization starts with follows the mesh.
// The Optimize panel's default settings, parsed as the panel parses them, run
// through the functions the solver worker calls, on a beam meshed at about
// 28 mm and a 2D plate meshed at 5 mm. A radius smaller than the element
// spacing filters nothing (Sigmund & Petersson, "Numerical instabilities in
// topology optimization", Struct. Optim. 16, 1998: the checkerboards and
// islands the filter is there to remove), so each design must hold one
// connected piece from the supports to the load.

import { beforeAll, describe, expect, test } from "bun:test";
import {
  optimizePlaneInRust,
  optimizeSolidInRust,
  solidTopologyRun,
} from "../../src/lib/solve/topOptRust.ts";
import { DEFAULT_TOPOPT_SETTINGS } from "../../src/store/topOptSlice.ts";
import { parseTopOptSettings } from "../../src/lib/topOptSettings.ts";
import { loadFem } from "../support/wasm.mjs";

let fem = null;
beforeAll(async () => {
  fem = await loadFem();
});

// The run hands every streamed design to a callback for the live view; these
// tests check only the design it returns.
function ignoreStreamedDesigns() {
  return undefined;
}

// What the panel sends for a new optimization.
function defaultSettings() {
  const { settings, errors } = parseTopOptSettings(DEFAULT_TOPOPT_SETTINGS);
  if (settings === null) throw new Error(JSON.stringify(errors));
  return settings;
}

// Do the elements above density `cut` hold one piece from `start` to `end`?
// Elements join through a whole shared face (three corners of a tet, two of
// a triangle): a checkerboard, which touches only at corners, is not one
// piece. An element starts or ends the path with a face on that boundary.
function connects(corners, density, cut, start, end) {
  const facet = corners[0].length - 1;
  const solid = corners.flatMap((_, index) =>
    density[index] > cut ? [index] : [],
  );
  const byFace = new Map();
  for (const element of solid) {
    const nodes = corners[element];
    for (let skip = 0; skip < nodes.length; skip++) {
      const key = nodes
        .filter((_, local) => local !== skip)
        .sort((lhs, rhs) => lhs - rhs)
        .join(",");
      byFace.set(key, [...(byFace.get(key) ?? []), element]);
    }
  }
  const onBoundary = (element, side) =>
    corners[element].filter((vertex) => side(vertex)).length >= facet;
  const reached = new Set(
    solid.filter((element) => onBoundary(element, start)),
  );
  const queue = [...reached];
  while (queue.length > 0) {
    const element = queue.pop();
    const nodes = corners[element];
    for (let skip = 0; skip < nodes.length; skip++) {
      const key = nodes
        .filter((_, local) => local !== skip)
        .sort((lhs, rhs) => lhs - rhs)
        .join(",");
      for (const next of byFace.get(key) ?? [])
        if (!reached.has(next)) {
          reached.add(next);
          queue.push(next);
        }
    }
  }
  return [...reached].some((element) => onBoundary(element, end));
}

// The radius the run logged, in model length units.
function loggedRadius(lines) {
  const match = /r_min=([0-9.eE+-]+)/.exec(lines[0]);
  if (match === null) throw new Error(`no r_min in "${lines[0]}"`);
  return Number(match[1]);
}

// Kuhn split of a cube (corner c = bit0·x + bit1·y + bit2·z) along 0 → 7.
const KUHN = [
  [0, 1, 3, 7],
  [0, 3, 2, 7],
  [0, 2, 6, 7],
  [0, 6, 4, 7],
  [0, 4, 5, 7],
  [0, 5, 1, 7],
];

// A 1000 × 100 × 100 mm steel cantilever of nx × ny × nz cubes, six tets
// each, clamped at x = 0 with 10 kN down spread over the x = 1000 face: the
// beam of the KOF-629 report.
function beam(nx, ny, nz) {
  const [L, H, W] = [1000, 100, 100];
  const index = (i, j, k) => i + (nx + 1) * (j + (ny + 1) * k);
  const vertices = [];
  for (let k = 0; k <= nz; k++)
    for (let j = 0; j <= ny; j++)
      for (let i = 0; i <= nx; i++)
        vertices.push([(L * i) / nx, (H * j) / ny, (W * k) / nz]);
  const tets = [];
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const corner = (bits) =>
          index(i + (bits & 1), j + ((bits >> 1) & 1), k + ((bits >> 2) & 1));
        for (const tet of KUHN) tets.push(tet.map(corner));
      }
  const tip = vertices.flatMap(([x], v) => (x >= L - 1e-9 ? [v] : []));
  const model = {
    nodes: vertices.map(([x, y, z], v) => ({ id: v + 1, x, y, z })),
    elements: tets.map((corners, e) => ({
      id: e + 1,
      type: "CTETRA",
      nodeIds: corners.map((v) => v + 1),
      propertyId: 1,
    })),
    materials: [
      { id: 1, name: "Steel", young: 210000, poisson: 0.3, density: 7.85e-9 },
    ],
    properties: [{ id: 1, materialId: 1 }],
    constraints: vertices.flatMap(([x], v) =>
      x <= 1e-9 ? [0, 1, 2].map((dof) => ({ nodeId: v + 1, dof })) : [],
    ),
    loads: tip.map((v) => ({
      nodeId: v + 1,
      dof: 1,
      value: -10000 / tip.length,
    })),
    surfaceLoads: [],
  };
  return {
    model,
    tets,
    atRoot: (v) => vertices[v][0] <= 1e-9,
    atTip: (v) => vertices[v][0] >= L - 1e-9,
  };
}

// A 200 × 100 mm plate of 5 mm cells, two triangles each, in plane stress:
// clamped along x = 0, 1 kN down on the 10 mm of the right edge around its
// middle.
function plate() {
  const [nx, ny, h] = [40, 20, 5];
  const id = (i, j) => j * (nx + 1) + i;
  const vertices = [];
  for (let j = 0; j <= ny; j++)
    for (let i = 0; i <= nx; i++) vertices.push(i * h, j * h, 0);
  const triangles = [];
  const corners = [];
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const lower = [id(i, j), id(i + 1, j), id(i + 1, j + 1)];
      const upper = [id(i, j), id(i + 1, j + 1), id(i, j + 1)];
      triangles.push(...lower, ...upper);
      corners.push(lower, upper);
    }
  const left = [];
  for (let j = 0; j < ny; j++) left.push([id(0, j), id(0, j + 1)]);
  const middle = ny / 2;
  const input = {
    idealisation: "plane_stress",
    thickness: 10,
    elementOrder: 1,
    frame: {
      origin: [0, 0, 0],
      u: [1, 0, 0],
      v: [0, 1, 0],
      normal: [0, 0, 1],
    },
    mesh: {
      vertices,
      triangles,
      edgeMidpoints: [],
      materialOfTriangle: new Array(corners.length).fill(0),
    },
    materials: [{ young_modulus: 210000, poisson_ratio: 0.3 }],
    edgeGroups: [
      { edges: left },
      {
        edges: [
          [id(nx, middle - 1), id(nx, middle)],
          [id(nx, middle), id(nx, middle + 1)],
        ],
      },
    ],
    supports: [{ group: 0, ux: 0, uy: 0 }],
    loads: [{ group: 1, kind: "force", force: [0, -1000] }],
  };
  return {
    input,
    corners,
    atLeft: (v) => vertices[3 * v] <= 1e-9,
    atLoad: (v) =>
      vertices[3 * v] >= nx * h - 1e-9 &&
      Math.abs(vertices[3 * v + 1] - middle * h) <= h + 1e-9,
  };
}

describe("the default filter radius follows the mesh", () => {
  test("a new optimization leaves the radius to the mesh", () => {
    expect(defaultSettings().filterRadius).toBe("auto");
  });

  test("a beam of 28 mm cells stays one piece from the clamp to the load", () => {
    const { model, tets, atRoot, atTip } = beam(36, 4, 4);
    const lines = [];
    const result = optimizeSolidInRust(
      fem,
      { ...model, settings: defaultSettings() },
      (line) => lines.push(line),
      ignoreStreamedDesigns,
    );
    // A new optimization is crisp (KOF-249): 2 mean element sizes, the cube
    // root of the mean tet volume. At 1.5 mm (the fixed default before
    // KOF-629) the same beam breaks up.
    const meanSize = Math.cbrt((1000 * 100 * 100) / tets.length);
    expect(loggedRadius(lines)).toBeCloseTo(2 * meanSize, 2);
    expect(connects(tets, result.density, 0.5, atRoot, atTip)).toBe(true);
    expect(result.loadPathBroken).toBe(false);
  });

  test("the radius scales with the beam's mesh", () => {
    const radius = (n) => {
      const { model } = beam(n, 4, 4);
      return solidTopologyRun(
        fem,
        { ...model, settings: defaultSettings() },
        () => {},
        (run) => run.filterRadius,
      );
    };
    // Cells twice as long hold twice the volume: the radius grows by ∛2.
    expect(radius(18) / radius(36)).toBeCloseTo(Math.cbrt(2), 3);
  });

  test("a 2D plate of 5 mm cells stays one piece from the support to the load", () => {
    const { input, corners, atLeft, atLoad } = plate();
    const lines = [];
    const result = optimizePlaneInRust(
      fem,
      input,
      defaultSettings(),
      (line) => lines.push(line),
      ignoreStreamedDesigns,
    );
    // 2 mean element sizes for a crisp design: the square root of the mean
    // triangle area.
    expect(loggedRadius(lines)).toBeCloseTo(2 * Math.sqrt(12.5), 2);
    expect(connects(corners, result.density, 0.5, atLeft, atLoad)).toBe(true);
    expect(result.loadPathBroken).toBe(false);
  });
});

// KOF-249: a crisp design on a mesh too coarse for its filter radius can come
// out held together only by tets that touch at an edge; the run checks the
// design it returns and says so.
describe("a crisp design that falls apart says so", () => {
  test("at 1.5 mean element sizes the beam's design is cut, and the run reports it", () => {
    const { model, tets, atRoot, atTip } = beam(36, 4, 4);
    const meanSize = Math.cbrt((1000 * 100 * 100) / tets.length);
    const lines = [];
    const result = optimizeSolidInRust(
      fem,
      {
        ...model,
        settings: { ...defaultSettings(), filterRadius: 1.5 * meanSize },
      },
      (line) => lines.push(line),
      ignoreStreamedDesigns,
    );
    expect(connects(tets, result.density, 0.5, atRoot, atTip)).toBe(false);
    expect(result.loadPathBroken).toBe(true);
    expect(
      lines.some((line) => line.includes("no longer joins the load")),
    ).toBe(true);
  });

  test("a run without the projection is not checked", () => {
    const { model } = beam(36, 4, 4);
    const result = optimizeSolidInRust(
      fem,
      {
        ...model,
        settings: { ...defaultSettings(), projection: false, maxIterations: 3 },
      },
      () => {},
      ignoreStreamedDesigns,
    );
    expect("loadPathBroken" in result).toBe(false);
  });
});

// The level set on the beam of the KOF-629 report, 1000 × 100 × 100 mm on
// about 30 mm cells: a regularization length of half the section levels φ
// across it, so the volume target empties whole cross-sections, the load is
// cut off from the clamp, and the run says so rather than only "not
// converged".
describe("a level set that cuts the part says so", () => {
  const levelSet = (length) => {
    const { model, tets, atRoot, atTip } = beam(33, 3, 3);
    const lines = [];
    const result = optimizeSolidInRust(
      fem,
      {
        ...model,
        settings: {
          ...defaultSettings(),
          method: "level_set",
          // As the app sends a level-set run: the projection is SIMP's.
          projection: false,
          filterRadius: length,
          maxIterations: 100,
        },
      },
      (line) => lines.push(line),
      ignoreStreamedDesigns,
    );
    return { result, lines, tets, atRoot, atTip };
  };

  test("at l = 45 mm the beam falls apart, and the run reports it", () => {
    const { result, lines, tets, atRoot, atTip } = levelSet(45);
    expect(connects(tets, result.density, 0.5, atRoot, atTip)).toBe(false);
    expect(result.loadPathBroken).toBe(true);
    expect(result.lengthScale).toBe(45);
    expect(
      lines.some((line) => line.includes("no longer joins the load")),
    ).toBe(true);
  });

  test("with l left to the mesh the beam holds, and nothing is reported", () => {
    const { result } = levelSet("auto");
    expect(result.loadPathBroken).toBe(false);
    expect(result.lengthScale).toBeCloseTo(
      Math.cbrt((1000 * 100 * 100) / (33 * 3 * 3 * 6)),
      6,
    );
  });

  test("the full part's compliance comes back with the design", () => {
    const { result } = levelSet("auto");
    expect(result.fullCompliance).toBe(result.history[0].compliance);
  });
});
