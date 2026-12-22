// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The 3D view of a cancelled optimization's design says it is one (KOF-666):
// the last design streamed before the cancel, often still disconnected,
// never reads as a finished shape (KOF-629's decision). Shown with the
// density legend, and hidden with it under the convergence chart, whose
// header says the same.

import { useModelStore } from "../../store/modelStore";
import { topOptChartVisible } from "../../store/topOptSlice";
import { cancelledNotice } from "../../lib/topOptConvergence";
import { useDisplayedDensity } from "./useDisplayedDensity";

export function CancelledDesignNotice() {
  const density = useDisplayedDensity();
  const design = useModelStore((s) => s.densityResult);
  const chart = useModelStore(topOptChartVisible);
  if (
    chart ||
    design === null ||
    design.outcome !== "cancelled" ||
    density !== design.density
  )
    return null;
  return (
    <div
      data-testid="design-cancelled"
      data-view-cover
      role="status"
      style={{
        position: "absolute",
        top: 12,
        left: "50%",
        transform: "translateX(-50%)",
        zIndex: 10,
        maxWidth: "calc(100% - 200px)",
        padding: "4px 10px",
        background: "rgba(254,243,199,0.92)",
        border: "1px solid #f59e0b",
        borderRadius: 6,
        fontSize: 12,
        color: "#92400e",
        textAlign: "center",
        userSelect: "none",
      }}
    >
      {cancelledNotice(design.iterations)}
    </div>
  );
}
