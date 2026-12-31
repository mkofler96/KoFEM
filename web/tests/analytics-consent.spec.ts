// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { Page } from "@playwright/test";
import { test, expect } from "./coverage";
import { GA_ID, withAnalytics } from "./fixtures/analytics";
import {
  fixturePath,
  importIges,
  importStep,
  startEmptyAnalysis,
  waitForStore,
} from "./fixtures/app";
import {
  bootstrapCantilever,
  hingeBlockOnCantilever,
} from "./fixtures/cantilever";
import { openTree } from "./fixtures/tree";

// The consent-gated GA4 loader (vite-analytics.ts) and the product events
// behind it (src/lib/analytics.ts).

const PAGES = [
  "/",
  "/app/",
  "/examples/",
  "/privacy/",
  "/examples/axial-bar/",
  "/examples/mbb-beam-topopt/",
];
const CONSENT_KEY = "kofem_analytics_consent";

interface GaEvent {
  name: string;
  params: Record<string, string>;
}

function setConsent(page: Page, choice: "granted" | "denied") {
  return page.addInitScript(
    ([key, value]) => localStorage.setItem(key, value),
    [CONSENT_KEY, choice],
  );
}

// What the page handed to gtag, read back from the dataLayer.
function gaCalls(page: Page): Promise<unknown[][]> {
  return page.evaluate(() =>
    ((window as Window & { dataLayer?: IArguments[] }).dataLayer ?? []).map(
      (args) => JSON.parse(JSON.stringify(Array.from(args))) as unknown[],
    ),
  );
}

async function gaEvents(page: Page): Promise<GaEvent[]> {
  return (await gaCalls(page))
    .filter((call) => call[0] === "event")
    .map((call) => ({
      name: call[1] as string,
      params: call[2] as Record<string, string>,
    }));
}

async function eventNames(page: Page): Promise<string[]> {
  return (await gaEvents(page)).map((e) => e.name);
}

// The static study panel registers the solve hook once it is open.
async function triggerSolve(page: Page) {
  await openTree(page, "static");
  await page.waitForFunction(
    () =>
      typeof (window as Window & { __kofemTriggerSolve?: () => void })
        .__kofemTriggerSolve === "function",
  );
  await page.evaluate(() => {
    const trigger = (window as Window & { __kofemTriggerSolve?: () => void })
      .__kofemTriggerSolve;
    if (!trigger) throw new Error("__kofemTriggerSolve is not registered");
    trigger();
  });
}

const banner = (page: Page) =>
  page.getByRole("dialog", { name: "Cookie consent" });

test.describe("consent", () => {
  test("unanswered: every page asks, and nothing loads", async ({ page }) => {
    const googleRequests = await withAnalytics(page);
    for (const path of PAGES) {
      await page.goto(path);
      await expect(banner(page)).toBeVisible();
      expect(
        await page.evaluate(() => typeof (window as { gtag?: unknown }).gtag),
      ).toBe("undefined");
    }
    expect(googleRequests).toEqual([]);
  });

  test("declined: no request to Google on any page", async ({ page }) => {
    const googleRequests = await withAnalytics(page);
    await page.goto("/app/");
    await waitForStore(page);
    await banner(page).getByRole("button", { name: "Decline" }).click();
    await expect(banner(page)).toBeHidden();
    expect(
      await page.evaluate(
        (id) =>
          (window as unknown as Record<string, unknown>)[`ga-disable-${id}`],
        GA_ID,
      ),
    ).toBe(true);
    for (const path of PAGES) {
      await page.goto(path);
      await expect(banner(page)).toBeHidden();
    }
    expect(await gaCalls(page)).toEqual([]);
    expect(googleRequests).toEqual([]);
  });

  test("accepted: every page loads gtag.js and records a page view", async ({
    page,
  }) => {
    const googleRequests = await withAnalytics(page);
    await setConsent(page, "granted");
    for (const path of PAGES) {
      await page.goto(path);
      await expect(banner(page)).toBeHidden();
      const config = (await gaCalls(page)).find((c) => c[0] === "config");
      expect(config, `gtag config on ${path}`).toEqual([
        "config",
        GA_ID,
        {
          allow_google_signals: false,
          allow_ad_personalization_signals: false,
        },
      ]);
    }
    expect(googleRequests).toHaveLength(PAGES.length);
    expect(googleRequests.every((u) => u.includes(`id=${GA_ID}`))).toBe(true);
  });

  test("accepting in the app sends what happened while the banner was open", async ({
    page,
  }) => {
    const googleRequests = await withAnalytics(page);
    await page.goto("/app/");
    await expect(page.getByRole("banner")).toBeVisible();
    expect(googleRequests).toEqual([]);

    await banner(page).getByRole("button", { name: "Accept" }).click();
    await expect.poll(() => eventNames(page)).toContain("solver_opened");
    const opened = (await gaEvents(page)).find(
      (e) => e.name === "solver_opened",
    );
    expect(opened?.params.entry).toBe("direct");
    expect(googleRequests).toHaveLength(1);
  });

  test("withdrawn in the app: cookies go and later events are not sent", async ({
    page,
  }) => {
    await withAnalytics(page);
    await setConsent(page, "granted");
    await page.goto("/app/");
    await waitForStore(page);
    await expect.poll(() => eventNames(page)).toContain("solver_opened");
    await startEmptyAnalysis(page);
    await page.evaluate(() => {
      for (const cookie of ["_ga=GA1.1.123.456", "_ga_TEST000000=GS1.1.789"])
        document.cookie = `${cookie}; path=/`;
    });

    await page.getByRole("link", { name: "Cookie settings" }).click();
    await banner(page).getByRole("button", { name: "Decline" }).click();
    expect(await page.evaluate(() => document.cookie)).not.toContain("_ga");
    const before = await eventNames(page);

    // An empty model: solve_started is emitted at once, solve_failed when the
    // worker answers.
    await triggerSolve(page);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (
              window as unknown as {
                __kofemStore: {
                  getState(): { activeRun: { kind: string } | null };
                };
              }
            ).__kofemStore.getState().activeRun,
        ),
      )
      .toBe(null);
    expect(await eventNames(page)).toEqual(before);
    expect(
      await page.evaluate(() =>
        localStorage.getItem("kofem_analytics_consent"),
      ),
    ).toBe("denied");
  });

  test("without a measurement ID the app offers no cookie settings", async ({
    page,
  }) => {
    await page.goto("/app/");
    await expect(page.getByRole("banner")).toBeVisible();
    await expect(banner(page)).toBeHidden();
    await expect(
      page.getByRole("link", { name: "Cookie settings" }),
    ).toHaveCount(0);
  });
});

// KOF-569
const SESSION_TIMEOUT = "30:00";

// Headless Chromium keeps the page visible; switch the state the way a tab
// change or closing the tab does.
function setVisibility(page: Page, state: "hidden" | "visible") {
  return page.evaluate((visibility) => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => visibility,
    });
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
  }, state);
}

async function pageViews(page: Page): Promise<number> {
  return (await eventNames(page)).filter((n) => n === "page_view").length;
}

test.describe("sessions", () => {
  for (const path of ["/privacy/", "/app/"]) {
    test(`${path}: hidden after 30 min without a hit, the page sends a page_view first`, async ({
      page,
    }) => {
      await withAnalytics(page);
      await setConsent(page, "granted");
      await page.clock.install();
      await page.goto(path);
      await expect(banner(page)).toBeHidden();
      await page.clock.fastForward(SESSION_TIMEOUT);
      await page.clock.fastForward("00:01");

      await setVisibility(page, "hidden");
      expect(await pageViews(page)).toBe(1);

      // gtag.js reported the engagement with that hide: the session goes on.
      await setVisibility(page, "visible");
      await page.clock.fastForward("29:00");
      await setVisibility(page, "hidden");
      expect(await pageViews(page)).toBe(1);
    });
  }

  test("hidden within 30 min of the last hit, the page sends none", async ({
    page,
  }) => {
    await withAnalytics(page);
    await setConsent(page, "granted");
    await page.clock.install();
    await page.goto("/privacy/");
    await expect(banner(page)).toBeHidden();
    await page.clock.fastForward("29:00");
    await setVisibility(page, "hidden");
    await setVisibility(page, "visible");
    await page.clock.fastForward("29:00");
    await setVisibility(page, "hidden");
    expect(await pageViews(page)).toBe(0);
  });

  test("focus lost after 30 min without a hit: a page_view first", async ({
    page,
  }) => {
    await withAnalytics(page);
    await setConsent(page, "granted");
    await page.clock.install();
    await page.goto("/privacy/");
    await expect(banner(page)).toBeHidden();
    await page.clock.fastForward(SESSION_TIMEOUT);
    await page.clock.fastForward("00:01");
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    expect(await pageViews(page)).toBe(1);
  });

  test("focus lost within 30 min counts as a hit", async ({ page }) => {
    await withAnalytics(page);
    await setConsent(page, "granted");
    await page.clock.install();
    await page.goto("/privacy/");
    await expect(banner(page)).toBeHidden();
    await page.clock.fastForward("20:00");
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await page.clock.fastForward("11:00");
    await setVisibility(page, "hidden");
    expect(await pageViews(page)).toBe(0);
  });

  test("an app event after 30 min without a hit is preceded by a page_view", async ({
    page,
  }) => {
    await withAnalytics(page);
    await setConsent(page, "granted");
    await page.clock.install();
    await page.goto("/app/");
    await waitForStore(page);
    await expect
      .poll(() => eventNames(page))
      .toEqual(expect.arrayContaining(["solver_opened", "engine_ready"]));
    const before = (await eventNames(page)).length;
    await page.clock.fastForward(SESSION_TIMEOUT);
    await page.clock.fastForward("00:01");

    await page.getByTestId("feedback-button").click();
    await expect
      .poll(() => eventNames(page))
      .toContain("feedback_report_opened");
    expect((await eventNames(page)).slice(before)).toEqual([
      "page_view",
      "feedback_report_opened",
    ]);
  });

  test("consent given late: its page view starts the clock", async ({
    page,
  }) => {
    await withAnalytics(page);
    await page.clock.install();
    await page.goto("/privacy/");
    await page.clock.fastForward("45:00");
    await banner(page).getByRole("button", { name: "Accept" }).click();
    await setVisibility(page, "hidden");
    expect(await pageViews(page)).toBe(0);
  });

  test("without consent, hiding the page sends nothing", async ({ page }) => {
    const googleRequests = await withAnalytics(page);
    await page.clock.install();
    await page.goto("/privacy/");
    await page.clock.fastForward("45:00");
    await setVisibility(page, "hidden");
    expect(await gaCalls(page)).toEqual([]);
    expect(googleRequests).toEqual([]);
  });
});

test.describe("workflow events", () => {
  test("example: loaded, solved, results viewed", async ({ page }) => {
    await withAnalytics(page);
    await setConsent(page, "granted");
    await page.goto("/app/?example=axial-bar");
    await waitForStore(page);

    // The example opens ready to run (KOF-322), so loading it reports no
    // results yet; the first solve does.
    await expect
      .poll(() => eventNames(page))
      .toEqual(expect.arrayContaining(["solver_opened", "example_loaded"]));
    const events = await gaEvents(page);
    expect(events.find((e) => e.name === "solver_opened")?.params.entry).toBe(
      "example",
    );
    expect(
      events.find((e) => e.name === "example_loaded")?.params.example_id,
    ).toBe("axial-bar");
    expect(events.map((e) => e.name)).not.toContain("results_viewed");

    await triggerSolve(page);
    await expect
      .poll(() => eventNames(page))
      .toEqual(expect.arrayContaining(["solve_completed", "results_viewed"]));
    const after = await gaEvents(page);
    const started = after.find((e) => e.name === "solve_started");
    const completed = after.find((e) => e.name === "solve_completed");
    // Each names the example, so a failing one can be found (KOF-418).
    expect(started?.params).toEqual({
      workflow: "example",
      example_id: "axial-bar",
      analysis_type: "static",
    });
    expect(completed?.params.workflow).toBe("example");
    expect(completed?.params.example_id).toBe("axial-bar");
    expect(completed?.params.duration_bucket).toMatch(/^[a-z0-9_]+$/);
    expect(after.find((e) => e.name === "results_viewed")?.params).toEqual({
      workflow: "example",
      example_id: "axial-bar",
    });
    expect(after.map((e) => e.name)).toContain("engine_ready");
    expect(after.map((e) => e.name)).not.toContain("solve_failed");
  });

  test("repeat solves: one first_solve_completed per tab session", async ({
    page,
  }) => {
    await withAnalytics(page);
    await setConsent(page, "granted");
    await page.goto("/app/?example=axial-bar");
    await waitForStore(page);
    const count = async (name: string) =>
      (await eventNames(page)).filter((n) => n === name).length;
    const ready = () =>
      expect
        .poll(() => eventNames(page))
        .toEqual(expect.arrayContaining(["engine_ready", "example_loaded"]));

    await ready();
    for (let solves = 1; solves <= 3; solves++) {
      await triggerSolve(page);
      await expect.poll(() => count("solve_completed")).toBe(solves);
    }
    const events = await gaEvents(page);
    const first = events.filter((e) => e.name === "first_solve_completed");
    expect(first).toHaveLength(1);
    expect(first[0].params).toEqual(
      events.find((e) => e.name === "solve_completed")?.params,
    );

    await page.reload();
    await ready();
    await triggerSolve(page);
    await expect.poll(() => count("solve_completed")).toBe(1);
    expect(await count("first_solve_completed")).toBe(0);
  });

  test("the sample counts as an example, not as the user's CAD", async ({
    page,
  }) => {
    await withAnalytics(page);
    await setConsent(page, "granted");
    await page.goto("/app/");
    await waitForStore(page);
    await page
      .getByTestId("start-screen")
      .getByRole("button", { name: "Tutorial" })
      .click();

    await expect.poll(() => eventNames(page)).toContain("example_loaded");
    const events = await gaEvents(page);
    expect(
      events.find((e) => e.name === "example_loaded")?.params.example_id,
    ).toBe("wall-bracket");
    expect(events.map((e) => e.name)).not.toContain("geometry_import_success");
  });

  test("a mesh failure on the sample names it (KOF-418)", async ({ page }) => {
    await withAnalytics(page);
    await setConsent(page, "granted");
    await page.goto("/app/");
    await waitForStore(page);
    await page
      .getByTestId("start-screen")
      .getByRole("button", { name: "Tutorial" })
      .click();
    await expect.poll(() => eventNames(page)).toContain("example_loaded");

    // A size the mesher refuses fails before Netgen runs.
    await page.getByTestId("max-element-size").fill("0");
    await page.getByRole("button", { name: /Generate mesh/ }).click();
    await expect.poll(() => eventNames(page)).toContain("mesh_failed");
    const failed = (await gaEvents(page)).find((e) => e.name === "mesh_failed");
    expect(failed?.params).toEqual({
      workflow: "example",
      example_id: "wall-bracket",
      model_type: "solid",
      duration_bucket: "lt_1s",
      error_category: "invalid_input",
      defect: "none",
      repair_offered: "no",
    });
  });

  test("a defect found while meshing is named with its repair (KOF-669)", async ({
    page,
  }) => {
    await withAnalytics(page);
    await setConsent(page, "granted");
    await importStep(page, fixturePath("cone_tip_bore.step"));
    await page.getByTestId("mesh-generate").click();
    await expect.poll(() => eventNames(page)).toContain("mesh_failed");
    expect(
      (await gaEvents(page)).find((e) => e.name === "mesh_failed")?.params,
    ).toMatchObject({
      error_category: "geometry_defect",
      defect: "cone",
      repair_offered: "yes",
    });
  });

  test("a part with a gap and its repair are told apart (KOF-669)", async ({
    page,
  }) => {
    await withAnalytics(page);
    await setConsent(page, "granted");
    const params = async (name: string) =>
      (await gaEvents(page)).find((e) => e.name === name)?.params;

    await importIges(page, fixturePath("plate_surfaces_gap.igs"));
    await expect
      .poll(() => eventNames(page))
      .toContain("geometry_import_success");
    expect(await params("geometry_import_success")).toMatchObject({
      format: "iges",
      defect: "open_surface",
      repair_offered: "yes",
    });

    await page.getByTestId("close-gaps").click();
    await expect
      .poll(() => eventNames(page))
      .toContain("geometry_repair_completed");
    expect(await params("geometry_repair_completed")).toEqual({
      workflow: "cad_import",
      example_id: "none",
      defect: "open_surface",
    });
  });

  test("CAD import: failure and success are told apart, nothing about the file is sent @pipeline", async ({
    page,
  }) => {
    await withAnalytics(page);
    await setConsent(page, "granted");

    await page.goto("/app/");
    await waitForStore(page);
    await startEmptyAnalysis(page);
    await page
      .locator('input[type="file"][accept=".stp,.step"]')
      .setInputFiles({
        name: "secret-bracket-rev7.stp",
        mimeType: "application/octet-stream",
        buffer: Buffer.from("this is not a STEP file"),
      });
    await expect
      .poll(() => eventNames(page))
      .toContain("geometry_import_failed");
    const failed = (await gaEvents(page)).find(
      (e) => e.name === "geometry_import_failed",
    );
    // Named STEP, but the reader rejects it: a parse error, not a format the
    // app does not take (KOF-347).
    expect(failed?.params).toMatchObject({
      workflow: "cad_import",
      format: "step",
      error_category: "parse_error",
    });

    await expect(page.getByTestId("step-error")).toBeVisible();

    // Not a CAD file at all: refused before the engine sees it.
    await page
      .locator('input[type="file"][accept=".stp,.step"]')
      .setInputFiles({
        name: "secret-bracket-rev7.stl",
        mimeType: "application/octet-stream",
        buffer: Buffer.from("solid bracket\n  facet normal 0 0 1\n"),
      });
    await expect
      .poll(async () =>
        (await gaEvents(page)).filter(
          (e) => e.name === "geometry_import_failed",
        ),
      )
      .toHaveLength(2);
    const refused = (await gaEvents(page)).filter(
      (e) => e.name === "geometry_import_failed",
    )[1];
    expect(refused?.params).toMatchObject({
      workflow: "cad_import",
      format: "other",
      error_category: "unsupported_format",
    });

    await importStep(page, "tests/fixtures/tube.stp");
    await expect
      .poll(() => eventNames(page))
      .toContain("geometry_import_success");
    expect(
      (await gaEvents(page)).find((e) => e.name === "geometry_import_success")
        ?.params,
    ).toMatchObject({
      workflow: "cad_import",
      format: "step",
      defect: "none",
      repair_offered: "no",
    });

    // A refused element size is a mesh failure caused by the input.
    const maxSize = page.getByTestId("max-element-size");
    const suggested = await maxSize.inputValue();
    await maxSize.fill("0");
    await page.getByRole("button", { name: /Generate mesh/ }).click();
    await expect.poll(() => eventNames(page)).toContain("mesh_failed");
    const meshFailed = (await gaEvents(page)).find(
      (e) => e.name === "mesh_failed",
    );
    expect(meshFailed?.params).toMatchObject({
      workflow: "cad_import",
      example_id: "none",
      model_type: "solid",
      error_category: "invalid_input",
    });

    await maxSize.fill(suggested);
    await page.getByRole("button", { name: /Generate mesh/ }).click();
    await expect.poll(() => eventNames(page)).toContain("mesh_completed");
    const meshed = (await gaEvents(page)).find(
      (e) => e.name === "mesh_completed",
    );
    expect(meshed?.params).toMatchObject({
      workflow: "cad_import",
      example_id: "none",
      model_type: "solid",
    });

    const everything = JSON.stringify(await gaCalls(page));
    expect(everything).not.toMatch(/secret|bracket|tube|\.stp|\.stl/i);
  });

  // KOF-490: a numerical failure says how the solver failed, as an enum.
  test("a singular model's solve_failed carries its numerical reason", async ({
    page,
  }) => {
    await withAnalytics(page);
    await setConsent(page, "granted");
    await bootstrapCantilever(page);
    await hingeBlockOnCantilever(page);
    await triggerSolve(page);
    await expect.poll(() => eventNames(page)).toContain("solve_failed");
    const failed = (await gaEvents(page)).find(
      (e) => e.name === "solve_failed",
    );
    expect(failed?.params).toEqual({
      workflow: "none",
      example_id: "none",
      analysis_type: "static",
      duration_bucket: expect.stringMatching(/^[a-z0-9_]+$/),
      error_category: "numerical_failure",
      numerical_reason: "singular_matrix",
    });
  });
});
