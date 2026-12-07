# KoFEM Blog

The blog lives at `/blog/`: an index and one page per post, in the same
header, reading styles and light/dark theme as Examples and Theory, plus
`web/public/blog.css`. The pages are plain HTML and read without JavaScript.

## Adding a post

1. Write the post as a module in `web/blog/posts/`: a permanent `slug`
   (kebab-case; it is the URL), `title`, `description`, publication `date`
   (`YYYY-MM-DD`), `author` and an HTML `body`. Give every section heading a
   permanent `id`.
2. List it in `web/blog/posts.mjs`. The index orders posts newest first.
3. Run `cd web && bun run blog:generate` and commit the generated HTML and the
   sitemap's blog block.

`just test-web blog` fails when a committed page no longer matches its source,
and `just test-e2e blog-page` covers navigation, metadata, theme and narrow
screens. The production build copies the pages into `dist/` with the other
static pages.

## Writing

Name the source of every number where it is used, with a link (AGENTS.md).
Credit upstream work beside the discussion that relies on it. State what a
measurement compares and what it does not show. A post describes the code at
its publication date; when the code moves on, the post keeps its date and its
statements, unless they would mislead a reader trying the app today.
