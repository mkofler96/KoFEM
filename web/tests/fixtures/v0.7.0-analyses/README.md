<!--
SPDX-FileCopyrightText: 2026 Michael Kofler
SPDX-License-Identifier: AGPL-3.0-or-later
-->

# Analyses saved with v0.7.0

`web/tests/saved-analysis-v070.spec.ts` opens each of these files in the app
and re-solves it: the v0.8.0 release gate's check that analyses saved with
v0.7.0 still open and solve (KOF-489). They are genuine v0.7.0 files. The
v0.7.0 app (tag `v0.7.0`, `9df827b`) built every model with real clicks,
solved it and wrote the file with **Save analysis**. Never re-save them with a
later build.

Each file is gzipped (`gzip -9n`); the test passes the unzipped bytes to the
app's **Load analysis** input, so the app reads exactly what v0.7.0 wrote.

| File                         | Solve path            | What it holds                                                                                                          | SHA-256 of the unzipped `.vtu`                                     |
| ---------------------------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `solid-cantilever.vtu`       | solid                 | the cantilever-beam example, quadratic tetrahedra                                                                      | `b83fc1a6c5845b8369e917a4195b592f81754e1645129da9ce94ab01083ddee4` |
| `tie-per-body-materials.vtu` | solid, tie            | the tied-cantilever example, body 2 aluminium                                                                          | `a6470a59eb50b61cf3efdf152cadc92ebcc5bb430072a8230f9aafde7417d55b` |
| `solid-coupling-offset.vtu`  | solid, coupling       | the cantilever with a distributing coupling, reference point 100 mm past the tip, 10 kN on it                          | `b2aefd79adcbcaf8401c12a6f6a1723659fb7c6ddbb90259922a52203bcab6fa` |
| `shell-plate-with-hole.vtu`  | shell                 | the plate-with-a-hole (shells) example                                                                                 | `5dd7737a83ea405dfed0a8790dc07efdc858027a0c73e9d9ac267724526b776a` |
| `coupled-crane-hook.vtu`     | coupled shell + solid | `examples/unvalidated/crane-hook/crane-hook-shell.vtu` as of v0.7.0, opened, re-solved and saved: two materials, a tie | `728654526f841f2272c3556f0a79f1e81411e84a1ba8a6ba8efe09430d27ecf5` |
| `topopt-mbb-beam.vtu`        | topology optimization | the MBB-beam example after its SIMP run (the density field is not saved)                                               | `139e99bec1b0d6061456d37e5e20a7aaf42261ddcb1c651498fe8544ef200a59` |

## Rebuilding them

Only to add a file: an existing one must stay the bytes v0.7.0 wrote.

```sh
git worktree add ../kofem-v070 v0.7.0
cd ../kofem-v070/web
git apply ../../KoFEM/web/tests/fixtures/v0.7.0-analyses/build-with-v0.7.0.recipe.patch
cp ../../KoFEM/web/tests/fixtures/v0.7.0-analyses/build-with-v0.7.0.spec.ts.txt tests/build-v070.spec.ts
bun install --frozen-lockfile && bun run wasm:prepare
KOF489_OUT=/tmp/v070-files bunx playwright test build-v070 --trace off
```

Two steps write to the store instead of clicking, as v0.7.0's own tests do:
the coupling's reference point is picked for the load by writing the pick
(v0.7.0 `tests/couplings.spec.ts` picks it the same way), and the crane,
opened from a file, has its old result cleared before it is solved again, so
the wait can tell the new result from the one the file brought. Everything
saved is what the v0.7.0 app built and solved.
