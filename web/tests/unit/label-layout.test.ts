// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The viewport's Min, Max and probe labels sit beside their markers, inside
// the canvas, clear of the overlays and of each other (KOF-631).

import { describe, expect, test } from "bun:test";
import { LABEL_GAP, placeLabels } from "../../src/lib/labelLayout";
import type { PixelRect } from "../../src/lib/viewFit";

const canvas = { width: 880, height: 828 };
const colourBar: PixelRect = { left: 12, top: 314, right: 101, bottom: 514 };
const gizmo: PixelRect = { left: 736, top: 684, right: 880, bottom: 828 };

const rectOf = (
  place: { left: number; top: number },
  size: { width: number; height: number },
): PixelRect => ({
  left: place.left,
  top: place.top,
  right: place.left + size.width,
  bottom: place.top + size.height,
});

const overlaps = (a: PixelRect, b: PixelRect) =>
  Math.min(a.right, b.right) > Math.max(a.left, b.left) &&
  Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top);

const label = (x: number, y: number) => ({ x, y, width: 96, height: 18 });

describe("placeLabels", () => {
  test("a label with room sits right of its marker, as before", () => {
    const [place] = placeLabels([label(400, 400)], canvas, []);
    expect(place).toEqual({ left: 400 + LABEL_GAP, top: 391 });
  });

  test("a label at the right edge moves left, inside the canvas", () => {
    const [place] = placeLabels([label(860, 400)], canvas, []);
    expect(place.left + 96).toBeLessThanOrEqual(canvas.width);
    expect(place.left).toBeLessThan(860);
  });

  test("a label stays off the colour bar and the gizmo", () => {
    const labels = [label(95, 420), label(740, 700)];
    const places = placeLabels(labels, canvas, [colourBar, gizmo]);
    places.forEach((place, i) => {
      const rect = rectOf(place, labels[i]);
      expect(overlaps(rect, colourBar)).toBe(false);
      expect(overlaps(rect, gizmo)).toBe(false);
    });
  });

  test("labels at one spot do not cover each other or each other's markers", () => {
    // Max, then two probes placed right beside it.
    const labels = [label(500, 300), label(503, 302), label(498, 297)];
    const rects = placeLabels(labels, canvas, []).map((place, i) =>
      rectOf(place, labels[i]),
    );
    for (let i = 0; i < rects.length; i++)
      for (let j = i + 1; j < rects.length; j++)
        expect(overlaps(rects[i], rects[j])).toBe(false);
  });
});
