// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, test } from "bun:test";
import sharp from "sharp";
import {
  TILE_BOX,
  makeTile,
  readStartPanel,
  startScreenFigures,
} from "../../vite-start-tiles";
import {
  TUTORIAL_FIGURE,
  exampleTileUrl,
  tileUrlOf,
} from "../../src/lib/startPanel";

// The start screen's pictures (KOF-625): the build makes a small copy of each
// figure, sized for the tile, and the start screen loads only those. A first
// visit downloads the visible ones and an offline install stores all of them,
// so their size is held to a budget.

// 11 kB a picture on average, at most 26 kB, and 0.39 MB for all 35 when the
// budget was set; the full-size figures came to 10.8 MB.
const BUDGET = { each: 32_000, all: 480_000 };

const kB = (bytes: number) => `${(bytes / 1000).toFixed(1)} kB`;

describe("the start screen's pictures", async () => {
  const figures = startScreenFigures(readStartPanel());
  const tiles = await Promise.all(
    [...figures].map(async ([url, figure]) => ({
      url,
      bytes: await makeTile(figure),
    })),
  );

  test("are the tutorial's and every listed example's", () => {
    expect(figures.has(tileUrlOf(TUTORIAL_FIGURE))).toBe(true);
    expect(figures.has(exampleTileUrl("cantilever-beam"))).toBe(true);
    expect(figures.has(exampleTileUrl("nafems-le1"))).toBe(true);
    expect(figures.size).toBeGreaterThan(30);
  });

  test("each fills the tile's box at twice the size it is drawn", async () => {
    for (const { url, bytes } of tiles) {
      const meta = await sharp(bytes).metadata();
      expect(meta.format, url).toBe("webp");
      if (meta.width === undefined || meta.height === undefined)
        throw new Error(`${url} has no size`);
      expect(meta.width, url).toBeLessThanOrEqual(TILE_BOX.width);
      expect(meta.height, url).toBeLessThanOrEqual(TILE_BOX.height);
      expect(
        meta.width === TILE_BOX.width || meta.height === TILE_BOX.height,
        `${url} is ${meta.width} × ${meta.height}`,
      ).toBe(true);
    }
  });

  test("stay within their size budget", () => {
    const over = tiles
      .filter(({ bytes }) => bytes.byteLength > BUDGET.each)
      .map(({ url, bytes }) => `${url} ${kB(bytes.byteLength)}`);
    expect(over, `over ${kB(BUDGET.each)} each`).toEqual([]);
    const all = tiles.reduce((sum, { bytes }) => sum + bytes.byteLength, 0);
    expect(all, `all ${tiles.length} pictures`).toBeLessThanOrEqual(BUDGET.all);
  });
});

describe("a picture's tile", () => {
  test("sits next to its figure", () => {
    expect(tileUrlOf("/examples/axial-bar.png")).toBe(
      "/examples/axial-bar.tile.webp",
    );
    expect(exampleTileUrl("axial-bar")).toBe("/examples/axial-bar.tile.webp");
  });

  test("is made from a PNG figure only", () => {
    expect(() => tileUrlOf("/examples/axial-bar.svg")).toThrow(
      "not a PNG figure",
    );
  });

  test("of an example without a figure is an error", () => {
    expect(() =>
      startScreenFigures([
        { id: "showcases", examples: [{ id: "none", name: "None" }] },
      ]),
    ).toThrow('example "none", which has no none.png');
  });
});
