// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useMemo } from "react";
import { useModelStore, type ModelState } from "../store/modelStore";
import { useShownLoads } from "./useShownLoads";
import type { DrawnBoundaryKind } from "../store/viewSlice";
import { nodeBodies, shownPart } from "../lib/hiddenBodyBoundary";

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

// The bodies of each mesh node, while a body is hidden; null otherwise.
function useHiddenBodies(): {
  bodiesOf: Map<number, number[]>;
  hidden: Set<number>;
} | null {
  const elements = useModelStore((s) => s.elements);
  const properties = useModelStore((s) => s.properties);
  const hiddenBodyIds = useModelStore((s) => s.hiddenBodyIds);
  return useMemo(
    () =>
      hiddenBodyIds.length === 0
        ? null
        : {
            bodiesOf: nodeBodies(elements, properties),
            hidden: new Set(hiddenBodyIds),
          },
    [elements, properties, hiddenBodyIds],
  );
}

// The groups of `kind` the viewport draws: every one whose eye in the model
// tree is not off (KOF-539), of the loads those of the shown load case
// (KOF-685), without what lies on hidden bodies only (KOF-628).
export function useShownGroups<K extends DrawnBoundaryKind>(
  kind: K,
): readonly GroupOf<K>[] {
  const all = useModelStore((s) => s[GROUPS_OF[kind]]);
  const loads = useShownLoads();
  const groups: readonly GroupOf<K>[] = kind === "load" ? loads : all;
  const hiddenIds = useModelStore((s) => s.hiddenBoundary[kind]);
  const hiddenBodies = useHiddenBodies();
  return useMemo(() => {
    const shown = shownGroups<GroupOf<K>>(groups, hiddenIds);
    if (hiddenBodies === null) return shown;
    return shown.flatMap(
      (group) =>
        shownPart(group, hiddenBodies.bodiesOf, hiddenBodies.hidden) ?? [],
    );
  }, [groups, hiddenIds, hiddenBodies]);
}
