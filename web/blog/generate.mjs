// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The blog at /blog/: an index and one page per post in posts.mjs, plus the
// blog block of the sitemap (docs/blog/README.md).
//
//   bun blog/generate.mjs           # write the pages and the sitemap block
//   bun blog/generate.mjs --check   # fail if a committed file is stale

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { renderDocsPage } from "../docs-layout.mjs";
import { sameFile } from "../figure-assets.mjs";
import { siteFooter, siteHeader } from "../site-layout.mjs";
import { posts } from "./posts.mjs";

const web = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SITE = "https://kofem.org";
const BLOG_DESCRIPTION =
  "Notes on how KoFEM is built: its solver, its numerical methods and how they are checked.";

const escape = (value) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const postPath = (post) => `/blog/${post.slug}/`;

// Words over 200 a minute, rounded up.
const readingMinutes = (post) =>
  Math.max(
    1,
    Math.ceil(
      post.body
        .replace(/<[^>]*>/g, " ")
        .trim()
        .split(/\s+/).length / 200,
    ),
  );

const dateLabel = (date) =>
  new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${date}T12:00:00Z`));

function checkPost(post, slugs) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(post.slug))
    throw new Error(`Blog slug ${JSON.stringify(post.slug)} is not kebab-case`);
  if (slugs.has(post.slug))
    throw new Error(`Blog slug ${post.slug} is used twice`);
  slugs.add(post.slug);
  const date = new Date(`${post.date}T12:00:00Z`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(post.date) ||
    !Number.isFinite(date.getTime()) ||
    date.toISOString().slice(0, 10) !== post.date
  )
    throw new Error(`Blog post ${post.slug} has an invalid date: ${post.date}`);
  for (const field of ["title", "description", "author", "body"])
    if (typeof post[field] !== "string" || !post[field].trim())
      throw new Error(`Blog post ${post.slug} has no ${field}`);
}

// schema.org BlogPosting (https://schema.org/BlogPosting).
const postSchema = (post) => ({
  "@type": "BlogPosting",
  headline: post.title,
  description: post.description,
  url: `${SITE}${postPath(post)}`,
  datePublished: post.date,
  author: { "@type": "Person", name: post.author },
  isPartOf: { "@type": "Blog", url: `${SITE}/blog/`, name: "KoFEM Blog" },
});

function page({ title, description, path, body, schema }) {
  return renderDocsPage({
    title: `${title} | KoFEM Blog`,
    description,
    path,
    generatedBy: "web/blog/generate.mjs (cd web && bun run blog:generate)",
    jsonLd: { "@context": "https://schema.org", ...schema },
    head: '<link href="/blog.css" rel="stylesheet" />',
    body: `<a class="skip-link" href="#main-content">Skip to content</a>
    ${siteHeader("blog", { themeSwitch: true })}
    <main class="blog-main" id="main-content" tabindex="-1">${body}</main>
    ${siteFooter()}`,
  }).replace(/[ \t]+$/gm, "");
}

function indexPage(ordered) {
  return page({
    title: "Blog",
    description: BLOG_DESCRIPTION,
    path: "/blog/",
    // schema.org Blog (https://schema.org/Blog).
    schema: {
      "@type": "Blog",
      name: "KoFEM Blog",
      description: BLOG_DESCRIPTION,
      url: `${SITE}/blog/`,
      blogPost: ordered.map(postSchema),
    },
    body: `<header class="blog-heading"><h1>Blog</h1>
      <p class="lede">${escape(BLOG_DESCRIPTION)}</p></header>
      <section class="blog-posts" aria-label="Posts">${ordered
        .map(
          (post) => `
        <article class="blog-entry">
          <p class="blog-meta"><time datetime="${post.date}">${dateLabel(post.date)}</time><span aria-hidden="true"> · </span>${readingMinutes(post)} min read</p>
          <h2><a href="${postPath(post)}">${escape(post.title)}</a></h2>
          <p>${escape(post.description)}</p>
          <a class="blog-read" href="${postPath(post)}" aria-label="Read ${escape(post.title)}">Read article <span aria-hidden="true">→</span></a>
        </article>`,
        )
        .join("")}
      </section>`,
  });
}

function postPage(post) {
  return page({
    title: post.title,
    description: post.description,
    path: postPath(post),
    schema: postSchema(post),
    body: `<nav class="crumbs" aria-label="Breadcrumb"><a href="/">KoFEM</a> / <a href="/blog/">Blog</a></nav>
        <article>
          <header class="blog-heading"><h1>${escape(post.title)}</h1>
            <p class="blog-meta">${escape(post.author)}<span aria-hidden="true"> · </span><time datetime="${post.date}">${dateLabel(post.date)}</time><span aria-hidden="true"> · </span>${readingMinutes(post)} min read</p>
          </header>
          ${post.body}
        </article>
        <nav class="blog-back" aria-label="Blog"><a href="/blog/">← All posts</a></nav>`,
  });
}

/** Every blog page as [path under web/, html], the index first. */
export function renderBlogPages() {
  const slugs = new Set();
  for (const post of posts) checkPost(post, slugs);
  const ordered = [...posts].sort((a, b) => b.date.localeCompare(a.date));
  return [
    ["blog/index.html", indexPage(ordered)],
    ...ordered.map((post) => [`blog/${post.slug}/index.html`, postPage(post)]),
  ];
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const check = process.argv.includes("--check");
  const pages = renderBlogPages();
  const sitemapPath = resolve(web, "public/sitemap.xml");
  const sitemap = readFileSync(sitemapPath, "utf8");
  const block = `<!-- blog:start -->\n${pages.map(([path]) => `  <url><loc>${SITE}/${path.replace(/index.html$/, "")}</loc></url>`).join("\n")}\n  <!-- blog:end -->`;
  const nextSitemap = sitemap.includes("<!-- blog:start -->")
    ? sitemap.replace(/<!-- blog:start -->[\s\S]*?<!-- blog:end -->/, block)
    : sitemap.replace("</urlset>", `  ${block}\n</urlset>`);
  const outputs = [
    ...pages.map(([path, html]) => [resolve(web, path), html]),
    [sitemapPath, nextSitemap],
  ];
  for (const [path, output] of outputs) {
    if (check) {
      if (!sameFile(path, output))
        throw new Error(
          `Stale blog output: ${path}; run bun run blog:generate`,
        );
    } else {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, output);
    }
  }
  console.log(
    `${check ? "Checked" : "Generated"} ${pages.length} blog pages and the sitemap block.`,
  );
}
