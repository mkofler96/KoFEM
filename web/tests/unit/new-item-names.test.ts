// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// One name per thing (KOF-633): the face-picking box under a new support,
// load, tie, contact or coupling is headed with the same words as the panel
// title above it, in every language, and its "+ Add" button uses the same
// noun. Before, the panel said "New tie" over a box that said "New Tie", and
// "New support" over "New BC".

import { expect, test } from "bun:test";
import { LOCALES } from "../../src/i18n/locale";
import { boundaryMessages } from "../../src/i18n/messages/boundary";
import { shellMessages } from "../../src/i18n/messages/shell";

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
