// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A cantilever plate (200 × 40 × 4 mm, z ∈ [−2, 2]) as the app's store holds
// an all-tet model: clamped at x = 0 and pulled down at x = 200 by 100 N.
// Its one body is marked Shell, so the whole plate is solved on its
// mid-surface z = 0. Poisson's ratio is 0, so beam theory is its exact
// Kirchhoff plate solution. Another width deflects in inverse proportion.

export const PLATE = {
  length: 200,
  width: 40,
  thickness: 4,
  force: 100,
  young: 210000,
};

// Euler–Bernoulli: the tip deflection F·L³/(3·E·I) and slope F·L²/(2·E·I).
const inertia = (PLATE.width * PLATE.thickness ** 3) / 12;
export const TIP_DEFLECTION =
  (PLATE.force * PLATE.length ** 3) / (3 * PLATE.young * inertia);
export const TIP_SLOPE =
  (PLATE.force * PLATE.length ** 2) / (2 * PLATE.young * inertia);

// Kuhn's six-tet split of a grid cell (corner bit order x + 2y + 4z).
const KUHN = [
  [0, 1, 3, 7],
  [0, 3, 2, 7],
  [0, 2, 6, 7],
  [0, 6, 4, 7],
  [0, 4, 5, 7],
  [0, 5, 1, 7],
];
const CELLS = [20, 2, 1];

export function cantileverPlate(width = PLATE.width) {
  const size = [PLATE.length, width, PLATE.thickness];
  const nodes = [];
  const idOf = (i, j, k) => 1 + i + (CELLS[0] + 1) * (j + (CELLS[1] + 1) * k);
  for (let k = 0; k <= CELLS[2]; k++)
    for (let j = 0; j <= CELLS[1]; j++)
      for (let i = 0; i <= CELLS[0]; i++)
        nodes.push({
          id: idOf(i, j, k),
          x: (size[0] * i) / CELLS[0],
          y: (size[1] * j) / CELLS[1],
          z: (size[2] * k) / CELLS[2] - size[2] / 2,
        });
  const elements = [];
  for (let k = 0; k < CELLS[2]; k++)
    for (let j = 0; j < CELLS[1]; j++)
      for (let i = 0; i < CELLS[0]; i++)
        for (const tet of KUHN)
          elements.push({
            id: elements.length + 1,
            type: "CTETRA",
            nodeIds: tet.map((bits) =>
              idOf(i + (bits & 1), j + ((bits >> 1) & 1), k + (bits >> 2)),
            ),
            propertyId: 1,
          });
  const { surfaceTriangles, surfaceFaceIds } = boundary(nodes, elements, [
    ["x", 0],
    ["x", size[0]],
    ["y", 0],
    ["y", size[1]],
    ["z", -size[2] / 2],
    ["z", size[2] / 2],
  ]);
  // The tip force lumped as the trapezoidal rule does, on the top face.
  const tip = nodes.filter((n) => n.x === size[0] && n.z > 0);
  const share = (n) => (n.y === 0 || n.y === size[1] ? 0.5 : 1) / CELLS[1];
  return {
    kind: "volume",
    nodes,
    elements,
    materials: [
      {
        id: 1,
        name: "steel",
        young: PLATE.young,
        poisson: 0,
        density: 7.85e-9,
      },
    ],
    properties: [{ id: 1, materialId: 1, discretization: "shell" }],
    constraints: nodes
      .filter((n) => n.x === 0)
      .flatMap((n) => [0, 1, 2].map((dof) => ({ nodeId: n.id, dof }))),
    loads: tip.map((n) => ({
      nodeId: n.id,
      dof: 2,
      value: -PLATE.force * share(n),
    })),
    surfaceLoads: [],
    couplings: [],
    tieGroups: [],
    surfaceTriangles,
    surfaceFaceIds,
  };
}

// The faces one tet uses, wound outward, with the 1-based index of the plane
// each lies on as its CAD face id.
function boundary(nodes, elements, planes) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const once = new Map();
  for (const { nodeIds } of elements)
    for (const [a, b, c, opposite] of [
      [0, 1, 2, 3],
      [0, 1, 3, 2],
      [0, 2, 3, 1],
      [1, 2, 3, 0],
    ]) {
      const triangle = [nodeIds[a], nodeIds[b], nodeIds[c]];
      const key = [...triangle].sort((x, y) => x - y).join(",");
      if (once.has(key)) once.delete(key);
      else once.set(key, [...triangle, nodeIds[opposite]]);
    }
  const surfaceTriangles = [];
  const surfaceFaceIds = [];
  for (const ids of once.values()) {
    const [p, q, r, o] = ids.map((id) => byId.get(id));
    const from = (n) => [n.x - p.x, n.y - p.y, n.z - p.z];
    const [u, v, w] = [from(q), from(r), from(o)];
    const volume =
      (u[1] * v[2] - u[2] * v[1]) * w[0] +
      (u[2] * v[0] - u[0] * v[2]) * w[1] +
      (u[0] * v[1] - u[1] * v[0]) * w[2];
    surfaceTriangles.push(
      volume > 0 ? [ids[0], ids[2], ids[1]] : ids.slice(0, 3),
    );
    surfaceFaceIds.push(
      1 +
        planes.findIndex(([axis, at]) =>
          [p, q, r].every((n) => Math.abs(n[axis] - at) < 1e-9),
        ),
    );
  }
  return { surfaceTriangles, surfaceFaceIds };
}
