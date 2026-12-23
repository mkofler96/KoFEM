// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useMemo } from "react";
import { useModelStore } from "../store/modelStore";
import { tieMethod, tiedNodePairs } from "../lib/tie";
import type { TiePair, TieReport } from "../lib/tie";
import { tieConstraints } from "../lib/tieConstraints";
import type { TieConstraint } from "../lib/tieConstraints";
import { useLocale } from "../i18n/useLocale";

// `links[i]` is what tie group i joins; both functions list theirs group by
// group, `nPaired` of each report counting them.
export interface TieLinks {
  tieId: number;
  pairs: TiePair[];
  constraints: TieConstraint[];
}

// What the model's tie connections join: the node pairs the node-merge ties
// weld, the nodes the constraint ties tie to the opposite surface, and what
// each connection found (`reports`, one per tie group, in order). Derived
// rather than stored: the same functions the solve applies (lib/tie.ts,
// lib/tieConstraints.ts) are what the viewport draws and what the panel counts,
// so there is one definition of "these nodes are tied" and no way for the
// picture to drift from the solved model. Constraint ties are drawn by their
// projection onto the opposite surface: on linear elements the solve weighs
// them by dual mortar integrals in the Rust module, which the main thread
// does not load, and may leave out a node at the ragged edge of a partial
// contact (the solve log says how many it tied).
export function useTiePairs(): {
  reports: TieReport[];
  links: TieLinks[];
} {
  const nodes = useModelStore((s) => s.nodes);
  const elements = useModelStore((s) => s.elements);
  const tieGroups = useModelStore((s) => s.tieGroups);
  const locale = useLocale();
  return useMemo(() => {
    const isMerge = tieGroups.map((group) => tieMethod(group) === "merge");
    const merged = tiedNodePairs(
      nodes,
      elements,
      tieGroups.filter((_, index) => isMerge[index]),
    );
    const welded = new Set<number>();
    for (const pair of merged.pairs) welded.add(pair.aId).add(pair.bId);
    const constrained = tieConstraints(
      nodes,
      elements,
      tieGroups.filter((_, index) => !isMerge[index]),
      { kind: "projection" },
      welded,
    );
    // Back into tie-group order: each list holds its reports in that order.
    let nextMerged = 0;
    let nextConstrained = 0;
    let pairStart = 0;
    let constraintStart = 0;
    const reports: TieReport[] = [];
    const links: TieLinks[] = [];
    isMerge.forEach((merge, index) => {
      const tieId = tieGroups[index].id;
      if (merge) {
        const report = merged.reports[nextMerged++];
        reports.push(report);
        const end = pairStart + report.nPaired;
        links.push({
          tieId,
          pairs: merged.pairs.slice(pairStart, end),
          constraints: [],
        });
        pairStart = end;
      } else {
        const report = constrained.reports[nextConstrained++];
        reports.push(report);
        const end = constraintStart + report.nPaired;
        links.push({
          tieId,
          pairs: [],
          constraints: constrained.constraints.slice(constraintStart, end),
        });
        constraintStart = end;
      }
    });
    if (
      pairStart !== merged.pairs.length ||
      constraintStart !== constrained.constraints.length
    )
      throw new Error(
        "useTiePairs: the tie reports do not count every tied node",
      );
    return { reports, links };
  }, [nodes, elements, tieGroups, locale]);
}
