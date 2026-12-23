// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// One volume-mesh request to the worker, from validated element sizes: the
// Mesh panel (hooks/useMesh) and the mesh refinement study
// (hooks/useRefinementStudy) both mesh through here, so a study level meshes
// exactly as the Mesh button would at the same sizes.

import { formatExact, parseStored } from "../i18n/numbers";
import type { MeshOverlap, ShellRoute } from "../wasm/pkg/kofem_wasm";
import type { MidSurfaceLinks } from "./cadShell";
import {
  isCadBody,
  withoutMeshDerivations,
  type Element,
  type GeometryFormat,
  type FaceSize,
  type MeshSizes,
  type Node,
  type Property,
} from "../store/geometrySlice";
import { restartWorker, sendToWorker } from "../workers/sharedWorker";
import type { LogChannel } from "../hooks/useWorkerLogs";
import { WorkerResetError } from "./workerError";
import {
  parseElementSize,
  regionMaxSizes,
  solidMaxSizes,
  solidName,
} from "./regions";
import { parseFaceSizes } from "./faceSizes";
import { intlTag, tr } from "../i18n/useLocale";
import { meshMessages } from "../i18n/messages/mesh";
import type { ModelState } from "../store/modelStore";
import type { PlaneBasis, PlaneBasisMesh } from "./planeBasis";
import { removedInterfaceIds, type BodyInterface } from "./interfaces";
import { separateBodies } from "./interfaceSplit";
import { loadFemModule } from "./femModule";
import { sharedFacesOf, type BeamBody } from "./beamBodies";
import { beamMessages } from "../i18n/messages/beams";
import { isFeatureEnabled } from "./featureFlags";

// The Mesh settings as typed (the global max and min, each region's own max
// and the face sizes), validated into sizes a mesh request takes. Throws with
// the message the user sees for the first invalid one.
export function parseMeshSizes(
  maxElementSize: string,
  minElementSize: string,
  properties: Property[],
  faceSizes: FaceSize[],
): MeshSizes {
  const max = parseElementSize(maxElementSize);
  const min = parseStored(minElementSize);
  if (max === null)
    throw new Error(tr(meshMessages).maxSizeInvalid(maxElementSize));
  if (!Number.isFinite(min) || min < 0)
    throw new Error(tr(meshMessages).minSizeInvalid(minElementSize));
  if (min > max)
    throw new Error(
      tr(meshMessages).minExceedsMax(
        formatExact(min, intlTag()),
        formatExact(max, intlTag()),
      ),
    );
  // Regions with a size of their own (KOF-257). The min size stays global —
  // Netgen has one — so no region may go below it.
  const regions = regionMaxSizes(properties);
  for (const [id, size] of regions)
    if (min > size)
      throw new Error(
        tr(meshMessages).minExceedsRegionMax(
          min,
          solidName(properties, id),
          size,
        ),
      );
  return {
    max,
    min,
    regions: Object.fromEntries(regions),
    faces: parseFaceSizes(faceSizes, min),
  };
}

export interface VolumeMeshInput {
  stepBytes: Uint8Array;
  geometryFormat: GeometryFormat;
  properties: Property[];
  // The body-to-body interfaces: the removed ones are opened in the mesh.
  interfaces: BodyInterface[] | null;
  // Validated sizes: max > 0, 0 ≤ min ≤ every max, region sizes keyed by CAD
  // solid id, face sizes by CAD face id.
  sizes: MeshSizes;
  // The log of the run that meshes: the Mesh button's, or a study's.
  log: LogChannel;
}

export interface VolumeMesh {
  nodes: Node[];
  elements: Element[];
  // Present when the mesh idealised bodies as shells (#397).
  properties?: Property[];
  surfaceTriangles: [number, number, number][] | null;
  surfaceFaceIds: number[] | null;
  // The bodies the request left out as suppressed.
  suppressedBodyIds: number[];
  // The interfaces that were removed at request time, opened in the mesh.
  removedInterfaceIds: number[];
  // One route per body marked Shell, and the links of the CAD mid-surface
  // when a Shell body took that path (KOF-498).
  shellRoutes: ShellRoute[];
  midSurfaceLinks: MidSurfaceLinks | null;
}

export type VolumeMeshReply =
  | { kind: "mesh"; mesh: VolumeMesh }
  | { kind: "overlaps"; overlaps: MeshOverlap[] };

const isBeamBody = (p: Property): boolean =>
  isCadBody(p) && p.discretization === "beam" && !p.suppressed;

// Mesh the geometry at `sizes`. Restarts the worker after Netgen ran, on a mesh,
// an overlap refusal or a failure: Netgen's Ng_Init() installs global C++
// state in the engine module, and later engine calls get a clean instance. A
// failed mesh must not be retried in the same module either: one that ran out
// of memory leaks the Netgen mesh and OCC geometry, and every retry there
// fails, ending in Aborted() (KOF-418). A mesh ended by resetWorker() itself
// (Cancel, New analysis) already has a fresh worker, which must survive.
export async function runVolumeMesh(
  input: VolumeMeshInput,
): Promise<VolumeMeshReply> {
  const { stepBytes, geometryFormat, properties, interfaces, sizes } = input;
  const solidSizes = solidMaxSizes(
    properties.filter(isCadBody).map((p) => p.id),
    sizes.regions,
    sizes.max,
  );
  // Captured at request time: the mesh records what it left out, even if the
  // user toggles a body while Netgen runs.
  const suppressedBodyIds = properties
    .filter((p) => isCadBody(p) && p.suppressed)
    .map((p) => p.id);
  const removed = removedInterfaceIds(interfaces);
  const beamBodies = properties.some(isBeamBody)
    ? await meshBeamBodiesFirst(input, new Set(suppressedBodyIds))
    : [];
  const request = sendToWorker<
    | {
        nodes: Node[];
        elements: Element[];
        properties?: Property[];
        surfaceTriangles: [number, number, number][];
        surfaceFaceIds: number[];
        shellRoutes: ShellRoute[];
        midSurfaceLinks: MidSurfaceLinks | null;
      }
    | { overlaps: MeshOverlap[] }
  >(
    "volume_mesh",
    {
      mesher: isFeatureEnabled("netgenRs") ? "netgen-rs" : "netgen",
      bytes: stepBytes,
      format: geometryFormat,
      maxElementSize: sizes.max,
      minElementSize: sizes.min,
      solidMaxSizes: solidSizes,
      faceMaxSizes: Object.entries(sizes.faces).map(([face, size]) => ({
        face: Number(face),
        max_size: size,
      })),
      // Bodies the user marked Shell, plus the property table: meshing
      // idealises them to a mid-surface shell mesh — from the CAD faces where
      // they pair (KOF-498), else from the volume mesh — and returns the
      // CTRIA3 (+ CTETRA) model (#397). Only CAD bodies can be idealised — the
      // PSHELLs a previous mesh derived are shells already, and passing their
      // ids would send the thin-wall extraction hunting for bodies the fresh
      // mesh has never heard of.
      shellBodyIds: properties
        .filter(
          (p) => isCadBody(p) && p.discretization === "shell" && !p.suppressed,
        )
        .map((p) => p.id),
      suppressedBodyIds,
      // The bodies as the user set them: what the previous mesh derived
      // (its shell sections, its beam data) is not the new mesh's (KOF-628).
      properties: withoutMeshDerivations(properties),
      beamBodies,
    },
    input.log,
  );
  const reply = await request.catch((err: unknown) => {
    if (!(err instanceof WorkerResetError)) restartWorker();
    throw err;
  });
  restartWorker();
  if ("overlaps" in reply)
    return { kind: "overlaps", overlaps: reply.overlaps };
  return {
    kind: "mesh",
    mesh: {
      ...(await separateBodies(reply, interfaces, properties, loadFemModule)),
      suppressedBodyIds,
      removedInterfaceIds: removed,
    },
  };
}

// The section meshes run Netgen, so the worker is reset before the volume
// mesh (KOF-552).
async function meshBeamBodiesFirst(
  input: VolumeMeshInput,
  suppressed: ReadonlySet<number>,
): Promise<{ body: number; beam: BeamBody; maxSize: number }[]> {
  const { properties, interfaces, sizes } = input;
  const beams = properties.filter(isBeamBody);
  // Without face ids (an analysis saved before them) the joint would be a guess.
  if (interfaces === null) throw new Error(tr(beamMessages).interfacesUnknown);
  const request = sendToWorker<{ beams: [number, BeamBody][] }>(
    "beam_bodies",
    {
      bytes: input.stepBytes,
      format: input.geometryFormat,
      bodies: beams.map((p) => ({
        body: p.id,
        sharedFaces: sharedFacesOf(p.id, interfaces, suppressed),
      })),
    },
    input.log,
  );
  const reply = await request.catch((err: unknown) => {
    if (!(err instanceof WorkerResetError)) restartWorker();
    throw err;
  });
  restartWorker();
  // A region without a size of its own meshes at the global size.
  return reply.beams.map(([body, beam]) => {
    const own = sizes.regions[body];
    return { body, beam, maxSize: own === undefined ? sizes.max : own };
  });
}

export interface PlaneMeshInput {
  stepBytes: Uint8Array;
  geometryFormat: GeometryFormat;
  properties: Property[];
  bodies: { body: number; basis: PlaneBasis }[];
  sizes: MeshSizes;
  // The log of the run that meshes.
  log: LogChannel;
}

// Mesh the bodies' 2D domains at `sizes` as one domain (KOF-522) — or, for
// one body at a coarse size, measure its section to prefill the thickness. Netgen runs, so the worker
// is reset afterwards, as after a volume mesh (runVolumeMesh).
export async function runPlaneMesh(
  input: PlaneMeshInput,
): Promise<PlaneBasisMesh> {
  const { sizes } = input;
  const request = sendToWorker<{ mesh: PlaneBasisMesh }>(
    "plane_basis",
    {
      bytes: input.stepBytes,
      format: input.geometryFormat,
      bodies: input.bodies,
      maxElementSize: sizes.max,
      minElementSize: sizes.min,
      solidMaxSizes: solidMaxSizes(
        input.properties.filter(isCadBody).map((p) => p.id),
        sizes.regions,
        sizes.max,
      ),
      faceMaxSizes: Object.entries(sizes.faces).map(([face, size]) => ({
        face: Number(face),
        max_size: size,
      })),
    },
    input.log,
  );
  const reply = await request.catch((err: unknown) => {
    if (!(err instanceof WorkerResetError)) restartWorker();
    throw err;
  });
  restartWorker();
  return reply.mesh;
}

// Make `mesh`, meshed at `sizes`, the model's mesh: the store carries the
// supports, loads and ties picked on whole CAD faces over to it.
export function applyVolumeMesh(
  applyMeshResult: ModelState["applyMeshResult"],
  mesh: VolumeMesh,
  sizes: MeshSizes,
): void {
  applyMeshResult(
    mesh.nodes,
    mesh.elements,
    sizes,
    mesh.surfaceTriangles,
    mesh.surfaceFaceIds,
    mesh.properties,
    mesh.suppressedBodyIds,
    { midSurfaceLinks: mesh.midSurfaceLinks, shellRoutes: mesh.shellRoutes },
    mesh.removedInterfaceIds,
  );
}
