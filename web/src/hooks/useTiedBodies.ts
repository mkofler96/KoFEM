// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useMemo } from "react";
import { useModelStore } from "../store/modelStore";
import { tiedBodies } from "../lib/tie";

// The regions each of the model's ties joins (tiedBodies), for the bodies a
// tie holds together: the tree and the Body panel do not call them unbonded
// (KOF-627).
export function useTiedBodies(): number[][] {
  const tieGroups = useModelStore((s) => s.tieGroups);
  const elements = useModelStore((s) => s.elements);
  return useMemo(() => tiedBodies(tieGroups, elements), [tieGroups, elements]);
}
