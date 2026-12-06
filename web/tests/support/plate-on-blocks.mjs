// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A thin plate (body 1, 20 × 20 × 0.5 mm) cantilevering off a thick block
// (16 × 20 × 16 mm) split at x = 2 into two bodies (2 and 3), as the app's
// store holds an all-tet model: 1-based node and element ids, CTETRA elements
// with their body as propertyId, and the boundary triangles wound outward
// with one id per box face, as Netgen's surface elements come. The block's
// bottom is clamped and the plate's free edge pulled down by 100 N in total.
//
// Marking body 1 Shell sends it through the solve-time auto-shell path
// (prepareAutoCoupledSolve): its 0.5 mm wall becomes a mid-surface shell,
// and both block halves stay solid, so the solid domain spans two bodies.
// It is the plate-on-block model of web/tests/auto-shell.spec.ts with the
// block halved.

// Kuhn's six-tet split of a grid cell (corner bit order x + 2y + 4z); every
// tet shares the diagonal 0–7, so each boundary quad splits into two
// triangles that are tet faces.
const KUHN = [
  [0, 1, 3, 7],
  [0, 3, 2, 7],
  [0, 2, 6, 7],
  [0, 6, 4, 7],
  [0, 4, 5, 7],
  [0, 5, 1, 7],
];

const PLATE = 1;
const LEFT_BLOCK = 2;
const RIGHT_BLOCK = 3;

export function plateOnBlocks() {
  const nodes = [];
  const elements = [];
  const idAt = new Map();
  // A grid of cells from (x0, y0, z0); `bodyOf(i)` names each cell column's
  // body. Bodies within one grid share their interface nodes.
  const addGrid = (origin, counts, steps, bodyOf) => {
    const [x0, y0, z0] = origin;
    const [nx, ny, nz] = counts;
    const [dx, dy, dz] = steps;
    // The plate's nodes stay apart from the block's: the two touch only
    // through duplicated nodes, so only the coupling joins them.
    const prefix = `${bodyOf(0) === PLATE ? "p" : "b"}:`;
    const node = (i, j, k) => {
      const key = `${prefix}${i},${j},${k}`;
      let id = idAt.get(key);
      if (id === undefined) {
        id = nodes.length + 1;
        idAt.set(key, id);
        nodes.push({ id, x: x0 + i * dx, y: y0 + j * dy, z: z0 + k * dz });
      }
      return id;
    };
    for (let k = 0; k < nz; k++)
      for (let j = 0; j < ny; j++)
        for (let i = 0; i < nx; i++) {
          const corner = [];
          for (let bit = 0; bit < 8; bit++)
            corner.push(
              node(i + (bit & 1), j + ((bit >> 1) & 1), k + (bit >> 2)),
            );
          for (const tet of KUHN)
            elements.push({
              id: elements.length + 1,
              type: "CTETRA",
              nodeIds: tet.map((c) => corner[c]),
              propertyId: bodyOf(i),
            });
        }
  };

  // The plate, z ∈ [0, 0.5]: one 0.5 mm wall pair.
  addGrid([0, 0, 0], [4, 4, 1], [5, 5, 0.5], () => PLATE);
  // The block under the plate's x ∈ [-6, 10], z ∈ [-16, 0]; its cell columns
  // left of x = 2 are body 2, the rest body 3. Every opposite-face gap is
  // well above the wall threshold, so both stay solid.
  addGrid([-6, 0, -16], [4, 4, 4], [4, 5, 4], (i) =>
    i < 2 ? LEFT_BLOCK : RIGHT_BLOCK,
  );

  const { surfaceTriangles, surfaceFaceIds } = boundaryFaces(nodes, elements);

  const constraints = nodes
    .filter((n) => Math.abs(n.z + 16) < 1e-9)
    .flatMap((n) => [0, 1, 2].map((dof) => ({ nodeId: n.id, dof })));
  const tip = nodes.filter(
    (n) => Math.abs(n.x - 20) < 1e-9 && Math.abs(n.z - 0.5) < 1e-9,
  );
  const loads = tip.map((n) => ({
    nodeId: n.id,
    dof: 2,
    value: -100 / tip.length,
  }));
  return {
    nodes,
    elements,
    constraints,
    loads,
    surfaceLoads: [],
    couplings: [],
    tieGroups: [],
    surfaceTriangles,
    surfaceFaceIds,
    tip: tip.map((n) => n.id),
  };
}

// The faces used by exactly one tet, wound outward, with one id per box
// plane of each body's grid (the face ids a CAD import would give).
function boundaryFaces(nodes, elements) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const once = new Map();
  for (const element of elements)
    for (const [a, b, c, opposite] of [
      [0, 1, 2, 3],
      [0, 1, 3, 2],
      [0, 2, 3, 1],
      [1, 2, 3, 0],
    ]) {
      const triangle = [a, b, c].map((k) => element.nodeIds[k]);
      const key = [...triangle].sort((x, y) => x - y).join(",");
      if (once.has(key)) once.delete(key);
      else
        once.set(key, {
          triangle,
          opposite: element.nodeIds[opposite],
          plate: element.propertyId === PLATE,
        });
    }
  const planes = [];
  const planeId = (plate, axis, at) => {
    let index = planes.findIndex(
      (p) => p.plate === plate && p.axis === axis && p.at === at,
    );
    if (index < 0) index = planes.push({ plate, axis, at }) - 1;
    return index + 1;
  };
  const surfaceTriangles = [];
  const surfaceFaceIds = [];
  for (const { triangle, opposite, plate } of once.values()) {
    const [p, q, r, o] = [...triangle, opposite].map((id) => byId.get(id));
    const edgePQ = [q.x - p.x, q.y - p.y, q.z - p.z];
    const edgePR = [r.x - p.x, r.y - p.y, r.z - p.z];
    const normal = [
      edgePQ[1] * edgePR[2] - edgePQ[2] * edgePR[1],
      edgePQ[2] * edgePR[0] - edgePQ[0] * edgePR[2],
      edgePQ[0] * edgePR[1] - edgePQ[1] * edgePR[0],
    ];
    const inward =
      normal[0] * (o.x - p.x) +
        normal[1] * (o.y - p.y) +
        normal[2] * (o.z - p.z) >
      0;
    surfaceTriangles.push(
      inward ? [triangle[0], triangle[2], triangle[1]] : triangle,
    );
    const axis = ["x", "y", "z"].find((name) =>
      [q, r].every((point) => Math.abs(point[name] - p[name]) < 1e-9),
    );
    surfaceFaceIds.push(planeId(plate, axis, p[axis]));
  }
  return { surfaceTriangles, surfaceFaceIds };
}
