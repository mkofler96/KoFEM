// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// In how many pieces a design's shape is. The load-path check reads whole
// elements (crates/kofem-fem/src/topology/load_path.rs). The smooth shape is drawn
// through the mean density at each node, where a member about one element thick
// fades away: the elements can be joined and the shape not.

const HEADER = 84;
const TRIANGLE = 50;

/** The closed surfaces of a binary STL that hold material: two triangles belong
 *  together where they share an edge, and a hollow's surface encloses less than
 *  nothing. */
export function piecesOf(stl: ArrayBuffer): number {
  const view = new DataView(stl);
  const count = view.getUint32(80, true);
  const parent = Array.from({ length: count }, (_, triangle) => triangle);
  const root = (triangle: number): number => {
    let at = triangle;
    while (parent[at] !== at) {
      parent[at] = parent[parent[at]];
      at = parent[at];
    }
    return at;
  };
  const corners = new Map<string, number>();
  const edges = new Map<string, number>();
  const volumes = new Float64Array(count);
  for (let triangle = 0; triangle < count; triangle++) {
    const points = [0, 1, 2].map((corner) =>
      [0, 1, 2].map((axis) =>
        view.getFloat32(
          HEADER + TRIANGLE * triangle + 12 + 12 * corner + 4 * axis,
          true,
        ),
      ),
    );
    const ids = points.map((point) => {
      const key = point.join();
      const id = corners.get(key) ?? corners.size;
      corners.set(key, id);
      return id;
    });
    ids.forEach((id, corner) => {
      const next = ids[(corner + 1) % 3];
      const key = id < next ? `${id} ${next}` : `${next} ${id}`;
      const other = edges.get(key);
      if (other === undefined) edges.set(key, triangle);
      else parent[root(triangle)] = root(other);
    });
    const [[ax, ay, az], [bx, by, bz], [cx, cy, cz]] = points;
    volumes[triangle] =
      (ax * (by * cz - bz * cy) +
        ay * (bz * cx - bx * cz) +
        az * (bx * cy - by * cx)) /
      6;
  }
  const enclosed = new Map<number, number>();
  volumes.forEach((volume, triangle) => {
    const piece = root(triangle);
    enclosed.set(piece, (enclosed.get(piece) ?? 0) + volume);
  });
  return [...enclosed.values()].filter((volume) => volume > 0).length;
}
