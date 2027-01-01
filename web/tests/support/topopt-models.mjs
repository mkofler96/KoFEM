// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Small models the topology-optimization tests build a run of, one per
// design domain, in the form the solver worker takes them.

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
// each, clamped at x = 0 with 10 kN down over the x = 1000 face.
export function beam(nx, ny, nz) {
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
  return {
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
}

// A 200 × 100 mm plane-stress plate of 10 mm cells, clamped along x = 0,
// 1 kN down at the middle of the right edge.
export function plate() {
  const [nx, ny, h] = [20, 10, 10];
  const id = (i, j) => j * (nx + 1) + i;
  const vertices = [];
  for (let j = 0; j <= ny; j++)
    for (let i = 0; i <= nx; i++) vertices.push(i * h, j * h, 0);
  const triangles = [];
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++)
      triangles.push(
        ...[id(i, j), id(i + 1, j), id(i + 1, j + 1)],
        ...[id(i, j), id(i + 1, j + 1), id(i, j + 1)],
      );
  const left = [];
  for (let j = 0; j < ny; j++) left.push([id(0, j), id(0, j + 1)]);
  const middle = ny / 2;
  return {
    idealisation: "plane_stress",
    thickness: 10,
    elementOrder: 1,
    frame: { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0], normal: [0, 0, 1] },
    mesh: {
      vertices,
      triangles,
      edgeMidpoints: [],
      materialOfTriangle: new Array(triangles.length / 3).fill(0),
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
}

// A 100 × 100 mm steel shell plate, 2 thick, of n×n cells of two facets,
// held on its boundary with a unit load down on every interior node.
export function shellPlate(n) {
  const side = 100;
  const id = (i, j) => i * (n + 1) + j + 1;
  const nodes = [];
  for (let i = 0; i <= n; i++)
    for (let j = 0; j <= n; j++)
      nodes.push({ id: id(i, j), x: (side * i) / n, y: (side * j) / n, z: 0 });
  const elements = [];
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      const corners = [id(i, j), id(i + 1, j), id(i + 1, j + 1), id(i, j + 1)];
      for (const facet of [
        [0, 1, 2],
        [0, 2, 3],
      ])
        elements.push({
          id: elements.length + 1,
          type: "CTRIA3",
          nodeIds: facet.map((corner) => corners[corner]),
          propertyId: 1,
        });
    }
  const constraints = [];
  const loads = [];
  for (let i = 0; i <= n; i++)
    for (let j = 0; j <= n; j++) {
      if (i === 0 || j === 0 || i === n || j === n)
        for (const dof of [0, 1, 2])
          constraints.push({ nodeId: id(i, j), dof });
      else loads.push({ nodeId: id(i, j), dof: 2, value: -1 });
    }
  return {
    nodes,
    elements,
    materials: [
      { id: 1, name: "Steel", young: 210000, poisson: 0.3, density: 1 },
    ],
    properties: [{ id: 1, materialId: 1, thickness: 2 }],
    constraints,
    loads,
  };
}
