// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What of the example folders the site publishes (vite-site-files).

import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { siteFiles } from "../../vite-site-files";

test("the site has the examples' files, and not their studies", () => {
  const gallery = fileURLToPath(
    new URL("../../../examples/gallery/site/", import.meta.url),
  );
  const paths = [...siteFiles([gallery]).keys()];
  expect(paths).toContain("cantilever-beam.step");
  expect(paths.filter((path) => path.endsWith(".yaml"))).toEqual([]);
});
