<p align="center">
  <img src="web/public/kofem_logo.svg" alt="KoFEM logo" width="256" />
</p>

<h1 align="center">KoFEM</h1>

KoFEM is Finite element analysis tool made to run in your browser, without installation and without sending data to any server or cloud. It runs the full pipeline — **STEP geometry → OCCT tessellation → Netgen
volume mesh → finite-element solve** — directly in the browser: geometry and
meshing in a C++ engine and the solve in a Rust module, both compiled to
WebAssembly, with a React + Three.js frontend. The software can be launched from the official website [kofem.org](https://kofem.org/) or run locally via docker.

## Examples

![](web/screenshots/plate-with-hole_screenshot.png)

Open this example in KoFEM web: [Plate with a hole](https://kofem.org/app/?example=plate-with-hole) ([write-up](https://kofem.org/examples/plate-with-hole/))

![](web/screenshots/beam-torsion_screenshot.png)
Open this example in KoFEM web: [Square beam under torsion](https://kofem.org/app/?example=beam-torsion) ([write-up](https://kofem.org/examples/beam-torsion/))

For more examples visit [KoFEM Examples](https://kofem.org/examples/)

## Run it with Docker

The app is a static frontend (pre-built WASM engine + React UI) served by Nginx.
The compiled WASM engine is downloaded as a prebuilt binary, so **you don't need
Emscripten, Rust, or the C++ libraries — just Docker.** The container listens on
port **10000**.

Option A — Pull the published image (recommended)

```bash
docker run ghcr.io/mkofler96/kofem-web:latest
```

Each [release](https://github.com/mkofler96/KoFEM/releases) `vX.Y.Z` has an
image tag of the same name that never moves, so you can pin a version or roll
back to one:

```bash
docker run ghcr.io/mkofler96/kofem-web:v0.7.0
```

The tag is the same image as `vX.Y.Z-<commit>`, built and tested from the
commit the Git tag `vX.Y.Z` points to. To check which image you have and that
CI built it:

```bash
git rev-list -n 1 v0.7.0   # the release commit; its first 7 characters are <commit>
docker buildx imagetools inspect ghcr.io/mkofler96/kofem-web:v0.7.0   # Digest: sha256:...
gh attestation verify oci://ghcr.io/mkofler96/kofem-web@sha256:<digest> \
  --repo mkofler96/KoFEM --signer-workflow mkofler96/KoFEM/.github/workflows/ci.yml \
  --source-ref refs/heads/main --deny-self-hosted-runners
```

`latest` follows `main` and `dev` follows `develop`.

A public site may need a legal notice (Impressum), a privacy notice and its
own part of the Terms of Use (liability, law and courts). Write them as HTML
fragments, `impressum.html`, `privacy.html` and `terms.html`, in one folder and
mount it. Without one, `/impressum/`, `/privacy/` and `/terms/` say that the
site's operator has published none. The container refuses to start if
`KOFEM_LEGAL` names a folder without all three files. Users accept the Terms
once per version, and the version is built into the app (`TERMS_VERSION`): a
changed `terms.html` asks users again only with a build that bumps it.

```bash
docker run -v ./legal:/etc/kofem/legal:ro \
  -e KOFEM_LEGAL=/etc/kofem/legal ghcr.io/mkofler96/kofem-web:latest
```

Option B — Build it yourself

```bash
# Fetch the prebuilt engine into web/src/wasm/pkg/ and build the Rust
# finite-element module into web/src/wasm/fem/ (see Development below).
bash scripts/fetch-wasm-engine.sh
bash scripts/build-fem-wasm.sh
# Fetch the example dataset, the examples too large for git, into examples/dataset/.
just fetch-dataset
# Index the source lines the example and theory pages cite.
(cd web && bun run source:lines)

# Build context is web/ (Dockerfile lives at web/Dockerfile), plus the /examples/
# files as the named contexts "gallery" and "dataset". Run from the repository root.
docker build -t kofem-web --build-context gallery=./examples/gallery/site --build-context dataset=./examples/dataset/site --build-arg VITE_GIT_VERSION=local-$(git rev-parse --short HEAD) ./web
docker run kofem-web
```

## Development

You need [Bun](https://bun.sh) and [Rust](https://rustup.rs). rustup takes the
Rust version, the browser target and the components from `rust-toolchain.toml`,
and `scripts/install-tools.sh` installs [`just`](https://just.systems) and the
`wasm-bindgen` CLI pinned in `Cargo.toml`. CI uses the same versions:

```bash
bash scripts/install-tools.sh   # just and the pinned wasm-bindgen CLI
just setup                      # web dependencies and both WebAssembly modules
cd web && bun run dev
```

`just` lists the checks and tests (`just check`, `just test`, `just test-web`, …);
[AGENTS.md](AGENTS.md) says which one covers what.

`bun run dev` and `build` prepare both WebAssembly modules first. The
compiled C++ engine (~28 MB) is a build output, so it is published to the GitHub
Container Registry rather than committed; they download the one matching your checkout via
`scripts/fetch-wasm-engine.sh`. The Rust finite-element module (`crates/`) is
built locally by `scripts/build-fem-wasm.sh` in a few seconds.

To change the engine you do need the C++ toolchain. `bash scripts/docker-build-wasm.sh`
compiles it inside a Docker container and writes `web/src/wasm/pkg/` itself; from
then on the fetch step sees your local build and leaves it alone. CI publishes the
release for your sources once they land on `main`.

> [!NOTE]
> The wasm docker build is layered on top of [KoFEM-Dependencies](https://github.com/mkofler96/KoFEM-Dependencies), which contains the precompiled wasm OCCT and Netgen libraries. KoFEM can be compiled without docker using the script `scripts/build-wasm.sh`, but then the OCCT and Netgen source code must be downloaded and will be compiled during the KoFEM compilation. This will take some time.

## Disclaimer

KoFEM is research-grade software provided for education and exploration. It is
**not** a certified engineering tool. Finite element results are approximations
and may be wrong; **no result should be relied upon without independent
verification** by a qualified engineer. The authors accept **no liability** for
any real-world failure, damage, or loss arising from use of this software or its
output. See [DISCLAIMER.md](DISCLAIMER.md) for the full text. By using KoFEM you
accept these terms.

## License

KoFEM is free and open-source software, licensed under the
**[GNU Affero General Public License v3.0 or later](LICENSE)** (AGPL-3.0-or-later).

KoFEM builds on third-party libraries — **OpenCASCADE** (LGPL-2.1 with an
exception) and **Netgen** (LGPL-2.1) — each retaining its own license. See [THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md) for the
full attribution and compatibility notes.

The Rust finite-element module reimplements the formulation and solver
approach of KoFEM's former MFEM-based engine. We credit **MFEM and its contributors**
as the upstream numerical implementation reference. See the
[module notice](crates/kofem-fem/NOTICE.md) for source references and the
retained [MFEM BSD-3-Clause license](crates/kofem-fem/LICENSE-MFEM).

## Funding

If you enjoyed what I built, consider [buying me a coffee ☕](https://buymeacoffee.com/mkofler). Thanks for your support!
