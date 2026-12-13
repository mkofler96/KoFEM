// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useModelStore } from "../../store/modelStore";
import { tr } from "../../i18n/useLocale";
import { boundaryMessages } from "../../i18n/messages/boundary";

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

export function withoutRotations(checkedDofs: readonly boolean[]): boolean[] {
  return checkedDofs.map((checked, dof) => checked && dof < TRANSLATIONS);
}

export function parseSupport(
  checkedDofs: readonly boolean[],
  rawValue: string,
  onError: (msg: string) => void,
): { dofs: number[]; value: number } | null {
  const text = tr(boundaryMessages);
  // A prescribed displacement of 0 is physically valid (fixed support), so
  // only reject non-finite input — never silently coerce "abc" to 0.
  const value = parseFloat(rawValue);
  if (!isFinite(value)) {
    onError(text.displacementInvalid);
    return null;
  }
  const dofs = checkedDofs.flatMap((checked, dof) => (checked ? [dof] : []));
  if (dofs.length === 0) {
    onError(text.constrainOneDof);
    return null;
  }
  return { dofs, value };
}
