// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A beam that ends on a thin plate is too soft there (KOF-684). What counts
// as thin, and why, is in crates/kofem-fem/src/beam/plate_behind.rs; this
// hands it each joint of the model and words the warning.

import { plateBehindBeam } from "../../wasm/fem/kofem_wasm.js";
import type { SolveSource } from "./payload.js";
import { buildVertexIndexer } from "../solveMeshPacking.js";
import { formatNumber } from "../../i18n/numbers.js";
import { intlTag, tr } from "../../i18n/useLocale.js";
import { beamMessages } from "../../i18n/messages/beams.js";

export interface BeamPlateFinding {
  bodyId: number;
  /** How thick the plate is, in mm. */
  thickness: number;
  /** How much of the beam next to the plate to keep solid, in mm. */
  keepSolid: number;
}

export type BeamPlateInput = Pick<
  SolveSource,
  | "nodes"
  | "elements"
  | "properties"
  | "constraints"
  | "surfaceTriangles"
  | "surfaceFaceIds"
>;

/** The beams that end on a thin plate, each with the thinnest it ends on.
 *  Needs the Rust module loaded. */
export function beamPlateFindings(input: BeamPlateInput): BeamPlateFinding[] {
  const { nodes, surfaceTriangles, surfaceFaceIds } = input;
  const beams = input.properties.flatMap(({ id, beamBody }) =>
    beamBody === undefined ? [] : [{ id, beam: beamBody }],
  );
  // A mesh without its CAD faces is refused by the route.
  if (beams.length === 0 || !surfaceTriangles || !surfaceFaceIds) return [];
  const vid = buildVertexIndexer(nodes);
  const points = Float64Array.from(nodes.flatMap(({ x, y, z }) => [x, y, z]));
  const tets = Uint32Array.from(
    input.elements
      .filter((element) => element.type === "CTETRA")
      .flatMap((element) => element.nodeIds.map((id) => vid(id, "element"))),
  );
  const fixedDofs = Uint32Array.from(
    input.constraints
      .filter(({ dof }) => dof < 3)
      .map(({ nodeId, dof }) => 3 * vid(nodeId, "support") + dof),
  );
  return beams.flatMap(({ id, beam }) => {
    const ends = [
      { face: beam.startFace, inward: beam.direction.map((part) => -part) },
      { face: beam.endFace, inward: beam.direction },
    ];
    const plates = ends.flatMap(({ face, inward }) => {
      const triangles = surfaceTriangles.filter(
        (_, k) => surfaceFaceIds[k] === face,
      );
      // A free end, with no solid to join.
      if (triangles.length === 0) return [];
      const thickness = plateBehindBeam(
        points,
        tets,
        Uint32Array.from(
          triangles.flatMap((corners) =>
            corners.map((node) => vid(node, "beam joint")),
          ),
        ),
        Float64Array.from(inward),
        beam.sectionSize,
        fixedDofs,
      );
      return thickness === undefined ? [] : [thickness];
    });
    return plates.length === 0
      ? []
      : [
          {
            bodyId: id,
            thickness: Math.min(...plates),
            keepSolid: beam.sectionSize / 2,
          },
        ];
  });
}

export function beamPlateWarning({
  bodyId,
  thickness,
  keepSolid,
}: BeamPlateFinding): { message: string; detail: string } {
  const text = tr(beamMessages);
  const number = (value: number) =>
    formatNumber(value, intlTag(), { maximumFractionDigits: 1 });
  // Rounded up, so that a piece of the length shown is long enough; the
  // engine's own round-off is not.
  const length = Math.ceil(10 * keepSolid - 1e-3) / 10;
  return {
    message: text.onPlate(bodyId, number(thickness), number(length)),
    detail: text.onPlateDetail,
  };
}
