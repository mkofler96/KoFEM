// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A design's 3D file as bodies to draw. STEP goes through occt-import-js,
// which keeps each part's name and colour; KoFEM's own engine reads neither.

import type { Occt } from "occt-import-js";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";
import type { ModelFormat } from "./contract";

export interface ModelBody {
  /** The part's name in the file; an STL has none. */
  name: string | null;
  /** Linear RGB, 0 to 1. */
  color: [number, number, number] | null;
  positions: Float32Array;
  normals: Float32Array | null;
  indices: Uint32Array | null;
}

function readStep(bytes: Uint8Array, occt: Occt): ModelBody[] {
  const { success, meshes } = occt.ReadStepFile(bytes, {
    linearUnit: "millimeter",
  });
  if (!success) throw new Error("The STEP file could not be read");
  return meshes.map(({ name, color, attributes, index }) => ({
    name: name === "" ? null : name,
    color: color === undefined ? null : color,
    positions: new Float32Array(attributes.position.array),
    normals: attributes.normal
      ? new Float32Array(attributes.normal.array)
      : null,
    indices: new Uint32Array(index.array),
  }));
}

function readStl(bytes: Uint8Array): ModelBody[] {
  const geometry = new STLLoader().parse(bytes.slice().buffer);
  return [
    {
      name: null,
      color: null,
      positions: new Float32Array(geometry.getAttribute("position").array),
      normals: new Float32Array(geometry.getAttribute("normal").array),
      indices: null,
    },
  ];
}

/** Reads `bytes`; `occt` is needed for STEP only. */
export function readModel(
  bytes: Uint8Array,
  format: ModelFormat,
  occt: Occt | null,
): ModelBody[] {
  if (format === "step" && occt === null)
    throw new Error("Reading STEP needs occt-import-js");
  const bodies =
    format === "step" && occt ? readStep(bytes, occt) : readStl(bytes);
  if (bodies.every((body) => body.positions.length === 0))
    throw new Error("The file holds no solid or surface to show");
  return bodies;
}
