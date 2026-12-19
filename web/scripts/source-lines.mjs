// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Write web/source-lines.json, the line index the build numbers cited source
// lines from (source-links.mjs). The package.json pre-hooks run this.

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
  // Docker context (web/ only): use the index copied in.
  readSourceLineIndex();
  console.log(
    `No repo scripts/ in this context — using ${SOURCE_LINES} as provisioned.`,
  );
}
