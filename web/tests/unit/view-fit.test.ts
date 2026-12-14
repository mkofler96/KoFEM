// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Fit view frames what is drawn in the part of the view the overlays leave
// free, centred there (KOF-631). Checked by placing a real camera where
// fitViewToPoints says and projecting every point to pixels.

import { describe, expect, test } from "bun:test";
import { Vector3 } from "three";
import {
  freeInsets,
  fitViewToPoints,
  type Insets,
  type ViewFitInput,
} from "../../src/lib/viewFit";
import {
  placeCamera,
  VIEW_FOV,
  shiftView,
  switchProjection,
} from "../../src/lib/projection";
import { PerspectiveCamera } from "three";

type Vec3 = [number, number, number];

const ISO = 1 / Math.sqrt(3);

// The corners of a box from `min` to `max`.
function box(min: Vec3, max: Vec3): Vec3[] {
  const corners: Vec3[] = [];
  for (const x of [min[0], max[0]])
    for (const y of [min[1], max[1]])
      for (const z of [min[2], max[2]]) corners.push([x, y, z]);
  return corners;
}

// The pixel bounds of `points` seen by the camera Fit view places.
function framed(points: Vec3[], input: ViewFitInput) {
  const fit = fitViewToPoints((visit) => {
    for (const p of points) visit(...p);
  }, input);
  const camera = new PerspectiveCamera();
  camera.up.set(...input.up);
  placeCamera(
    camera,
    new Vector3(...fit.target),
    new Vector3(...input.direction),
    fit.distance,
    input.size,
  );
  shiftView(camera, input.size, fit.shift);
  const view =
    input.projection === "orthographic"
      ? switchProjection(
          camera,
          new Vector3(...fit.target),
          "orthographic",
          input.size,
        )
      : camera;
  const xs: number[] = [];
  const ys: number[] = [];
  for (const p of points) {
    const ndc = new Vector3(...p).project(view);
    xs.push(((ndc.x + 1) / 2) * input.size.width);
    ys.push(((1 - ndc.y) / 2) * input.size.height);
  }
  return {
    left: Math.min(...xs),
    right: Math.max(...xs),
    top: Math.min(...ys),
    bottom: Math.max(...ys),
  };
}

function expectCentredInFree(
  bounds: ReturnType<typeof framed>,
  input: ViewFitInput,
) {
  const { size, insets } = input;
  const free = {
    left: insets.left,
    right: size.width - insets.right,
    top: insets.top,
    bottom: size.height - insets.bottom,
  };
  // Inside the free rectangle.
  expect(bounds.left).toBeGreaterThanOrEqual(free.left - 1e-6);
  expect(bounds.right).toBeLessThanOrEqual(free.right + 1e-6);
  expect(bounds.top).toBeGreaterThanOrEqual(free.top - 1e-6);
  expect(bounds.bottom).toBeLessThanOrEqual(free.bottom + 1e-6);
  // Centred in it, to a hundredth of a pixel.
  expect((bounds.left + bounds.right) / 2).toBeCloseTo(
    (free.left + free.right) / 2,
    2,
  );
  expect((bounds.top + bounds.bottom) / 2).toBeCloseTo(
    (free.top + free.bottom) / 2,
    2,
  );
  // Large: it fills a good part of the free rectangle on one side.
  const fill = Math.max(
    (bounds.right - bounds.left) / (free.right - free.left),
    (bounds.bottom - bounds.top) / (free.bottom - free.top),
  );
  expect(fill).toBeGreaterThan(0.5);
}

const noInsets: Insets = { left: 0, top: 0, right: 0, bottom: 0 };

const desktop = (insets: Insets): ViewFitInput => ({
  direction: [ISO, ISO, ISO],
  up: [0, 1, 0],
  projection: "perspective",
  fovDegrees: VIEW_FOV,
  size: { width: 880, height: 828 },
  insets,
});

describe("fitViewToPoints", () => {
  test("centres an isometric bar, near end and all, in the view", () => {
    // The axial bar: 1000 × 100 × 100 mm, its near end drawn larger.
    const bar = box([0, 0, 0], [1000, 100, 100]);
    expectCentredInFree(framed(bar, desktop(noInsets)), desktop(noInsets));
  });

  test("looks at, and so turns about, the centre of what is drawn", () => {
    const bar = box([0, -20, 0], [1000, 100, 300]);
    const fit = fitViewToPoints(
      (visit) => {
        for (const p of bar) visit(...p);
      },
      desktop({ left: 110, top: 48, right: 150, bottom: 0 }),
    );
    expect(fit.target).toEqual([500, 40, 150]);
  });

  test("frames in the rectangle the colour bar and gizmo leave free", () => {
    const insets = { left: 110, top: 48, right: 150, bottom: 0 };
    const bar = box([0, -20, 0], [1000, 100, 300]);
    expectCentredInFree(framed(bar, desktop(insets)), desktop(insets));
  });

  test("frames a part on a phone held upright", () => {
    const input: ViewFitInput = {
      ...desktop({ left: 105, top: 48, right: 0, bottom: 150 }),
      size: { width: 390, height: 740 },
    };
    const plate = box([0, 0, 0], [200, 100, 1]);
    expectCentredInFree(framed(plate, input), input);
  });

  test("frames a 2D model looked at along its normal", () => {
    const input: ViewFitInput = {
      ...desktop({ left: 110, top: 48, right: 150, bottom: 0 }),
      direction: [0, 0, 1],
      up: [0, 1, 0],
    };
    const plate = box([0, 0, 0], [100, 25, 0]);
    expectCentredInFree(framed(plate, input), input);
  });

  test("frames an orthographic view the same way", () => {
    const input: ViewFitInput = {
      ...desktop({ left: 110, top: 48, right: 150, bottom: 0 }),
      projection: "orthographic",
    };
    const bar = box([0, 0, 0], [1000, 100, 100]);
    expectCentredInFree(framed(bar, input), input);
  });

  test("refuses a view the overlays cover entirely, and nothing to frame", () => {
    const covered = desktop({ left: 500, top: 0, right: 500, bottom: 0 });
    expect(() => fitViewToPoints((visit) => visit(0, 0, 0), covered)).toThrow(
      /no part/,
    );
    expect(() => fitViewToPoints(() => {}, desktop(noInsets))).toThrow(
      /draws nothing/,
    );
  });
});

test("frames a mesh of a million points", () => {
  // Spread into Math.min, this many points overflow the call stack.
  const count = 1_000_000;
  const fit = fitViewToPoints(
    (visit) => {
      for (let i = 0; i < count; i++) visit(i / count, (i % 7) / 7, 0);
    },
    desktop({ left: 0, top: 0, right: 0, bottom: 0 }),
  );
  expect(fit.distance).toBeGreaterThan(0);
  expect(fit.target[0]).toBeCloseTo((count - 1) / count / 2, 9);
});

describe("freeInsets", () => {
  const size = { width: 880, height: 828 };

  test("cuts each cover off as its cheapest strip", () => {
    // The colour bar at the left, the gizmo in the bottom right corner on a
    // view wider than tall, the Fit view button at the top right.
    const insets = freeInsets(size, [
      { left: 12, top: 314, right: 101, bottom: 514 },
      { left: 736, top: 684, right: 880, bottom: 828 },
      { left: 805, top: 10, right: 870, bottom: 36 },
    ]);
    expect(insets).toEqual({ left: 101, top: 36, right: 144, bottom: 0 });
  });

  test("on a view taller than wide the gizmo is cut off below", () => {
    const insets = freeInsets({ width: 390, height: 740 }, [
      { left: 246, top: 596, right: 390, bottom: 740 },
    ]);
    expect(insets).toEqual({ left: 0, top: 0, right: 0, bottom: 144 });
  });

  test("a cover off the canvas costs nothing", () => {
    expect(
      freeInsets(size, [{ left: 900, top: 0, right: 1200, bottom: 100 }]),
    ).toEqual({ left: 0, top: 0, right: 0, bottom: 0 });
  });
});
