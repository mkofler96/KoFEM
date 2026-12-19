# KoFEM Theory Guide

The Theory Guide explains the mathematics and numerical choices behind the
production solver: the Rust finite-element module compiled to WebAssembly, and
the TypeScript that drives it. It is planned as short, linked articles rather than
one long manual.

- [`content-map.md`](content-map.md) owns the reading order, stable URL plan,
  implementation inventory, notation and unit audit, and running benchmark.
- [`article-template.md`](article-template.md) is the required starting point
  for an article.

Public articles live under `/theory/`, with source modules in `web/theory/`.
The published articles are `foundations/what-is-fem` (formerly
`foundations/model-and-units`, which redirects), the separate
`foundations/consistent-units` comparison, `notation`, and four focused operator
articles: gradients/divergence, tensor products, integration by parts, and
reference-element mappings, the solid-mechanics articles `linear-elasticity`,
`equilibrium-and-weak-form` and `plane-stress-and-plane-strain`, the numerical-methods articles
`elements-and-quadrature`, `assembly`, `loads-and-constraints`, `symmetry`, `couplings`, `linear-solve`, `multigrid` and `bodies-held-by-contact`,
and the results articles `displacement-and-stress`, `nodal-and-element-results` and
`interpretation-and-convergence`. The `reading-a-study` introduction connects
these topics to `verification/axial-bar` and `verification/strategy`. The shell
extension adds `shells/formulation` and `shells/solid-coupling`, with native plate
and planar transition evidence. The beams chapter adds `beams/formulation`,
verified by the beam cantilever examples. The optimization chapter adds `optimization/simp`,
`optimization/constraints-and-convergence` and `optimization/interpreting-designs`,
with a checked two-bar calculation and recorded WASM benchmark evidence. General FEM introductions can use standalone
physical models; KoFEM examples and
implementation sections are included when relevant. Remaining topics stay marked
as planned until reviewed.
Run `cd web && bun run theory:generate` after editing, and commit generated
HTML, figures, viewer data and sitemap. `just test-web theory` checks output, content-map alignment
and the worked elasticity, linear-solve, multigrid, stress and SIMP calculations, then executes the four
axial-bar WASM solves and the recorded topology-optimization benchmarks and coupling comparisons
(`web/theory/numerical-methods/coupling-evidence.mjs`, which also writes the
coupling article's viewers and their section figures with `--report`).

Articles use the existing examples' native MathML renderer (`tex` / `texBlock`)
and self-hosted math font. Its supported TeX subset is documented in
`examples/validation/lib/tex.mjs`; unsupported commands throw at generation.
Accompany equations with prose and local symbol anchors; link shared symbol
definitions in `/theory/notation/#<symbol-anchor>`. Its HTML IDs are permanent:
preserve them when reorganising entries. Operator entries link to the worked
examples in `/theory/operators/`; keep both directions of these links. Wrap
display math in a labelled, focusable `.equation` region so long expressions scroll by keyboard.
Sections use explicit permanent IDs, code uses `pre`/`code`, and figures have
alt text and captions. Never copy measured results from the generated examples.

Pages are read on the website and next to the app. Keep command lines,
review dates, commit hashes and Linear issue references out of article text;
they belong in this README, the PR and the review HTML on the Linear issue.
Link KoFEM's own code with `sourceLink(path, anchor, label)` from
`web/source-links.mjs`. It links the commit the site is built from, never
`main` or a pinned commit (KOF-634): a pinned commit's lines go stale, and a
squash-merged pull request's commit disappears. Cite a line by text that
appears on that one line only (a function's signature, say); the generator
fails when the text names no line or several. The page keeps the text, and the
site build numbers it from `web/source-lines.json` (`bun run source:lines`,
run by the dev and build pre-hooks), so moving cited code changes no page.
Renaming the cited text does: the source-links test then fails, and the page
needs a new anchor.

## Figures and result viewers

Figures are textbook-style drawings, one module per article group in
`web/theory/figures/` (shared drawing helpers in `svg.mjs`, a small
deterministic triangulator in `mesh2d.mjs`). Register a figure there with its
title, alt text and size, and place it in an article with
`figure(id, caption)`. The generator publishes it through
`web/figure-assets.mjs`, as for the example pages: `public/theory/figures/<id>.svg`
with subsets of the site fonts (IBM Plex Sans, KoFEM Math) embedded, for the
browser, and `<id>.png` at twice its size, the crawlable fallback, both in one
`<picture>`. The sitemap lists each figure's PNG as an image of its article;
the generator fails on a figure no page uses and, with `--check`, on any file
that differs from what the sources render. Figures are drawn for a light
background; `theory.css` inverts them for the dark theme. Compute plotted
curves and meshes from their formulas rather than drawing them by hand, and
say in the caption when a plot is schematic.

Labels use the site fonts only, so the SVG and PNG look the same: class `sym`
sets a symbol in math italic (`text(p, "u = u_D", "sym")`, where `_D` is an
upright subscript); Greek letters in other labels go to the math font
automatically; powers of ten use `powerOfTen`. Characters a font lacks
(for example ⁻⁶ or ∝) fail the build with the label to change.

Loads and dimensions follow the [`figures` skill](../../.claude/skills/figures/SKILL.md).
Draw a distributed load on a discretised edge with `nodalLoadArrows`: one arrow
at every node of the loaded edge, end nodes included. Give a radius with
`radiusDimension`, below the part. `sym` labels take braced multi-character
subscripts (`σ_{zz}`).

`resultViewer(id, { caption })` from `web/theory/viewers/index.mjs` embeds a
solved public example in 3D: the generator takes the field of the example's own
figure from its solved surface, `examples/gallery/site/<id>.result.json` (the
same file the example's page shows in 3D), into
`web/public/theory/viewers/<id>.json`. `web/public/theory/viewer.js` draws it
with three.js, served from `node_modules` at `/vendor/three/` (see
`vite.config.ts`), and leaves the example's static figure in place without
JavaScript or WebGL. Regenerate the Theory pages after re-running the examples.

Write links to a planned topic with its permanent URL. The generator points them
at the topic's planned overview entry until the article is published, and fails
on links to unknown `/theory/` pages.

These files version with the code; Linear remains the source of truth for
issue planning and architecture decision records (ADRs).

## Updating behavior, pages and evidence

Use the same PR for an implementation change and the descriptions of its final
behavior. Review this mapping before deciding which articles to update:

| Changed behavior                                              | Review these articles and evidence                                                                                            |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Formulation, strain/material law, geometry or unit convention | What is FEM?, notation, relevant operators, linear elasticity, equilibrium/weak form, and the bar’s reference assumptions     |
| Element family/order, quadrature or assembly                  | Reference mapping, elements/quadrature, assembly, affected mesh/order studies and DOF counts                                  |
| Loads, constraints or their defaults                          | Loads/constraints, reading-a-study, bar setup, source references and numerical bands                                          |
| Solver method, tolerance, continuation or failure behavior    | Linear solve, benchmark solver settings, live numerical checks and reviewed solver build                                      |
| Result arrays, sampling, field names, averaging or display    | Displacement/stress, nodal/element results, interpretation/convergence, bar measurement, app readout and example reproduction |
| A measured number or numerical default                        | Investigate the difference, rerun the affected case/studies, explain the trend and review all dependent pages                 |

A source edit does not itself verify a numerical claim. Run the affected case
through the production solver and preserve the command, the Rust module ID and
exact source revision in the evidence. Do not widen a band just to make a changed
number pass. Tolerances belong to the measured quantity and reference model;
the bar’s 2% extension band accommodates a fully clamped 3D end absent from the
1D formula. Its 0.5% stress band applies to every unsmoothed centre sample in
the fixed 400–600 mm region. The Q2 hex row solves the same clamp, face-centre
DOFs included; one order-2 mesh is not evidence for an order of convergence.

From the repository root, with the engine (for meshing the public case) and
the Rust module built:

```sh
bash scripts/fetch-wasm-engine.sh
bash scripts/build-fem-wasm.sh
bun examples/validation/run.mjs --case axial-bar
bun examples/validation/axial-bar-study.mjs
```

The study checks all result lengths and finiteness, the reference bands, and
the committed numerical snapshot. It records the Rust module ID, a hash of the
compiled module, but compares the numbers rather than the ID, as the example
pages do. It reuses the public case's inputs, the structured hex adapter in
`app-model.mjs`, mesh statistics and the app's Rust solid solve. To update its snapshot, first commit the reviewed
code/measurement changes so the recorded revision contains the code that ran.
Then run:

```sh
bun examples/validation/axial-bar-study.mjs --report
cd web
bun run theory:generate
just test-web theory
just check-web
just test-e2e theory-page
```

`--report` records that checkout’s HEAD, Rust module ID, timestamp, inputs,
settings, full-precision results and command in
`web/public/theory/axial-bar.json`. The Theory article renders that record;
never type measured numbers into article prose. A later documentation-only
commit may contain the generated snapshot. Compare published displacement
against `web/public/examples/results.json` as well; the public case and the
20 × 4 × 4 order-1 row must agree. The existing validation runner enforces the
example record and saved analysis against a fresh solve.

For changes to example inputs, textbook text or measured behavior, edit the
case/generator sources and run `cd web && bun run validate:report`; review and
commit the affected HTML, records and saved analyses. Never hand-edit generated
pages or VTU results. Existing other benchmark studies may be linked without
rerunning them, but name them as existing evidence and retain their own build
record.

The browser Theory suite checks every published page’s local main-content
links and fragments, metadata, unique IDs, equations and reading order. It also
checks mobile widths, native MathML, keyboard navigation, theme and canonical
redirects. Extend its page lists when publishing an article. Keep symbol/operator
anchors consistent, introduce necessary concepts in the explanation, omit
prerequisite labels and visible heading permalinks, and preserve published IDs.
Check that each source link lands on the code its label names.

In the PR and the issue’s review HTML, distinguish executed tests, source
review and reused evidence. Include the failing/passing reading-path check,
site build, selected numerical output, screenshots at desktop/mobile widths,
exact tested revision and any unresolved limitation. The public guide explains
the numerical limitation; Linear keeps its follow-up plan.

## Shell and coupling evidence

`web/public/theory/shells.json` records the square-plate cases and the planar
wall-on-block study as measured natively by KoFEM’s former C++ shell/coupling
core, before the shell and coupled solves moved to the Rust module. That core
and the program that recorded it have been removed, so the record is fixed;
the articles say where their numbers come from. Shell
articles link the Rust solver with `sourceLink`. The Rust tests check the same plate cases against the same
bands (`crates/kofem-fem/tests/shell.rs`) and the footprint motion and moment
transfer (`crates/kofem-fem/tests/mixed.rs`); the planar transition study has
no Rust counterpart yet. CAD extraction and the WebAssembly solve are checked
separately:

```sh
just test-rust -p kofem-fem
cd web
just test-web shell-footprint
```

Review both shell articles and the shared shell notation when changing section
kinematics, thickness, materials, loads, extraction, or coupling. Re-run the
affected comparisons, retaining their sampling regions and reference limits.
Same-mesh planar transition agreement does not verify arbitrary junction-stress
accuracy or general distributing coupling.

## Plane stress and plane strain evidence

`web/public/theory/plane.json` records the worked examples of
`solid-mechanics/plane-stress-and-plane-strain`: the Kirsch plate (plane
stress) and Lamé cylinder (plane strain) of the Rust solver's own tests
(`crates/kofem-fem/tests/plane_analytical.rs`), rebuilt on the same structured
meshes, and a locking study (the cylinder and the cantilever strip of
`plane_strain_strip.rs` as ν approaches ½). They run through the app's 2D path,
`solvePlaneInRust`, in WebAssembly. From `web/`:

```sh
bun theory/solid-mechanics/plane-example.mjs
bun theory/solid-mechanics/plane-evidence.mjs
```

The first checks the D matrices against the 3D law and the closed-form Kirsch
and Lamé values. The second re-solves every case and compares each number with
the record. Record with `--report` after committing the solver and script
changes. The closed forms live in `plane-formulas.mjs`, the meshes in
`plane-meshes.mjs` and the record's loader in `plane-record.mjs`; the article,
its figures and both programs share them. Review the article when changing the
2D D matrices, elements, quadrature, edge loads, stress recovery, the material
range checks, the 2D basis or how out-of-plane loads are handled.

## Topology optimization evidence

Optimization articles link the code with `codeSource`. The record in
`web/public/theory/optimization.json` comes from the existing MBB and
cantilever mesh-independence benchmarks in `examples/validation/topopt/`, run
through the app's Rust optimizer (`optimizeSolidInRust`) in WebAssembly. From
`web/`:

```sh
bun theory/optimization/simp-example.mjs
bun theory/optimization/capture-evidence.mjs
```

The first checks the two-bar worked calculation and its finite-difference
sensitivities. The second re-runs both benchmarks, asserts their own checks and
compares every recorded number with the fresh run. It records the Rust module
ID but compares the numbers, not the ID. For an intentional update with
committed optimizer and benchmark sources, use `--report`, regenerate the
Theory pages and review the record.

Review all three optimization articles when changing the SIMP interpolation,
objectives, sensitivities, filter, MMA settings, stopping rules, stress
constraint, supported domains, app defaults, density display or export. The
articles describe shipped behaviour; ADR-0002 in Linear remains the
architecture record. Keep open work (for example KOF-238 and KOF-251) out of
shipped-behaviour statements until it merges.
