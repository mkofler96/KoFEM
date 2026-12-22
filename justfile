# SPDX-FileCopyrightText: 2026 Michael Kofler
# SPDX-License-Identifier: AGPL-3.0-or-later

# One entry point for setup, checks and tests. `just` lists the recipes.
#
# Each test recipe is one native command (cargo, bun, playwright), and
# whatever follows the recipe name goes straight to it:
#
#   just test-rust -p kofem-fem shell
#   just test-web tie
#   just test-e2e couplings --repeat-each 20
#
# CI runs these same recipes, so a suite cannot pass here in a different way
# than it does there. Recipes run from the repository root, wherever you call
# them from.

set shell := ["bash", "-euo", "pipefail", "-c"]

# Recipe arguments reach the commands as "$@", so an argument with a space or
# a `|` in it (`-g "pick|click"`) arrives as the one word it was typed as.

set positional-arguments

[private]
default:
    @just --list --unsorted

# The engine comes last: a checkout with unpublished engine changes has none
# to fetch (build it: bash scripts/docker-build-wasm.sh), and everything else
# is ready by then.

# Pinned tools, web dependencies and both WebAssembly modules. Safe to re-run.
setup:
    bash scripts/install-tools.sh
    cd web && bun install --frozen-lockfile
    cd web && bun run wasm:fem
    just fetch-dataset
    cd web && bun run wasm:fetch

# Formatters, linters and type checks for Rust and the web app.
check: check-rust check-web

# cargo fmt and clippy, warnings denied.
check-rust:
    cargo fmt --all --check
    cargo clippy --workspace --all-targets -- -D warnings

# tsc, eslint and prettier.
check-web:
    cd web && bun run typecheck
    cd web && bun run lint
    cd web && bun run format:check
    cd community && bun install --frozen-lockfile && bun run typecheck

# gitleaks over every commit in the checkout: fails on any secret, redacted.
# Colour off for its git calls: gitleaks 8.30.1 reads no diff from coloured
# output (color.ui or color.diff = always) and then reports no leaks.
check-secrets:
    GIT_CONFIG_COUNT=2 GIT_CONFIG_KEY_0=color.ui GIT_CONFIG_VALUE_0=never \
        GIT_CONFIG_KEY_1=color.diff GIT_CONFIG_VALUE_1=never \
        gitleaks git --redact --no-banner --verbose

# clang-tidy on the C++ engine (needs the Emscripten toolchain).
check-cpp:
    bash scripts/clang-tidy.sh

# Every suite: Rust, node-side and browser.
test: test-rust test-web test-e2e

# Without arguments every crate; with them, what they select
# (`just test-rust -p kofem-fem shell`).

# Rust: elements, assembly, solvers, shell idealisation.
test-rust *args:
    cargo test {{ if args == "" { "--workspace" } else { "" } }} "$@"

# TypeScript logic and both WebAssembly modules, without a browser.
test-web *args: _wasm fetch-dataset
    cd web && bun test --parallel "$@"
    {{ if args == "" { "just test-community" } else { "" } }}

# KoFEM community's server and export tool (`just test-community export`).
test-community *args:
    cd community && bun install --frozen-lockfile && bun test "$@"

# KoFEM community on this computer, at http://localhost:5173/community/
# (community/README.md). Ctrl+C stops both the server and the web app.
community:
    cd community && bun install --frozen-lockfile
    trap 'kill $(jobs -p)' EXIT; (cd community && exec bun src/main.ts) & cd web && bun run dev --port 5173 --strictPort

# The app in a browser (Playwright builds and serves it).
test-e2e *args: fetch-dataset
    cd web && bunx playwright test "$@"

# A failing test does not stop the report: coverage is not a gate.

# Line coverage of the browser suite, from an instrumented build.
coverage:
    cd web && rm -rf .nyc_output coverage
    -cd web && COVERAGE=1 NODE_OPTIONS=--max-old-space-size=6144 bunx playwright test
    cd web && bun run coverage:report

# Example files too large for git, from the Hugging Face dataset pinned in examples/dataset.json.
fetch-dataset:
    bun scripts/example-dataset.mjs fetch

# Pin a commit, branch or tag of the dataset (after publishing to it), then fetch.
pin-dataset revision="main":
    bun scripts/example-dataset.mjs pin "$1"
    just fetch-dataset

# Rebuild the dataset's simulations and compare them with the pinned ones.
check-simulations: _wasm fetch-dataset
    cd web && bun ../examples/simulations/generate.mjs --check

# The C++ engine (fetched) and the Rust module (built) under web/src/wasm.
_wasm:
    cd web && bun run wasm:prepare
