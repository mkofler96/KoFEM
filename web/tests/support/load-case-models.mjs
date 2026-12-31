// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Small models of every design domain and solver path, each with the loads
// of several load cases (KOF-685).

import { boxHexMesh } from "../../../examples/validation/lib/mesh.mjs";

const STEEL = [
  { id: 1, name: "Steel", young: 210000, poisson: 0.3, density: 7.85e-9 },
];

// A 60 × 10 × 10 mm cantilever of 6 cubes, 6 tets each, clamped at x = 0;
// `coupled` grips its end face by a point the loads act on.
export function beam(coupled) {
  const id = (i, j, k) => 1 + i + 7 * (j + 2 * k);
  const nodes = [];
  for (let k = 0; k <= 1; k++)
    for (let j = 0; j <= 1; j++)
      for (let i = 0; i <= 6; i++)
        nodes.push({ id: id(i, j, k), x: 10 * i, y: 10 * j, z: 10 * k });
  const elements = [];
  for (let i = 0; i < 6; i++) {
    const corner = (bits) =>
      id(i + (bits & 1), (bits >> 1) & 1, (bits >> 2) & 1);
    for (const tet of [
      [0, 1, 3, 7],
      [0, 3, 2, 7],
      [0, 2, 6, 7],
      [0, 6, 4, 7],
      [0, 4, 5, 7],
      [0, 5, 1, 7],
    ])
      elements.push({
        id: elements.length + 1,
        type: "CTETRA",
        nodeIds: tet.map(corner),
        propertyId: 1,
      });
  }
  const at = (x) => nodes.filter((n) => n.x === x).map((n) => n.id);
  const tip = at(60);
  const reference = nodes.length + 1;
  if (coupled) nodes.push({ id: reference, x: 60, y: 5, z: 5 });
  const push = (dof, value) =>
    coupled
      ? [{ nodeId: reference, dof, value }]
      : tip.map((nodeId) => ({ nodeId, dof, value: value / tip.length }));
  return {
    model: {
      nodes,
      elements,
      materials: STEEL,
      properties: [{ id: 1, materialId: 1 }],
      constraints: at(0).flatMap((nodeId) =>
        [0, 1, 2].map((dof) => ({ nodeId, dof })),
      ),
      loads: [],
      surfaceLoads: [],
      ...(coupled
        ? {
            couplings: [
              {
                name: "Coupling1",
                kind: "distributing",
                dofs: [0, 1, 2, 3, 4, 5],
                refNodeId: reference,
                faces: [{ nodeIds: tip }],
              },
            ],
          }
        : {}),
    },
    push,
  };
}

// A 100 × 100 × 2 mm steel plate of 8 × 8 cells, clamped along x = 0.
export function shell() {
  const n = 8;
  const id = (i, j) => i * (n + 1) + j + 1;
  const nodes = [];
  for (let i = 0; i <= n; i++)
    for (let j = 0; j <= n; j++)
      nodes.push({ id: id(i, j), x: 12.5 * i, y: 12.5 * j, z: 0 });
  const elements = [];
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      const [a, b, c, d] = [
        id(i, j),
        id(i + 1, j),
        id(i + 1, j + 1),
        id(i, j + 1),
      ];
      for (const nodeIds of [
        [a, b, c],
        [a, c, d],
      ])
        elements.push({
          id: elements.length + 1,
          type: "CTRIA3",
          nodeIds,
          propertyId: 1,
        });
    }
  return {
    model: {
      nodes,
      elements,
      materials: STEEL,
      properties: [{ id: 1, materialId: 1, thickness: 2 }],
      constraints: nodes
        .filter((node) => node.x === 0)
        .flatMap(({ id: nodeId }) =>
          [0, 1, 2, 3, 4, 5].map((dof) => ({ nodeId, dof })),
        ),
      loads: [],
      surfaceLoads: [],
    },
    push: (dof, value) => [{ nodeId: id(n, 0), dof, value }],
  };
}

// A 100 × 50 mm plane-stress plate of 10 mm cells, clamped along x = 0, and
// its load case with a force on one edge at the right.
export function plate(edge, force) {
  const [nx, ny, h] = [10, 5, 10];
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
      { edges: [[id(nx, edge), id(nx, edge + 1)]] },
    ],
    supports: [{ group: 0, ux: 0, uy: 0 }],
    loads: [{ group: 1, kind: "force", force }],
  };
}

// The solid beam carried on by a shell strip, which laps its last cube's
// underside. The loads act on the strip's end.
export function beamWithStrip() {
  const { model } = beam(false);
  const at = (x) =>
    model.nodes.filter((n) => n.x === x && n.z === 0).map(({ id }) => id);
  const end = [1001, 1002];
  const rows = [at(50), at(60), end];
  const facets = [0, 1].flatMap((row) => {
    const [[a, b], [c, d]] = [rows[row], rows[row + 1]];
    return [
      [a, c, d],
      [a, d, b],
    ];
  });
  return {
    model: {
      ...model,
      nodes: [
        ...model.nodes,
        { id: end[0], x: 80, y: 0, z: 0 },
        { id: end[1], x: 80, y: 10, z: 0 },
      ],
      elements: [
        ...model.elements,
        ...facets.map((nodeIds, index) => ({
          id: 501 + index,
          type: "CTRIA3",
          nodeIds,
          propertyId: 2,
        })),
      ],
      properties: [...model.properties, { id: 2, materialId: 1, thickness: 2 }],
    },
    push: (dof, value) => [{ nodeId: end[0], dof, value }],
  };
}

// Two bars of hexahedra end to end along x, 4 × 4 mm across, that touch at
// x = 10 with nodes of their own. The first is clamped at x = 0; the second is
// free along x, for the tie or the contact between them to hold.
export function bars() {
  const box = boxHexMesh(10, 4, 4, 4, 2, 2);
  const nodes = [0, 1].flatMap((bar) =>
    box.vertices.map(([x, y, z], i) => ({
      id: 1000 * bar + i,
      x: x + 10 * bar,
      y,
      z,
    })),
  );
  const at = (bar, x) =>
    nodes
      .filter((n) => n.x === x && n.id >= 1000 === (bar === 1))
      .map(({ id }) => id);
  const end = at(1, 20);
  return {
    model: {
      nodes,
      elements: [0, 1].flatMap((bar) =>
        box.hexahedra.map((hex, e) => ({
          id: 1000 * bar + e,
          type: "CHEXA",
          nodeIds: hex.map((i) => 1000 * bar + i),
          propertyId: bar + 1,
        })),
      ),
      materials: STEEL,
      properties: [
        { id: 1, materialId: 1 },
        { id: 2, materialId: 1 },
      ],
      constraints: [
        ...at(0, 0).flatMap((nodeId) =>
          [0, 1, 2].map((dof) => ({ nodeId, dof })),
        ),
        ...end.flatMap((nodeId) => [1, 2].map((dof) => ({ nodeId, dof }))),
      ],
    },
    facesA: [{ nodeIds: at(0, 10) }],
    facesB: [{ nodeIds: at(1, 10) }],
    push: (value) =>
      end.map((nodeId) => ({ nodeId, dof: 0, value: value / end.length })),
  };
}
