// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useMemo } from "react";
import { useModelStore } from "../store/modelStore";
import {
  meshBodyStatistics,
  type BodyMeshStatistics,
} from "../lib/meshStatistics";
import { useFemModule } from "./useFemModule";

export type MeshStatisticsReading =
  | { kind: "value"; bodies: BodyMeshStatistics[] }
  | { kind: "unreadable"; reason: string };

// The last statistics and what they were computed from. The Mesh panel
// computes them when it opens, about a second on a million-element mesh
// (KOF-630); opened again on the same mesh, it takes them from here.
let last: {
  nodes: unknown;
  elements: unknown;
  properties: unknown;
  materials: unknown;
  bodies: BodyMeshStatistics[];
} | null = null;

function cachedStatistics(
  ...args: Parameters<typeof meshBodyStatistics>
): BodyMeshStatistics[] {
  const [nodes, elements, properties, materials] = args;
  if (
    last !== null &&
    last.nodes === nodes &&
    last.elements === elements &&
    last.properties === properties &&
    last.materials === materials
  )
    return last.bodies;
  const bodies = meshBodyStatistics(...args);
  last = { nodes, elements, properties, materials, bodies };
  return bodies;
}

// Each body's mean element edge length, volume and mass in the current mesh
// (KOF-497): null without a mesh or while the Rust module loads.
export function useMeshStatistics(): MeshStatisticsReading | null {
  const { ready, error } = useFemModule();
  const nodes = useModelStore((s) => s.nodes);
  const elements = useModelStore((s) => s.elements);
  const properties = useModelStore((s) => s.properties);
  const materials = useModelStore((s) => s.materials);
  return useMemo((): MeshStatisticsReading | null => {
    if (elements.length === 0) return null;
    if (error !== null) return { kind: "unreadable", reason: error };
    if (!ready) return null;
    try {
      return {
        kind: "value",
        bodies: cachedStatistics(nodes, elements, properties, materials),
      };
    } catch (err) {
      return {
        kind: "unreadable",
        reason: err instanceof Error ? err.message : String(err),
      };
    }
  }, [ready, error, nodes, elements, properties, materials]);
}
