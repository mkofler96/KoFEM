// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-537: the Boundary conditions rows of the model tree and the card headers
// in the panel show a symbol for their kind instead of a coloured dot. The
// symbol is decoration next to the row's name, so it is hidden from assistive
// technology and the row keeps its name as its accessible name.

import { test, expect } from "./coverage";
import type { Locator, Page } from "@playwright/test";

type Store = {
  getState(): {
    bcGroups: { id: number; name: string }[];
    loadGroups: { id: number; name: string }[];
    tieGroups: { id: number; name: string }[];
  };
};

async function openTiedCantilever(page: Page) {
  await page.goto("/app/?example=tie-cantilever");
  await page.waitForFunction(
    () =>
      (window as unknown as { __kofemStore?: Store }).__kofemStore?.getState()
        .tieGroups.length,
  );
  return page.evaluate(() => {
    const state = (
      window as unknown as { __kofemStore: Store }
    ).__kofemStore.getState();
    return {
      support: state.bcGroups[0],
      load: state.loadGroups[0],
      tie: state.tieGroups[0],
    };
  });
}

async function expectSymbol(scope: Locator, symbol: string) {
  const icon = scope.locator("svg[data-symbol]");
  await expect(icon).toHaveCount(1);
  await expect(icon).toHaveAttribute("data-symbol", symbol);
  await expect(icon).toHaveAttribute("aria-hidden", "true");
  const box = await icon.boundingBox();
  if (!box) throw new Error(`the ${symbol} symbol is not laid out`);
  expect(box.width).toBe(14);
  expect(box.height).toBe(14);
}

test("each boundary row and card header shows its kind's symbol", async ({
  page,
}) => {
  const { support, load, tie } = await openTiedCantilever(page);
  const row = (kind: string, id: number) =>
    page.getByTestId(`tree-${kind}-${id}`);

  await expectSymbol(row("bc", support.id), "support");
  await expectSymbol(row("load", load.id), "force");
  await expectSymbol(row("tie", tie.id), "tie");
  await expect(row("load", load.id)).toHaveAccessibleName(load.name);

  // The properties panel: the aside under the panel title.
  const panel = page.locator("aside", { has: page.getByTestId("panel-title") });
  await row("tie", tie.id).click();
  await expectSymbol(panel, "tie");
  await row("bc", support.id).click();
  await expectSymbol(panel, "support");

  // The load's symbol follows its kind when the user changes it.
  await row("load", load.id).click();
  await expectSymbol(panel, "force");
  const form = page.getByTestId("load-edit-form");
  await form.locator("select").selectOption("moment");
  await form.getByRole("button", { name: "Save" }).click();
  await expectSymbol(panel, "moment");
  await expectSymbol(row("load", load.id), "moment");
});
