// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Where the faces of an imported part do not meet (KOF-669). Always on top: the
// gap can be on the far side.

import { useMemo } from "react";
import { useModelStore } from "../../store/modelStore";
import type { Vec3 } from "../../lib/facePick";
import { EdgeOverlay } from "./EdgeOverlay";
import { OVERLAP_COLOR } from "./MeshOverlapLayer";

export function OpenSurfaceLayer() {
  const edges = useModelStore((s) => s.stepSurface?.openSurface?.edges);
  const points = useMemo(
    () =>
      edges &&
      Array.from({ length: edges.length / 3 }, (_, i): Vec3 => [
        edges[3 * i],
        edges[3 * i + 1],
        edges[3 * i + 2],
      ]),
    [edges],
  );
  if (!points) return null;
  return (
    <EdgeOverlay
      points={points}
      color={OVERLAP_COLOR}
      opacity={1}
      renderOrder={11}
      name="open-edges"
    />
  );
}
