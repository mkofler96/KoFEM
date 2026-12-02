// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Why a saved analysis or a problem report is refused, in the language the
// app speaks (KOF-470). Analytics still sorts a refusal a user reads in
// German by the English it was translated from.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import "../support/browser-globals.mjs";

const { useLocaleStore } = await import("../../src/i18n/useLocale");
const { parseAnalysisFile } = await import("../../src/lib/analysisFile");
const { parseReport, REPORT_MANIFEST } =
  await import("../../src/lib/bugReport");
const { createZip } = await import("../../src/lib/zip");
const { categorizeError } = await import("../../src/lib/analytics");

const refusal = (open: () => unknown): string => {
  try {
    open();
  } catch (err) {
    return (err as Error).message;
  }
  throw new Error("the file was not refused");
};

const asyncRefusal = async (open: () => Promise<unknown>): Promise<string> => {
  try {
    await open();
  } catch (err) {
    return (err as Error).message;
  }
  throw new Error("the report was not refused");
};

// A .vtu document KoFEM did not write: no KoFEM FieldData entry.
const FOREIGN_VTU =
  '<VTKFile type="UnstructuredGrid"><UnstructuredGrid></UnstructuredGrid></VTKFile>';

const reportWithManifest = (manifest: string) =>
  createZip(
    [{ name: REPORT_MANIFEST, data: new TextEncoder().encode(manifest) }],
    new Date(2026, 0, 1),
  );

describe("in English", () => {
  test("a file KoFEM did not write is refused as before", () => {
    expect(refusal(() => parseAnalysisFile("<html></html>"))).toBe(
      "Not a KoFEM analysis file: expected a VTK XML UnstructuredGrid (.vtu) document",
    );
  });
});

describe("in German", () => {
  beforeAll(() => useLocaleStore.setState({ locale: "de" }));
  afterAll(() => useLocaleStore.setState({ locale: "en" }));

  test("a file that is no .vtu document is refused in German", () => {
    expect(refusal(() => parseAnalysisFile("<html></html>"))).toBe(
      "Keine KoFEM-Analysedatei: erwartet wird ein VTK-XML-Dokument vom Typ UnstructuredGrid (.vtu)",
    );
  });

  test("a .vtu without KoFEM's entry is refused in German", () => {
    expect(refusal(() => parseAnalysisFile(FOREIGN_VTU))).toStartWith(
      "Keine KoFEM-Analysedatei:",
    );
  });

  test("a problem report of another version is refused in German", async () => {
    const zip = await reportWithManifest(
      JSON.stringify({ format: "kofem-report", version: 99 }),
    );
    expect(await asyncRefusal(() => parseReport(zip))).toBe(
      "Berichtsversion 99 wird nicht unterstützt (dieses KoFEM liest Version 1)",
    );
  });

  test("a report whose manifest is no JSON is refused in German", async () => {
    const zip = await reportWithManifest("{");
    expect(await asyncRefusal(() => parseReport(zip))).toBe(
      `${REPORT_MANIFEST} ist kein gültiges JSON`,
    );
  });

  test("analytics sorts a German refusal as its English", () => {
    const german = refusal(() => parseAnalysisFile(FOREIGN_VTU));
    useLocaleStore.setState({ locale: "en" });
    const english = refusal(() => parseAnalysisFile(FOREIGN_VTU));
    useLocaleStore.setState({ locale: "de" });
    expect(german).not.toBe(english);
    expect(categorizeError(new Error(german))).toBe(
      categorizeError(new Error(english)),
    );
    expect(categorizeError(new Error(german))).toBe("invalid_input");
  });
});
