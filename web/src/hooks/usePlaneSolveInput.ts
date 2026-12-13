// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useMemo } from "react";
import { useModelStore } from "../store/modelStore";
import { planeSolveInput } from "../lib/solve/planePayload";
import type { PlaneSolveInput } from "../lib/solve/planeRust";

// A 2D model's supports and loads act on the section's edges (KOF-522): its
// plane solve input, or why a group cannot act in the plane, naming it. Both
// null for a 3D model. The solve (useSolver) and the topology optimizer
// (useTopOpt, KOF-611) send the same input.
export function usePlaneSolveInput(): {
  input: PlaneSolveInput | null;
  refusal: string | null;
} {
  const planeMesh = useModelStore((s) => s.planeMesh);
  const nodes = useModelStore((s) => s.nodes);
  const elements = useModelStore((s) => s.elements);
  const materials = useModelStore((s) => s.materials);
  const properties = useModelStore((s) => s.properties);
  const bcGroups = useModelStore((s) => s.bcGroups);
  const loadGroups = useModelStore((s) => s.loadGroups);
  const elementOrder = useModelStore((s) => s.elementOrder);
  return useMemo(() => {
    if (planeMesh === null) return { input: null, refusal: null };
    try {
      return {
        input: planeSolveInput({
          planeMesh,
          nodes,
          elements,
          materials,
          properties,
          bcGroups,
          loadGroups,
          elementOrder,
        }),
        refusal: null,
      };
    } catch (err) {
      if (!(err instanceof Error)) throw err;
      return { input: null, refusal: err.message };
    }
  }, [
    planeMesh,
    nodes,
    elements,
    materials,
    properties,
    bcGroups,
    loadGroups,
    elementOrder,
  ]);
}
