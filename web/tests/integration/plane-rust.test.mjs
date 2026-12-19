// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The 2D plane stress / plane strain path (KOF-520) through the built Rust
// module, by the function the solver worker calls (solvePlaneInRust). There
// is no C++ reference for this path: the closed-form solutions are its
// record, as in crates/kofem-fem/tests/plane_analytical.rs.
//
// Every model lies on a tilted plane in 3D, as a Netgen triangulation of a
// planar face does, so the payload's frame and the projection are exercised:
//   - Lamé's thick cylinder under internal pressure (plane strain, quadratic
//     and linear triangles), against σθθ, σrr, σzz and ur at the bore;
//   - the same cylinder on a coarse mesh whose arcs take their quadratic
//     midpoints on the circles (KOF-635), against the polygon of its corners;
//   - a uniaxial patch of two materials in series (plane stress), exact;
//   - the reactions, the stress layouts and the 3D translations;
//   - payloads the path must refuse with an explicit error.

import { beforeAll, describe, expect, test } from "bun:test";
import {
  PLANE_STRESS_STRIDE,
  checkPlaneLoadCase,
  solvePlaneInRust,
} from "../../src/lib/solve/planeRust.ts";
import { loadFem } from "../support/wasm.mjs";

let fem = null;
beforeAll(async () => {
  fem = await loadFem();
});

// The plane through (10, −20, 5) with u = (1, 1, 0)/√2: no frame axis is a
// global axis.
const FRAME = {
  origin: [10, -20, 5],
  u: [Math.SQRT1_2, Math.SQRT1_2, 0],
  v: [-0.5, 0.5, Math.SQRT1_2],
  normal: [0.5, -0.5, Math.SQRT1_2],
};

function embed(points) {
  return points.flatMap(([alongU, alongV]) =>
    [0, 1, 2].map(
      (axis) =>
        FRAME.origin[axis] + alongU * FRAME.u[axis] + alongV * FRAME.v[axis],
    ),
  );
}

// Split each cell of an (nx + 1)-wide node grid into two triangles with
// alternating diagonals.
function splitCells(nx, ny) {
  const id = (i, j) => j * (nx + 1) + i;
  const triangles = [];
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const [lowLeft, lowRight] = [id(i, j), id(i + 1, j)];
      const [highRight, highLeft] = [id(i + 1, j + 1), id(i, j + 1)];
      triangles.push(
        ...((i + j) % 2 === 0
          ? [lowLeft, lowRight, highRight, lowLeft, highRight, highLeft]
          : [lowLeft, lowRight, highLeft, lowRight, highRight, highLeft]),
      );
    }
  return triangles;
}

// Quarter annulus a ≤ r ≤ b, 0 ≤ θ ≤ 90°: node (i, j) at θ index i and
// radius index j. Edges by side: theta0 (y = 0), theta90 (x = 0), inner.
function quarterAnnulus(inner, outer, radial, around) {
  const points = [];
  for (let j = 0; j <= radial; j++) {
    const radius = inner + ((outer - inner) * j) / radial;
    for (let i = 0; i <= around; i++) {
      const angle = (Math.PI / 2) * (i / around);
      points.push([radius * Math.cos(angle), radius * Math.sin(angle)]);
    }
  }
  const id = (i, j) => j * (around + 1) + i;
  const range = (count) => Array.from({ length: count }, (_, k) => k);
  return {
    points,
    triangles: splitCells(around, radial),
    theta0: range(radial).map((j) => [id(0, j), id(0, j + 1)]),
    theta90: range(radial).map((j) => [id(around, j), id(around, j + 1)]),
    inner: range(around).map((i) => [id(i, 0), id(i + 1, 0)]),
  };
}

function rectangle(nx, ny, width, height) {
  const points = [];
  for (let j = 0; j <= ny; j++)
    for (let i = 0; i <= nx; i++)
      points.push([(width * i) / nx, (height * j) / ny]);
  const id = (i, j) => j * (nx + 1) + i;
  const range = (count) => Array.from({ length: count }, (_, k) => k);
  return {
    points,
    triangles: splitCells(nx, ny),
    left: range(ny).map((j) => [id(0, j), id(0, j + 1)]),
    right: range(ny).map((j) => [id(nx, j), id(nx, j + 1)]),
    bottom: range(nx).map((i) => [id(i, 0), id(i + 1, 0)]),
  };
}

const quiet = () => undefined;
const neverContinue = async () => 0;

function solve(input) {
  return solvePlaneInRust(fem, input, undefined, neverContinue, quiet);
}

// The mean corner stress (stride PLANE_STRESS_STRIDE) at a vertex.
function nodalStress(result, triangles, vertex) {
  const sum = new Array(PLANE_STRESS_STRIDE).fill(0);
  let count = 0;
  for (let corner = 0; corner < triangles.length; corner++)
    if (triangles[corner] === vertex) {
      for (let k = 0; k < PLANE_STRESS_STRIDE; k++)
        sum[k] += result.cornerStress[PLANE_STRESS_STRIDE * corner + k];
      count++;
    }
  return sum.map((value) => value / count);
}

const relative = (measured, expected) =>
  Math.abs(measured - expected) / Math.abs(expected);

describe("Lamé thick cylinder, plane strain", () => {
  const [inner, outer, pressure, young, poisson] = [50, 100, 10, 210000, 0.3];
  // σrr = A − B/r², σθθ = A + B/r², A = pa²/(b² − a²), B = pa²b²/(b² − a²).
  const lameA = (pressure * inner * inner) / (outer * outer - inner * inner);
  const lameB = lameA * outer * outer;
  const hoop = lameA + lameB / (inner * inner);
  const axial = 2 * poisson * lameA;
  const ur =
    ((1 + poisson) / young) *
    ((1 - 2 * poisson) * lameA * inner + lameB / inner);

  // Tolerances: σθθ, σrr, σzz within 1 % (quadratic) and 3 % (linear) on a
  // uniform mesh, ur within 0.2 % and 0.5 %.
  for (const [
    order,
    radial,
    around,
    stressTolerance,
    displacementTolerance,
  ] of [
    [2, 12, 32, 0.01, 0.002],
    [1, 64, 64, 0.03, 0.005],
  ])
    test(`order ${order}: σθθ, σrr, σzz and ur at the bore`, async () => {
      const grid = quarterAnnulus(inner, outer, radial, around);
      const result = await solve({
        idealisation: "plane_strain",
        thickness: 7,
        elementOrder: order,
        frame: FRAME,
        mesh: {
          vertices: embed(grid.points),
          triangles: grid.triangles,
          edgeMidpoints: [],
          materialOfTriangle: new Array(grid.triangles.length / 3).fill(0),
        },
        materials: [{ young_modulus: young, poisson_ratio: poisson }],
        edgeGroups: [
          { edges: grid.theta0 },
          { edges: grid.theta90 },
          { edges: grid.inner },
        ],
        supports: [
          { group: 0, uy: 0 },
          { group: 1, ux: 0 },
        ],
        loads: [{ group: 2, kind: "pressure", pressure }],
      });
      // Vertex 0 is (a, 0): σθθ = σyy, σrr = σxx, ur = ux.
      const [sxx, syy, , szz, ezz] = nodalStress(result, grid.triangles, 0);
      console.log(
        `Lamé order ${order}: σθθ(a) ${syy.toFixed(4)} / ${hoop.toFixed(4)}, ` +
          `σrr(a) ${sxx.toFixed(4)} / ${-pressure}, σzz(a) ${szz.toFixed(4)} / ${axial.toFixed(4)}, ` +
          `ur(a) ${result.displacements[0].toExponential(6)} / ${ur.toExponential(6)}`,
      );
      expect(relative(syy, hoop)).toBeLessThan(stressTolerance);
      expect(relative(sxx, -pressure)).toBeLessThan(stressTolerance);
      expect(relative(szz, axial)).toBeLessThan(stressTolerance);
      expect(ezz).toBe(0);
      expect(relative(result.displacements[0], ur)).toBeLessThan(
        displacementTolerance,
      );
      // The reactions of the two symmetry supports balance the pressure on
      // the bore, p·a·t along each axis, and come back in the model's x, y,
      // z as a 3D solve's do (KOF-534).
      const resultant = pressure * inner * 7;
      const inModel = (alongU, alongV) =>
        [0, 1, 2].map(
          (axis) => alongU * FRAME.u[axis] + alongV * FRAME.v[axis],
        );
      const { reactions } = result;
      const expectVector = (vector, expected) =>
        vector.forEach((value, axis) =>
          expect(value).toBeCloseTo(expected[axis], 6),
        );
      expectVector(reactions.applied, inModel(resultant, resultant));
      expect(reactions.supports.map((s) => s.support)).toEqual([0, 1]);
      expectVector(reactions.supports[0].force, inModel(0, -resultant));
      expectVector(reactions.supports[1].force, inModel(-resultant, 0));
      // Each support holds the radial edge's vertices, one per ring.
      expect(reactions.supports[0].vertices).toBe(radial + 1);
      expect(reactions.nodal.length).toBe(2 * (radial + 1));
    });
});

// KOF-635: with the bore and the rim on their circles, a coarse quadratic
// mesh's bore displacement is ten times closer to Lamé's than on the polygon
// of its corners (crates/kofem-fem/tests/plane_curved.rs measures the rates).
describe("Lamé on a coarse mesh, the arcs on their circles", () => {
  const [inner, outer, pressure, young, poisson] = [50, 100, 10, 210000, 0.3];
  const lameA = (pressure * inner * inner) / (outer * outer - inner * inner);
  const lameB = lameA * outer * outer;
  const ur =
    ((1 + poisson) / young) *
    ((1 - 2 * poisson) * lameA * inner + lameB / inner);
  const [radial, around] = [4, 8];
  const grid = quarterAnnulus(inner, outer, radial, around);
  const id = (i, j) => j * (around + 1) + i;
  // The point of the circle of `radius` halfway between the edge's ends.
  const onArc = (radius, j) =>
    Array.from({ length: around }, (_, i) => {
      const angle = (Math.PI / 2) * ((i + 0.5) / around);
      return {
        a: id(i, j),
        b: id(i + 1, j),
        point: embed([[radius * Math.cos(angle), radius * Math.sin(angle)]]),
      };
    });
  const input = (edgeMidpoints) => ({
    idealisation: "plane_strain",
    thickness: 7,
    elementOrder: 2,
    frame: FRAME,
    mesh: {
      vertices: embed(grid.points),
      triangles: grid.triangles,
      edgeMidpoints,
      materialOfTriangle: new Array(grid.triangles.length / 3).fill(0),
    },
    materials: [{ young_modulus: young, poisson_ratio: poisson }],
    edgeGroups: [
      { edges: grid.theta0 },
      { edges: grid.theta90 },
      { edges: grid.inner },
    ],
    supports: [
      { group: 0, uy: 0 },
      { group: 1, ux: 0 },
    ],
    loads: [{ group: 2, kind: "pressure", pressure }],
  });

  test("the bore moves ten times closer to Lamé's than on the polygon", async () => {
    const polygon = await solve(input([]));
    const curve = await solve(
      input([...onArc(inner, 0), ...onArc(outer, radial)]),
    );
    const polygonError = relative(polygon.displacements[0], ur);
    const curveError = relative(curve.displacements[0], ur);
    console.log(
      `Lamé ${radial}×${around}: ur(a) error ${polygonError.toExponential(3)} on the polygon, ${curveError.toExponential(3)} on the circles`,
    );
    expect(curveError).toBeLessThan(polygonError / 10);
  });

  test("a curve point on no edge of the mesh is refused, naming the vertices", () => {
    const refusal = checkPlaneLoadCase(
      fem,
      input([{ a: id(0, 0), b: id(2, 2), point: embed([[inner, 0]]) }]),
    );
    expect(refusal).toContain(`vertices ${id(0, 0)} and ${id(2, 2)}`);
  });
});

describe("two materials in series, plane stress", () => {
  const grid = rectangle(8, 3, 40, 25);
  const [stiff, soft, stress, thickness] = [210000, 70000, 60, 5];
  const materialOfTriangle = [];
  for (let t = 0; t < grid.triangles.length; t += 3) {
    const centre =
      grid.triangles
        .slice(t, t + 3)
        .reduce((sum, v) => sum + grid.points[v][0], 0) / 3;
    materialOfTriangle.push(centre > 20 ? 1 : 0);
  }
  const input = (order) => ({
    idealisation: "plane_stress",
    thickness,
    elementOrder: order,
    frame: FRAME,
    mesh: {
      vertices: embed(grid.points),
      triangles: grid.triangles,
      edgeMidpoints: [],
      materialOfTriangle,
    },
    materials: [
      { young_modulus: stiff, poisson_ratio: 0 },
      { young_modulus: soft, poisson_ratio: 0 },
    ],
    edgeGroups: [
      { edges: grid.left },
      { edges: grid.bottom },
      { edges: grid.right },
    ],
    supports: [
      { group: 0, ux: 0 },
      { group: 1, uy: 0 },
    ],
    loads: [{ group: 2, kind: "force", force: [stress * 25 * thickness, 0] }],
  });

  for (const order of [1, 2])
    test(`order ${order}: uniform σxx, the elongations add, results in 3D`, async () => {
      const result = await solve(input(order));
      const tip = (stress / stiff) * 20 + (stress / soft) * 20;
      const nodeCount = result.displacements.length / 2;
      expect(result.translations.length).toBe(3 * nodeCount);
      expect(result.nodeCoordinates.length).toBe(3 * nodeCount);
      const triangleCount = grid.triangles.length / 3;
      expect(result.centreStress.length).toBe(
        PLANE_STRESS_STRIDE * triangleCount,
      );
      expect(result.cornerStress.length).toBe(
        3 * PLANE_STRESS_STRIDE * triangleCount,
      );
      expect(result.stressTensors.length).toBe(18 * triangleCount);
      expect(result.vonMises.length).toBe(triangleCount);
      for (let t = 0; t < triangleCount; t++) {
        expect(result.centreStress[PLANE_STRESS_STRIDE * t]).toBeCloseTo(
          stress,
          8,
        );
        expect(result.vonMises[t]).toBeCloseTo(stress, 8);
      }
      // The global tensor of a uniaxial σuu is σ·û⊗û.
      const uAxis = FRAME.u;
      const expected = [
        uAxis[0] * uAxis[0],
        uAxis[1] * uAxis[1],
        uAxis[2] * uAxis[2],
        uAxis[0] * uAxis[1],
        uAxis[1] * uAxis[2],
        uAxis[2] * uAxis[0],
      ];
      for (let k = 0; k < 6; k++)
        expect(result.stressTensors[k]).toBeCloseTo(stress * expected[k], 8);
      for (let node = 0; node < nodeCount; node++) {
        const dx = result.nodeCoordinates[3 * node] - FRAME.origin[0];
        const dy = result.nodeCoordinates[3 * node + 1] - FRAME.origin[1];
        const dz = result.nodeCoordinates[3 * node + 2] - FRAME.origin[2];
        const along = dx * uAxis[0] + dy * uAxis[1] + dz * uAxis[2];
        if (Math.abs(along - 40) > 1e-9) continue;
        expect(result.displacements[2 * node]).toBeCloseTo(tip, 10);
        for (let axis = 0; axis < 3; axis++)
          expect(result.translations[3 * node + axis]).toBeCloseTo(
            tip * uAxis[axis],
            10,
          );
      }
    });
});

describe("refusals", () => {
  const grid = rectangle(2, 2, 10, 10);
  const base = () => ({
    idealisation: "plane_strain",
    thickness: 5,
    elementOrder: 1,
    frame: FRAME,
    mesh: {
      vertices: embed(grid.points),
      triangles: [...grid.triangles],
      edgeMidpoints: [],
      materialOfTriangle: new Array(grid.triangles.length / 3).fill(0),
    },
    materials: [{ young_modulus: 210000, poisson_ratio: 0.3 }],
    edgeGroups: [{ edges: grid.left }, { edges: grid.right }],
    supports: [{ group: 0, ux: 0, uy: 0 }],
    loads: [{ group: 1, kind: "force", force: [100, 0] }],
  });

  test("the base model is accepted", () => {
    expect(checkPlaneLoadCase(fem, base())).toBeNull();
  });

  test("a missing thickness", async () => {
    const input = base();
    delete input.thickness;
    await expect(solve(input)).rejects.toThrow(/thickness/);
  });

  test("ν = 0.5 under plane strain", async () => {
    const input = base();
    input.materials[0].poisson_ratio = 0.5;
    await expect(solve(input)).rejects.toThrow(
      /plane strain.*0\.5|0\.5.*plane strain/,
    );
  });

  test("a degenerate triangle", async () => {
    const input = base();
    input.mesh.triangles[1] = input.mesh.triangles[2];
    await expect(solve(input)).rejects.toThrow(/triangle 0 has zero area/);
  });

  test("no supports", async () => {
    const input = base();
    input.supports = [];
    expect(checkPlaneLoadCase(fem, input)).toMatch(/no support/);
    await expect(solve(input)).rejects.toThrow(/no support/);
  });

  test("supports that leave a rigid motion free", async () => {
    const input = base();
    input.supports = [{ group: 0, ux: 0 }];
    expect(checkPlaneLoadCase(fem, input)).toMatch(/translation in v/);
  });

  test("an unknown idealisation", async () => {
    const input = base();
    input.idealisation = "axisymmetric";
    await expect(solve(input)).rejects.toThrow(/idealisation/);
  });

  test("an unknown load kind", async () => {
    const input = base();
    input.loads = [{ group: 1, kind: "moment", moment: 3 }];
    await expect(solve(input)).rejects.toThrow(/unknown load/);
  });
});
