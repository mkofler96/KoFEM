// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The one loader of the 2D article's evidence record, which
// plane-evidence.mjs writes with --report and checks without it.
import { readFileSync } from "node:fs";

export const planeRecordUrl = new URL(
  "../../public/theory/plane.json",
  import.meta.url,
);

/** The committed record of the 2D worked examples. */
export const loadPlaneRecord = () =>
  JSON.parse(readFileSync(planeRecordUrl, "utf8"));
