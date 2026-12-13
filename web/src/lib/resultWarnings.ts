// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the Results panel marks as a result the user must not take as it is
// (KOF-631). No store or React imports.

import type { ResultType } from "../store/resultsSlice";

/** A safety factor below 1: the stress exceeds the material's yield
 *  strength there. */
export function unsafe(factor: number): boolean {
  return factor < 1;
}

const DISPLACEMENT_FIELDS: readonly ResultType[] = [
  "Displacement (magnitude)",
  "Ux",
  "Uy",
  "Uz",
];

/**
 * Whether a displacement `value` of `field` lies outside what a linear solve
 * can stand for: one as large as the part (`extent`, its largest side, mm)
 * is no small displacement, which the linear solve assumes (Theory Guide,
 * Linear elasticity, "Assumptions and scope"); it points to a wrong load or
 * unit. A large-deformation solve is made for such displacements, so it is
 * never marked; nor is any field but a displacement.
 */
export function beyondThePart(
  field: ResultType,
  value: number,
  extent: number,
  largeDeformation: boolean,
): boolean {
  if (!(extent > 0))
    throw new Error(`a part's size is a positive length, got ${extent}`);
  return (
    !largeDeformation &&
    DISPLACEMENT_FIELDS.includes(field) &&
    Math.abs(value) > extent
  );
}
