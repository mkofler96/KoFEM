// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useMemo } from "react";
import { useModelStore } from "../store/modelStore";
import { planeCardContext } from "../lib/planeCards";
import type { PlaneGroupInput } from "../lib/groupSummary";

/** The plane a 2D model's support and load cards check against, and the mesh
 *  nodes its section edges run between (KOF-523); null for a 3D model. It
 *  follows the bodies' element type and basis and the 2D mesh as they change. */
export function usePlaneGroupInput(): PlaneGroupInput | null {
  const properties = useModelStore((s) => s.properties);
  const planeMesh = useModelStore((s) => s.planeMesh);
  const nodes = useModelStore((s) => s.nodes);
  return useMemo(() => {
    const context = planeCardContext(properties, planeMesh);
    return context === null ? null : { context, nodes };
  }, [properties, planeMesh, nodes]);
}
