# Build context is ./web, plus two named contexts for the /examples/ files,
# which live outside web/: "gallery" = ./examples/gallery/site and "dataset" =
# ./examples/dataset/site, the example dataset's files too large for git
# (fetch them first with `just fetch-dataset`). The image serves both itself,
# so a visitor never reaches the dataset's host. The source the example and
# theory pages cite (crates/ among it) is outside web/ too, so its line index,
# web/source-lines.json, is written beforehand. See .github/workflows/ci.yml,
# "docker" steps:
#
#   just fetch-dataset && (cd web && bun run source:lines)
#   docker build --build-context gallery=./examples/gallery/site \
#     --build-context dataset=./examples/dataset/site \
#     --build-arg VITE_GIT_VERSION=local-$(git rev-parse --short HEAD) ./web
#
# Stage 1: Build the static frontend bundle.
#
# Base image is Bun alone: Bun installs the frozen lockfile and runs `tsc` and
# `vite build` on its own runtime (there is no Node in the image, so `bun run`
# answers the `#!/usr/bin/env node` shebangs itself). This is an isolated,
# production-mode build (no source maps), independent of whatever the CI test
# step left in web/dist.
#
# Base images are pinned by digest (the tag is kept for readability): a
# rebuilt tag upstream must not change what ships without a reviewable diff.
# Dependabot proposes the bumps (.github/dependabot.yml).
#
# The oven/bun tag below is the repository's one Bun pin: CI reads its version
# from this line (.github/actions/setup-web) and `just setup` compares the
# local Bun with it, so the image, CI and a developer's machine cannot drift
# apart unnoticed.
FROM oven/bun:1.4.5@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18 AS builder

WORKDIR /app

# Copy only dependency manifests first — this layer is cached until
# package.json or bun.lock changes.
COPY package.json bun.lock ./

RUN bun install --frozen-lockfile

# Copy the rest of the source. src/wasm/pkg must already hold the compiled engine
# (a build output published to GHCR rather than committed, KOF-186)
# and src/wasm/fem the Rust finite-element module, so populate both first:
#
#   bash scripts/fetch-wasm-engine.sh && bash scripts/build-fem-wasm.sh &&
#     just fetch-dataset && (cd web && bun run source:lines) && docker build --build-context gallery=./examples/gallery/site \
#     --build-context dataset=./examples/dataset/site \
#     --build-arg VITE_GIT_VERSION=local-$(git rev-parse --short HEAD) ./web
#
# The `bun run build` below would normally prepare them via its package.json
# pre-hook, but the build context is web/ alone and the repo's scripts/ is not in
# it; the hook detects that and uses what was copied in (and fails if the Rust
# module or the source line index is missing). No Emscripten or Rust needed inside the image.
COPY . .
# vite.config.ts reads the example files from ../examples/gallery/site and
# ../examples/dataset/site.
COPY --from=gallery . /examples/gallery/site
COPY --from=dataset . /examples/dataset/site

# Version stamp, injected by CI. Vite exposes VITE_* vars to the bundle via
# import.meta.env at build time. The context has no .git, so the commit hash
# that ends it is the commit the example and theory pages link their source
# at (source-links.mjs); the build fails without one.
ARG VITE_GIT_VERSION
ENV VITE_GIT_VERSION=$VITE_GIT_VERSION

# Optional Google Analytics (GA4) measurement ID, e.g. G-XXXXXXXXXX. When empty
# (the default) analytics and the cookie-consent banner are omitted from the
# build. When set, GA4 loads only after the visitor accepts the consent banner.
ARG VITE_GA_ID=
ENV VITE_GA_ID=$VITE_GA_ID

# "on" for the :dev image (vite-feature-flags.ts)
ARG VITE_FEATURE_FLAGS=
ENV VITE_FEATURE_FLAGS=$VITE_FEATURE_FLAGS

RUN bun run build

# Defensive: production images must never contain source maps.
RUN find dist -name '*.map' -type f -delete

# Precompress the fingerprinted assets once, at the best gzip level. nginx serves
# the .gz beside each file (gzip_static in nginx.conf.template) instead of
# compressing per request at its default level 1: the ~35 MB engine .wasm goes
# over the wire as 9.0 MB instead of 10.7 MB (KOF-263).
RUN find dist/assets -type f \( -name '*.wasm' -o -name '*.js' -o -name '*.css' \) -exec gzip -9 -k {} +


# Stage 2: Serve the static bundle with Nginx.
FROM nginx:alpine@sha256:25a0ee122bb000ec1286aa01f6dd34c8e01fb1a2c730e723398c513093cdc2c8

COPY --from=builder /app/dist /usr/share/nginx/html

# Render (and similar hosts) inject a dynamic port via $PORT; the nginx
# template is rendered with envsubst at container start.
ENV PORT=10000

# Google Analytics measurement ID, applied to the served HTML at container start
# (see docker-entrypoint.d/40-kofem-ga-config.sh). Set at `docker run` time, e.g.
# `-e VITE_GA_ID=G-XXXXXXXXXX`. Empty (the default) leaves analytics disabled, so
# the same image works with or without analytics — no rebuild required.
ENV VITE_GA_ID=""

COPY nginx.conf.template /etc/nginx/templates/default.conf.template

# Deployment channel, applied at container start (see
# docker-entrypoint.d/30-kofem-channel.sh): empty for production, "dev" for a
# development deployment, which is then marked as such and kept out of search
# engines.
ENV KOFEM_CHANNEL=""

# The operator's part of the legal pages: a folder mounted into the container
# with impressum.html and privacy.html, HTML fragments applied at container
# start (see docker-entrypoint.d/35-kofem-legal.sh). Empty: both pages say this
# copy's operator has published none. Set but either file missing or empty:
# the container stops.
ENV KOFEM_LEGAL=""

# Run before nginx starts (the base image executes /docker-entrypoint.d/*.sh in
# name order).
COPY docker-entrypoint.d/30-kofem-channel.sh /docker-entrypoint.d/30-kofem-channel.sh
COPY docker-entrypoint.d/35-kofem-legal.sh /docker-entrypoint.d/35-kofem-legal.sh
COPY docker-entrypoint.d/40-kofem-ga-config.sh /docker-entrypoint.d/40-kofem-ga-config.sh
RUN chmod +x /docker-entrypoint.d/30-kofem-channel.sh /docker-entrypoint.d/35-kofem-legal.sh /docker-entrypoint.d/40-kofem-ga-config.sh

EXPOSE 10000

CMD ["nginx", "-g", "daemon off;"]
