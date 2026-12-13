// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A recipe names only the steps the pipeline builds (KOF-590): a key it does
// not know, such as a misspelt step, is refused instead of being left out of
// the model without a word.

import { expect, test } from "bun:test";
import { validateRecipe } from "../../../examples/validation/lib/recipe.mjs";
import { hangerHanging } from "../../../examples/validation/contact-hooks.mjs";

test("a recipe with contacts is valid", () => {
  expect(() => validateRecipe("hanger", hangerHanging)).not.toThrow();
});

test("a key the pipeline does not build is refused", () => {
  const { contacts, ...rest } = hangerHanging;
  expect(() =>
    validateRecipe("hanger", { ...rest, contact: contacts }),
  ).toThrow('recipe "hanger": unknown key contact');
});

test("a contact takes nothing but its name, faces and sliding", () => {
  const [first, ...others] = hangerHanging.contacts;
  expect(() =>
    validateRecipe("hanger", {
      ...hangerHanging,
      contacts: [{ ...first, friction: 0.2 }, ...others],
    }),
  ).toThrow(
    'recipe "hanger".contacts[0]: a contact has nothing to set but its name, faces and sliding, got friction',
  );
});
