<!--
SPDX-FileCopyrightText: 2026 Michael Kofler
SPDX-License-Identifier: AGPL-3.0-or-later
-->

# Examples

Every example model lives here, and only here.

| Folder            | What it holds                                                                                                                      |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `gallery/`        | The public examples at [kofem.org/examples](https://kofem.org/examples/): showcase generators, and `site/`, served at `/examples/` |
| `unvalidated/`    | Models taken off the examples (or not yet on them) because their result is not trusted yet. Never served                           |
| `validation/`     | Benchmarks against closed-form or published references, and the example pages' generator; run by `just test-web` in CI             |
| `shell-coupling/` | Dev script: the crane holder as shells coupled to solids; run by `just test-web`                                                   |
| `topopt-shell/`   | Dev scripts: shell and coupled shell/solid topology optimization (KOF-237)                                                         |
| `dataset/`        | Gitignored: the files too large for git, fetched from the example dataset (below)                                                  |
| `simulations/`    | Recipes and generator of the dataset's simulations (below)                                                                         |

"Add or change an example" means `gallery/` — see `AGENTS.md`.

## Files too large for git

A real part's STEP file, or an analysis file of a fine mesh, does not go in
git. It goes in the public Hugging Face dataset
[mkofler96/kofem-examples](https://huggingface.co/datasets/mkofler96/kofem-examples),
whose `cad/` folder holds the geometry of models to build examples from (a
STEP file and the CAD document it was exported from), `simulations/` the
simulations below, and `site/` the files of the example pages too large for
git (`gallery/README.md`).
`examples/dataset.json` pins one commit of it, with every file's size and
sha256, and `just fetch-dataset` mirrors that commit into `examples/dataset/`.
The setup and test recipes fetch first; a file that does not match its pin
fails the fetch. kofem.org serves every file from its own origin: the app
never fetches from Hugging Face.

To add or change a file:

1. Write it into `examples/dataset/` (a generator writes there directly).
2. Upload the folder, with a token that can write to the dataset:

   ```bash
   hf upload mkofler96/kofem-examples examples/dataset . --repo-type dataset
   ```

3. `just pin-dataset` pins the new commit and checks your local copy against
   it. Commit `examples/dataset.json` with the change that uses the file.

Record where each model comes from and its license in the dataset's card
(`examples/dataset/README.md`, uploaded with the files). Removing a file from
the dataset is a commit like any other, and the pin keeps older checkouts on
the commit they name.

## The dataset's simulations

`simulations/` builds the dataset's KoFEM simulations from their recipes, the
way a user builds them in the app (`validation/lib/pipeline.mjs`), into
`dataset/simulations/<model>/<id>/`: the analysis (`.vtu`), the geometry after
its splits (`.model.step`) and `summary.json`, the mesh and the solved numbers.
One model can have several simulations side by side, for example one per
meshing strategy (`simulations/winkel.mjs`).

```bash
cd web && bun run examples:generate-simulations
```

Then publish and pin them as above. `just check-simulations` rebuilds them
and fails when a number leaves its band around the pinned `summary.json`;
the Dataset simulations workflow runs it every night and on pull requests
that change the simulations.
