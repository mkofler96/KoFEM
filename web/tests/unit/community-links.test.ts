// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect, test } from "bun:test";
import { fileUrl, isPicture, modelFormat } from "../../src/community/contract";
import { linkedDesignFile, solverUrl } from "../../src/community/solverLink";

test("the file's name decides how it is shown", () => {
  expect(modelFormat("a/Bracket.STP")).toBe("step");
  expect(modelFormat("bracket.stl")).toBe("stl");
  expect(modelFormat("bracket.3mf")).toBeNull();
  expect(isPicture("look.PNG")).toBe(true);
  expect(isPicture("look.svg")).toBe(false);
});

test("a file's address escapes its name and keeps its folders", () => {
  expect(fileUrl("d1", 2, "parts/left pot#1.stl")).toBe(
    "/community/api/designs/d1/2/files/parts/left%20pot%231.stl",
  );
});

test("the solver opens community files only", () => {
  const file = fileUrl("d1", 1, "parts/left pot.step");
  const { search } = new URL(solverUrl(file), "http://localhost");
  expect(linkedDesignFile(search)).toBe(file);
  expect(linkedDesignFile("?example=cantilever")).toBeNull();
  for (const other of [
    "https://evil.example/community/api/designs/x",
    "//evil.example/community/api/designs/x",
    "/community/api/designs/../../../app/",
  ])
    expect(() =>
      linkedDesignFile(`?design=${encodeURIComponent(other)}`),
    ).toThrow(/not a file of KoFEM community/);
});
