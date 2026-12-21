// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// SIMP on a 2D model (KOF-611) through the built Rust module, by the function
// the solver worker calls (optimizePlaneInRust), on the plane solve's own
// payload (PlaneSolveInput). There is no C++ reference for this path; the
// Rust tests (crates/kofem-fem/tests/topology_plane.rs) check the
// sensitivities and the MBB truss, and this checks the binding and the run
// the worker drives: the MBB half-beam of Sigmund's 99-line code (Struct.
// Multidisc. Optim. 21, 2001, https://www.topopt.mek.dtu.dk/apps-and-software)
// on a tilted plane, and the inputs the path refuses.

import { expectStreamedDesignsComplete } from "../support/streamed-designs.mjs";
import { beforeAll, describe, expect, test } from "bun:test";
import { optimizePlaneInRust } from "../../src/lib/solve/topOptRust.ts";
import { parseTopOptLogLine } from "../../src/lib/topOptProgress.ts";
import { loadFem } from "../support/wasm.mjs";

let fem = null;
beforeAll(async () => {
  fem = await loadFem();
});

const FRAME = {
  origin: [10, -20, 5],
  u: [Math.SQRT1_2, Math.SQRT1_2, 0],
  v: [-0.5, 0.5, Math.SQRT1_2],
  normal: [0.5, -0.5, Math.SQRT1_2],
};

// The 60 × 20 MBB half-beam of nx × ny cells, two triangles each: the
// symmetry edge (u = 0) held in u, the bottom right corner's edge on a
// roller, a downward force on the top left edge.
function mbbBeam(nx, ny, elementOrder = 1) {
  const id = (i, j) => j * (nx + 1) + i;
  const vertices = [];
  for (let j = 0; j <= ny; j++)
    for (let i = 0; i <= nx; i++) {
      const [alongU, alongV] = [(60 * i) / nx, (20 * j) / ny];
      for (let axis = 0; axis < 3; axis++)
        vertices.push(
          FRAME.origin[axis] + alongU * FRAME.u[axis] + alongV * FRAME.v[axis],
        );
    }
  const triangles = [];
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++)
      triangles.push(
        id(i, j),
        id(i + 1, j),
        id(i + 1, j + 1),
        id(i, j),
        id(i + 1, j + 1),
        id(i, j + 1),
      );
  const left = [];
  for (let j = 0; j < ny; j++) left.push([id(0, j), id(0, j + 1)]);
  return {
    idealisation: "plane_stress",
    thickness: 1,
    elementOrder,
    frame: FRAME,
    mesh: {
      vertices,
      triangles,
      edgeMidpoints: [],
      materialOfTriangle: new Array(triangles.length / 3).fill(0),
    },
    materials: [{ young_modulus: 210000, poisson_ratio: 0.3 }],
    edgeGroups: [
      { edges: left },
      { edges: [[id(nx - 1, 0), id(nx, 0)]] },
      { edges: [[id(0, ny), id(1, ny)]] },
    ],
    supports: [
      { group: 0, ux: 0 },
      { group: 1, uy: 0 },
    ],
    loads: [{ group: 2, kind: "force", force: [0, -1] }],
  };
}

const SETTINGS = {
  objective: "min_compliance",
  constraints: { volumeFraction: 0.5 },
  filterRadius: "auto",
  maxIterations: 60,
  tolerance: 0.01,
  keepLoadsAndSupportsSolid: false,
  projection: false,
};

function run(input, settings = SETTINGS) {
  const lines = [];
  const streamed = [];
  const result = optimizePlaneInRust(
    fem,
    input,
    settings,
    (line) => lines.push(line),
    (iteration, density, design) =>
      streamed.push({ iteration, density, design }),
  );
  return { result, lines, streamed };
}

describe("SIMP on a 2D model", () => {
  test("keeping the loads and supports solid keeps the triangles at their edges", () => {
    // KOF-644: every 2D load acts on an edge, so the run keeps the
    // triangles at the supported and the loaded edges.
    const input = mbbBeam(30, 10);
    const edgeNodes = new Set(
      input.edgeGroups.flatMap(({ edges }) => edges.flat()),
    );
    const { triangles } = input.mesh;
    const atEdge = Array.from({ length: triangles.length / 3 }, (_, t) =>
      triangles.slice(3 * t, 3 * t + 3).some((node) => edgeNodes.has(node)),
    );
    const settings = {
      ...SETTINGS,
      maxIterations: 15,
      keepLoadsAndSupportsSolid: true,
    };
    const { result, lines } = run(input, settings);
    expect(lines[0]).toContain("solid at loads and supports");
    for (const [triangle, kept] of atEdge.entries())
      if (kept) expect(result.density[triangle]).toBe(1);
    const free = run(input, { ...SETTINGS, maxIterations: 15 }).result;
    expect(
      atEdge.some((kept, triangle) => kept && free.density[triangle] < 1),
    ).toBe(true);
  });

  test("the MBB half-beam drops its compliance at half the material", () => {
    const { result, lines, streamed } = run(mbbBeam(30, 10));
    expect(result.density.length).toBe(600);
    const first = result.history[0];
    const last = result.history.at(-1);
    expect(last.compliance).toBeLessThan(0.6 * first.compliance);
    expect(last.volume).toBeLessThanOrEqual(0.5 * 1.005);
    expect(result.iterations).toBeGreaterThan(1);
    expect(lines[0]).toContain("[topopt] 2d plane stress min_compliance");
    expect(lines[0]).toContain("600 triangles");
    // The progress lines parse as the other domains' do.
    const parsed = lines.map(parseTopOptLogLine).filter((p) => p !== null);
    expect(parsed.length).toBe(result.history.length);
    // The last streamed design is the returned one.
    expect(streamed.at(-1).density).toEqual(result.density);
    expectStreamedDesignsComplete({ ...result, streamed });
  });

  test("quadratic triangles keep one density each", () => {
    const { result } = run(mbbBeam(12, 4, 2), {
      ...SETTINGS,
      maxIterations: 5,
    });
    expect(result.density.length).toBe(96);
  });

  test("a prescribed displacement is refused", () => {
    const input = mbbBeam(6, 2);
    input.supports.push({ group: 1, ux: 0.1 });
    expect(() => run(input)).toThrow("prescribed (non-zero) displacements");
  });

  test("a stress limit is refused", () => {
    expect(() =>
      run(mbbBeam(6, 2), {
        ...SETTINGS,
        constraints: { volumeFraction: 0.5, maxStress: 100 },
      }),
    ).toThrow("all-solid models only");
  });

  test("the level-set method is refused", () => {
    expect(() =>
      run(mbbBeam(6, 2), { ...SETTINGS, method: "level_set" }),
    ).toThrow("solid models only");
  });
});

// Mean of 4ρ(1 − ρ): 0 for a black-and-white design.
const grayness = (density) =>
  Array.from(density).reduce((sum, rho) => sum + 4 * rho * (1 - rho), 0) /
  density.length;

// KOF-249: the 2D path passes the projection to its run.
describe("SIMP on a 2D model with the Heaviside projection", () => {
  test("the MBB half-beam turns black and white at half the material", () => {
    const settings = { ...SETTINGS, maxIterations: 400 };
    const plain = run(mbbBeam(30, 10), settings).result;
    const { result, lines } = run(mbbBeam(30, 10), {
      ...settings,
      projection: true,
    });
    expect(grayness(plain.density)).toBeGreaterThan(0.1);
    expect(grayness(result.density)).toBeLessThan(0.05);
    expect(result.history.at(-1).beta).toBe(32);
    expect(result.history.at(-1).volume).toBeLessThanOrEqual(0.505);
    expect(lines[0]).toContain("projection");
  });
});
