#!/usr/bin/env node
// Checks a KoFEM review page against what a GitHub pull request artifact
// accepts, and takes the screenshots the author must look at before
// publishing it.
//
//   node check-page.mjs <page.html> [out-dir]
//
// Run it from a directory where `playwright` or `@playwright/test` resolves
// (a cloud session has `playwright` globally; locally, KoFEM's `web/`).
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// KoFEM's own budget, so a page with screenshots stays quick to open.
const MAX_BYTES = 5 * 1024 * 1024;
const WIDTHS = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "phone", width: 390, height: 844 },
];

function loadPlaywright() {
  const tried = [];
  for (const [from, name] of [
    [import.meta.url, "playwright"],
    [join(process.cwd(), "noop.js"), "playwright"],
    [join(process.cwd(), "noop.js"), "@playwright/test"],
  ]) {
    try {
      return createRequire(from)(name);
    } catch (error) {
      if (error.code !== "MODULE_NOT_FOUND") throw error;
      tried.push(`${name} from ${dirname(from.replace("file://", ""))}`);
    }
  }
  throw new Error(
    `Playwright not found (tried ${tried.join("; ")}). Run this from KoFEM's web/ after \`bun install\`.`,
  );
}

const [file, outArg] = process.argv.slice(2);
if (!file) {
  console.error("usage: node check-page.mjs <page.html> [out-dir]");
  process.exit(2);
}
const page = resolve(file);
const out = resolve(
  outArg ?? join(dirname(page), basename(page, ".html") + "-check"),
);
mkdirSync(out, { recursive: true });

const failures = [];
const fail = (message) => failures.push(message);

const bytes = statSync(page).size;
if (bytes > MAX_BYTES)
  fail(
    `${(bytes / 1048576).toFixed(1)} MB is over the 5 MB budget; use JPEG screenshots`,
  );

// GitHub refuses an artifact that holds a script.
const html = readFileSync(page, "utf8");
const placeholders = html.match(/‹[^›]*›/g);
if (placeholders)
  fail(
    `${placeholders.length} template placeholders left, first: ${placeholders[0]}`,
  );
if (/<script\b/i.test(html))
  fail(
    "page has a <script>; artifacts must be static (use side-by-side images and <details>)",
  );
const handler = html.match(/<[a-z][^>]*\son[a-z]+\s*=/i);
if (handler)
  fail(
    `event handler attribute in ${handler[0].slice(0, 60)}…; artifacts must be static`,
  );
if (/\s(?:href|src|action|formaction)\s*=\s*["']?\s*javascript:/i.test(html))
  fail("javascript: URL; artifacts must be static");

const { chromium } = loadPlaywright();
const browser = await chromium.launch();
try {
  for (const view of WIDTHS) {
    const context = await browser.newContext({
      viewport: { width: view.width, height: view.height },
      colorScheme: "light",
    });
    const tab = await context.newPage();
    const url = pathToFileURL(page).href;
    const blocked = new Set();
    await tab.route("**/*", (route) => {
      if (route.request().url() === url) return route.continue();
      blocked.add(route.request().url().slice(0, 120));
      return route.abort();
    });
    const errors = [];
    tab.on("pageerror", (error) => errors.push(error.message));
    tab.on(
      "console",
      (message) => message.type() === "error" && errors.push(message.text()),
    );
    await tab.goto(url, { waitUntil: "load" });

    const facts = await tab.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      height: Math.ceil(document.documentElement.scrollHeight),
      h1: document.querySelectorAll("h1").length,
      firstTag: document.body.firstElementChild?.tagName.toLowerCase() ?? "",
      uncaptioned: [...document.querySelectorAll("figure")].filter(
        (f) => !f.querySelector("figcaption")?.textContent.trim(),
      ).length,
      figures: document.querySelectorAll("figure").length,
      broken: [...document.images].filter(
        (i) => !i.complete || i.naturalWidth === 0,
      ).length,
    }));

    for (const request of blocked)
      fail(
        `${view.name}: network request ${request} (an artifact is self-contained; inline it as a data: URI)`,
      );
    for (const error of errors) fail(`${view.name}: console error: ${error}`);
    if (facts.broken)
      fail(`${view.name}: ${facts.broken} image(s) did not load`);
    if (facts.scrollWidth > view.width)
      fail(
        `${view.name}: page is ${facts.scrollWidth}px wide at ${view.width}px; wrap wide tables and pre in an overflow-x:auto box`,
      );
    if (view.name === "desktop") {
      if (facts.h1 > 0 || facts.firstTag === "header")
        fail(
          "page has its own header or <h1>; the PR page shows the title, so start with the first section",
        );
      if (facts.figures === 0)
        fail(
          "no <figure>: show the model, the mechanism or a before/after, not only text and logs",
        );
      if (facts.uncaptioned)
        fail(
          `${facts.uncaptioned} figure(s) without a <figcaption> saying what it shows and proves`,
        );
    }
    await tab.screenshot({
      path: join(out, `${view.name}.png`),
      fullPage: true,
    });
    console.log(
      `${view.name}: ${view.width}px wide, ${facts.height}px tall, ${facts.figures} figures → ${join(out, view.name + ".png")}`,
    );
    await context.close();
  }
} finally {
  await browser.close();
}

if (failures.length) {
  console.error(`\n${failures.length} problem(s):\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
console.log(
  "\nPasses the artifact checks. Now open both screenshots and read the page as the reviewer would.",
);
