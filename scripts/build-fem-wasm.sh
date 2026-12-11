#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2026 Michael Kofler
# SPDX-License-Identifier: AGPL-3.0-or-later

# Build the Rust finite-element module (crates/kofem-wasm) for the browser:
# cargo → wasm32-unknown-unknown, then wasm-bindgen generates the ES module
# glue and TypeScript types into web/src/wasm/fem/ (generated, not committed).
# The netgen-rs mesher (crates/kofem-netgen-wasm), which only the dev-only
# netgenRs feature flag loads (KOF-612), is built the same way into
# web/src/wasm/fem/netgen/: a module of its own, so the app never downloads it
# without the flag, and inside fem/ so that it travels wherever the Rust
# module does (the CI artifact, the Docker build context).
#
# The wasm-bindgen CLI must be exactly the version Cargo.toml pins for the
# crate — the generated glue and the compiled module speak a private protocol.
#
# Usage:  bash scripts/build-fem-wasm.sh
# Needs:  rustup target add wasm32-unknown-unknown
#         cargo install wasm-bindgen-cli --version <pinned> --locked

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT_DIR="$REPO_ROOT/web/src/wasm/fem"
NETGEN_OUT_DIR="$OUT_DIR/netgen"

PINNED="$(sed -n 's/^wasm-bindgen = "=\(.*\)"$/\1/p' "$REPO_ROOT/Cargo.toml")"
if [ -z "$PINNED" ]; then
    echo "ERROR: no exact wasm-bindgen pin (wasm-bindgen = \"=x.y.z\") in Cargo.toml." >&2
    exit 1
fi
if ! command -v wasm-bindgen >/dev/null; then
    echo "ERROR: wasm-bindgen CLI not found." >&2
    echo "Install it with: cargo install wasm-bindgen-cli --version $PINNED --locked" >&2
    exit 1
fi
INSTALLED="$(wasm-bindgen --version | awk '{print $2}')"
if [ "$INSTALLED" != "$PINNED" ]; then
    echo "ERROR: wasm-bindgen CLI is $INSTALLED, but Cargo.toml pins $PINNED." >&2
    echo "Install it with: cargo install wasm-bindgen-cli --version $PINNED --locked --force" >&2
    exit 1
fi

if ! command -v cargo >/dev/null; then
    echo "ERROR: cargo not found. Install Rust from https://rustup.rs" >&2
    exit 1
fi
if command -v rustup >/dev/null &&
    ! rustup target list --installed | grep -qx wasm32-unknown-unknown; then
    echo "ERROR: the Rust target wasm32-unknown-unknown is not installed." >&2
    echo "Install it with: rustup target add wasm32-unknown-unknown" >&2
    exit 1
fi

cargo build --manifest-path "$REPO_ROOT/Cargo.toml" --locked --release \
    --package kofem-wasm --package kofem-netgen-wasm --target wasm32-unknown-unknown

rm -rf "$OUT_DIR"
wasm-bindgen --target web --out-dir "$OUT_DIR" \
    "$REPO_ROOT/target/wasm32-unknown-unknown/release/kofem_wasm.wasm"

# Keep MFEM's attribution and complete BSD notice with the binary artifact.
cp "$REPO_ROOT/crates/kofem-fem/LICENSE-MFEM" "$OUT_DIR/LICENSE-MFEM"
cp "$REPO_ROOT/crates/kofem-fem/NOTICE.md" "$OUT_DIR/NOTICE.md"

rm -rf "$NETGEN_OUT_DIR"
wasm-bindgen --target web --out-dir "$NETGEN_OUT_DIR" \
    "$REPO_ROOT/target/wasm32-unknown-unknown/release/kofem_netgen_wasm.wasm"

# netgen-rs (LGPL-2.1) and solidcore (Apache-2.0) keep their licenses and
# solidcore its notice beside the binary.
for notice in NOTICE.md LICENSE-NETGEN-RS LICENSE-SOLIDCORE NOTICE-SOLIDCORE; do
    cp "$REPO_ROOT/crates/kofem-netgen/$notice" "$NETGEN_OUT_DIR/$notice"
done

echo "Done: $OUT_DIR ($(du -h "$OUT_DIR/kofem_wasm_bg.wasm" | cut -f1) wasm)"
echo "Done: $NETGEN_OUT_DIR ($(du -h "$NETGEN_OUT_DIR/kofem_netgen_wasm_bg.wasm" | cut -f1) wasm)"
