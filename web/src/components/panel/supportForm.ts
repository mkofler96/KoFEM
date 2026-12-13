// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the form for a new support and the form for an existing one share:
// which directions they offer, and what they accept (KOF-620).

import { useModelStore } from "../../store/modelStore";
import { tr } from "../../i18n/useLocale";
import { boundaryMessages } from "../../i18n/messages/boundary";

// Whether a support on these selections is offered Rx/Ry/Rz. Shell nodes carry
// rotational DOFs, and so does a coupling's reference point whichever elements
// the model has (shell_core gives it its rotations): fixing them is how a
// bolted or welded connection is restrained without clamping every node of the
// bore.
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

// The directions and the value a support form holds, or null with the reason.
// Only directions the form offers count: a rotation ticked for a reference
// point stays in the form's state when a solid's face is picked instead, where
// the user can neither see nor untick it.
export function parseSupport(
  checkedDofs: readonly boolean[],
  offersRotations: boolean,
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
  const dofs = checkedDofs.flatMap((checked, dof) =>
    checked && (dof < 3 || offersRotations) ? [dof] : [],
  );
  if (dofs.length === 0) {
    onError(text.constrainOneDof);
    return null;
  }
  return { dofs, value };
}
