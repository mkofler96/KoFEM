// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What lies over the 3D view (KOF-631): the elements marked
// data-view-cover (the colour bars, the Fit view button) and the axis gizmo
// in the bottom right corner. Fit view frames the model clear of them and the
// result labels are placed off them.

import type { PixelRect } from "../../lib/viewFit";

// The gizmo's centre, in from the canvas's bottom and right edges (px); it
// reaches about as far again towards the edges, so it covers the square
// twice this size in the corner.
export const GIZMO_MARGIN = 72;

/** The rectangles over `canvas`, in its pixels. */
export function viewCovers(canvas: HTMLCanvasElement): PixelRect[] {
  const frame = canvas.getBoundingClientRect();
  const root = canvas.closest("[data-viewport]");
  if (root === null)
    throw new Error("The 3D view's canvas is outside the viewport");
  const covers: PixelRect[] = Array.from(
    root.querySelectorAll("[data-view-cover]"),
    (element) => {
      const rect = element.getBoundingClientRect();
      return {
        left: rect.left - frame.left,
        top: rect.top - frame.top,
        right: rect.right - frame.left,
        bottom: rect.bottom - frame.top,
      };
    },
  );
  covers.push({
    left: frame.width - 2 * GIZMO_MARGIN,
    top: frame.height - 2 * GIZMO_MARGIN,
    right: frame.width,
    bottom: frame.height,
  });
  return covers;
}
