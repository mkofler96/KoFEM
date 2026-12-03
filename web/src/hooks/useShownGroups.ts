// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useMemo } from "react";
import { useModelStore, type ModelState } from "../store/modelStore";
import type { DrawnBoundaryKind } from "../store/viewSlice";

const GROUPS_OF = {
  bc: "bcGroups",
  load: "loadGroups",
  tie: "tieGroups",
  contact: "contactGroups",
  coupling: "couplingGroups",
} as const satisfies Record<DrawnBoundaryKind, keyof ModelState>;

type GroupOf<K extends DrawnBoundaryKind> =
  ModelState[(typeof GROUPS_OF)[K]][number];

function shownGroups<G extends { id: number }>(
  groups: readonly G[],
  hiddenIds: readonly number[],
): readonly G[] {
  return hiddenIds.length === 0
    ? groups
    : groups.filter((group) => !hiddenIds.includes(group.id));
}

// The groups of `kind` the viewport draws: every one whose eye in the model
// tree is not off (KOF-539).
export function useShownGroups<K extends DrawnBoundaryKind>(
  kind: K,
): readonly GroupOf<K>[] {
  const groups = useModelStore((s) => s[GROUPS_OF[kind]]);
  const hiddenIds = useModelStore((s) => s.hiddenBoundary[kind]);
  return useMemo(
    () => shownGroups<GroupOf<K>>(groups, hiddenIds),
    [groups, hiddenIds],
  );
}
