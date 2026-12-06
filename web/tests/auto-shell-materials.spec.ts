// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-415: a body marked Shell is idealised at solve time, and the solid
// bodies around it keep their own materials, as on the explicit mixed path.
// A thin plate (body 1, Shell) stands on a block split into a steel and an
// aluminium body (tests/support/plate-on-blocks.mjs); the static solve runs
// to a result instead of refusing the two solid materials.

import { test, expect } from "./coverage";
import { openTree } from "./fixtures/tree";
import { bootstrapPlateOnBlocks } from "./fixtures/plateOnBlocks";

test("auto-shell: solid bodies of two materials solve, each with its own @pipeline", async ({
  page,
}) => {
  await bootstrapPlateOnBlocks(page);
  await openTree(page, "static");
  const run = page.getByRole("button", { name: /Run static solve/ });
  await expect(run).toBeEnabled();
  await run.click();

  // The solve ends in a result or in the error banner; either settles it.
  const solveError = page.getByTestId("solve-error");
  const outcome = async () => {
    if ((await solveError.count()) > 0) return await solveError.innerText();
    return page.evaluate(() => {
      const state = (
        window as unknown as {
          __kofemStore: { getState(): { result: unknown; mode: string } };
        }
      ).__kofemStore.getState();
      return state.result !== null && state.mode === "results"
        ? "result"
        : "solving";
    });
  };
  await expect.poll(outcome).not.toBe("solving");
  expect(await outcome()).toBe("result");
});
