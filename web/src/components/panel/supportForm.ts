// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { parseDecimal } from "../../i18n/numbers";
import { useModelStore } from "../../store/modelStore";
import { intlTag, tr } from "../../i18n/useLocale";
import { boundaryMessages } from "../../i18n/messages/boundary";
import { usePlaneGroupInput } from "../../hooks/usePlaneGroupInput";
import { inPlaneAxes } from "../../lib/planeLoads";

// Ux, Uy, Uz lead DOF_LABELS; Rx, Ry, Rz follow.
const TRANSLATIONS = 3;

// Shell nodes and coupling reference points carry rotational DOFs.
export function useOffersRotations(
  selections: readonly { nodeIds: number[] }[],
): boolean {
  const hasShells = useModelStore((s) =>
    s.elements.some((el) => el.type === "CTRIA3"),
  );
  const couplingGroups = useModelStore((s) => s.couplingGroups);
  const refPoints = new Set(couplingGroups.map((c) => c.refNodeId));
  return (
    hasShells ||
    selections.some((selection) =>
      selection.nodeIds.every((id) => refPoints.has(id)),
    )
  );
}

// The directions a support form offers, as DOF indices: on a 2D model the
// axes in its plane, which are all it can hold (KOF-626); otherwise the
// translations, and the rotations where the selection has them. Directions
// the group already holds stay, so an edit never drops one unseen.
export function useSupportDirections(
  selections: readonly { nodeIds: number[] }[],
  held: readonly number[] = [],
): number[] {
  const offersRotations = useOffersRotations(selections);
  const plane = usePlaneGroupInput();
  const frame = plane?.context.section?.frame;
  const offered =
    plane === null
      ? Array.from(
          { length: offersRotations ? 6 : TRANSLATIONS },
          (_, dof) => dof,
        )
      : frame === undefined
        ? [0, 1, 2]
        : inPlaneAxes(frame);
  return [...new Set([...offered, ...held])].sort((a, b) => a - b);
}

// The ticks of the directions shown; a hidden direction is free.
export function onlyShown(
  checkedDofs: readonly boolean[],
  shown: readonly number[],
): boolean[] {
  return checkedDofs.map((checked, dof) => checked && shown.includes(dof));
}

export function parseSupport(
  checkedDofs: readonly boolean[],
  rawValues: readonly string[],
  onError: (msg: string) => void,
): { dofs: number[]; values: number[] } | null {
  const text = tr(boundaryMessages);
  const dofs = checkedDofs.flatMap((checked, dof) => (checked ? [dof] : []));
  if (dofs.length === 0) {
    onError(text.constrainOneDof);
    return null;
  }
  // A prescribed displacement of 0 is physically valid (fixed support), so
  // only reject non-finite input — never silently coerce "abc" to 0.
  const intl = intlTag();
  const values = dofs.map((dof) => parseDecimal(rawValues[dof], intl));
  if (!values.every(isFinite)) {
    onError(text.displacementInvalid);
    return null;
  }
  return { dofs, values };
}
