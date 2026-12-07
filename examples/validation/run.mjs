// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Validation runner: builds every case from its recipe as a user builds it in
// the GUI — STEP import, splits, Netgen mesh, supports and loads on whole CAD
// faces, the app's own solve (lib/pipeline.mjs) — and checks the
// finite-element result against its closed-form / published reference.
//
// Run with bun from web/ (it imports the app's TypeScript), after
// `bun run wasm:prepare` (engine + Rust module):
//
//   bun run validate                  # run + print table + check pages
//   bun run validate --case <id>      # run one case and check what is
//                                     # published for it (not the pages)
//   bun run validate --check-pages    # check the pages, figures and sitemap (no solve)
//   bun run validate:report           # also regenerate REPORT.md, each case's
//                                     # analysis file, .step, .model.step and
//                                     # figure, and the pages /examples/ and
//                                     # /examples/<id>/
//   bun run validate:pages            # only re-render the pages and their
//                                     # diagram/chart files from the published
//                                     # results (no solve)
//
// Exits non-zero if any case falls outside its tolerance band, so CI fails on a
// solver regression — or if the numbers published on /examples/ no longer
// match a fresh run, or a page, analysis file or STEP file no longer matches
// its sources, so the public pages and the models the app opens cannot drift
// from the engine. See README.md for what each case validates.

import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { dirname, join, relative } from "node:path";
import {
  CONSOLE_RULE,
  consoleHeader,
  consoleRow,
  fmt,
  fmtErr,
  fmtSmallErr,
  relErrPct,
} from "./lib/format.mjs";
import {
  appReadout,
  buildAnalysisFile,
  buildMeshStats,
} from "./lib/app-model.mjs";
import {
  buildFromRecipe,
  rustFem,
  scaledLocalSizes,
  withMesh,
} from "./lib/pipeline.mjs";
import { analyseStudy } from "./lib/rates.mjs";
import {
  modelStepPath,
  sameModelStep,
  writeModelStep,
} from "./lib/model-step.mjs";
import { engineId, femModuleId } from "./lib/provenance.mjs";
import { viewerFile } from "./lib/viewer.mjs";
import { solvedViews } from "./lib/result-views.mjs";
import { resultFigure } from "./lib/render.mjs";
import { renderExamplePage, renderIndexPage } from "./lib/page.mjs";
import {
  HIDDEN_FROM_START_PANEL,
  ORDER,
  SITE_DIR,
  catalog,
  siteDirOf,
} from "./catalog.mjs";
import { startPanel } from "./lib/start-panel.mjs";
import {
  figureAssets,
  imageEntries,
  sameFile,
  withImageNamespace,
} from "../../web/figure-assets.mjs";
import cases from "./cases/index.mjs";
import textbook from "./textbook/index.mjs";
import studies from "./convergence.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "../..");
const PAGES = join(repo, "web/examples");
const INDEX = join(PAGES, "index.html");
const SITEMAP = join(repo, "web/public/sitemap.xml");
const SITE = "https://kofem.org";
const DATA = join(repo, "web/public/examples/results.json");
const START_PANEL = join(repo, "web/public/examples/start-panel.json");
const REPORT = join(here, "REPORT.md");

// A published FE value counts as current when a fresh run reproduces it to
// this relative tolerance — tighter than the page's five significant digits.
const PUBLISHED_RTOL = 1e-4;

const rel = (p) => relative(repo, p);
const vtuPath = (id) => join(SITE_DIR, `${id}.vtu`);
const pngPath = (id) => join(siteDirOf(id), `${id}.png`);
const stepPath = (id) => join(SITE_DIR, `${id}.step`);

const { values: flags } = parseArgs({
  strict: true,
  options: {
    case: { type: "string" },
    report: { type: "boolean" },
    pages: { type: "boolean" },
    "check-pages": { type: "boolean" },
  },
});
const only = flags.case ?? null;
const report = flags.report === true;
const flagCount = Object.keys(flags).length;

// Page text or figure changes need no new solve: render from the published
// results.json and stop.
if (flags.pages) {
  if (flagCount > 1)
    throw new Error("--pages renders from published data; use it alone");
  const published = JSON.parse(readFileSync(DATA, "utf8"));
  const written = await publishPages(published);
  console.log(
    `Rendered ${written.pages} pages and ${written.figures} diagram/chart files from ${rel(DATA)} (no solve).`,
  );
  process.exit(0);
}

// The pages, figures and sitemap follow from the published results.json and
// the page sources alone, so checking them needs no solve.
if (flags["check-pages"]) {
  if (flagCount > 1)
    throw new Error("--check-pages needs no solve; use it alone");
  const published = readPublished();
  exitIfStale(published ? await stalePages(published) : [missingData()]);
  console.log(
    `\nThe pages, figures and sitemap match ${rel(DATA)} and their sources.`,
  );
  process.exit(0);
}

if (only && report)
  throw new Error("--report regenerates every page; run it without --case");
const selected = only ? cases.filter((c) => c.id === only) : cases;
if (!selected.length)
  throw new Error(
    `unknown case "${only}"; cases: ${cases.map((c) => c.id).join(", ")}`,
  );
const started = performance.now();
const runs = [];
for (const c of selected) runs.push(await runCase(c));
const rows = runs.map((r) => r.row);
const seconds = (performance.now() - started) / 1000;

// A case's further checks (cases/index.mjs `checks`), each with its error
// and whether it is within its own tolerance.
function checkRows(c, build) {
  if (!c.checks) return {};
  return {
    checks: c.checks(build).map((check) => {
      const errPct = relErrPct(check.fe, check.reference);
      return { ...check, errPct, pass: Math.abs(errPct) <= check.tolPct };
    }),
  };
}

// The published row of a case, from its FE value, solved mesh and result.
function caseRow(c, fe, mesh, result, picks, checks) {
  const errPct = relErrPct(fe, c.reference);
  return {
    id: c.id,
    name: c.name,
    quantity: c.quantity,
    unit: c.unit,
    reference: c.reference,
    referenceLabel: c.referenceLabel,
    tolPct: c.tolPct,
    fe,
    errPct,
    pass:
      Math.abs(errPct) <= c.tolPct &&
      (checks.checks ?? []).every((check) => check.pass),
    ...checks,
    mesh,
    picks,
    inputs: c.page.inputs.map(([symbol, value, unit]) => ({
      symbol,
      value,
      unit,
    })),
    // What the app's Min and max rows show after a fresh solve of the file.
    ...(c.readout
      ? {
          readout: {
            field: c.readout.field,
            stat: c.readout.stat,
            value: appReadout(result, c.readout.field, c.readout.stat),
          },
        }
      : {}),
  };
}

async function runCase(c) {
  const build = await buildFromRecipe(c.id, c.recipe);
  const row = caseRow(
    c,
    build.fe,
    buildMeshStats(build),
    build.result,
    buildPicks(build),
    checkRows(c, build),
  );
  if (c.expectedFailure) row.expectedFailure = await expectedFailureRow(c);
  return { c, build, row };
}

// How the build picked each support's and load's faces, as the page's steps
// tell a user to pick them: "face" on the mesh surface, "edge" where a shell
// collapsed the face to its rim or a 2D section meets it in an edge.
function buildPicks(build) {
  const kind = (group, what) => {
    const kinds = [...new Set(group.faces.map((f) => f.geometry))];
    if (kinds.length !== 1 || (kinds[0] !== "face" && kinds[0] !== "edge"))
      throw new Error(
        `${build.id}: ${what} "${group.name}" picks ${JSON.stringify(kinds)}, not all faces or all edges`,
      );
    return kinds[0];
  };
  return {
    supports: build.bcGroups.map((g) => kind(g, "support")),
    loads: build.loadGroups.map((g) => kind(g, "load")),
  };
}

// A published limitation (cases/index.mjs): the recipe at the other element
// order, its error, and whether that error is still the recorded one.
async function expectedFailureRow(c) {
  const xf = c.expectedFailure;
  const build = await buildFromRecipe(
    c.id,
    withMesh(c.recipe, { order: xf.order }),
  );
  const errPct = relErrPct(build.fe, c.reference);
  return {
    order: xf.order,
    fe: build.fe,
    errPct,
    recordedErrPct: xf.errPct,
    bandPct: xf.bandPct,
    holds: Math.abs(errPct - xf.errPct) <= xf.bandPct,
    mesh: buildMeshStats(build),
  };
}

// One level of a convergence study: the case's recipe with only the mesher
// settings changed (`level` is the max element size, mm).
async function studyLevel(caseId, level, order, scaleLocalSizes) {
  const c = cases.find((x) => x.id === caseId);
  if (!c) throw new Error(`convergence study: unknown case "${caseId}"`);
  const build = await buildFromRecipe(
    caseId,
    withMesh(c.recipe, {
      maxElementSize: level,
      order,
      ...(scaleLocalSizes
        ? { localSizes: scaledLocalSizes(c.recipe.mesh, level) }
        : {}),
    }),
  );
  return { fe: build.fe, mesh: buildMeshStats(build) };
}

// A case's figure settings, its solved boundary coloured by the figure's
// field, and the interactive view's payload for it (lib/viewer.mjs): the same
// boundary with both fields, the figure's first, at the figure's view and
// enlargement `deform`.
function caseSurface(run) {
  const fig = run.c.figure ?? {};
  return { fig, ...solvedViews(run.build, run.c.id, fig) };
}
// A case fails when it leaves its tolerance, or when its expected failure is
// no longer the recorded one.
const failed = rows.filter(
  (r) => !r.pass || (r.expectedFailure && !r.expectedFailure.holds),
).length;

// ── Console table ─────────────────────────────────────────────────────────────
console.log("\nKoFEM validation suite — FE result vs. analytical reference\n");
console.log(consoleHeader());
console.log(CONSOLE_RULE);
for (const r of rows) {
  console.log(consoleRow(r));
  for (const check of r.checks ?? [])
    console.log(
      `  └ ${check.quantity}: ${fmt(check.fe)} against ${fmt(check.reference)}, ${fmtSmallErr(check.errPct)}% (±${check.tolPct}%) ${check.pass ? "PASS" : "FAIL"}`,
    );
  const xf = r.expectedFailure;
  if (xf)
    console.log(
      `  └ expected failure, P${xf.order}: ${fmt(xf.fe)}, ${fmtErr(xf.errPct)}% ` +
        (xf.holds
          ? `(recorded ${fmtErr(xf.recordedErrPct)}% ±${xf.bandPct})`
          : `— LEFT its recorded ${fmtErr(xf.recordedErrPct)}% ±${xf.bandPct}: locking ${Math.abs(xf.errPct) < Math.abs(xf.recordedErrPct) ? "eased" : "grew"}; update the case and its page`),
    );
}
console.log(CONSOLE_RULE);
console.log(
  `${rows.length - failed}/${rows.length} passed` +
    (failed ? `  —  ${failed} FAILED` : "  —  all within tolerance") +
    `  (${seconds.toFixed(1)} s)`,
);

if (report) {
  // ── Analysis files, STEP files, figures, interactive views ──────────────────
  for (const run of runs) {
    const { c, row } = run;
    writeFileSync(vtuPath(c.id), buildAnalysisFile(run.build, c.name));
    writeFileSync(stepPath(c.id), run.build.stepText);
    writeModelStep(modelStepPath(SITE_DIR, c.id), run.build.stepBytes);
    const { fig, field, surface, payload } = caseSurface(run);
    const { png, meta } = resultFigure(surface, {
      field,
      unit: fig.unit ?? (field === "vonMises" ? "MPa" : "mm"),
      view: fig.view,
      deform: fig.deform,
      focus: fig.focus,
    });
    writeFileSync(pngPath(c.id), png);
    writeFileSync(viewerFile(SITE_DIR, c.id), payload(meta.deform));
    row.figure = meta;
  }

  // ── Convergence studies (slow: ~half a minute) ──────────────────────────────
  const byId = new Map(rows.map((r) => [r.id, r]));
  const rowOf = (id) => {
    const r = byId.get(id);
    if (!r) throw new Error(`convergence study refers to unknown case "${id}"`);
    return r;
  };
  console.log("\nConvergence studies");
  // KOFEM_CONVERGENCE_FROM=<file> reuses the raw points a run kept with
  // KOFEM_CONVERGENCE_DUMP instead of solving the studies again (the rate
  // analysis and the pages change, the solves do not).
  const reused = process.env.KOFEM_CONVERGENCE_FROM
    ? JSON.parse(readFileSync(process.env.KOFEM_CONVERGENCE_FROM, "utf8"))
    : null;
  const convergence = reused ?? [];
  for (const study of reused ? [] : studies) {
    const series = [];
    for (const s of study.series) {
      const ref = rowOf(s.caseId);
      const points = [];
      for (const level of s.levels) {
        const { fe, mesh } = await studyLevel(
          s.caseId,
          level,
          s.order,
          s.scaleLocalSizes === true,
        );
        const errPct = relErrPct(fe, ref.reference);
        const ci =
          mesh.order === ref.mesh.order &&
          mesh.elements === ref.mesh.elements &&
          mesh.vertices === ref.mesh.vertices;
        const label = `${level} mm`;
        console.log(
          `  ${study.id.padEnd(16)} ${s.label.padEnd(15)} ${label.padEnd(12)} ` +
            `${String(mesh.dofs).padStart(7)} DOFs  ${fmt(fe).padStart(11)}  ${fmtErr(errPct).padStart(7)}%` +
            (ci ? "  (case mesh)" : ""),
        );
        points.push({ mesh: label, ...mesh, fe, errPct, ci });
      }
      series.push({ label: s.label, caseId: s.caseId, order: s.order, points });
    }
    convergence.push({
      id: study.id,
      caseId: study.caseId,
      title: study.title,
      series,
    });
  }
  for (const s of convergence)
    if (!s.series.some((series) => series.points.some((p) => p.ci)))
      throw new Error(
        `convergence study "${s.id}": no level matches the mesh its case is gated on — include it so the study connects to the published result`,
      );

  // Observed against expected rates (lib/rates.mjs, KOF-399), stored with the
  // points they come from; the pages show them and CI re-derives them
  // (web/tests/integration/convergence-rates.test.mjs).
  // KOFEM_CONVERGENCE_DUMP=<file> keeps the studies' raw points, so the rate
  // analysis can be reworked without solving them again.
  if (process.env.KOFEM_CONVERGENCE_DUMP)
    writeFileSync(
      process.env.KOFEM_CONVERGENCE_DUMP,
      JSON.stringify(convergence),
    );
  const fem = await rustFem();
  for (const s of convergence) {
    const def = studies.find((d) => d.id === s.id);
    s.rates = analyseStudy(def, s, fem);
    for (const r of s.rates.series)
      console.log(
        `  ${s.id.padEnd(16)} ${r.label.padEnd(15)} ${r.observed === null ? "no rate (error not monotone)" : `rate ${r.observed.toFixed(2)}`} (expected ${r.expected.toFixed(2)})${r.pass ? "" : "  BELOW"}`,
      );
  }

  // The builds behind these numbers (lib/provenance.mjs): the C++ engine
  // meshes every case; the Rust module solves it. Like the engine id, the module id is a record, not part of
  // the staleness check (the pages render it from this file): a rebuilt
  // module that reproduces the published numbers leaves the pages current.
  const data = {
    generated: new Date().toISOString().slice(0, 10),
    engine: engineId(),
    fem: femModuleId(),
    cases: rows,
    convergence,
  };

  mkdirSync(dirname(DATA), { recursive: true });
  writeFileSync(DATA, JSON.stringify(data, null, 2) + "\n");
  const written = await publishPages(data);
  writeFileSync(REPORT, markdownReport(rows));
  console.log(
    `\nWrote ${rel(DATA)}, ${written.pages} pages in ${rel(PAGES)}, ${rows.length} analysis files and figures and ${written.figures} diagram/chart files in ${rel(SITE_DIR)}, ${rel(SITEMAP)} and ${rel(REPORT)}`,
  );
} else {
  const published = readPublished();
  exitIfStale(
    published
      ? [
          ...runs.flatMap((run) => staleCase(run, published)),
          ...(only ? [] : await stalePages(published)),
        ]
      : [missingData()],
  );
  console.log(
    only
      ? `\n${rel(DATA)} and the analysis files match this run of case "${only}".`
      : `\n${rel(DATA)} matches this run, and the pages and analysis files match their sources (/examples/ is current).`,
  );
}

process.exit(failed ? 1 : 0);

function readPublished() {
  return existsSync(DATA) ? JSON.parse(readFileSync(DATA, "utf8")) : null;
}

function missingData() {
  return `${rel(DATA)} does not exist`;
}

// Report what is out of date, with how to regenerate it, and exit non-zero.
function exitIfStale(stale) {
  if (!stale.length) return;
  console.error(
    `\nThe example pages /examples/ are out of date with the published results or their sources:\n` +
      stale.map((s) => `  • ${s}`).join("\n") +
      `\nRegenerate the pages and commit the result:\n` +
      `  cd web && bun run validate:report   (validate:pages if only page text or figures changed)\n` +
      `  git add web/examples web/public/examples/results.json web/public/examples/start-panel.json web/public/sitemap.xml examples/gallery/site examples/gallery/showcase examples/validation/REPORT.md`,
  );
  process.exit(1);
}

/**
 * Every page, as [file, html], rendered from published data, with the app's
 * start-panel list, and the figure assets the pages show
 * (web/figure-assets.mjs).
 */
function renderPages(data) {
  const entries = catalog(data.cases);
  const assets = figureAssets({ dir: SITE_DIR, url: "/examples/" });
  const pages = [
    [INDEX, renderIndexPage(data, entries)],
    ...entries.map((e) => [
      join(PAGES, e.id, "index.html"),
      renderExamplePage(data, entries, { studies, textbook, assets }, e.id),
    ]),
    [
      START_PANEL,
      JSON.stringify(startPanel(entries, HIDDEN_FROM_START_PANEL), null, 2) +
        "\n",
    ],
  ];
  return { pages, assets };
}

/**
 * Write the pages, their diagram/chart files (site/<id>/, which holds nothing
 * else, so a renamed figure leaves no stale file) and the sitemap block.
 */
async function publishPages(data) {
  const { pages, assets } = renderPages(data);
  for (const id of ORDER)
    rmSync(join(SITE_DIR, id), { recursive: true, force: true });
  const figureFiles = await assets.files();
  for (const [file, content] of figureFiles) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  // One page per example; an example that no longer exists loses its page.
  mkdirSync(PAGES, { recursive: true });
  for (const entry of readdirSync(PAGES, { withFileTypes: true }))
    if (entry.isDirectory() && !ORDER.includes(entry.name))
      rmSync(join(PAGES, entry.name), { recursive: true });
  for (const [file, html] of pages) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, html);
  }
  writeFileSync(
    SITEMAP,
    sitemapWithExamples(readFileSync(SITEMAP, "utf8"), assets),
  );
  return { pages: pages.length, figures: figureFiles.length };
}

// Differences between a case's published row and analysis files and this run
// of it, as messages.
function staleCase(run, published) {
  const { c, row: r } = run;
  const p = published.cases.find((x) => x.id === c.id);
  if (!p) return [`${r.name}: ${rel(DATA)} has no result for case "${c.id}"`];
  const out = [];
  const close = (a, b) =>
    Math.abs(a - b) <= PUBLISHED_RTOL * Math.max(Math.abs(a), Math.abs(b));
  if (!close(r.fe, p.fe))
    out.push(`${r.name}: published ${fmt(p.fe)}, this run ${fmt(r.fe)}`);
  if (!close(r.reference, p.reference) || r.tolPct !== p.tolPct)
    out.push(
      `${r.name}: reference/tolerance changed (published ${fmt(p.reference)} ±${p.tolPct}%, now ${fmt(r.reference)} ±${r.tolPct}%)`,
    );
  if (JSON.stringify(r.mesh) !== JSON.stringify(p.mesh))
    out.push(
      `${r.name}: mesh changed (published ${JSON.stringify(p.mesh)}, now ${JSON.stringify(r.mesh)})`,
    );
  const xf = r.expectedFailure,
    pxf = p.expectedFailure;
  if (Boolean(xf) !== Boolean(pxf))
    out.push(
      `${r.name}: ${xf ? "the page has no expected failure" : "the page shows an expected failure the case no longer has"}`,
    );
  else if (xf) {
    if (!close(xf.fe, pxf.fe))
      out.push(
        `${r.name}, P${xf.order}: published ${fmt(pxf.fe)}, this run ${fmt(xf.fe)}`,
      );
    if (
      xf.order !== pxf.order ||
      xf.recordedErrPct !== pxf.recordedErrPct ||
      xf.bandPct !== pxf.bandPct ||
      JSON.stringify(xf.mesh) !== JSON.stringify(pxf.mesh)
    )
      out.push(`${r.name}: expected failure changed`);
  }
  if (JSON.stringify(r.inputs) !== JSON.stringify(p.inputs))
    out.push(`${r.name}: inputs changed`);
  const checks = r.checks ?? [];
  const publishedChecks = p.checks ?? [];
  if (
    checks.length !== publishedChecks.length ||
    checks.some(
      (check, k) =>
        check.quantity !== publishedChecks[k].quantity ||
        check.tolPct !== publishedChecks[k].tolPct ||
        !close(check.fe, publishedChecks[k].fe) ||
        !close(check.reference, publishedChecks[k].reference),
    )
  )
    out.push(`${r.name}: its further checks differ from the published ones`);
  if (JSON.stringify(r.readout) !== JSON.stringify(p.readout))
    out.push(
      r.readout
        ? `${r.name}: the app shows ${r.readout.stat} ${r.readout.field} ${r.readout.value}, the page says ${p.readout?.value}`
        : `${r.name}: the page states a Result-summary line the case no longer has`,
    );
  // The model the app opens must be the model this run solved.
  const file = vtuPath(c.id);
  if (!existsSync(file)) return [...out, `${rel(file)} does not exist`];
  // Netgen is deterministic within one engine build, so the file this run
  // would write is byte for byte the committed one.
  const same = (path, text) =>
    existsSync(path) && readFileSync(path, "utf8") === text;
  if (!same(file, buildAnalysisFile(run.build, c.name)))
    out.push(`${rel(file)}: its model differs from case "${c.id}"`);
  if (!same(stepPath(c.id), run.build.stepText))
    out.push(`${rel(stepPath(c.id))} differs from case "${c.id}"'s STEP`);
  // The geometry the app re-meshes from must be the one the .vtu's CAD
  // face ids refer to: the import after the splits (lib/model-step.mjs).
  const model = modelStepPath(SITE_DIR, c.id);
  if (!sameModelStep(model, run.build.stepBytes))
    out.push(
      `${rel(model)} differs from case "${c.id}"'s geometry after its splits`,
    );
  // The interactive view shows this run's solve, enlarged as the figure.
  const view = viewerFile(SITE_DIR, c.id);
  if (!p.figure) out.push(`${c.name}: the page has no figure`);
  else if (!same(view, caseSurface(run).payload(p.figure.deform)))
    out.push(`${rel(view)} differs from this run's solve`);
  return out;
}

// Differences between the committed pages, figures and sitemap and what their
// sources render from the published data, as messages.
async function stalePages(published) {
  const out = [];
  const ids = cases.map((c) => c.id).join(", ");
  const pubIds = published.cases.map((c) => c.id).join(", ");
  if (ids !== pubIds)
    out.push(`cases are [${ids}], the page lists [${pubIds}]`);
  // Every page has its figure and its interactive view (a showcase's
  // generator writes both).
  for (const id of ORDER)
    for (const file of [pngPath(id), viewerFile(siteDirOf(id), id)])
      if (!existsSync(file)) out.push(`${rel(file)} does not exist`);
  // The committed HTML must be what the current sources render from the
  // committed data, so a text or layout change cannot ship without the pages.
  const { pages, assets } = renderPages(published);
  for (const [file, html] of pages)
    if (!existsSync(file) || readFileSync(file, "utf8") !== html)
      out.push(`${rel(file)} differs from what the page sources render`);
  // The diagram and chart files must be what the figure sources render, and
  // nothing else may sit beside them.
  const expected = new Set();
  for (const [file, content] of await assets.files()) {
    expected.add(file);
    if (!sameFile(file, content))
      out.push(`${rel(file)} differs from what the figure sources render`);
  }
  for (const id of ORDER) {
    const folder = join(SITE_DIR, id);
    if (!existsSync(folder)) continue;
    for (const name of readdirSync(folder))
      if (!expected.has(join(folder, name)))
        out.push(`${rel(join(folder, name))} is no longer a figure of a page`);
  }
  if (
    readFileSync(SITEMAP, "utf8") !==
    sitemapWithExamples(readFileSync(SITEMAP, "utf8"), assets)
  )
    out.push(`${rel(SITEMAP)} does not list the current pages and images`);
  return out;
}

// The sitemap's examples block (between the examples markers) lists the index
// and every example page, with the page's result figure and the PNGs of its
// diagrams and charts as images.
function sitemapWithExamples(sitemap, assets) {
  const xml = withImageNamespace(sitemap);
  const start = "<!-- examples:start -->",
    end = "<!-- examples:end -->";
  const i = xml.indexOf(start),
    j = xml.indexOf(end);
  if (i < 0 || j < i)
    throw new Error(`${rel(SITEMAP)} has no ${start} … ${end} block`);
  const url = (path, priority, images = []) =>
    `  <url>\n    <loc>${SITE}${path}</loc>\n    <priority>${priority}</priority>${images.length ? `\n    ${imageEntries(images.map((image) => `${SITE}${image}`))}` : ""}\n  </url>`;
  const block = [
    start,
    url("/examples/", "0.8"),
    ...ORDER.map((id) =>
      url(`/examples/${id}/`, "0.6", [
        `/examples/${id}.png`,
        ...assets.images(id),
      ]),
    ),
    `  ${end}`,
  ].join("\n");
  return xml.slice(0, i) + block + xml.slice(j + end.length);
}

function markdownReport(rs) {
  return [
    "# KoFEM validation results",
    "",
    "Each case is built as a user builds it in the app — a STEP file meshed by",
    "Netgen, supports and loads on whole CAD faces, solved by the app's own code",
    "and its Rust solver module — and compared against its closed-form or published",
    "reference. The same numbers are published at <https://kofem.org/examples/>,",
    "with one page per example (derivation, model, mesh convergence, discussion,",
    "how to reproduce). Regenerate them with:",
    "",
    "```bash",
    "cd web && bun run validate:report",
    "```",
    "",
    "| Case | Quantity | FE result | Reference | Error | Tol | Status |",
    "| --- | --- | ---: | ---: | ---: | ---: | :---: |",
    ...rs.flatMap((r) => {
      const unit = r.unit ? " " + r.unit : "";
      const xf = r.expectedFailure;
      return [
        `| ${r.name} | ${r.quantity} | ${fmt(r.fe)}${unit} | ${r.referenceLabel} | ${fmtErr(r.errPct)}% | ${r.tolPct}% | ${r.pass ? "✅" : "❌"} |`,
        ...(r.checks ?? []).map(
          (check) =>
            `| ${r.name} | ${check.quantity} | ${fmt(check.fe)} ${check.unit} | ${check.formula} | ${fmtSmallErr(check.errPct)}% | ${check.tolPct}% | ${check.pass ? "✅" : "❌"} |`,
        ),
        ...(xf
          ? [
              `| ${r.name}, P${xf.order} (expected failure) | ${r.quantity} | ${fmt(xf.fe)}${unit} | ${r.referenceLabel} | ${fmtErr(xf.errPct)}% | ${fmtErr(xf.recordedErrPct)} ± ${xf.bandPct}% | ${xf.holds ? "⚠️ as recorded" : "❌"} |`,
            ]
          : []),
      ];
    }),
    "",
  ].join("\n");
}
