// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect, type Page } from "@playwright/test";

// Unfold the panel's run log (KOF-540): it stays hidden until "Show log" on
// the progress line is pressed, and stays open once it is.
export async function showRunLog(page: Page): Promise<void> {
  const card = page.getByTestId("analysis-progress");
  const hide = card.getByRole("button", { name: "Hide log" });
  if ((await hide.count()) === 0)
    await card.getByRole("button", { name: "Show log" }).click();
  await expect(card.getByTestId("progress-log")).toBeVisible();
}
