// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// `/app/?embed` inside another page: the host hands over a part, and gets the
// analysis back on Save (src/lib/embedMessages.ts).

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import type {
  ViewCamera,
  ViewportHooks,
} from "../src/components/viewport/ViewportTestHooks";
import { expectNear } from "./fixtures/viewport";

const TUBE = readFileSync(
  fileURLToPath(new URL("./fixtures/tube.stp", import.meta.url)),
  "utf8",
);

const TWO_BOXES = readFileSync(
  fileURLToPath(new URL("../../test_files/two_boxes.stp", import.meta.url)),
  "utf8",
);

type FromKofem = { kofem: string; unsaved?: boolean; analysis?: string };

const HOST = `<!doctype html><title>host</title>
<iframe src="/app/?embed" title="KoFEM" style="width:1200px;height:700px"></iframe>
<script>
  window.heard = [];
  addEventListener("message", (event) => window.heard.push(event.data));
  window.tell = (message) =>
    document.querySelector("iframe").contentWindow.postMessage(message, location.origin);
</script>`;

async function loadHost(
  page: Page,
  language: string,
  width: number,
  options: string,
) {
  await page.route("**/embed-host", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: HOST.replace("?embed", `?embed&lang=${language}${options}`).replace(
        "width:1200px",
        `width:${width}px`,
      ),
    }),
  );
  await page.goto("/embed-host");
  return page.frameLocator("iframe");
}

async function openHost(
  page: Page,
  language = "en",
  width = 1200,
  options = "",
) {
  const app = await loadHost(page, language, width, options);
  await expect.poll(() => heard(page, "ready")).toHaveLength(1);
  return app;
}

const heard = (page: Page, kind: string) =>
  page.evaluate(
    (wanted) =>
      (window as unknown as { heard: FromKofem[] }).heard.filter(
        (message) => message.kofem === wanted,
      ),
    kind,
  );

const tell = (page: Page, message: Record<string, unknown>) =>
  page.evaluate((sent) => {
    const { step, ...rest } = sent;
    (window as unknown as { tell: (message: unknown) => void }).tell(
      step === undefined
        ? rest
        : { ...rest, step: new TextEncoder().encode(step as string) },
    );
  }, message);

const lastUnsaved = async (page: Page) =>
  (await heard(page, "work")).at(-1)?.unsaved;

test("the host's part opens, and Save hands the analysis back @pipeline", async ({
  page,
}) => {
  const app = await openHost(page);
  await expect(app.getByTestId("start-screen")).toHaveCount(0);
  await expect(app.getByRole("button", { name: "New analysis" })).toHaveCount(
    0,
  );

  await tell(page, { kofem: "open", name: "Finger", step: TUBE });
  await expect(app.getByRole("banner")).toHaveCount(0);
  await expect(
    app.getByRole("button", { name: /(Generate|Regenerate) mesh/ }),
  ).toBeVisible();
  await expect.poll(() => lastUnsaved(page)).toBe(false);

  await tell(page, { kofem: "save" });
  await expect.poll(() => heard(page, "save")).toHaveLength(1);
  const [{ analysis }] = await heard(page, "save");
  expect(analysis).toContain("<VTKFile");

  // Opened again, it has its CAD file and can be meshed anew.
  const again = await openHost(page);
  await tell(page, { kofem: "open", name: "Finger", step: TUBE, analysis });
  await expect(
    again.getByRole("button", { name: /(Generate|Regenerate) mesh/ }),
  ).toBeEnabled();
});

// KOF-682
test("until the host's part is open, the app says it is loading and offers no import @pipeline", async ({
  page,
}) => {
  // The engine arrives when the test lets it.
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/*.wasm", async (route) => {
    await released;
    await route.continue();
  });
  const app = await openHost(page);
  const loading = app.getByTestId("host-part-loading");
  await expect(loading).toHaveText("Loading geometry…");
  await tell(page, { kofem: "open", name: "Finger", step: TUBE });
  await expect(loading).toBeVisible();
  await expect(app.getByTestId("panel-title")).toBeHidden();
  await expect(app.getByRole("button", { name: "Fit View" })).toBeHidden();

  release();
  await expect(app.getByTestId("panel-title")).toHaveText("New mesh");
  await expect(loading).toHaveCount(0);
});

test("a host's part that cannot be read ends the loading, and says why @pipeline", async ({
  page,
}) => {
  const app = await openHost(page);
  await tell(page, { kofem: "open", name: "Finger", step: "no STEP file" });
  await expect(app.getByTestId("panel-title")).toHaveText("Add geometry");
  await expect(app.getByTestId("step-error")).toBeVisible();
  await expect(app.getByTestId("host-part-loading")).toHaveCount(0);
});

test("on a phone too, why a host's part cannot be read is in view @pipeline", async ({
  page,
}) => {
  const app = await openHost(page, "en", 390);
  await expect(app.getByTestId("host-part-loading")).toBeVisible();
  await tell(page, { kofem: "open", name: "Finger", step: "no STEP file" });
  await expect(app.getByTestId("step-error")).toBeVisible();
});

test("a host's analysis that cannot be read ends the loading, and says why", async ({
  page,
}) => {
  const app = await openHost(page);
  await tell(page, {
    kofem: "open",
    name: "Finger",
    step: TUBE,
    analysis: "no analysis",
  });
  await expect(app.getByRole("dialog")).toBeVisible();
  await expect(app.getByTestId("host-part-loading")).toHaveCount(0);
});

test("the part starts with the host's material, and keeps the one it was saved with @pipeline", async ({
  page,
}) => {
  const material = (name: string, young: number) => ({
    name,
    young,
    poisson: 0.3,
    density: 2.7e-9,
  });
  const app = await openHost(page);
  await tell(page, {
    kofem: "open",
    name: "Finger",
    step: TUBE,
    materials: [material("Aluminium", 70000)],
  });
  await expect.poll(() => lastUnsaved(page)).toBe(false);
  await app.getByRole("button", { name: "Aluminium" }).click();
  await expect(app.getByLabel(/Young/)).toHaveValue(/^70,?000$/);
  // Steel's yield strength must not stay behind: it would give a wrong
  // safety factor.
  await expect(app.getByLabel(/[Yy]ield strength/)).toHaveValue("");

  await tell(page, { kofem: "save" });
  await expect.poll(() => heard(page, "save")).toHaveLength(1);
  const [{ analysis }] = await heard(page, "save");
  const again = await openHost(page);
  await tell(page, {
    kofem: "open",
    name: "Finger",
    step: TUBE,
    analysis,
    materials: [material("Oak", 11000)],
  });
  await expect(again.getByRole("button", { name: "Aluminium" })).toBeVisible();
  await expect(again.getByRole("button", { name: "Oak" })).toHaveCount(0);
});

test("the work counts as saved only once the host has it @pipeline", async ({
  page,
}) => {
  const app = await openHost(page);
  await tell(page, { kofem: "open", name: "Finger", step: TUBE });
  await expect.poll(() => lastUnsaved(page)).toBe(false);

  await app.locator("body").evaluate(() => {
    const store = (
      window as unknown as {
        __kofemStore: { getState(): { setModelName(name: string): void } };
      }
    ).__kofemStore;
    store.getState().setModelName("Changed");
  });
  await expect.poll(() => lastUnsaved(page)).toBe(true);
  await tell(page, { kofem: "save" });
  await expect.poll(() => heard(page, "save")).toHaveLength(1);
  expect(await lastUnsaved(page)).toBe(true);
  await tell(page, { kofem: "saved" });
  await expect.poll(() => lastUnsaved(page)).toBe(false);
});

const ALUMINIUM = {
  name: "Aluminium",
  young: 70000,
  poisson: 0.33,
  density: 2.7e-9,
};
// The tube stands along z, its bore 14 mm in radius.
const held = (x: number) => ({
  name: "Shoulder",
  at: [x, 0, 30],
  axis: [0, 0, 1],
});
const weight = {
  atOrigin: [2000, 0, -9810],
  gradient: Array.from({ length: 9 }, () => 0),
};

test("the loads the host hands over are on the part, and it holds them @pipeline", async ({
  page,
}) => {
  const app = await openHost(page);
  await tell(page, {
    kofem: "open",
    name: "Finger",
    step: TUBE,
    materials: [ALUMINIUM],
    loads: { held: held(0), acting: [], acceleration: weight },
  });
  await expect(app.getByTestId("tree-acceleration-1")).toBeVisible();
  await expect.poll(() => lastUnsaved(page)).toBe(false);
  await app.getByTestId("tree-acceleration-1").click();
  await expect(
    app.getByTestId("acceleration-values").getByRole("cell"),
  ).toHaveText(["0, 0, 0", "2,000", "0", "-9,810"]);

  await app.getByTestId("tree-add-studies").click();
  await app.getByTestId("add-study-static").click();
  await app.getByRole("button", { name: /Run static solve/ }).click();
  const support = () =>
    app.locator("body").evaluate(() => {
      const store = (
        window as unknown as {
          __kofemStore: {
            getState(): {
              result: {
                reactions?: { supports: { force: number[] }[] };
              } | null;
            };
          };
        }
      ).__kofemStore;
      return store.getState().result?.reactions?.supports[0].force ?? null;
    });
  await expect.poll(support).not.toBeNull();
  // The mesh is a little inside the round faces, so it weighs a little less.
  const mass = 2.7e-9 * Math.PI * (20 ** 2 - 14 ** 2) * 60;
  const force = await support();
  if (!force) throw new Error("no reaction");
  const share = weight.atOrigin.map((pull) => -mass * pull);
  for (const axis of [0, 2])
    expect(Math.abs(force[axis] / share[axis] - 1)).toBeLessThan(0.02);
});

test("a joint without a round face is named, and no load is put on @pipeline", async ({
  page,
}) => {
  const app = await openHost(page);
  await tell(page, {
    kofem: "open",
    name: "Finger",
    step: TUBE,
    loads: { held: held(3), acting: [], acceleration: weight },
  });
  await expect(app.getByRole("dialog")).toContainText(
    'no round face around "Shoulder"',
  );
  await expect(app.getByTestId("tree-acceleration-1")).toHaveCount(0);
});

test("KoFEM speaks the host's language", async ({ page }) => {
  const app = await openHost(page, "de");
  await expect(app.getByTestId("host-part-loading")).toHaveText(
    "Geometrie wird geladen…",
  );
});

// The camera of the view in the host's frame, once it has settled.
const frameCamera = (page: Page): Promise<ViewCamera> =>
  page
    .frameLocator("iframe")
    .locator("body")
    .evaluate(async () => {
      const { __kofemViewport: view } = window as unknown as {
        __kofemViewport: ViewportHooks;
      };
      await view.settled();
      return view.camera();
    });

const S3 = 1 / Math.sqrt(3);
const S6 = 1 / Math.sqrt(6);

for (const [options, up] of [
  ["", [-S6, 2 * S6, -S6]],
  ["&up=z", [-S6, -S6, 2 * S6]],
] as const)
  test(`the part stands on the axis the host names${options && `: ${options}`} @pipeline`, async ({
    page,
  }) => {
    const app = await openHost(page, "en", 1200, options);
    await tell(page, { kofem: "open", name: "Finger", step: TUBE });
    await expect.poll(() => lastUnsaved(page)).toBe(false);
    const upright = async () => {
      const camera = await frameCamera(page);
      expectNear(camera.direction, [-S3, -S3, -S3], 1e-6);
      expectNear(camera.up, [...up], 1e-6);
    };
    await upright();

    // A drag to the side turns the part about that axis: it stays upright.
    const canvas = await app.locator("canvas").first().boundingBox();
    if (!canvas) throw new Error("no view");
    const [x, y] = [canvas.x + canvas.width / 2, canvas.y + canvas.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 150, y, { steps: 5 });
    await page.mouse.up();
    const turned = await frameCamera(page);
    const axis = options ? 2 : 1;
    expect(turned.direction[axis]).toBeCloseTo(-S3, 6);
    expect(turned.up[axis]).toBeCloseTo(2 * S6, 6);
    // Along the old direction still, their product would be 1.
    const [dx, dy, dz] = turned.direction;
    expect(-S3 * (dx + dy + dz)).toBeLessThan(0.99);

    await app.getByRole("button", { name: "Fit View" }).click();
    await upright();
  });

test("an axis KoFEM cannot put up is named in the frame", async ({ page }) => {
  const app = await loadHost(page, "en", 1200, "&up=x");
  await expect(app.getByRole("alert")).toHaveText(
    "KoFEM can show y or z up, not up=x",
  );
  expect(await heard(page, "ready")).toHaveLength(0);
});

test("a bolt the host left out holds its holes as a rigid coupling @pipeline", async ({
  page,
}) => {
  const app = await openHost(page);
  await tell(page, {
    kofem: "open",
    name: "Finger",
    step: TUBE,
    materials: [ALUMINIUM],
    bolts: [{ name: "Bolt M28", from: [0, 0, -5], to: [0, 0, 65], radius: 14 }],
  });
  await expect.poll(() => lastUnsaved(page)).toBe(false);
  await app.getByRole("button", { name: /Generate mesh/ }).click();
  await expect(app.getByTestId("tree-coupling-1")).toContainText("Bolt M28");
});

test("a body a bolt goes through but does not hold is named @pipeline", async ({
  page,
}) => {
  const app = await openHost(page);
  await tell(page, {
    kofem: "open",
    name: "Finger",
    step: TUBE,
    materials: [ALUMINIUM],
    bolts: [{ name: "Bolt M16", from: [0, 0, -5], to: [0, 0, 65], radius: 8 }],
  });
  await expect(app.getByRole("dialog")).toContainText(
    "Bolt M16 goes through Body 1 but does not hold it: the hole there is Ø 28 mm",
  );
});

// KOF-692: the tube is one body, so three materials are refused.
const TOO_MANY_MATERIALS = [ALUMINIUM, ALUMINIUM, ALUMINIUM];
const MATERIALS_LEFT_OFF =
  "No material was applied, so every body is Steel: the file has 1 bodies, but came with 3 materials";

test("refused materials are said to be left off, and a usable bolt still holds @pipeline", async ({
  page,
}) => {
  const app = await openHost(page);
  await tell(page, {
    kofem: "open",
    name: "Finger",
    step: TUBE,
    materials: TOO_MANY_MATERIALS,
    bolts: [{ name: "Bolt M28", from: [0, 0, -5], to: [0, 0, 65], radius: 14 }],
  });
  const dialog = app.getByTestId("load-failed-dialog");
  await expect(dialog).toContainText("came with 3 materials");
  await expect.poll(() => lastUnsaved(page)).toBe(false);
  await dialog.getByRole("button", { name: "OK" }).click();
  await app.getByRole("button", { name: /Generate mesh/ }).click();
  await expect(app.getByTestId("tree-coupling-1")).toContainText("Bolt M28");
});

test("all that one open could not use is shown together @pipeline", async ({
  page,
}) => {
  const app = await openHost(page);
  await tell(page, {
    kofem: "open",
    name: "Finger",
    step: TUBE,
    materials: TOO_MANY_MATERIALS,
    bolts: [{ name: "Bolt M8", from: [90, 0, -5], to: [90, 0, 65], radius: 4 }],
    loads: { held: held(3), acting: [], acceleration: weight },
  });
  await expect.poll(() => lastUnsaved(page)).toBe(false);
  const dialog = app.getByTestId("load-failed-dialog");
  await expect(dialog).toContainText("came with 3 materials");
  await expect(dialog.getByRole("listitem")).toHaveText([
    MATERIALS_LEFT_OFF,
    "Bolts: there is no hole for Bolt M8, so it holds nothing",
    'No support or load was put on: there is no round face around "Shoulder" to put its load on',
  ]);
});

test("a mesh that fails is said next to what was left off before it @pipeline", async ({
  page,
}) => {
  const app = await openHost(page);
  // No mesh has this size, whatever the import suggests.
  await app.locator("body").evaluate(() => {
    type Sizes = { maxElementSize: string };
    const store = (
      window as unknown as {
        __kofemStore: {
          setState(sizes: Sizes): void;
          subscribe(follow: (state: Sizes) => void): void;
        };
      }
    ).__kofemStore;
    store.subscribe(({ maxElementSize }) => {
      if (maxElementSize !== "-1") store.setState({ maxElementSize: "-1" });
    });
  });
  await tell(page, {
    kofem: "open",
    name: "Finger",
    step: TUBE,
    materials: TOO_MANY_MATERIALS,
    loads: { held: held(0), acting: [], acceleration: weight },
  });
  await expect.poll(() => lastUnsaved(page)).toBe(false);
  await expect(
    app.getByTestId("load-failed-dialog").getByRole("listitem"),
  ).toHaveText([
    MATERIALS_LEFT_OFF,
    /^The part was not meshed, and its supports and loads wait for a mesh: /,
  ]);
});

test("a part that opens takes down why the one before it did not @pipeline", async ({
  page,
}) => {
  const app = await openHost(page);
  await tell(page, { kofem: "open", name: "Finger" });
  const dialog = app.getByTestId("load-failed-dialog");
  await expect(dialog.getByRole("heading")).toHaveText(
    "Could not load analysis: the part has no STEP file",
  );
  await expect(dialog.getByRole("listitem")).toHaveCount(0);
  await tell(page, { kofem: "open", name: "Finger", step: TUBE });
  await expect.poll(() => lastUnsaved(page)).toBe(false);
  await expect(dialog).toHaveCount(0);
});

test("a part without a material stops the solve only while it is in the model @pipeline", async ({
  page,
}) => {
  const app = await openHost(page);
  await tell(page, {
    kofem: "open",
    name: "Two boxes",
    step: TWO_BOXES,
    materials: [ALUMINIUM, null],
    bolts: [],
  });
  await expect.poll(() => lastUnsaved(page)).toBe(false);
  await app.getByTestId("tree-body-2").click();
  await app.getByTestId("body-suppressed-2").check();
  await expect(app.getByTestId("body-material-unconfirmed")).toHaveCount(0);
  await app.getByTestId("tree-add-studies").click();
  await app.getByTestId("add-study-static").click();
  const choose = app.getByText("Choose the material of body 2", {
    exact: true,
  });
  await expect(app.getByText("Pre-flight check")).toBeVisible();
  await expect(choose).toHaveCount(0);

  await app.getByTestId("tree-body-2").click();
  await app.getByTestId("body-suppressed-2").uncheck();
  await expect(app.getByTestId("body-material-unconfirmed")).toBeVisible();
  await app.getByTestId("tree-study-1").click();
  await expect(choose).toBeVisible();
});

test("without a page around it, the address opens the ordinary app", async ({
  page,
}) => {
  await page.goto("/app/?embed");
  await expect(page.getByTestId("start-screen")).toBeVisible();
});
