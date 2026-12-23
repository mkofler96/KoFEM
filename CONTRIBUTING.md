# Contributing to KoFEM

Start with [AGENTS.md](AGENTS.md) — it describes the architecture, the build
commands, and the geometry/mesh terminology rules. This file covers the
conventions checked in review, starting with the one that matters most.

## No silent fallbacks

**This is the most common bug class in this codebase** (11 confirmed instances
in three weeks — see issue #322). The shape is always the same: when data is
missing, invalid, or mismatched, the code substitutes a plausible default and
keeps going, so the user gets a _wrong answer that looks right_ instead of an
error. In an FEA tool that is the worst possible failure mode.

Real examples that shipped and were later fixed:

```ts
// #183 — invalid Young's modulus input silently became steel:
const young = parseFloat(youngInput) || 210e9;

// #198 — invalid force input silently became a zero load, "solving" an
// unloaded model:
const force = parseFloat(loadForce) || 0;

// #174 / #310 — a missing or extra material was silently replaced by /
// collapsed to a default, instead of rejecting the model:
const material = materials[0] ?? DEFAULT_STEEL;
```

The rule, from AGENTS.md: **ALWAYS prefer clear and information-rich error
messages over silent fall-throughs.** Concretely:

- Parse, then **validate and throw**: `Number.isFinite(v)` after `parseFloat`,
  length checks on result arrays, existence checks on referenced ids. The
  error message must say what was expected and what was found.
- `?? null`, `?? []`, `?? ""` as _absence markers_ that downstream code
  explicitly checks are fine. `?? 0`, `?? 1`, `?? "step"`, `?? DEFAULT_X` on
  data that feeds the solver or the displayed results are not.
- The same applies in C++ and Rust: no empty catch blocks, no stubs that
  return empty geometry, no hardcoded flags that disable validation
  (`mp.check_overlap = 0`), no accepted-but-ignored parameters.

### Enforcement

`web/` has a targeted ESLint rule, `kofem/no-silent-fallback`
(`web/eslint-rules/no-silent-fallback.js`), run by `bun run lint` and CI:

- Everywhere in `web/src`: `parseFloat(x) || default` (and `parseInt`,
  `Number`, also with `??` — which does **not** catch `NaN`) and empty
  `catch` blocks are errors.
- On solver-critical paths (`src/workers`, `src/store`, `src/lib`): any
  `??`/`||` whose right side fabricates a plausible value (a number, non-empty
  string, object/array literal, or a `default`/`fallback`-named identifier)
  is an error.

A running sum, count or maximum read back into its own map entry,
`m.set(k, (m.get(k) ?? 0) + x)`, is allowed: the default is the identity of
the reduction, not missing data.

If a field is _genuinely_ optional — a display-only default, a documented
protocol default, error-path message text — decide its meaning in **one**
place and read it through that place everywhere else. Only that place carries
the exemption, with the reason:

```ts
// web/src/lib/solve/messageDefaults.ts
export function elementOrderOf(
  model: Pick<VolumeSolveModel, "elementOrder">,
): number {
  // eslint-disable-next-line kofem/no-silent-fallback -- a solve message without elementOrder asks for linear elements
  return model.elementOrder ?? 1;
}
```

A disable comment without a `-- justification` is treated as a bug in review.
The same exemption written twice means the default belongs in one place.

### Variable names

`web/` also mirrors DeepSource JS-C1003 ("Variable name is too small") locally
as `kofem/min-identifier-length` (`web/eslint-rules/min-identifier-length.js`),
so single-letter `const`/`let`/`var` names fail `bun run lint` (over `src` and
`tests`) before DeepSource flags them on the PR. Loop declarations and
function/callback parameters are exempt, as are the conventional counters
`i`, `j`, `k`, `n`, and `_`. Rename the variable, or — for a genuine
physics/math symbol documented by an equation comment — disable with a
justification:

```ts
/* eslint-disable kofem/min-identifier-length -- symbols from the Euler–Bernoulli formula above: δ = P·L³/(3·E·I), I = b·h³/12 */
```

### Rust

Crates that opt in with `[lints] workspace = true` (the finite-element crates)
get the same rules through Clippy, configured in the root `Cargo.toml` and
`clippy.toml`, and CI denies every warning:

- `clippy::min_ident_chars` mirrors `kofem/min-identifier-length` (only `i`,
  `j`, `k`, `n` may be one letter).
- `clippy::unwrap_used`, `expect_used` and `panic` keep failures explicit:
  return a typed error (`FemError`) instead. Tests are exempt.
- `clippy::allow_attributes_without_reason` makes every exception state why,
  like an ESLint disable comment needs a `-- justification`:

```rust
#[allow(clippy::float_cmp, reason = "a DOF prescribed twice is consistent only with the identical value")]
```

- `unsafe_code` is forbidden, and the `clippy::pedantic` group is on.

## Issues live in Linear

Work is tracked in Linear (team `KOF`). GitHub Issues are for user reports
only, and only the maintainer creates, closes or reopens one. Pick up or file
work in Linear; GitHub is for the code, the pull request and CI.

## Public site layout

The public landing, privacy and example pages share `web/public/site.css`
and the header/footer templates in `web/site-layout.mjs`. Vite expands the
`<!-- site-header -->` and `<!-- site-footer -->` placeholders in static source
pages during development and builds. Generated case pages use the same templates
directly; update their generators and regenerate the HTML after a template change.
Article typography lives in `web/public/case-page.css`, and the landing animation
has its own rules in `web/public/landing/landing.css`.

Theory pages at `/theory/` use the examples' shared reading styles and theme
in `web/docs-layout.mjs`, plus `web/public/theory.css`. Edit the sources in
`web/theory/`, then run `cd web && bun run theory:generate` and commit the
generated HTML and sitemap. `just test-web theory` checks that they match their
sources and that the navigation follows `docs/theory/content-map.md`.

Notes at `/notes/` (release notes and engineering articles, grouped by
release) use the same reading layout and theme, plus `web/public/notes.css`.
Write them as modules in `web/notes/releases/`, list each release in
`web/notes/releases.mjs`, then run `cd web && bun run notes:generate` and
commit the generated HTML and sitemap. `just test-web notes` checks that they
match their sources. [docs/notes/README.md](docs/notes/README.md) has the
details.

## Pull requests

- The PR template asks you to confirm, per changed code path, that missing or
  mismatched data produces an error rather than a default. Answer it honestly
  — reviewers check this first.
- Include `Fixes KOF-nn` in the PR description. Linear's GitHub integration
  links the PR and closes the issue when it merges. If the Linear issue is
  synced with a GitHub issue, write `Refs KOF-nn` instead: closing it would
  close the user's GitHub issue too. (Older PRs use `closes #<github-number>`;
  that convention is retired.)
- If the change has a visible result, attach the screenshot to the **Linear
  issue** — one comment, edited on each push rather than a new comment per push.
- Before committing: `cargo fmt`, `cargo clippy`, and in `web/`:
  `bun run typecheck && bun run lint`.
