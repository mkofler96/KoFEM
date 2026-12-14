// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The pre-flight checks count what the user built (KOF-628): the bodies of
// the analysis, not the property table's entries, and the loads by what they
// act on. NAFEMS LE3 is one hemisphere of shells whose two loads are picked
// on edges of the quarter model.

import { test, expect } from "./coverage";
import { gotoExample } from "./fixtures/app";
import { openTree } from "./fixtures/tree";

test("LE3's pre-flight names its one material and its edge loads", async ({
  page,
}) => {
  await gotoExample(page, "nafems-le3");
  await openTree(page, "static");
  await expect(page.getByText(/^Material assigned · /)).toBeVisible();
  await expect(page.getByText(/^Materials assigned · /)).toHaveCount(0);
  await expect(page.getByText("Loads applied · 2 edge loads")).toBeVisible();
});
