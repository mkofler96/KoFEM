// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-540: while a mesh or a solve runs, a card in the panel names the stage
// it is in — Netgen's step k of 4, the engine restart, the preconditioner
// build — and shows a percentage only while CG iterates. The log stays hidden
// until "Show log" unfolds it beneath the bar. The stage names and the percentage mapping are unit-tested in
// tests/unit/analysis-progress.test.ts.

import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";
import { gotoApp, gotoExample } from "./fixtures/app";
import { fakeImport } from "./fixtures/mesh";
import { openTree } from "./fixtures/tree";
import {
  holdAfter,
  holdNow,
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

// Let the held worker go on until it names the stage `message`, and wait for
// the card to show it. The worker can name two stages within one frame, which
// the card then draws as the later one alone, so each is held until it has
// been seen (KOF-672).
async function goOnTo(
  page: Page,
  message: { stage: string; step?: number },
  title: string,
): Promise<void> {
  await holdAfter(page, { stageProgress: message });
  await releaseGate(page);
  await waitUntilHeld(page);
  await expect(card(page)).toHaveAttribute("data-stage", message.stage);
  await expect(card(page).getByTestId("progress-title")).toHaveText(title);
}

test("the card names each stage of a mesh and a solve in order @pipeline", async ({
  page,
}) => {
  await installWorkerGate(page);
  await recordCard(page);
  await gotoExample(page, "axial-bar");
  await openTree(page, "mesh");
  await expect(card(page)).toHaveCount(0);

  const beforeMesh = await seenCount(page);
  await holdNow(page);
  await page.getByRole("button", { name: "⟳ Regenerate mesh" }).click();
  for (const step of [1, 2, 3, 4])
    await goOnTo(
      page,
      { stage: "meshing", step },
      `Meshing · step ${step} of 4`,
    );
  // Hold the restarted engine short of ready, so the solve meets the restart.
  await holdAfter(page, { engineStatus: {} });
  await releaseGate(page);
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
  await goOnTo(page, { stage: "assembling" }, "Solving · assembling");
  await goOnTo(
    page,
    { stage: "preconditioner" },
    "Solving · building preconditioner",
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

test("the log stays hidden until Show log unfolds it beneath the bar @pipeline", async ({
  page,
}) => {
  await gotoExample(page, "axial-bar");
  await openTree(page, "mesh");
  await page.getByRole("button", { name: "⟳ Regenerate mesh" }).click();
  await expect(card(page)).toHaveAttribute("data-stage", "done");

  // No log on screen: no log section, no lines.
  await expect(page.getByText("LOGS", { exact: true })).toHaveCount(0);
  await expect(page.getByTestId("progress-log")).toHaveCount(0);
  await expect(page.getByText(/\[netgen\] step 4\/4/)).toHaveCount(0);

  await card(page).getByRole("button", { name: "Show log" }).click();
  const log = card(page).getByTestId("progress-log");
  await expect(log).toBeVisible();
  await expect(log).toContainText("[netgen] step 4/4");
  // Beneath the bar, inside the card.
  const title = await card(page).getByTestId("progress-title").boundingBox();
  const logBox = await log.boundingBox();
  expect(title).not.toBeNull();
  expect(logBox).not.toBeNull();
  if (title !== null && logBox !== null)
    expect(logBox.y).toBeGreaterThan(title.y + title.height);

  await card(page).getByRole("button", { name: "Hide log" }).click();
  await expect(page.getByTestId("progress-log")).toHaveCount(0);
});

test("a failed mesh keeps the line, says Failed, and its log opens", async ({
  page,
}) => {
  await gotoApp(page);
  // The injected geometry bytes are not a STEP file: the mesh fails when the
  // worker reloads them.
  await fakeImport(page);
  await page.getByTestId("mesh-generate").click();
  await expect(card(page)).toHaveAttribute("data-stage", "failed");
  await expect(card(page).getByTestId("progress-title")).toHaveText("Failed");
  await card(page).getByRole("button", { name: "Show log" }).click();
  await expect(card(page).getByTestId("progress-log")).toContainText(
    "Reloading STEP geometry",
  );
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("Show log unfolds the log inside the open drawer @pipeline", async ({
    page,
  }) => {
    await gotoExample(page, "axial-bar");
    await page.getByRole("button", { name: "Show panel" }).click();
    await openTree(page, "mesh");
    await page.getByRole("button", { name: "⟳ Regenerate mesh" }).click();
    await expect(card(page)).toHaveAttribute("data-stage", "done");
    await card(page).getByRole("button", { name: "Show log" }).click();
    const log = card(page).getByTestId("progress-log");
    await expect(log).toBeVisible();
    const box = await log.boundingBox();
    expect(box).not.toBeNull();
    if (box !== null) expect(box.x + box.width).toBeLessThanOrEqual(390);
  });
});
