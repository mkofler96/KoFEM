// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useMemo } from "react";
import { drawnLoads, loadsInCase } from "../lib/loadCases";
import { useModelStore, type ModelState } from "../store/modelStore";

/** The loads of the load case on show (KOF-685): what the result on show was
 *  solved with. All of them in a model with one case. */
export function useShownLoads(): ModelState["loadGroups"] {
  const loadGroups = useModelStore((s) => s.loadGroups);
  const activeLoadCaseId = useModelStore((s) => s.activeLoadCaseId);
  return useMemo(
    () => loadsInCase(loadGroups, activeLoadCaseId),
    [loadGroups, activeLoadCaseId],
  );
}

/** The loads the view draws (drawnLoads). */
export function useDrawnLoads(): ModelState["loadGroups"] {
  const loadGroups = useModelStore((s) => s.loadGroups);
  const activeLoadCaseId = useModelStore((s) => s.activeLoadCaseId);
  const treeSelection = useModelStore((s) => s.treeSelection);
  return useMemo(
    () => drawnLoads({ loadGroups, activeLoadCaseId, treeSelection }),
    [loadGroups, activeLoadCaseId, treeSelection],
  );
}
