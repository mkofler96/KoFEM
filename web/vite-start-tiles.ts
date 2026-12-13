// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The start screen's pictures (KOF-625). A tile shows the figure of a page, a
// PNG drawn about 1200 px wide, in a frame about 176 px wide; all 34 figures
// came to 10.1 MB, which a first visit downloaded beside the engine. The build
// makes a small copy of each figure, sized for the frame, and the start screen
// loads only those (src/lib/startPanel.ts names them). They are made from the
// figures on every build, so a new example has its picture with nothing to
// remember, and a missing figure fails the build. The pages keep the figures.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import type { PluginOption } from "vite";
import {
  TUTORIAL_FIGURE,
  exampleTileUrl,
  parseStartPanel,
  tileUrlOf,
  type StartPanelSection,
} from "./src/lib/startPanel";
import { siteFiles } from "./vite-site-files";
import type { BuiltFile } from "./vite-service-worker";

const PUBLIC_DIR = fileURLToPath(new URL("./public/", import.meta.url));

/**
 * The box a picture is fitted into, keeping its proportions: twice the
 * content box of a tile's frame (16:10, less its padding and border,
 * StartScreen.module.css) for a tile about 222 px wide, as a desktop window
 * draws it, so a picture stays sharp on a high-resolution display.
 */
export const TILE_BOX = { width: 400, height: 250 } as const;

// Lossy WebP with lossless alpha: element edges and contour bands look as
// they did when the tile drew the full-size PNG, at half the bytes of a
// 256-colour PNG of the same size.
const WEBP = { quality: 80 } as const;

/** The examples the start screen lists (written by the example report). */
export function readStartPanel(): StartPanelSection[] {
  const file = join(PUBLIC_DIR, "examples/start-panel.json");
  return parseStartPanel(JSON.parse(readFileSync(file, "utf8")));
}

/** Every picture the start screen shows: its URL → the figure it is made of. */
export function startScreenFigures(
  sections: readonly StartPanelSection[],
): Map<string, string> {
  const tutorial = join(PUBLIC_DIR, TUTORIAL_FIGURE);
  if (!existsSync(tutorial))
    throw new Error(`the Tutorial tile's figure ${tutorial} is missing`);
  const figures = new Map([[tileUrlOf(TUTORIAL_FIGURE), tutorial]]);
  const site = siteFiles();
  for (const { examples } of sections)
    for (const { id } of examples) {
      const file = site.get(`${id}.png`);
      if (!file)
        throw new Error(
          `the start screen lists example "${id}", which has no ${id}.png in the site folders`,
        );
      figures.set(exampleTileUrl(id), file);
    }
  return figures;
}

/** The start screen's picture of a figure, as WebP bytes. */
export function makeTile(figure: string): Promise<Uint8Array> {
  return sharp(figure)
    .resize({ ...TILE_BOX, fit: "inside", withoutEnlargement: true })
    .webp(WEBP)
    .toBuffer();
}

function makeTiles(): Promise<BuiltFile[]> {
  return Promise.all(
    [...startScreenFigures(readStartPanel())].map(async ([url, figure]) => ({
      url,
      bytes: await makeTile(figure),
    })),
  );
}

/**
 * The plugin that serves the pictures in dev and writes them into the build,
 * and the pictures of this build, which the service worker stores.
 */
export function startTiles(): {
  plugin: PluginOption;
  files: () => Promise<BuiltFile[]>;
} {
  let built: Promise<BuiltFile[]> | null = null;
  const files = () => {
    built ??= makeTiles();
    return built;
  };
  let outDir: string | null = null;
  return {
    files,
    plugin: {
      name: "kofem-start-tiles",
      configResolved(config) {
        outDir = config.build.outDir;
      },
      // Made per request, so a regenerated figure shows on reload.
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          const path = (req.url ?? "").split("?")[0];
          const figure = path.endsWith(".tile.webp")
            ? startScreenFigures(readStartPanel()).get(path)
            : undefined;
          if (!figure) {
            next();
            return;
          }
          makeTile(figure).then((bytes) => {
            res.setHeader("Content-Type", "image/webp");
            res.end(bytes);
          }, next);
        });
      },
      async writeBundle() {
        if (outDir === null) throw new Error("the build has no output folder");
        for (const { url, bytes } of await files()) {
          const target = join(outDir, url);
          mkdirSync(dirname(target), { recursive: true });
          writeFileSync(target, bytes);
        }
      },
    },
  };
}
