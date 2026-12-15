// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// One name per thing (KOF-633): the face-picking box under a new support,
// load, tie, contact or coupling is headed with the same words as the panel
// title above it, in every language, and its buttons use the same noun.

import { expect, test } from "bun:test";
import { LOCALES } from "../../src/i18n/locale";
import { boundaryMessages } from "../../src/i18n/messages/boundary";
import { shellMessages } from "../../src/i18n/messages/shell";
import { solveMessages } from "../../src/i18n/messages/solve";

const PAIRS = [
  ["newBc", "newSupport"],
  ["newLoad", "newLoad"],
  ["newTie", "newTie"],
  ["newContactForm", "newContact"],
  ["newCoupling", "newCoupling"],
] as const;

for (const [pick, title] of PAIRS)
  test(`the ${pick} pick box is headed like the ${title} panel`, () => {
    for (const locale of LOCALES)
      expect(boundaryMessages[locale][pick]).toBe(shellMessages[locale][title]);
  });

test("the + Add buttons name the thing in plain lower-case words", () => {
  expect(boundaryMessages.en.addBc).toBe("+ Add support");
  expect(boundaryMessages.en.addLoad).toBe("+ Add load");
  expect(boundaryMessages.en.addTie).toBe("+ Add tie");
  expect(boundaryMessages.en.addContact).toBe("+ Add contact");
  expect(boundaryMessages.en.addCoupling).toBe("+ Add coupling");
});

test("the support form and the pre-flight row call a support a support", () => {
  expect(boundaryMessages.en.applyBc).toBe("Apply support");
  expect(boundaryMessages.en.editBc).toBe("Edit support");
  expect(boundaryMessages.en.deleteBc).toBe("Delete support");
  expect(solveMessages.en.noSupport).toBe("No support");
  expect(solveMessages.en.supportsApplied(4)).toBe(
    "Supports applied · 4 nodes fixed",
  );
});
