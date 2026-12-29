// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-632: Load analysis says "Not a KoFEM file (.vtu, .zip or .yaml)" only for a
// file that is not ours or too broken to read. A KoFEM file refused for a
// reason the user acts on (a newer version, an invalid entry) keeps that
// reason as the message.

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import "../support/browser-globals.mjs";
import { editMeta } from "../support/analysis-meta.mjs";

const { parseAnalysisFile } = await import("../../src/lib/analysisFile");
const { loadFailureOf } = await import("../../src/store/loadFailure");

const EXAMPLE = readFileSync(
  new URL(
    "../../../examples/gallery/site/cantilever-beam.vtu",
    import.meta.url,
  ),
  "utf8",
);

function refusal(text: string) {
  try {
    parseAnalysisFile(text);
  } catch (err) {
    return loadFailureOf(err);
  }
  throw new Error("the file was not refused");
}

test("a file that is not ours is not a KoFEM file", () => {
  expect(refusal("<NotVtk></NotVtk>").title).toBe(
    "Not a KoFEM file (.vtu, .zip or .yaml)",
  );
  expect(
    refusal(
      '<VTKFile type="UnstructuredGrid"><UnstructuredGrid></UnstructuredGrid></VTKFile>',
    ).title,
  ).toBe("Not a KoFEM file (.vtu, .zip or .yaml)");
  expect(refusal(EXAMPLE.replace(/<Piece[^>]*>/, "<Piece>")).title).toBe(
    "Not a KoFEM file (.vtu, .zip or .yaml)",
  );
});

test("a KoFEM file refused for a reason the user acts on says that reason", () => {
  const newer = refusal(
    editMeta(EXAMPLE, (meta: { version: number }) => {
      meta.version = 99;
    }),
  );
  expect(newer.title).not.toContain("Not a KoFEM file");
  expect(newer.title).toContain("Could not load analysis");
  expect(newer.detail).toBeNull();
  const invalid = refusal(
    editMeta(EXAMPLE, (meta: { cadFaces: unknown }) => {
      meta.cadFaces = "faces";
    }),
  );
  expect(invalid.title).toContain('"cadFaces"');
});
