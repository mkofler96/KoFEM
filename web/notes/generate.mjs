// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The notes at /notes/: an overview, one page per release and one per article
// under it, plus the notes block of the sitemap (docs/notes/README.md).
//
//   bun notes/generate.mjs           # write the pages and the sitemap block
//   bun notes/generate.mjs --check   # fail if a committed file is stale

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { docsFrame, escapeHtml, renderDocsPage } from "../docs-layout.mjs";
import { withSitemapBlock, writeOrCheck } from "../figure-assets.mjs";
import { releases as publishedReleases } from "./releases.mjs";

const web = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SITE = "https://kofem.org";
const GITHUB = "https://github.com/mkofler96/KoFEM";
const NOTES_DESCRIPTION =
  "What changed in each KoFEM release, and articles on how its solver is built and checked.";

const releasePath = (release) => `/notes/v${release.version}/`;
const notePath = (release, note) => `${releasePath(release)}${note.slug}/`;

// Words over 200 a minute, rounded up.
const readingMinutes = (html) =>
  Math.max(
    1,
    Math.ceil(
      html
        .replace(/<[^>]*>/g, " ")
        .trim()
        .split(/\s+/).length / 200,
    ),
  );

const dateLabel = (date, month = "long") =>
  new Intl.DateTimeFormat("en-GB", {
    ...(month === "long" ? { day: "numeric" } : {}),
    month,
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${date}T12:00:00Z`));

const time = (date) => `<time datetime="${date}">${dateLabel(date)}</time>`;

// A release whose date is null is the upcoming one: its page is written
// before the release, and the release PR sets the date (docs/notes/README.md).
const upcoming = (release) => release.date === null;

// The [id, title] of every <h2> in an article, for its "On this page" list.
function headings(where, html) {
  const found = [...html.matchAll(/<h2([^>]*)>([\s\S]*?)<\/h2>/g)];
  return found.map(([, attributes, title]) => {
    const id = /\bid="([^"]+)"/.exec(attributes);
    if (!id) throw new Error(`${where}: a heading has no id: ${title}`);
    return [id[1], title.replace(/<[^>]*>/g, "").trim()];
  });
}

function checkDate(where, date) {
  const parsed = new Date(`${date}T12:00:00Z`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !Number.isFinite(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== date
  )
    throw new Error(`${where} has an invalid date: ${date}`);
}

function checkFields(where, item, fields) {
  for (const field of fields)
    if (typeof item[field] !== "string" || !item[field].trim())
      throw new Error(`${where} has no ${field}`);
}

function checkReleases(releases) {
  const versions = new Set();
  let upcomingVersion = null;
  for (const release of releases) {
    const where = `Release ${release.version}`;
    if (!/^\d+\.\d+\.\d+$/.test(release.version))
      throw new Error(`${where}: the version is not x.y.z`);
    if (versions.has(release.version))
      throw new Error(`${where} is listed twice`);
    versions.add(release.version);
    checkFields(where, release, ["summary", "body"]);
    if (upcoming(release)) {
      if (upcomingVersion !== null)
        throw new Error(
          `${where} is upcoming, but so is ${upcomingVersion}: only the next release can be`,
        );
      upcomingVersion = release.version;
    } else checkDate(where, release.date);
    const slugs = new Set();
    for (const note of release.notes) {
      const noteWhere = `${where}, note ${note.slug}`;
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(note.slug))
        throw new Error(`${noteWhere}: the slug is not kebab-case`);
      if (slugs.has(note.slug)) throw new Error(`${noteWhere} is listed twice`);
      slugs.add(note.slug);
      checkFields(noteWhere, note, ["title", "description", "author", "body"]);
      checkDate(noteWhere, note.date);
    }
  }
}

// The contents sidebar: the overview, then each release, which links to its
// own page, with its articles under it.
// The articles of a release as a list, or nothing when it has none.
const noteList = (release, item) =>
  release.notes.length === 0
    ? ""
    : `<ul>${release.notes.map((note) => `<li>${item(note)}</li>`).join("")}</ul>`;

function navigation(ordered, currentPath) {
  const link = (href, label) =>
    `<a href="${href}"${href === currentPath ? ' aria-current="page"' : ""}>${escapeHtml(label)}</a>`;
  return `<ul class="notes-nav"><li>${link("/notes/", "Notes overview")}</li>${ordered
    .map(
      (release) =>
        `<li>${link(releasePath(release), `v${release.version} · ${upcoming(release) ? "upcoming" : dateLabel(release.date, "short")}`)}${noteList(release, (note) => link(notePath(release, note), note.title))}</li>`,
    )
    .join("")}</ul>`;
}

function page({ ordered, title, description, path, crumbs, body, schema }) {
  return renderDocsPage({
    title: `${title} | KoFEM Notes`,
    description,
    path,
    generatedBy: "web/notes/generate.mjs (cd web && bun run notes:generate)",
    jsonLd: {
      "@context": "https://schema.org",
      ...schema,
      description,
      url: `${SITE}${path}`,
    },
    head: '<link href="/notes.css" rel="stylesheet" />',
    body: docsFrame({
      section: "notes",
      className: "notes-docs",
      navLabel: "Releases",
      menuLabel: "Notes contents",
      nav: navigation(ordered, path),
      crumbs,
      body,
      toc: headings(path, body),
    }),
  }).replace(/[ \t]+$/gm, "");
}

// schema.org TechArticle (https://schema.org/TechArticle).
const articleSchema = (headline, date, author) => ({
  "@type": "TechArticle",
  headline,
  ...(date === null ? {} : { datePublished: date }),
  ...(author ? { author: { "@type": "Person", name: author } } : {}),
  isPartOf: { "@type": "CollectionPage", url: `${SITE}/notes/` },
});

function overviewPage(ordered) {
  return page({
    ordered,
    title: "Engineering notes",
    description: NOTES_DESCRIPTION,
    path: "/notes/",
    crumbs: `<a href="/">KoFEM</a> / Notes`,
    // schema.org CollectionPage (https://schema.org/CollectionPage).
    schema: { "@type": "CollectionPage", name: "KoFEM engineering notes" },
    body: `<h1>Engineering notes</h1>
        <p class="lede">${escapeHtml(NOTES_DESCRIPTION)}</p>
        ${ordered
          .map(
            (release) => `<section class="notes-release">
          <h2 id="v${release.version.replaceAll(".", "-")}"><a href="${releasePath(release)}">KoFEM ${release.version}</a></h2>
          <p class="notes-meta">${upcoming(release) ? "Not released yet" : time(release.date)}</p>
          <p>${escapeHtml(release.summary)}</p>
          ${noteList(release, (note) => `<a href="${notePath(release, note)}">${escapeHtml(note.title)}</a>`)}
        </section>`,
          )
          .join("\n        ")}`,
  });
}

// A release names `changelogTag` when its own tag has no CHANGELOG.md; the
// link then goes to its section there, under GitHub's heading anchor for
// "## [x.y.z] - YYYY-MM-DD".
function changelogUrl(release) {
  if (release.changelogTag === undefined)
    return `${GITHUB}/blob/v${release.version}/CHANGELOG.md`;
  const anchor = `${release.version.replaceAll(".", "")}---${release.date}`;
  return `${GITHUB}/blob/${release.changelogTag}/CHANGELOG.md#${anchor}`;
}

function releasePage(ordered, release) {
  return page({
    ordered,
    title: `KoFEM ${release.version}`,
    description: release.summary,
    path: releasePath(release),
    crumbs: `<a href="/">KoFEM</a> / <a href="/notes/">Notes</a> / v${release.version}`,
    schema: articleSchema(`KoFEM ${release.version}`, release.date),
    body: `<h1>KoFEM ${release.version}</h1>
        <p class="notes-meta">${upcoming(release) ? "Not released yet" : `Released ${time(release.date)}`}</p>
        <p class="lede">${escapeHtml(release.summary)}</p>
        ${release.body}
        ${
          upcoming(release)
            ? ""
            : `<p class="notes-changelog">Fixes and smaller changes are in the <a href="${changelogUrl(release)}">full list of changes</a>.</p>`
        }`,
  });
}

function notePage(ordered, release, note) {
  return page({
    ordered,
    title: note.title,
    description: note.description,
    path: notePath(release, note),
    crumbs: `<a href="/">KoFEM</a> / <a href="/notes/">Notes</a> / <a href="${releasePath(release)}">v${release.version}</a>`,
    schema: articleSchema(note.title, note.date, note.author),
    body: `<h1>${escapeHtml(note.title)}</h1>
        <p class="notes-meta">${escapeHtml(note.author)}<span aria-hidden="true"> · </span>${time(note.date)}<span aria-hidden="true"> · </span>${readingMinutes(note.body)} min read</p>
        ${note.body}`,
  });
}

/**
 * Every notes page as [path under web/, html], the overview first. The
 * upcoming release, if any, comes first, then the rest newest first.
 */
export function renderNotesPages(releases = publishedReleases) {
  checkReleases(releases);
  const ordered = [...releases].sort((a, b) =>
    upcoming(a) || upcoming(b)
      ? Number(upcoming(b)) - Number(upcoming(a))
      : b.date.localeCompare(a.date),
  );
  const file = (path) => `${path.slice(1)}index.html`;
  return [
    ["notes/index.html", overviewPage(ordered)],
    ...ordered.flatMap((release) => [
      [file(releasePath(release)), releasePage(ordered, release)],
      ...release.notes.map((note) => [
        file(notePath(release, note)),
        notePage(ordered, release, note),
      ]),
    ]),
  ];
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const check = process.argv.includes("--check");
  const pages = renderNotesPages();
  const sitemapPath = resolve(web, "public/sitemap.xml");
  const outputs = [
    ...pages.map(([path, html]) => [resolve(web, path), html]),
    [
      sitemapPath,
      withSitemapBlock(
        readFileSync(sitemapPath, "utf8"),
        "notes",
        pages.map(
          ([path]) =>
            `<url><loc>${SITE}/${path.replace(/index.html$/, "")}</loc></url>`,
        ),
      ),
    ],
  ];
  writeOrCheck(outputs, { check, command: "bun run notes:generate" });
  console.log(
    `${check ? "Checked" : "Generated"} ${pages.length} notes pages and the sitemap block.`,
  );
}
