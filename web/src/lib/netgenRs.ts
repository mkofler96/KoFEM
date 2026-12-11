// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Meshing with netgen-rs, the Rust port of Netgen
// (https://github.com/mkofler96/netgen-rs). netgen-rs reads the STEP file
// itself and meshes it with the parameters the engine's C++ Netgen gets; its
// faces are numbered as OCCT's through the STEP face each was read from
// (crates/kofem-netgen). The result has the engine's FemMesh form, so the
// worker stores it as it stores the engine's.
//
// The module is a separate download of its own (crates/kofem-netgen-wasm,
// built into src/wasm/fem/netgen), loaded only when a mesh asks for netgen-rs.

import type { FemMesh, KofemModule } from "../wasm/pkg/kofem_wasm.js";
import type { VolumeMeshPayload } from "../workers/solverTypes.js";
import { NETGEN_OPTIONS } from "./engineOptions.js";

export type Mesher = "netgen" | "netgen-rs";

// What a mesh request asks that netgen-rs does not do yet, or null when it
// can mesh the request. Bodies of an assembly are refused in Rust, which
// reads the file.
export function netgenRsRefusal(payload: VolumeMeshPayload): string | null {
  if (payload.format !== "step")
    return "netgen-rs meshes STEP files only; this part is not one.";
  if ((payload.shellBodyIds ?? []).length > 0)
    return "netgen-rs does not mesh bodies marked Shell yet.";
  if ((payload.beamBodies ?? []).length > 0)
    return "netgen-rs does not mesh bodies set to Beam yet.";
  if ((payload.suppressedBodyIds ?? []).length > 0)
    return "netgen-rs meshes parts of one solid only, so no body can be suppressed.";
  if ((payload.faceMaxSizes ?? []).length > 0)
    return "netgen-rs does not take face refinements yet.";
  const max = payload.maxElementSize;
  if ((payload.solidMaxSizes ?? []).some((size) => size !== max))
    return "netgen-rs does not take a body size of its own yet.";
  return null;
}

type NetgenRsModule = typeof import("../wasm/fem/netgen/kofem_netgen_wasm.js");

/**
 * `load`, run once and its result kept. A failure, of the download or of the
 * instantiation, is not kept: the next call loads again.
 */
export function loadOnce<T>(load: () => Promise<T>): () => Promise<T> {
  let loading: Promise<T> | undefined;
  return () => {
    loading ??= load().catch((error: unknown) => {
      loading = undefined;
      throw error;
    });
    return loading;
  };
}

export const loadNetgenRs = loadOnce<NetgenRsModule>(async () => {
  const module = await import("../wasm/fem/netgen/kofem_netgen_wasm.js");
  await module.default();
  return module;
});

// The volume mesh of the STEP part `engine` has loaded, from its bytes
// `step`, at the global sizes, numbered as the engine numbers the faces.
export function meshWithNetgenRs(
  netgen: NetgenRsModule,
  engine: KofemModule,
  step: Uint8Array,
  maxSize: number,
  minSize: number,
): FemMesh {
  const occtFaces = Uint32Array.from(engine.face_step_entities());
  const options = new netgen.NetgenRsOptions(
    maxSize,
    minSize,
    NETGEN_OPTIONS.grading,
    NETGEN_OPTIONS.elementsperedge,
    NETGEN_OPTIONS.elementspercurve,
    NETGEN_OPTIONS.optsteps_2d,
    NETGEN_OPTIONS.optsteps_3d,
  );
  try {
    const mesh = netgen.meshStepNetgenRs(step, occtFaces, options);
    try {
      return {
        vertices: mesh.vertices,
        tetrahedra: mesh.tetrahedra,
        bodyIds: mesh.bodyIds,
        surfaceTriangles: mesh.surfaceTriangles,
        surfaceFaceIds: mesh.surfaceFaceIds,
      };
    } finally {
      mesh.free();
    }
  } finally {
    options.free();
  }
}
