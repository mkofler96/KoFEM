// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { test, expect } from "./coverage";
import { releases } from "../notes/releases.mjs";

const RELEASE = "/notes/v0.7.0/";
const ARTICLE = "/notes/v0.7.0/rust-solver/";
const TITLE = "Rewriting KoFEM’s finite-element solver in Rust";
// Tagged before CHANGELOG.md existed: their section of v0.4.0's.
const V040_CHANGELOG =
  "https://github.com/mkofler96/KoFEM/blob/v0.4.0/CHANGELOG.md";
const CHANGELOG_LINKS: Record<string, string> = {
  "0.3.0": `${V040_CHANGELOG}#030---2026-09-28`,
  "0.2.0": `${V040_CHANGELOG}#020---2026-09-08`,
  "0.1.0": `${V040_CHANGELOG}#010---2026-07-05`,
};

test.describe("static notes", () => {
  test.use({ javaScriptEnabled: false });

  test("read a release's highlights from the public navigation without JavaScript", async ({
    page,
  }) => {
    await page.goto("/");
    await page
      .getByRole("banner")
      .getByRole("link", { name: "Notes", exact: true })
      .click();
    await expect(page).toHaveURL(/\/notes\/$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "Engineering notes",
    );
    const releases = page.getByRole("navigation", {
      name: "Releases",
      exact: true,
    });
    await releases.getByRole("link", { name: "v0.7.0 · Nov 2026" }).click();
    await expect(page).toHaveURL(new RegExp(`${RELEASE}$`));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "KoFEM 0.7.0",
    );
    await expect(page.locator("main time").first()).toHaveText(
      "15 November 2026",
    );
    await expect(
      page.getByRole("link", { name: "full list of changes" }),
    ).toHaveAttribute(
      "href",
      "https://github.com/mkofler96/KoFEM/blob/v0.7.0/CHANGELOG.md",
    );
    await page
      .getByRole("main")
      .getByRole("link", { name: TITLE, exact: true })
      .click();
    await expect(page).toHaveURL(new RegExp(`${ARTICLE}$`));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(TITLE);
    await expect(
      page.getByRole("link", { name: "MFEM", exact: true }),
    ).toHaveAttribute("href", "https://mfem.org/");
    await expect(
      page.getByRole("row", { name: /Assembly.*8\.5×.*7\.3.*9\.9/ }),
    ).toBeVisible();
    await expect(
      page
        .getByRole("banner")
        .getByRole("link", { name: "Notes", exact: true }),
    ).toHaveAttribute("aria-current", "page");
    await expect(
      page
        .getByRole("navigation", { name: "Releases", exact: true })
        .getByRole("link", {
          name: TITLE,
        }),
    ).toHaveAttribute("aria-current", "page");
    await page
      .getByRole("navigation", { name: "Breadcrumb" })
      .getByRole("link", { name: "v0.7.0" })
      .click();
    await expect(page).toHaveURL(new RegExp(`${RELEASE}$`));
  });

  // The page stays valid when the release PR sets the date: whether it says
  // "Not released yet" follows the release metadata. The upcoming rendering
  // itself is checked on fixtures in tests/integration/notes.test.mjs.
  test("the v0.8.0 notes say whether it is released and link each highlight to where it can be tried", async ({
    page,
  }) => {
    const v080 = releases.find((release) => release.version === "0.8.0");
    if (!v080) throw new Error("no v0.8.0 notes");
    const upcoming = v080.date === null;
    await page.goto("/notes/");
    await page
      .getByRole("navigation", { name: "Releases", exact: true })
      .getByRole("link", { name: /^v0\.8\.0 · / })
      .click();
    await expect(page).toHaveURL(/\/notes\/v0\.8\.0\/$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "KoFEM 0.8.0",
    );
    await expect(page.getByText("Not released yet")).toHaveCount(
      upcoming ? 1 : 0,
    );
    await expect(
      page.getByRole("link", { name: "full list of changes" }),
    ).toHaveCount(upcoming ? 0 : 1);
    for (const [name, href] of [
      ["Beams", "/theory/beams/formulation/"],
      [
        "plane stress or plane strain",
        "/theory/solid-mechanics/plane-stress-and-plane-strain/",
      ],
      ["Scordelis–Lo roof", "/examples/scordelis-lo-roof/"],
      ["patch-recovered", "/theory/results/nodal-and-element-results/"],
      ["hook interlock", "/examples/hook-interlock/"],
      ["Beams: a straight region solved on its axis", "/notes/v0.8.0/beams/"],
      [
        "2D plane stress and plane strain",
        "/notes/v0.8.0/plane-stress-and-plane-strain/",
      ],
      [
        "Contact and large deformation",
        "/notes/v0.8.0/contact-and-large-deformation/",
      ],
      ["The analysis report", "/notes/v0.8.0/analysis-report/"],
    ] as const)
      await expect(
        page.getByRole("main").getByRole("link", { name, exact: true }),
      ).toHaveAttribute("href", href);
    await expect(
      page.getByRole("heading", { level: 2, name: "Results that changed" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { level: 2, name: "Known limitations" }),
    ).toBeVisible();
  });

  test("every release from v0.1.0 to v0.7.0 has its own page, newest first", async ({
    page,
  }) => {
    const versions = [
      "0.7.0",
      "0.6.0",
      "0.5.0",
      "0.4.0",
      "0.3.0",
      "0.2.0",
      "0.1.0",
    ];
    await page.goto("/notes/");
    await expect(
      page.getByRole("main").getByRole("heading", { level: 2 }),
    ).toHaveText(["0.8.0", ...versions].map((version) => `KoFEM ${version}`));
    const releases = page.getByRole("navigation", {
      name: "Releases",
      exact: true,
    });
    for (const version of versions) {
      await releases
        .getByRole("link", { name: new RegExp(`^v${version} · `) })
        .click();
      await expect(page).toHaveURL(new RegExp(`/notes/v${version}/$`));
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(
        `KoFEM ${version}`,
      );
      await expect(
        page.getByRole("link", { name: "full list of changes" }),
      ).toHaveAttribute(
        "href",
        CHANGELOG_LINKS[version] ??
          `https://github.com/mkofler96/KoFEM/blob/v${version}/CHANGELOG.md`,
      );
    }
  });

  test("notes pages have canonical metadata and appear in the sitemap", async ({
    page,
  }) => {
    const sitemap = await (await page.request.get("/sitemap.xml")).text();
    for (const [path, type] of [
      ["/notes/", "CollectionPage"],
      [RELEASE, "TechArticle"],
      [ARTICLE, "TechArticle"],
    ]) {
      const response = await page.goto(path);
      expect(response?.status()).toBe(200);
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
        "href",
        `https://kofem.org${path}`,
      );
      await expect(page.locator('meta[name="description"]')).toHaveAttribute(
        "content",
        /.+/,
      );
      expect(sitemap).toContain(`<loc>https://kofem.org${path}</loc>`);
      const schema = JSON.parse(
        (await page
          .locator('script[type="application/ld+json"]')
          .textContent())!,
      );
      expect(schema["@type"]).toBe(type);
      expect(schema.url).toBe(`https://kofem.org${path}`);
    }
  });

  for (const width of [320, 390]) {
    test(`notes can be read on a ${width}px screen`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      for (const path of [
        "/notes/",
        RELEASE,
        "/notes/v0.8.0/",
        ...releases
          .find((release) => release.version === "0.8.0")!
          .notes.map((note) => `/notes/v0.8.0/${note.slug}/`),
        // Last: the checks below read its table.
        ARTICLE,
      ]) {
        await page.goto(path);
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth,
          ),
        ).toBe(true);
        await expect(
          page
            .getByRole("banner")
            .getByRole("link", { name: "Notes", exact: true }),
        ).toBeInViewport();
      }
      // The sidebar becomes a menu at the top of the article.
      await page.getByText("Notes contents").click();
      await expect(
        page
          .getByRole("navigation", { name: "Releases (mobile)" })
          .getByRole("link", { name: "v0.7.0 · Nov 2026" }),
      ).toBeVisible();
      // A table wider than the screen scrolls inside its own region, by
      // keyboard too, so its last column can be reached.
      const comparison = page.getByRole("region", {
        name: /Benchmark comparison/,
      });
      await comparison.focus();
      await comparison.press("End");
      await expect(
        comparison.getByRole("columnheader").last(),
      ).toBeInViewport();
    });
  }
});

test("the notes remember the reader's theme across public pages", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/theory/");
  await page.getByRole("button", { name: "Switch to the dark theme" }).click();
  await page
    .getByRole("banner")
    .getByRole("link", { name: "Notes", exact: true })
    .click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.goto(ARTICLE);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.getByRole("button", { name: "Switch to the light theme" }).click();
  await expect(page.locator("html")).not.toHaveAttribute("data-theme", "dark");
  expect(errors).toEqual([]);
});

test("notes URLs redirect to their canonical paths and unknown notes return 404", async ({
  request,
}) => {
  for (const path of ["/notes", RELEASE.slice(0, -1), ARTICLE.slice(0, -1)]) {
    const response = await request.get(`${path}?from=navigation`, {
      maxRedirects: 0,
    });
    expect(response.status()).toBe(301);
    expect(response.headers().location).toBe(`${path}/?from=navigation`);
  }
  expect((await request.get("/notes/v0.7.0/missing-note/")).status()).toBe(404);
});
