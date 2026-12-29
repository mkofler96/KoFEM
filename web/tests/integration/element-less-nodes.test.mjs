// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A coupling's reference point is a node of the model that no element uses
// (couplingSlice appends it to `nodes`). The stress recovered at the nodes has
// no value there (KOF-565): no element corner sits on it, and every reading of the
// plotted field (the legend range, the min/max probes, the peak location, the
// percentiles, the report's numbers, the safety factor, the hand check) leaves
// the node out. A 0 there pulled an all-compressive σ3 legend's maximum up to 0.

import { beforeAll, describe, expect, test } from "bun:test";
import { loadFem } from "../support/wasm.mjs";
import {
  computeResultRange,
  DEFAULT_AVERAGING,
  nodeExtremes,
  plottedField,
} from "../../src/lib/resultField.ts";
import { fieldExtremes } from "../../src/lib/resultProbe.ts";
import {
  fieldPeakLocation,
  fieldPercentiles,
  packElements,
} from "../../src/lib/resultStatistics.ts";
import { safetyFactors } from "../../src/lib/safetyFactor.ts";
import { evaluateHandCheck } from "../../src/lib/handCheck.ts";
import { reportStats } from "../../src/wasm/fem/kofem_wasm.js";

beforeAll(async () => {
  await loadFem();
});

// A 2 × 1 × 1 mm column of two unit cubes along x, each split into six
// tetrahedra around its diagonal, and the reference point of a coupling on
// the x = 2 face at x = 3, appended as the last node the way couplingSlice
// appends it.
function column() {
  const id = (i, j, k) => 1 + i * 4 + j * 2 + k;
  const nodes = [];
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 2; j++)
      for (let k = 0; k < 2; k++)
        nodes.push({ id: id(i, j, k), x: i, y: j, z: k });
  const paths = [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ];
  const elements = [];
  for (let cube = 0; cube < 2; cube++)
    for (const path of paths) {
      const at = [cube, 0, 0];
      const nodeIds = [id(...at)];
      for (const axis of path) {
        at[axis] += 1;
        nodeIds.push(id(...at));
      }
      elements.push({
        id: elements.length + 1,
        type: "CTETRA",
        nodeIds,
        propertyId: 1,
      });
    }
  const reference = { id: nodes.length + 1, x: 3, y: 0.5, z: 0.5 };
  nodes.push(reference);
  const endFace = nodes.filter((n) => n.x === 2).map((n) => n.id);
  return { nodes, elements, reference, endFace };
}

const { nodes, elements, reference, endFace } = column();
const properties = [{ id: 1, name: "Column", materialId: 1 }];
const materials = [
  { id: 1, name: "Steel", young: 210000, poisson: 0.3, yieldStrength: 250 },
];
const position = new Map(nodes.map((n) => [n.id, n]));

// An all-compressive uniaxial stress, σxx = −(20 + 5x + y) MPa at each
// element corner, so σ3 = σxx: from −31 MPa up to −20 MPa, never 0. The von
// Mises stress per element is its magnitude at the centroid, 20 to 31 MPa.
const sigma = (n) => -(20 + 5 * n.x + n.y);
const corners = Float64Array.from(
  elements.flatMap((e) =>
    e.nodeIds.flatMap((nid) => [sigma(position.get(nid)), 0, 0, 0, 0, 0]),
  ),
);
const vonMises = Float64Array.from(elements, (e) => {
  const centroid = e.nodeIds
    .map((nid) => position.get(nid))
    .reduce((sum, n) => ({ x: sum.x + n.x / 4, y: sum.y + n.y / 4, z: 0 }), {
      x: 0,
      y: 0,
      z: 0,
    });
  return -sigma(centroid);
});
const result = {
  displacements: new Float64Array(3 * nodes.length),
  vonMises,
  stress: { top: corners, middle: corners, bottom: corners },
};
const model = {
  nodes,
  elements,
  properties,
  result,
  surfaceTriangles: [],
  surfaceFaceIds: null,
};
const referenceIndex = nodes.length - 1;
const averaging = DEFAULT_AVERAGING;

// The plotted field's largest value at each node, as the report and the peak
// location read it.
function nodalMax(field, someResult = result) {
  return nodeExtremes(
    plottedField(
      someResult,
      field,
      nodes,
      elements,
      properties,
      "middle",
      averaging,
    ),
    nodes,
    elements,
    "max",
  );
}

describe("a coupling's reference point in the plotted field", () => {
  test("has no recovered stress", () => {
    for (const field of ["Min principal stress σ3", "Von Mises stress"]) {
      const values = nodalMax(field);
      expect(Number.isNaN(values[referenceIndex])).toBe(true);
      for (let i = 0; i < referenceIndex; i++)
        expect(Number.isFinite(values[i])).toBe(true);
    }
  });

  test("leaves an all-compressive σ3 legend at the field's real maximum", () => {
    const range = computeResultRange(
      result,
      "Min principal stress σ3",
      nodes,
      elements,
      properties,
      "middle",
      averaging,
    );
    expect(range.max).toBeCloseTo(-20, 9);
    expect(range.min).toBeCloseTo(-31, 9);
  });

  test("leaves the von Mises legend minimum at the field's real minimum", () => {
    const range = computeResultRange(
      result,
      "Von Mises stress",
      nodes,
      elements,
      properties,
      "middle",
      averaging,
    );
    expect(range.min).toBeCloseTo(20, 9);
    expect(range.max).toBeCloseTo(31, 9);
  });

  test("is not where the min/max probes land", () => {
    const { min, max } = fieldExtremes(
      model,
      "Min principal stress σ3",
      "middle",
      averaging,
    );
    expect(max.nodeId).not.toBe(reference.id);
    expect(max.value).toBeCloseTo(-20, 9);
    expect(min.value).toBeCloseTo(-31, 9);
  });

  test("is not where the peak location lands", () => {
    // The peak of σ3 itself, the least compressive node: with a 0 at the
    // reference point it was the reference point.
    const sigma3 = nodalMax("Min principal stress σ3");
    const peak = fieldPeakLocation(
      sigma3,
      nodes,
      elements,
      [],
      [],
      [
        {
          name: "Coupling1",
          refNodeId: reference.id,
          faces: [{ nodeIds: endFace }],
        },
      ],
    );
    expect(peak.nodeId).not.toBe(reference.id);
    expect(peak.value).toBeCloseTo(-20, 9);
  });

  test("is left out of the percentiles, the report and the safety factor", () => {
    const field = plottedField(
      result,
      "Von Mises stress",
      nodes,
      elements,
      properties,
      "middle",
      averaging,
    );
    const vm = nodeExtremes(field, nodes, elements, "max");
    const used = Array.from(vm).slice(0, referenceIndex);
    const usedMax = Math.max(...used);
    const [p100] = fieldPercentiles(field, nodes, elements, properties, [1]);
    expect(p100).toBeCloseTo(usedMax, 12);
    const packed = packElements(nodes, elements, properties);
    const [maxDisplacement, , maxVonMises, p99VonMises] = reportStats(
      result.displacements,
      vm,
      packed.points,
      packed.tets,
      packed.tetNodes,
      packed.hexes,
      packed.shells,
      packed.thicknesses,
    );
    expect(maxDisplacement).toBe(0);
    expect(maxVonMises).toBeCloseTo(usedMax, 12);
    const sorted = [...used].sort((a, b) => a - b);
    const rank = 0.99 * (sorted.length - 1);
    const below = Math.floor(rank);
    const p99 =
      sorted[below] + (rank - below) * (sorted[below + 1] - sorted[below]);
    expect(p99VonMises).toBeCloseTo(p99, 12);
    const [row] = safetyFactors(
      result,
      nodes,
      elements,
      properties,
      materials,
      averaging,
    );
    expect(row.maxVonMises).toBeCloseTo(usedMax, 12);
  });

  test("is left out of a hand check's peak stress over the model", () => {
    const outcome = evaluateHandCheck(
      {
        quantity: "Peak von Mises stress",
        formula: "σ = F/A",
        reference: 31,
        unit: "MPa",
        probe: { kind: "stress", field: "vonMises", stat: "max" },
        assumes: { loads: [], supports: [], young: 210000, poisson: 0.3 },
      },
      {
        ...model,
        loadGroups: [],
        bcGroups: [],
        acceleration: null,
        materials,
        averaging,
      },
    );
    expect(outcome.kind).toBe("compare");
    expect(outcome.fe).toBeCloseTo(31, 9);
  });

  test("is the only node a plotted field may leave without a value", () => {
    // A NaN at a node an element uses is a broken result, not a node without
    // a value: the field is refused where it is built, so no reader skips it.
    const broken = Float64Array.from(result.displacements);
    broken[0] = NaN;
    expect(() =>
      plottedField(
        { ...result, displacements: broken },
        "Displacement (magnitude)",
        nodes,
        elements,
        properties,
        "middle",
        averaging,
      ),
    ).toThrow(/node 1/);
  });
});
