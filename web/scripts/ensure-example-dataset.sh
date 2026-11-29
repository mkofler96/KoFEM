#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2026 Michael Kofler
# SPDX-License-Identifier: AGPL-3.0-or-later

# web/scripts/ensure-example-dataset.sh
#
# Make sure ../examples/dataset holds the pinned example dataset before
# `bun run dev|build|validate`: the examples too large for git are served from
# its site/ (examples/README.md). Wired up as the pre-hooks in package.json.
#
# scripts/example-dataset.mjs at the repo root fetches it. That script does not
# exist in every context this runs in: web/Dockerfile's build context is web/
# alone, and there the dataset is COPYed in from the "dataset" build context,
# so there is nothing to fetch. vite.config.ts fails if it is not there.

set -euo pipefail

FETCH="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/scripts/example-dataset.mjs"

if [ -f "$FETCH" ]; then
    exec bun "$FETCH" fetch
fi

echo "No repo scripts/ in this context — using ../examples/dataset as provisioned."
