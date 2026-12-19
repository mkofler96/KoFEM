// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Write web/source-lines.json, the line of every source text the example and
// Theory Guide pages cite, before a dev server or build: the build numbers the
// cited lines from it (source-links.mjs). The pre-hooks in package.json run
// this.
//
//   - In a checkout: index the pages against the tree they are built from.
//   - Docker build context (web/ alone, no repo scripts/ and none of the cited
//     files): use the index copied in, written by this script beforehand, and
//     fail if it is missing.

import { existsSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  SOURCE_LINES,
  citingPages,
  readSourceLineIndex,
  sourceLineIndex,
} from "../source-links.mjs";

const repoScripts = fileURLToPath(new URL("../../scripts/", import.meta.url));

if (existsSync(repoScripts)) {
  const index = sourceLineIndex(citingPages());
  writeFileSync(SOURCE_LINES, `${JSON.stringify(index, null, 2)}\n`);
  const cited = Object.values(index).reduce(
    (sum, lines) => sum + Object.keys(lines).length,
    0,
  );
  console.log(`Indexed ${cited} cited source lines in ${SOURCE_LINES}.`);
} else {
  readSourceLineIndex();
  console.log(
    `No repo scripts/ in this context — using ${SOURCE_LINES} as provisioned.`,
  );
}
