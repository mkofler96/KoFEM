// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The round CAD faces of the open geometry, for the Rust module to find those a
// joint or a bolt sits on (crates/kofem-fem/src/round_faces.rs), and how the
// groups made of them name them.

import { RoundFaces } from "../wasm/fem/kofem_wasm.js";
import { cadFaceBodies } from "../store/geometrySlice";
import { useModelStore } from "../store/modelStore";
import { selectionName } from "./facePick";
import { loadFemModule } from "./femModule";
import { release } from "./solve/rustFailure.js";

/** What `read` finds among the round faces of the open geometry. */
export async function withRoundFaces<T>(
  read: (faces: RoundFaces) => T,
): Promise<T> {
  await loadFemModule();
  const { stepSurface, cadFaces } = useModelStore.getState();
  if (!stepSurface || !cadFaces)
    throw new Error("there is no geometry with CAD faces");
  const bodies = cadFaceBodies(stepSurface);
  const round = new RoundFaces();
  try {
    cadFaces.forEach((face, index) => {
      if (face.kind !== "cylinder" && face.kind !== "cone") return;
      const id = index + 1;
      const { extent } = face;
      const owners = bodies.get(id);
      if (!extent || !owners)
        throw new Error(
          `the geometry does not say where CAD face ${id} is, or on which body`,
        );
      round.add(
        id,
        face.kind === "cone",
        Float64Array.of(...extent.from, ...extent.to),
        Float64Array.from(extent.radii),
        extent.hollow,
        Uint32Array.from(owners),
      );
    });
    return read(round);
  } finally {
    release(round);
  }
}

/** Whole CAD faces as a group picks them; the mesh gives them their nodes. */
export function facePicks(ids: Iterable<number>) {
  return Array.from(ids, (cadFaceId, index) => {
    const pick = { nodeIds: [], cadFaceId };
    return {
      ...pick,
      geometry: "face" as const,
      label: selectionName("face", pick, index + 1),
    };
  });
}
