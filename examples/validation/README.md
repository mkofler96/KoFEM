# KoFEM validation suite

Each case here is built the way a user builds it in the app: one
STEP file imported, optionally split, meshed by Netgen with tetrahedra (a body
marked Shell is then collapsed to its mid-surface, as the app does), a
material, supports and loads on whole CAD faces, the static solve, and the
number the Results panel's hand check reads. The steps are the case's
**recipe** (`lib/recipe.mjs`); `lib/pipeline.mjs` runs them through the C++
engine (import and meshing), the Rust module (the solve) and the app's own
TypeScript (the load builders, the default AMG
solver, the nodal stress averaging), so nothing is re-implemented and solving
the opened example in the app gives the number on its page. This doubles as a
CI regression gate and as the source of the numbers on the public example
pages, [kofem.org/examples/](https://kofem.org/examples/).

Every example is built this way, with no exceptions: `rules.mjs` fails on an
example without a recipe, and `web/tests/examples-by-hand.spec.ts` rebuilds
each one with real clicks in the GUI.

## Run

From `web/`, with Bun (run.mjs imports the app's TypeScript); the pre-hook
fetches the engine and builds the Rust module (`bun run wasm:prepare`):

```bash
bun run validate                  # run all cases, print a table
bun run validate --case <id>      # run one case, e.g. axial-bar, and check its published result
bun run validate --check-pages    # check the pages, figures and sitemap (no solve)
bun run validate:report           # also regenerate the pages, figures, .vtu/.step files + REPORT.md
bun run validate:pages            # only re-render pages and diagram/chart files (no solve)
bun ../examples/validation/rules.mjs   # the rules every example meets
bun run validate:oracle           # compare with what the removed C++ solvers computed
bun run validate:oracle --example <id>
```

The oracle (`oracle.mjs`) compares each example with what the C++ engine
computed for it before its solvers were removed (KOF-309), stored in
`oracle-reference.json`. That record is closed: an example added since has no
C++ result and is listed as such, and a stored result no example produces any
more (an example renamed or removed) is an error. Rename or remove the stored
entry together with its example; never write new values into it.
When an example moves on to another model (a finer mesh, other settings), its
stored result stays with the model it was computed on: that model goes in
`oracle-models.mjs`, which the oracle checks and nothing publishes (no page,
no start-panel tile, no files), and the stored entry is renamed to it. The MBB
beam's C++ results live there as `mbb-beam-topopt-oracle`, the 5 mm model;
the page's example optimizes at 2.5 mm and has none (KOF-315).

The MBB showcase's record is written by its own generator, so to regenerate
everything run it before the report:

```bash
bun run examples:generate-mbb-topopt && bun run validate:report
```

It exits non-zero if any case leaves its tolerance band, or if the public
pages, analysis files or STEP files no longer match the run or their sources
(below). Netgen is deterministic within one engine build, so a case's `.vtu`
must match byte for byte. CI runs it, the rule check, the oracle and the
single-DOF test below via `just test-web`.

## Adding a case

A case is `{ id, name, quantity, unit, tolPct, readout?, figure?, page, recipe }`
(see `cases/index.mjs`); the reference and its label come from
`recipe.readout`, and a case without a recipe is an error. Add the case file,
its page text in `textbook/<id>.mjs`, optionally a convergence study in
`convergence.mjs` (`recipeStudy`: levels are max element sizes, and one level
must be the case's own mesh), its id in `catalog.mjs`, and run
`bun run validate:report`.

A case can also publish a known limitation: `expectedFailure: { order,
errPct, bandPct }` solves the same recipe at the other element order and
records its error, which lies outside the tolerance. The run fails when that
error moves by more than `bandPct` points, so the limitation can neither grow
nor silently disappear; the page shows a limitation notice (the textbook's
`limitation`) and both results (`cooks-membrane-incompressible`, KOF-400).

## Cases

| Case                        | Validates                              | Reference                     |
| --------------------------- | -------------------------------------- | ----------------------------- |
| Axial bar                   | tip extension δ = P·L/(E·A)            | mechanics of materials        |
| Bar under pressure          | u = −p·L/E, pressure sign              | mechanics of materials        |
| Cantilever beam             | tip deflection δ = P·L³/(3·E·I)        | Euler–Bernoulli               |
| Bimetallic strip            | tip deflection δ = −κ·L²/2, two metals | Timoshenko (1925), bi-metal   |
| Square beam torsion         | angle of twist θ = T·L/(G·K)           | Saint-Venant torsion (square) |
| Hollow shaft torsion        | angle of twist θ = T·L/(G·J)           | Saint-Venant torsion          |
| Plate with a hole           | Kt = 3.14 in a strip, 2a/W = 0.2       | Howland (1930), Peterson's    |
| Plate with a hole (shells)  | the same strip as a shell              | Howland (1930), Peterson's    |
| Cook's membrane             | loaded-edge deflection ≈ 23.96         | Cook (1974), Belytschko 2014  |
| Cook's membrane, ν = 0.4999 | P2 passes; P1 locks (expected failure) | Casquero & Golestanian 2024   |
| Tie patch test              | uniform σ across a mortar tie          | patch test, Puso (2004)       |
| Tied thick-walled cylinder  | bore u(a), curved tie                  | Lamé rings, tied              |
| Tied cantilever beam        | tip deflection across a P2 tie         | Euler–Bernoulli, rigid gap    |

See `REPORT.md` for the latest FE-vs-reference numbers.

## The public pages, `/examples/` and `/examples/<id>/`

`run.mjs --report` writes the pages from one engine run — nothing on them is
typed by hand. The list of examples, and their order, is `catalog.mjs`: these
cases plus the showcases built by the generators in `examples/gallery/` (see
its README), which write their own records.

| Output                             | What it is                                                                     |
| ---------------------------------- | ------------------------------------------------------------------------------ |
| `web/examples/index.html`          | the index at `/examples/`: every example with its figure, the results table    |
| `web/examples/<id>/index.html`     | one page per example: problem, derivation, model, results, discussion          |
| `examples/gallery/site/<id>.vtu`   | each case as the app opens it: unsolved, on the static study                   |
| `examples/gallery/site/<id>.step`  | each case's STEP file, the one a user imports                                  |
| `examples/gallery/site/<id>.png`   | each case's figure (`lib/render.mjs`), drawn from the same solve               |
| `site/<id>.result.json`            | the solved surface with both fields, for the page's 3D view (`lib/viewer.mjs`) |
| `examples/gallery/site/<id>/`      | the page's diagrams and charts as image files (below); nothing else            |
| `web/public/examples/results.json` | every number on the case pages, plus the engine id; linked as the raw data     |
| `web/public/sitemap.xml`           | the block between the `examples` markers lists the index and every page        |
| `REPORT.md`                        | the results table in Markdown                                                  |

Next to each `<id>.step`, `<id>.model.step` holds the geometry after the
recipe's splits: the one the `.vtu`'s CAD faces refer to, which the app
re-meshes an opened case from (`lib/model-step.mjs`).

`results.json` names the builds behind its numbers (`lib/provenance.mjs`):
`engine`, the C++ engine, and `fem`, the Rust module that solves the cases
(a hash of the compiled module, which has no version id of its own).

Vite copies every `web/examples/**/index.html` into the build (`STATIC_PAGES`)
and `examples/gallery/site/` next to them. The text comes from the sources:
each case's `page` block (model, inputs, supports, load, measured quantity,
source, optional note), `textbook/<id>.mjs` (the page: introduction,
derivation, model notes, discussion, references and the sketch from
`lib/figures.mjs`), `convergence.mjs` (the mesh-refinement studies, which reuse
the case recipes) and `lib/page.mjs` (layout). Equations are written in a small
TeX subset that `lib/tex.mjs` turns into MathML, so the pages stay static and
crawlable. Every number in the text is computed from the case inputs or the
run. Change the sources and regenerate — never edit the outputs by hand:

```bash
cd web && bun run validate:report    # ~1 min: the convergence studies dominate
cd web && bun run validate:pages     # seconds: page text or a figure changed, no new solve
```

### Diagrams and charts as image files

Draw supports, loads and dimensions by the
[`figures` skill](../../.claude/skills/figures/SKILL.md): a distributed load
spreads its arrows over the whole loaded edge or face, end to end.

The sketches (`lib/figures.mjs`) and charts (`lib/page.mjs`, `textbook/*.mjs`)
are written as SVG markup with `role="img"` and an `aria-label`, styled by the
figure CSS in `web/docs-layout.mjs`. `web/figure-assets.mjs` turns each one into
files in `examples/gallery/site/<id>/`, served at `/examples/<id>/`:

- `<id>-<name>.svg` and `<id>-<name>-dark.svg`: the figure CSS with that
  theme's colours resolved, and subsets of the page fonts (IBM Plex, KoFEM
  Math) embedded, so each renders as the inline figure did;
- `<id>-<name>.png`: the light SVG rasterised by resvg at twice its size with
  the same font subsets, a crawlable fallback.

The page shows them with one `<picture>` per theme (SVG `<source>`, PNG
`<img>` with the aria-label as `alt`); the theme switch hides the other one, which
is then never fetched. The sitemap lists each page's result figure and figure
PNGs as images, and the JSON-LD names them. `<name>` is the SVG's `data-name`
(`svg(…, { name })` in `lib/figures.mjs`), else `diagram` or `chart`, numbered
when a page has several. Any new figure on any example page gets the same
treatment: write SVG with an aria-label and regenerate. The PNG and SVG bytes
are deterministic, so the plain run checks them like the pages, and reports
files no figure produces any more.

Every plain run compares itself with the committed `results.json` — each case's
value to 1e-4 relative, its reference, band, mesh and inputs, and the read-out
the app's Min and max rows show — checks that each case's `.vtu` holds the case's
model and its `.result.json` this run's solve, and re-renders every page from the committed data and records, which
must match the committed HTML. It fails with the list of differences when any
disagrees. So an engine change that moves a published number, or a text or
layout change, fails CI until the pages are regenerated. The convergence
studies and the result figures are only refreshed by `--report`.
`web/tests/examples-page.spec.ts` checks that the pages are served, complete and
indexable, that the old `/validation/` addresses redirect to them, and that
opening each example in the app and solving it shows the read-out its page
publishes.

Cook's membrane is measured at the middle of the loaded edge, (48, 52), where
the published 23.96 belongs; the top corner converges to about 25.2. The case
used to compare the corner with 23.9, which is why its study crossed the
reference. Quadratic tetrahedra now level off 0.1 % below it.

## Topology-optimization benchmarks

The linear-elastic cases above check a single FE scalar against a closed form. A
topology-optimization run has no such closed form, so the SIMP + MMA optimizer
(KOF-230/231) has its own benchmark suite under [`topopt/`](topopt/) — the MBB
beam, a 3D cantilever, and a mesh-independence check — each locking a converged
compliance/volume trajectory and the emergent layout to a tolerance band:

```bash
cd web && bun ../examples/validation/topopt/run.mjs
```

## What shapes the tolerances

The engine targets interactive, in-browser solves, which sets two limits the
cases are designed around:

- **Quadratic where linear tetrahedra fail.** The bars and the shell plate use
  linear elements, the fast interactive default. Bending, torsion and stress
  peaks use quadratic (P2) tetrahedra: linear ones lock in bending (the
  cantilever's study: −15% at 25 mm, still −3.9% at 12.5 mm) and read stress
  peaks noisily, while P2 lands within a percent on meshes that solve in
  seconds. The convergence studies show both orders.
- **Displacement validates tighter than stress.** Displacements are the primary
  CG unknowns and land within a few percent (often < 1%). Element-wise stress is
  noisier, so the stress cases (the plate with a hole, solid and shell) carry
  wider bands.

Cases that need symmetry / roller boundary conditions (NAFEMS LE1/LE10, the
MacNeal–Harder thin curved/twisted beams, a Lamé pressure cylinder) are the
natural next additions now that the engine supports single-DOF constraints — see
below.

## `dof-constraint.test.mjs` — single-DOF regression

Guards the fix that lets a node be constrained in one direction only (e.g. a
symmetry-plane roller) instead of being silently full-pinned. A unit cube held
by a single-DOF 3-2-1 restraint is pulled in x; a node fixed in **Ux only** must
still contract in y and z under Poisson's effect.

```bash
just test-web dof-constraint
```

This requires the `fixed_dofs` support in `engine/cpp/engine.cpp`, so it only
passes against a **freshly built** WASM. On the committed binary (before
`scripts/build-wasm.sh`) it fails on purpose — that failure is the reminder to
rebuild. CI rebuilds the WASM, so it gates the fix there.

## `prescribed-displacement.test.mjs` — non-zero Dirichlet regression

Guards the fix for issue #216: a face given a **non-zero** prescribed
displacement (e.g. Ux = δ) must actually deform to that value instead of being
silently pinned to zero. A box is stretched in x by a prescribed displacement on
one face — with **no applied load** — and the loaded face must reach ux ≈ δ while
the free transverse directions show Poisson contraction.

```bash
just test-web prescribed-displacement
```

Like the single-DOF test, this needs the `prescribed_dofs` support compiled into
`engine/cpp/engine.cpp`, so it only passes against a **freshly built** WASM and
fails on purpose on the committed binary until `scripts/build-wasm.sh` runs.

## `contact-hooks.test.mjs`: contact on the hooks from GitHub #654

Guards contact on the kind of part the user who asked for it builds (KOF-478,
KOF-590): a hook held on a plate by nothing but frictionless contact.
`contact-hooks.mjs` holds the recipes, built from the example dataset's
`cad/hanger-hook/` and `cad/hook-interlock/` as a user builds them in the
app: linear tetrahedra, the plate clamped, the hook unsupported, each pair of
facing surfaces picked as a contact. The hanging cases solve with large
deformation in two increments (KOF-603), the hooks turned onto their contacts as far as they go and the
contacts paired anew on the displaced surfaces (KOF-597). The hooks are
held by contact alone, so weak springs stabilise their solve; the solve
states the share of a hook's load they carry, refuses one where they carry
more than 0.1 %, and the balance checks below allow that share on top.

| Case | Model                                                         | Checked                                                                                                                                                                                                                                                                                                            |
| ---- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1    | Hanger hook, 1000 N hanging from the pin hole, three contacts | The clamp's reaction, the force the contacts carry to the plate, equals the load within 1e-4; no node lies behind the surface it faces by more than 1 % of the 0.3 mm gap                                                                                                                                          |
| 2    | The same hook pulled off the plate along +X, one contact      | Refused by the contact solve as a rotation about Y, not in the preconditioner                                                                                                                                                                                                                                      |
| 3    | Hook interlock, 100 N hanging from the clip, five contacts    | As case 1 on the 0.4 mm mesh: the slot floors carry the load, the wall's front and back its couple, the slots' sides next to none; no node behind the surface it faces by more than 1 % of the 0.2 mm gap. Frictionless, the clip is held along Y by the slots' sides alone, so they are contacts too (limitation) |

```bash
just test-web contact-hooks
```

## `shell-prescribed-displacement.test.mjs` — non-zero Dirichlet on shells

The shell counterpart of the test above, guarding KOF-210. The solid path had
inhomogeneous Dirichlet conditions; the shell formulation's boundary
conditions were homogeneous-only, so a prescribed displacement on a shell model
either refused to run or — on the auto-shell and coupled paths — silently pinned
the value to zero and returned an all-zero field that looks converged. Thin
walls become shells automatically at mesh time, so this was easy to hit without
choosing a shell idealisation.

A flat strip is stretched in its own plane by a prescribed edge displacement,
with **no applied load**. The driven edge must reach ux ≈ δ, midspan must land
on the linear field δ/2, and the driven edge must still contract under Poisson's
effect — proving it was driven, not clamped.

```bash
just test-web shell-prescribed-displacement
```

The element math behind it is also covered natively, without a WASM build, by
the Rust shell and mixed tests (`just test-rust -p kofem-fem --test shell --test mixed`).
