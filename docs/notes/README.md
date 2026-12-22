# KoFEM Notes

The notes live at `/notes/`: what changed in each release, and longer
articles on how KoFEM is built and checked, grouped under the release they
belong to. They use the Theory Guide's three-column layout and theme, plus
`web/public/notes.css`, and read without JavaScript.

```text
/notes/                              overview, newest release first
/notes/v0.7.0/                       the release: highlights, results that changed
/notes/v0.7.0/rust-solver/           an article under that release
```

## Adding a release

1. Write `web/notes/releases/v<version>.mjs`: `version`, release `date`
   (`YYYY-MM-DD`), a one-sentence `summary` and an HTML `body`. The next
   release's page can be written before it ships, with `date: null`: it is
   listed first, says it is not released yet and has no changelog link. The
   release PR sets the date; `just test-web notes` fails while the version in
   `web/package.json` has notes without one.
   A release whose tag has no `CHANGELOG.md` (v0.1.0 to v0.3.0) names the
   first tag that has its section in `changelogTag`.
2. List it in `web/notes/releases.mjs`.
3. Run `cd web && bun run notes:generate` and commit the generated HTML and
   the sitemap's notes block.

A release page holds the highlights a user would notice, each with a link to
where it can be tried or read about, then **Results that changed** and
**Known limitations**. Leave small fixes to the CHANGELOG, which every
release page links. Always list a fix that changed a result (a displacement,
a stress, a load that was applied wrongly): name the models it affects and by
how much.

## Adding an article

Write the article as a module under its release
(`web/notes/releases/v<version>/<slug>.mjs`): a permanent kebab-case `slug`,
`title`, `description`, publication `date`, `author` and HTML `body`, and add
it to the release's `notes`. Give every `<h2>` an `id`; the generator lists
them under "On this page" and refuses a heading without one.

Name the source of every number where it is used, with a link (AGENTS.md).
Credit upstream work beside the discussion that relies on it.

`just test-web notes` fails when a committed page no longer matches its
source, and `just test-e2e notes-page` covers navigation, metadata, theme and
narrow screens.
