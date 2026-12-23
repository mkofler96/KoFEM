// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What a download is called (KOF-543): the model's name made safe for a
// file name, and the name a model takes from the CAD file it was imported
// from.

import { describe, expect, test } from "bun:test";
import {
  downloadName,
  modelFileStem,
  modelNameFromFile,
} from "../../src/lib/downloadName";

describe("modelNameFromFile", () => {
  test("drops the extension and keeps the rest as typed", () => {
    expect(modelNameFromFile("Wall Bracket.stp")).toBe("Wall Bracket");
    expect(modelNameFromFile("bracket.v2.STEP")).toBe("bracket.v2");
  });

  test("a name without an extension is kept whole", () => {
    expect(modelNameFromFile("bracket")).toBe("bracket");
  });
});

describe("modelFileStem", () => {
  test("runs of characters a file name cannot hold become one underscore", () => {
    expect(modelFileStem("Wall Bracket (final)")).toBe("Wall_Bracket_final");
  });

  test("letters outside ASCII stay", () => {
    expect(modelFileStem("Träger Ø20")).toBe("Träger_Ø20");
  });

  test("a blank name has no stem", () => {
    expect(modelFileStem("  ")).toBeNull();
    expect(modelFileStem("***")).toBeNull();
  });
});

describe("downloadName", () => {
  test("starts with the model's name", () => {
    expect(downloadName("Wall Bracket", "-report", "html")).toBe(
      "Wall_Bracket-report.html",
    );
    expect(downloadName("tube", "", "vtu")).toBe("tube.vtu");
  });

  test("an unnamed model downloads as kofem", () => {
    expect(downloadName("", "", "vtu")).toBe("kofem.vtu");
  });
});
