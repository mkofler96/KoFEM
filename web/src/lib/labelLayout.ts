// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Where the viewport's labels go (KOF-631): the Min and Max labels and the
// probes' labels sit beside their marker, inside the canvas, off the overlays
// on it (the colour bar, the axis gizmo, the Fit view button) and off each
// other. Each label takes the first place beside its marker that is free, in
// the order of `labels`; with none free, the place that covers the least.
// Pure, so the layout is checked without a browser.

import type { PixelRect } from "./viewFit";

export interface LabelToPlace {
  // The marker's pixel position on the canvas.
  x: number;
  y: number;
  // The label's size (px).
  width: number;
  height: number;
}

/** A label's top left corner (px). */
export interface LabelPlace {
  left: number;
  top: number;
}

// The gap between a marker and its label (px).
export const LABEL_GAP = 6;
// A marker's half size (px): no label covers another label's marker.
const MARKER_HALF = 4;

// The places beside a marker, nearest first: right of it as before, then
// left, then above and below, then the four diagonals; then the same again
// one label height further out.
function candidates(label: LabelToPlace): LabelPlace[] {
  const { x, y, width: w, height: h } = label;
  const places: LabelPlace[] = [];
  for (const reach of [0, h, 2 * h]) {
    const gap = LABEL_GAP + reach;
    places.push(
      { left: x + gap, top: y - h / 2 },
      { left: x - gap - w, top: y - h / 2 },
      { left: x - w / 2, top: y - gap - h },
      { left: x - w / 2, top: y + gap },
      { left: x + gap, top: y - gap - h },
      { left: x + gap, top: y + gap },
      { left: x - gap - w, top: y - gap - h },
      { left: x - gap - w, top: y + gap },
    );
  }
  return places;
}

function overlap(a: PixelRect, b: PixelRect): number {
  const width = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const height = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return width > 0 && height > 0 ? width * height : 0;
}

/**
 * A place for each of `labels`, in their order: earlier labels choose
 * first. `canvas` is the canvas's size; `covers` the rectangles over it.
 */
export function placeLabels(
  labels: readonly LabelToPlace[],
  canvas: { width: number; height: number },
  covers: readonly PixelRect[],
): LabelPlace[] {
  const markers: PixelRect[] = labels.map(({ x, y }) => ({
    left: x - MARKER_HALF,
    top: y - MARKER_HALF,
    right: x + MARKER_HALF,
    bottom: y + MARKER_HALF,
  }));
  const taken: PixelRect[] = [];
  return labels.map((label, index) => {
    let best: { place: LabelPlace; covered: number } | null = null;
    for (const place of candidates(label)) {
      const rect: PixelRect = {
        left: place.left,
        top: place.top,
        right: place.left + label.width,
        bottom: place.top + label.height,
      };
      const outside =
        label.width * label.height -
        overlap(rect, {
          left: 0,
          top: 0,
          right: canvas.width,
          bottom: canvas.height,
        });
      const covered =
        outside +
        [...covers, ...taken, ...markers.filter((_, i) => i !== index)].reduce(
          (sum, other) => sum + overlap(rect, other),
          0,
        );
      if (best === null || covered < best.covered) best = { place, covered };
      if (covered === 0) break;
    }
    if (best === null) throw new Error("placeLabels: no place to try");
    taken.push({
      left: best.place.left,
      top: best.place.top,
      right: best.place.left + label.width,
      bottom: best.place.top + label.height,
    });
    return best.place;
  });
}
