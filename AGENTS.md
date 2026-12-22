# KoFEM

Browser FEA: STEP → OCCT → Netgen → finite-element solve. Geometry and meshing
are C++/WASM in `engine/cpp/` (OCCT and Netgen only). The whole solver side is
Rust: `crates/kofem-fem` (elements, assembly, solvers, shells, topology),
`crates/kofem-shellize` (shell idealisation) and `crates/kofem-wasm` (browser
bindings, a separate WASM module joined to the engine in TS). Finite-element
code goes in Rust only.
The React/TypeScript/Three.js frontend is in `web/`. Use **bun**, not npm.

## Product principle

KoFEM absorbs numerical complexity rather than transferring it to the user.
Technical details must remain accurate and accessible, but the default
interface communicates only information relevant to the user's engineering
decisions. The first priority of the UI is not to overwhelm the user.

- Keep displayed text to a minimum. Prefer a symbol with the explanation on
  hover over plain text, and give the symbol an accessible name. Errors, and
  anything the user must act on, stay visible as text.
- Before adding a notice, setting or warning, try to make the method handle
  the case. Show it only if the user would decide something differently.
- This does not relax "No silent fallbacks": a wrong or missing result is
  still an error. A numerical detail that changes no decision belongs in the
  Theory Guide. Negative example:
  [KOF-609 / PR #776](https://github.com/mkofler96/KoFEM/pull/776) added a
  panel note about a rare averaging detail.

## Implementation

- Solver paths are routed in `web/src/lib/solve/route.ts`, which refuses a
  model no path takes. Solid models of tetrahedra, hexahedra or both solve
  with `lib/solve/amg.ts` (couplings take tetrahedra only) with either
  Solve-panel preconditioner, AMG or Gauss–Seidel; pure shells with
  `lib/solve/shellRust.ts`; mixed shell/solid models with
  `lib/solve/coupledRust.ts`; 2D plane stress and plane strain models
  (`SolveModel.plane`) with `lib/solve/planeRust.ts`; topology optimization (SIMP on solid, shell and
  coupled domains, the level-set method on solids) with
  `lib/solve/topOptRust.ts`. What the removed C++ solvers computed is kept as
  stored references: `web/tests/fixtures/engine-solves` for the Rust-vs-C++
  tests and `examples/validation/oracle-reference.json` for the examples.
  Cover all applicable paths for materials, BCs, loads, and solve payload
  changes, including per-body materials.
- Shell is an explicit per-body choice. Mid-surface and mixed-mesh assembly
  live in `crates/kofem-shellize` (one module per stage), reached through
  `web/src/lib/shellize.ts`; shell element math is in
  `crates/kofem-fem/src/shell`.
- Prefer Rust for new logic: numerics, geometry and mesh processing, result
  post-processing, and anything both the app and a script compute. TypeScript
  keeps the UI, state, wiring and the calls into the WASM modules. Use
  TypeScript or JavaScript only where Rust would be clearly cumbersome, for
  example on a page that does not load the Rust module, and say why in the PR.
- Geometry tessellation is for display. Never call it a mesh; surface and
  volume meshes are FEM discretisations.
- Use strict TypeScript without `any`, C++ `std::array` instead of C arrays,
  and explicit errors for invalid or missing required data. No silent fallbacks.
  See [CONTRIBUTING.md](CONTRIBUTING.md) for detailed conventions.
- Choose the proper solution, never a quick fix. Fix the cause with the
  correct method, even when it is the larger change. Do not tune a
  constant, add a special case or work around the defect instead.
- Agents copy what they find, so a comment or lint exemption becomes a
  template. Comments say why the code does something it cannot say itself;
  they never narrate removed code. Keep `KOF-nn` tags. A repeated exemption
  means the shape is wrong: fix the shape, or the rule.
- Cite every source you use: a paper, book, standard or other implementation
  that code, a test or a page relies on is named where it is used (doc
  comment, page references), with a link to an openly accessible copy where
  one exists. Use only sources you can reach openly (open access, author
  copies, preprints, open repositories) and code whose licence allows the
  reuse. Never get around a paywall, login or licence; if a source is closed,
  say so and work from what is open.
- Analytics require opt-in consent. Use `web/src/lib/analytics.ts`; never
  send model data, filenames, results, or raw errors.
- Write UI copy for the user, and link to technical detail and extended
  limitations. Negative example: [KOF-266 / PR #479](https://github.com/mkofler96/KoFEM/pull/479)
  overloaded the homepage hero with explanations. Read that example only
  when working on homepage copy.

## Build and checks

```sh
git config core.hooksPath .githooks
bash scripts/install-tools.sh   # just, wasm-bindgen and gitleaks, pinned
just setup                      # web dependencies, the engine, the Rust module
cd web && bun run dev
```

`just` is the one interface for checks and tests, and CI runs the same recipes
([.github/workflows/ci.yml](.github/workflows/ci.yml)). `just` alone lists
them; whatever follows a recipe name goes to its runner
(`just test-e2e couplings --repeat-each 20`).

| Command              | Runs                                                   | For changes to                           |
| -------------------- | ------------------------------------------------------ | ---------------------------------------- |
| `just check`         | `cargo fmt`, `clippy`, `tsc`, `eslint`, `prettier`     | anything                                 |
| `just check-cpp`     | `clang-tidy` (`docker-clang-tidy.sh` without an emsdk) | `engine/cpp`                             |
| `just check-secrets` | `gitleaks` over the whole history                      | anything                                 |
| `just test-rust`     | `cargo test --workspace`                               | `crates/`                                |
| `just test-web`      | `bun test`: `web/tests/unit`, `web/tests/integration`  | `web/src`, `engine/cpp`, any solver path |
| `just test-e2e`      | Playwright: `web/tests/*.spec.ts`                      | anything a user sees                     |
| `just test`          | all three                                              | several parts, before a PR               |

Web scripts fetch the matching compiled engine and build the Rust module
(`scripts/build-fem-wasm.sh`; needs Rust, the `wasm32-unknown-unknown` target
and the pinned `wasm-bindgen` CLI). After engine changes, build with
`bash scripts/docker-build-wasm.sh` (or `build-wasm.sh` with Emscripten and
dependencies installed). Never commit generated WASM/JS.

## Test-driven development

Work red → green → refactor: write a failing test that specifies the behaviour
before any production code (it must compile and fail for the right reason),
write the minimal code that makes it pass, then clean up with the suite green.

- Never implement a feature without a test written first. When a Linear issue
  gives acceptance criteria as a test, copy it verbatim into the test file
  before touching implementation code.
- Run the relevant test after every change. For Rust solver code, start with
  `just test-rust -p <crate>`. For everything that ships, run
  `just test-e2e <spec>` or `just test-web <name>`: shipped behaviour runs
  through the web app and both WASM modules.
- `cargo test` does not cover the `kofem-wasm` browser bindings, the C++
  engine, or how the app calls either module. A green `cargo test` alone is
  not coverage of a solver path; also run its Rust-vs-C++ check
  (`web/tests/integration/{fem-wasm,amg-solid,amg-coupling,shell-rust,coupled-rust}.test.mjs`),
  which compares against the stored C++ results. Their inputs are part of the
  stored record: a test that changes them has no C++ result left to compare.
- A new test goes where its runner looks, and nowhere lists test files:
  - Rust numerics: `crates/<crate>/tests`.
  - TypeScript logic without WebAssembly: `web/tests/unit/<name>.test.ts`.
  - The community server and export tool: `community/tests/<name>.test.ts`
    (`just test-community <name>`).
  - The engine or the Rust module without a browser:
    `web/tests/integration/<name>.test.mjs`, loading them through
    `web/tests/support/wasm.mjs`.
  - What a user sees: `web/tests/<name>.spec.ts`. End the title with
    `@pipeline` when the test imports real CAD, meshes a real part or runs a
    full flow.
- Prefer small, focused tests, so a failure pinpoints the broken unit.
- Tests wait on state, never on time. Time budgets are set once per runner
  (`web/playwright.config.ts`, `web/tests/support/setup.mjs`); a spec sets no
  timeout and never sleeps. Click the 3D viewport through
  `web/tests/fixtures/viewport.ts`, which waits for the settled view. Test a
  race with a gate the test releases, not a delay.
- A flaky test is a bug in the test or the app. CI retries it and reports it;
  the nightly flake hunt fails on it. Fix the cause: do not raise a budget, add
  a retry or re-run until green.

## Workflow

- Linear holds issues, specs, and decisions; GitHub holds code and PRs.
  Keep task-specific findings out of this file.
- GitHub Issues are for user reports only; everything else goes in Linear.
  Only the maintainer closes, reopens or creates a GitHub issue; agents never
  do, and never write a closing keyword (`Fixes #nn`) for one. Linear syncs
  some issues with a GitHub issue (it shows as an attachment) and closes the
  GitHub issue when the Linear issue is completed or canceled. So for a
  synced Linear issue, write `Refs KOF-nn`, never `Fixes`, and never move it
  to Done or Canceled.
- Branch from `develop` and target PRs there. Write `Fixes KOF-nn` for every
  unsynced issue whose scope the PR delivers, parents and sub-issues alike,
  even when follow-ups are split into new issues; `Fixes` closes the issue on
  merge. Write `Refs KOF-nn` for a synced issue, and for one that stays open
  after the merge because work in its own scope remains: `Refs` moves it to
  In Progress and nothing closes it. Mention ongoing operational issues in
  prose.
- When work in an issue's own scope remains after your PR, add or update a
  `## Remaining` section in the issue description: what is left, and links
  to the PRs that did the rest, yours included. The issue stays In Progress.
  A later session takes that section as its scope; the PR that finishes the
  issue deletes the section and writes `Fixes` (`Refs` if synced).
- When you start work on a Linear issue, move it to **In Progress** before
  writing code. After that, let the GitHub integration manage its status.
- Read an issue's comments before working on it; the Linear tools do not
  return them with the issue. A comment starting **Decision recorded in the
  KoFEM Operations Desk** is the maintainer's decision, the newest one wins,
  and it overrides an `## Open decisions` section still in the description.
- Record the evidence as one self-contained, static review HTML, published
  as the PR's `Review` artifact (its Artifacts tab) as soon as the PR is
  open, and again for every later push. Say what the reader is looking at
  and what it proves. The `pr` skill has the format, the publish steps and
  what to leave out. No evidence comments on the issue.
- Any change a user can see in the UI needs before/after screenshots
  (Playwright, desktop and phone width) in that review HTML, embedded as
  `data:` images.
- Feature PRs do not edit `CHANGELOG.md`. Releases require an explicit request;
  `prepare-release` creates the Linear plan and readiness tasks;
  `create-release` rechecks them and opens the version/changelog PR. The legacy
  `release` skill handles assessment and routes those requests. Skills live in
  `.claude/skills/`, with Codex links in `.agents/skills/`. Agents never create
  tags or GitHub Releases; the maintainer merges release PRs and handles
  promotions from `develop` to `main`.
- Preserve pinned dependency/action/image versions and signed build provenance.

## Examples

“Example” means the public example pages at `/examples/`, built from
`examples/gallery/` and `examples/validation/`; read `examples/gallery/README.md`.
Edit generators and regenerate outputs, then check the pages and app.
Models must be buildable through the app. A file too large for git goes in the
pinned Hugging Face dataset (`examples/README.md`). Do not hand-edit generated
VTU/JSON, add Abaqus inputs/readers, or publish unvalidated examples without
being asked.
