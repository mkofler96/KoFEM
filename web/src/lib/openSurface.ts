// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Imported faces that do not close into a solid (KOF-669).

import { parseStored } from "../i18n/numbers";
import type { OpenSurface } from "../store/geometrySlice";

/** Whether there is a closed body to mesh. */
export function hasClosedBody(
  openSurface: OpenSurface | null | undefined,
): boolean {
  return !openSurface || openSurface.leftOut.length > 0;
}

/** The gap (mm) that may be closed: one narrower than the minimum element size
 *  (mm, as field text), detail the mesh would not resolve anyway. Null for a
 *  wider one, where a face is missing or closing would change the part. */
export function closableGap(
  { gap }: OpenSurface,
  minElementSize: string,
): number | null {
  const limit = parseStored(minElementSize);
  return gap !== null && Number.isFinite(limit) && gap < limit ? gap : null;
}
