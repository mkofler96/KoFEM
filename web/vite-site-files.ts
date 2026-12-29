// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { existsSync, readdirSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";

// The files each example is opened and drawn from live outside web/, with
// everything else example-related: the <id>.vtu and <id>.model.step the app's
// `?example=` loader fetches, the <id>.step its page offers for import and the
// <id>.png figure of its page. They are served at /examples/, next to the
// pages, from two folders: examples/gallery/site/, and the example dataset's
// site/ for the examples too large for git (examples/README.md), which
// `bun run dataset:fetch` fetches. The Docker build receives them as the named
// build contexts "gallery" and "dataset" (web/Dockerfile), so the image serves
// every file itself.
const SITE_DIRS = [
  fileURLToPath(new URL("../examples/gallery/site/", import.meta.url)),
  fileURLToPath(new URL("../examples/dataset/site/", import.meta.url)),
];

/**
 * Every file of the site folders, without the studies, by its path under /examples/. A path in both
 * folders would serve one and hide the other, so it is refused.
 */
export function siteFiles(dirs = SITE_DIRS): Map<string, string> {
  const files = new Map<string, string>();
  for (const dir of dirs) {
    if (!existsSync(dir))
      throw new Error(
        `${dir} is missing: run \`bun run dataset:fetch\` (just fetch-dataset) for the example dataset, or pass the folder as a Docker build context (web/Dockerfile).`,
      );
    for (const entry of readdirSync(dir, { recursive: true })) {
      const file = join(dir, String(entry));
      if (!statSync(file).isFile()) continue;
      // For the command line (docs/formats): the app opens no study.
      if (file.endsWith(".study.yaml")) continue;
      const path = String(entry).split(sep).join("/");
      const other = files.get(path);
      if (other)
        throw new Error(
          `/examples/${path} is in two site folders: ${other} and ${file}`,
        );
      files.set(path, file);
    }
  }
  return files;
}
