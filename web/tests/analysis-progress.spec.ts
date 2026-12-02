// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-540: while a mesh or a solve runs, a card in the panel names the stage
// it is in — Netgen's step k of 4, the engine restart, the preconditioner
// build — and shows a percentage only while CG iterates. Its "Show logs" link
// opens the log over the whole viewport; closing it returns the user to where
// they were. The stage names and the percentage mapping are unit-tested in
// tests/unit/analysis-progress.test.ts.

import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";
import { gotoExample } from "./fixtures/app";
import { openTree } from "./fixtures/tree";
import {
  holdAfter,
  installWorkerGate,
  releaseGate,
  waitUntilHeld,
} from "./fixtures/workerGate";

type Seen = { stage: string; title: string; percent: string | null };
type RecorderWindow = Window & { __progressSeen: Seen[] };

// Record every state the card shows, in order: its stage, its title and its
// percentage, each time one of them changes, and "gone" when it leaves.
async function recordCard(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const seen: Seen[] = [];
    (window as unknown as RecorderWindow).__progressSeen = seen;
    const read = (): Seen => {
      const card = document.querySelector<HTMLElement>(
        "[data-testid=analysis-progress]",
      );
      if (card === null) return { stage: "gone", title: "", percent: null };
      return {
        stage: card.dataset.stage ?? "",
        title:
          card.querySelector("[data-testid=progress-title]")?.textContent ?? "",
        percent: card.dataset.percent ?? null,
      };
    };
    const note = () => {
      const now = read();
      const last = seen.at(-1);
      if (
        last === undefined ||
        last.stage !== now.stage ||
        last.title !== now.title ||
        last.percent !== now.percent
      )
        seen.push(now);
    };
    new MutationObserver(note).observe(document, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    });
  });
}

function seenSince(page: Page, from: number): Promise<Seen[]> {
  return page.evaluate(
    (start) =>
      (window as unknown as RecorderWindow).__progressSeen.slice(start),
    from,
  );
}

function seenCount(page: Page): Promise<number> {
  return page.evaluate(
    () => (window as unknown as RecorderWindow).__progressSeen.length,
  );
}

// The stages in the order they were first seen.
function stageOrder(seen: Seen[]): string[] {
  const order: string[] = [];
  for (const { stage } of seen) if (order.at(-1) !== stage) order.push(stage);
  return order;
}

const card = (page: Page) => page.getByTestId("analysis-progress");

test("the card names each stage of a mesh and a solve in order @pipeline", async ({
  page,
}) => {
  await installWorkerGate(page);
  await recordCard(page);
  await gotoExample(page, "axial-bar");
  await openTree(page, "mesh");
  await expect(card(page)).toHaveCount(0);

  // Hold the restarted engine short of ready, so the solve meets the restart.
  await holdAfter(page, { engineStatus: {} });
  const beforeMesh = await seenCount(page);
  await page.getByRole("button", { name: "⟳ Regenerate mesh" }).click();
  await expect(card(page)).toHaveAttribute("data-stage", "done");

  const mesh = await seenSince(page, beforeMesh);
  const steps = mesh.filter((s) => s.stage === "meshing").map((s) => s.title);
  expect(steps).toEqual([
    "Meshing · step 1 of 4",
    "Meshing · step 2 of 4",
    "Meshing · step 3 of 4",
    "Meshing · step 4 of 4",
  ]);
  expect(stageOrder(mesh).filter((s) => s !== "starting")).toEqual([
    "meshing",
    "done",
  ]);
  expect(mesh.every((s) => s.percent === null)).toBe(true);
  await expect(card(page).getByTestId("progress-title")).toHaveText(
    /^Done in \d+\.\d s$/,
  );

  await waitUntilHeld(page);
  await openTree(page, "static");
  const beforeSolve = await seenCount(page);
  await page.getByRole("button", { name: "▶  Run static solve" }).click();
  await expect(card(page)).toHaveAttribute("data-stage", "engine");
  await expect(card(page).getByTestId("progress-title")).toHaveText(
    "Restarting engine…",
  );
  await releaseGate(page);
  // A successful solve opens the results; the solve's card says it is done.
  await expect
    .poll(async () => (await seenSince(page, beforeSolve)).at(-1)?.stage)
    .toMatch(/^(done|gone)$/);

  const solve = await seenSince(page, beforeSolve);
  const order = stageOrder(solve).filter((s) => s !== "starting");
  expect(order.slice(0, 4)).toEqual([
    "engine",
    "assembling",
    "preconditioner",
    "iterating",
  ]);
  expect(order.slice(4).every((s) => s === "done" || s === "gone")).toBe(true);
  expect(solve.find((s) => s.stage === "preconditioner")?.title).toBe(
    "Solving · building preconditioner",
  );

  // A percentage only while iterating, never falling, below 100 until the end.
  for (const s of solve)
    if (s.stage !== "iterating") expect(s.percent).toBeNull();
  const percents = solve
    .filter((s) => s.percent !== null)
    .map((s) => Number(s.percent));
  expect(percents.length).toBeGreaterThan(0);
  for (let i = 1; i < percents.length; i++)
    expect(percents[i]).toBeGreaterThanOrEqual(percents[i - 1]);
  expect(Math.max(...percents)).toBeLessThan(100);
  for (const s of solve.filter((s) => s.stage === "iterating"))
    expect(s.title).toMatch(
      s.percent === null
        ? /^Solving · iteration \d+$/
        : new RegExp(`^Solving ${s.percent}% · iteration \\d+$`),
    );

  // Back on the study, the card says the solve is done.
  await openTree(page, "static");
  await expect(card(page)).toHaveAttribute("data-stage", "done");
});

test("Show logs opens the log over the viewport and closing it returns to the panel as it was @pipeline", async ({
  page,
}) => {
  await gotoExample(page, "axial-bar");
  await openTree(page, "mesh");
  await page.getByRole("button", { name: "⟳ Regenerate mesh" }).click();
  await expect(card(page)).toHaveAttribute("data-stage", "done");

  // Scroll the panel to the card, so the position is not simply the top.
  const scroller = page.getByTestId("panel-scroll");
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  const before = {
    title: await page.getByTestId("panel-title").textContent(),
    scrollTop: await scroller.evaluate((el) => el.scrollTop),
    camera: await page.evaluate(() =>
      (
        window as unknown as { __kofemViewport: { camera(): unknown } }
      ).__kofemViewport.camera(),
    ),
  };
  expect(before.scrollTop).toBeGreaterThan(0);

  const showLogs = card(page).getByRole("button", { name: "Show logs" });
  await showLogs.click();
  const overlay = page.getByRole("dialog", { name: "Logs" });
  await expect(overlay).toBeVisible();
  await expect(overlay).toContainText("[netgen] step 4/4");
  // It covers the whole viewport.
  const box = await overlay.boundingBox();
  const size = page.viewportSize();
  expect(box).not.toBeNull();
  expect(size).not.toBeNull();
  if (box !== null && size !== null) {
    expect(box.width).toBeCloseTo(size.width, 0);
    expect(box.height).toBeCloseTo(size.height, 0);
  }

  await overlay.getByRole("button", { name: "Close logs" }).click();
  await expect(overlay).toHaveCount(0);
  await expect(showLogs).toBeFocused();
  expect({
    title: await page.getByTestId("panel-title").textContent(),
    scrollTop: await scroller.evaluate((el) => el.scrollTop),
    camera: await page.evaluate(() =>
      (
        window as unknown as { __kofemViewport: { camera(): unknown } }
      ).__kofemViewport.camera(),
    ),
  }).toEqual(before);

  // Keyboard focus stays in the overlay: the app beneath it is out of reach.
  await showLogs.click();
  await expect(overlay).toBeVisible();
  for (let tab = 0; tab < 4; tab++) {
    await page.keyboard.press("Tab");
    expect(
      await page.evaluate(() => {
        const active = document.activeElement;
        return (
          active === null ||
          active === document.body ||
          document
            .querySelector("[data-testid=log-overlay]")
            ?.contains(active) === true
        );
      }),
    ).toBe(true);
  }

  // Escape closes it too.
  await page.keyboard.press("Escape");
  await expect(overlay).toHaveCount(0);
  expect(await scroller.evaluate((el) => el.scrollTop)).toBe(before.scrollTop);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("closing the log overlay leaves the drawer open on the same panel @pipeline", async ({
    page,
  }) => {
    await gotoExample(page, "axial-bar");
    await page.getByRole("button", { name: "Show panel" }).click();
    await openTree(page, "mesh");
    await page.getByRole("button", { name: "⟳ Regenerate mesh" }).click();
    await expect(card(page)).toHaveAttribute("data-stage", "done");
    const title = await page.getByTestId("panel-title").textContent();

    await card(page).getByRole("button", { name: "Show logs" }).click();
    const overlay = page.getByRole("dialog", { name: "Logs" });
    await expect(overlay).toBeVisible();
    await overlay.getByRole("button", { name: "Close logs" }).click();
    await expect(overlay).toHaveCount(0);
    await expect(page.getByTestId("panel-title")).toHaveText(title ?? "");
    await expect(card(page)).toBeVisible();
  });
});
