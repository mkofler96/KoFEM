// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-250: forces and pressures on faces (and shell edges) reach the solver as
// `surfaceLoads`, not nodal `loads`. The status bar counted only nodal load
// DOFs, so a model loaded entirely through faces showed no load count at all.
// These examples ship exactly one force group each and no nodal loads. The
// counts belong to the Boundary conditions step, so the test opens the load.
// A load is named by what it acts on (KOF-628): the shell's is on an edge.

import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";

interface LoadCounts {
  nodalLoadDofs: number;
  surfaceLoads: number;
}

async function openExample(page: Page, example: string): Promise<LoadCounts> {
  await page.goto(`/app/?example=${example}`);
  await expect(page.locator("nav")).toBeVisible();
  await page.waitForFunction(
    () =>
      (
        window as unknown as {
          __kofemStore?: { getState(): { surfaceLoads: unknown[] } };
        }
      ).__kofemStore?.getState().surfaceLoads.length,
    null,
  );
  return page.evaluate(() => {
    const state = (
      window as unknown as {
        __kofemStore: {
          getState(): { loads: unknown[]; surfaceLoads: unknown[] };
        };
      }
    ).__kofemStore.getState();
    return {
      nodalLoadDofs: state.loads.length,
      surfaceLoads: state.surfaceLoads.length,
    };
  });
}

for (const [example, body, label] of [
  ["mbb-beam-topopt", "solid face load", "1 face load"],
  ["plate-with-hole-shell", "shell edge load", "1 edge load"],
] as const) {
  test(`status bar counts a ${body} (${example})`, async ({ page }) => {
    const counts = await openExample(page, example);
    expect(counts).toEqual({ nodalLoadDofs: 0, surfaceLoads: 1 });

    await page.locator('[data-testid^="tree-load-"]').click();
    await expect(page.getByText(label, { exact: true })).toBeVisible();
    await expect(page.getByText(/load DOFs?$/)).toHaveCount(0);
  });
}
