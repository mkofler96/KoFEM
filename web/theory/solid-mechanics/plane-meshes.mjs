// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The structured 2D meshes of the plane stress and plane strain article: the
// quarter_annulus and rectangle fixtures of the Rust solver's tests
// (crates/kofem-fem/tests/plane_support), shared by the evidence program that
// solves them and the figure that draws them. Points are (u, v) in mm; node
// (i, j) of an (nx + 1)-wide grid is j·(nx + 1) + i.

const range = (count) => Array.from({ length: count }, (_, k) => k);

// Two triangles per cell of an (nx + 1)-wide node grid: diagonals alternate
// cell by cell so the mesh has no preferred direction, or every cell is cut
// along the same diagonal.
function splitCells(nx, ny, diagonals) {
  const id = (i, j) => j * (nx + 1) + i;
  const triangles = [];
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const [lowLeft, lowRight] = [id(i, j), id(i + 1, j)];
      const [highRight, highLeft] = [id(i + 1, j + 1), id(i, j + 1)];
      triangles.push(
        ...(diagonals === "uniform" || (i + j) % 2 === 0
          ? [lowLeft, lowRight, highRight, lowLeft, highRight, highLeft]
          : [lowLeft, lowRight, highLeft, lowRight, highRight, highLeft]),
      );
    }
  return triangles;
}

function vertexFinder(points) {
  return ([u, v]) => {
    const index = points.findIndex(
      (p) => Math.abs(p[0] - u) < 1e-9 && Math.abs(p[1] - v) < 1e-9,
    );
    if (index < 0) throw new Error(`No vertex at (${u}, ${v})`);
    return index;
  };
}

/** Quarter annulus a ≤ r ≤ b, 0 ≤ θ ≤ 90°, of `radial` × `around` cells,
 *  graded geometrically towards r = a: the outermost cell is `grading`
 *  times the innermost (1 for uniform cells). `rings[j]` lists the nodes of
 *  radius index j by angle. `curvePoints` gives each edge of the two arcs
 *  the point of its circle halfway between its ends, where the app places a
 *  quadratic triangle's mid-side node on a curved CAD edge (KOF-635). */
export function quarterAnnulus(inner, outer, radial, around, grading) {
  if (!(grading > 0))
    throw new Error(`grading must be positive, got ${grading}`);
  const ratio = grading ** (1 / Math.max(radial - 1, 1));
  const first =
    Math.abs(ratio - 1) < 1e-12
      ? (outer - inner) / radial
      : ((outer - inner) * (ratio - 1)) / (ratio ** radial - 1);
  const radii = [inner];
  for (let k = 0; k < radial; k++) radii.push(radii[k] + first * ratio ** k);
  radii[radial] = outer;
  const rings = radii.map((radius) =>
    range(around + 1).map((i) => {
      const angle = ((Math.PI / 2) * i) / around;
      return [radius * Math.cos(angle), radius * Math.sin(angle)];
    }),
  );
  const points = rings.flat();
  const id = (i, j) => j * (around + 1) + i;
  return {
    points,
    rings,
    triangles: splitCells(around, radial, "alternating"),
    // θ = 0 (y = 0), θ = 90° (x = 0), the bore and the outer arc.
    theta0: range(radial).map((j) => [id(0, j), id(0, j + 1)]),
    theta90: range(radial).map((j) => [id(around, j), id(around, j + 1)]),
    inner: range(around).map((i) => [id(i, 0), id(i + 1, 0)]),
    outerArc: range(around).map((i) => [id(i, radial), id(i + 1, radial)]),
    curvePoints: [
      [inner, 0],
      [outer, radial],
    ].flatMap(([radius, j]) =>
      range(around).map((i) => {
        const angle = ((Math.PI / 2) * (i + 0.5)) / around;
        return {
          a: id(i, j),
          b: id(i + 1, j),
          point: [radius * Math.cos(angle), radius * Math.sin(angle)],
        };
      }),
    ),
    vertexAt: vertexFinder(points),
  };
}

/** A `width` × `height` rectangle from (0, 0) of nx × ny cells, cut with
 *  "alternating" or "uniform" diagonals; `tip` is the node at mid-height of
 *  the edge u = width. */
export function rectangle(nx, ny, width, height, diagonals) {
  const points = range(ny + 1).flatMap((j) =>
    range(nx + 1).map((i) => [(width * i) / nx, (height * j) / ny]),
  );
  const id = (i, j) => j * (nx + 1) + i;
  return {
    points,
    triangles: splitCells(nx, ny, diagonals),
    left: range(ny).map((j) => [id(0, j), id(0, j + 1)]),
    right: range(ny).map((j) => [id(nx, j), id(nx, j + 1)]),
    tip: id(nx, Math.floor(ny / 2)),
    curvePoints: [],
  };
}
