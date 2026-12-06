// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useMemo } from "react";
import { useModelStore } from "../store/modelStore";
import { beamSurfaces, type BeamSurface } from "../lib/beamSurface";
import { useFemModule } from "./useFemModule";

// The Beam bodies of the shown result drawn as their own shape (KOF-552);
// empty without a result or beams, or while the Rust module loads.
export function useBeamSurfaces(): BeamSurface[] {
  const { ready } = useFemModule();
  const result = useModelStore((s) => s.result);
  const nodes = useModelStore((s) => s.nodes);
  const elements = useModelStore((s) => s.elements);
  const properties = useModelStore((s) => s.properties);
  const materials = useModelStore((s) => s.materials);
  const stepSurface = useModelStore((s) => s.stepSurface);
  return useMemo(
    () =>
      ready && result
        ? beamSurfaces(result, {
            nodes,
            elements,
            properties,
            materials,
            stepSurface,
          })
        : [],
    [ready, result, nodes, elements, properties, materials, stepSurface],
  );
}
