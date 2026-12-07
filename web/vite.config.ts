// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { defineConfig, loadEnv, type Connect, type PluginOption } from "vite";
import { fileURLToPath } from "node:url";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, extname, join, sep } from "node:path";
import react from "@vitejs/plugin-react";
import istanbul from "vite-plugin-istanbul";
import { injectSiteLayout } from "./site-layout.mjs";
import { llmsTxt } from "./src/lib/siteCapabilities";
import {
  analyticsPlugin,
  analyticsSnippet,
  injectAnalytics,
} from "./vite-analytics";
import { localeChunks } from "./vite-locales";
import { serviceWorker } from "./vite-service-worker";

const htmlEntry = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// The static pages (index.html, 404.html, privacy/index.html, and examples/index.html
// plus one examples/<id>/index.html per example, which
// examples/validation/run.mjs --report generates, and the theory and notes
// pages their generate.mjs writes) are fully static — Vite
// emits them byte-for-byte, they import no hashed assets. Feeding them as extra
// MPA rollup inputs is flaky (in some environments rollup crosses the
// landing/app chunk names and drops the landing HTML entirely, leaving "/" on
// nginx's default page). So the build has a single entry (the app) and we copy
// the static pages into dist/ deterministically. The analytics consent block is
// injected here because these pages bypass Vite's HTML pipeline
// (transformIndexHtml only runs on the app entry at build time). Dev is
// unaffected: rollupOptions is build-only, the dev server serves the pages from
// the filesystem, and transformIndexHtml injects analytics there instead.
const STATIC_PAGES = [
  "index.html",
  "404.html",
  "privacy/index.html",
  "examples/index.html",
  ...readdirSync(htmlEntry("./examples/"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `examples/${entry.name}/index.html`),
  ...readdirSync(htmlEntry("./theory/"), { recursive: true })
    .filter((entry) => String(entry).endsWith("index.html"))
    .map((entry) => `theory/${entry}`),
  ...readdirSync(htmlEntry("./notes/"), { recursive: true })
    .filter((entry) => String(entry).endsWith("index.html"))
    .map((entry) => `notes/${entry}`),
];

// The files each example is opened and drawn from live outside web/, with
// everything else example-related: the <id>.vtu and <id>.model.step the app's
// `?example=` loader fetches, the <id>.step its page offers for import and the
// <id>.png figure of its page. They are served at /examples/, next to the
// pages, from two folders: examples/gallery/site/, and the example dataset's
// site/ for the examples too large for git (examples/README.md), which
// `bun run dataset:fetch` fetches. The Docker build receives them as the named
// build contexts "gallery" and "dataset" (web/Dockerfile), so the image serves
// every file itself.
const SITE_DIRS = [
  htmlEntry("../examples/gallery/site/"),
  htmlEntry("../examples/dataset/site/"),
];

// Every file of the site folders by its path under /examples/. A path in both
// folders would serve one and hide the other, so it is refused.
function siteFiles(): Map<string, string> {
  const files = new Map<string, string>();
  for (const dir of SITE_DIRS) {
    if (!existsSync(dir))
      throw new Error(
        `${dir} is missing: run \`bun run dataset:fetch\` (just fetch-dataset) for the example dataset, or pass the folder as a Docker build context (web/Dockerfile).`,
      );
    for (const entry of readdirSync(dir, { recursive: true })) {
      const file = join(dir, String(entry));
      if (!statSync(file).isFile()) continue;
      const path = String(entry).split(sep).join("/");
      const other = files.get(path);
      if (other)
        throw new Error(
          `/examples/${path} is in two site folders: ${other} and ${file}`,
        );
      files.set(path, file);
    }
  }
  return files;
}

// three.js for the result viewers of the Theory Guide and the example pages
// (public/theory/viewer.js), served from the installed package rather than a
// CDN: an import map on those pages maps "three" to /vendor/three/. The app
// bundles its own copy.
const THREE_VENDOR: Record<string, string> = {
  "three.module.min.js": htmlEntry(
    "./node_modules/three/build/three.module.min.js",
  ),
  "OrbitControls.js": htmlEntry(
    "./node_modules/three/examples/jsm/controls/OrbitControls.js",
  ),
};

// The figure of every example the app's start screen lists, which the
// service worker stores so the start screen shows offline (KOF-395).
function startScreenFigures(): Map<string, string> {
  const panel = JSON.parse(
    readFileSync(htmlEntry("./public/examples/start-panel.json"), "utf8"),
  ) as { sections: { examples: { id: string }[] }[] };
  const files = siteFiles();
  const figures = new Map<string, string>();
  for (const { examples } of panel.sections)
    for (const { id } of examples) {
      const file = files.get(`${id}.png`);
      if (!file)
        throw new Error(
          `the start screen lists example "${id}", which has no ${id}.png in the site folders`,
        );
      figures.set(`/examples/${id}.png`, file);
    }
  return figures;
}

const copyStaticPages = (snippet: string): PluginOption => ({
  name: "copy-static-pages",
  apply: "build",
  closeBundle() {
    for (const [path, file] of siteFiles()) {
      const target = htmlEntry(`./dist/examples/${path}`);
      mkdirSync(dirname(target), { recursive: true });
      cpSync(file, target);
    }
    mkdirSync(htmlEntry("./dist/vendor/three/"), { recursive: true });
    for (const [name, file] of Object.entries(THREE_VENDOR))
      cpSync(file, htmlEntry(`./dist/vendor/three/${name}`));
    writeFileSync(htmlEntry("./dist/llms.txt"), llmsTxt());
    for (const page of STATIC_PAGES) {
      const html = injectAnalytics(
        injectSiteLayout(
          readFileSync(htmlEntry(`./${page}`), "utf8"),
          `/${page}`,
        ),
        snippet,
      );
      mkdirSync(htmlEntry(`./dist/${page}/..`), { recursive: true });
      writeFileSync(htmlEntry(`./dist/${page}`), html);
    }
  },
});

const GALLERY_TYPES: Record<string, string> = {
  ".vtu": "application/xml",
  ".step": "application/octet-stream",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  // <id>.result.json, the page's interactive 3D view.
  ".json": "application/json",
};

// Where an address of the retired /validation/ pages now lives, or null for
// any other path. The surface-traction case became the axial bar's page.
// nginx.conf.template redirects the same way in production.
function validationRedirect(path: string): string | null {
  const m = /^\/validation(\/.*)?$/.exec(path);
  if (!m) return null;
  const rest = m[1] ?? "/";
  if (rest.startsWith("/surface-traction")) return "/examples/axial-bar/";
  return `/examples${rest}`;
}

// The Theory Guide's first article moved from "Model and units" to "What is
// FEM?". nginx.conf.template redirects the same way in production.
const theoryRedirect = (path: string): string | null =>
  /^\/theory\/foundations\/model-and-units(\/.*)?$/.test(path)
    ? "/theory/foundations/what-is-fem/"
    : null;

// A folder under /examples/ requested without its trailing slash gets one, as
// nginx answers it in production.
const slashRedirect = (path: string): string | null =>
  path === "/examples" ||
  /^\/examples\/[\w-]+$/.test(path) ||
  STATIC_PAGES.some(
    (page) =>
      (page.startsWith("theory/") || page.startsWith("notes/")) &&
      path === `/${page.replace(/\/index\.html$/, "")}`,
  )
    ? `${path}/`
    : null;

// Permanent redirects shared by the dev and preview servers.
const redirects: Connect.NextHandleFunction = (req, res, next) => {
  const [path, query] = (req.originalUrl ?? "").split("?");
  const target =
    validationRedirect(path) ?? theoryRedirect(path) ?? slashRedirect(path);
  if (!target) {
    next();
    return;
  }
  res.statusCode = 301;
  res.setHeader("Location", `${target}${query ? `?${query}` : ""}`);
  res.end();
};

// Preview server: an address with no file in dist/ gets the "Page not found"
// page with a 404, as nginx answers it in production (error_page 404 in
// nginx.conf.template). Runs after Vite's static and HTML-fallback middleware,
// so a page it rewrote (/privacy/ -> /privacy/index.html) arrives as a file.
const DIST = htmlEntry("./dist/");
const notFoundPage: Connect.NextHandleFunction = (req, res, next) => {
  const path = (req.url ?? "/").split("?")[0];
  const file = join(DIST, path.endsWith("/") ? `${path}index.html` : path);
  if (file.startsWith(DIST) && existsSync(file)) {
    next();
    return;
  }
  res.statusCode = 404;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.end(readFileSync(join(DIST, "404.html")));
};

// Dev server: the example files from examples/gallery/site/; the pages
// themselves are under web/examples/ and served by Vite, which expands the
// site layout placeholders through transformIndexHtml. `vite preview` serves
// dist/, which copyStaticPages fills, and only needs the redirects.
const serveGallery = (): PluginOption => ({
  name: "serve-gallery",
  configureServer(server) {
    server.middlewares.use(redirects);
    server.middlewares.use("/llms.txt", (_req, res) => {
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.end(llmsTxt());
    });
    server.middlewares.use("/vendor/three", (req, res, next) => {
      const name = (req.url ?? "/").split("?")[0].slice(1);
      const file = THREE_VENDOR[name];
      if (!file) return next();
      res.setHeader("Content-Type", "text/javascript");
      res.end(readFileSync(file));
    });
    server.middlewares.use("/examples", (req, res, next) => {
      const path = decodeURIComponent((req.url ?? "/").split("?")[0]);
      const type = GALLERY_TYPES[extname(path)];
      if (!type) return next();
      const file = siteFiles().get(path.slice(1));
      if (!file) return next();
      res.setHeader("Content-Type", type);
      res.end(readFileSync(file));
    });
  },
  configurePreviewServer(server) {
    server.middlewares.use(redirects);
    return () => server.middlewares.use(notFoundPage);
  },
});

// Uncompressed size of the engine binary, compiled into the adapter
// (src/wasm/pkg/kofem_wasm.js) as the total its download progress counts
// toward: the wasm is served gzipped, so Content-Length (when sent at all)
// counts compressed bytes while the stream yields decompressed ones.
function engineBytes(): number {
  const engine = htmlEntry("./src/wasm/pkg/kofem_wasm_emcc.wasm");
  if (!existsSync(engine))
    throw new Error(
      `${engine} is missing — install the engine with scripts/fetch-wasm-engine.sh (the bun pre-hooks run it) or build it with scripts/build-wasm.sh.`,
    );
  return statSync(engine).size;
}

// COVERAGE=1 instruments all src/ modules with Istanbul counters so Playwright
// can collect runtime coverage (see tests/coverage.ts).  Off by default: the
// instrumented bundle is bigger and slower.
const coveragePlugins: PluginOption[] = process.env.COVERAGE
  ? [
      istanbul({
        include: "src/*",
        extension: [".ts", ".tsx"],
        exclude: ["node_modules", "src/wasm/pkg/**"],
        forceBuildInstrument: true,
      }),
    ]
  : [];

export default defineConfig(({ mode }) => {
  // VITE_GA_ID (empty prefix loads it from .env files and the process env). When
  // set at build time it is baked in; when unset the snippet ships a placeholder
  // for runtime substitution by the Docker entrypoint (or stays inert on other
  // static hosts). See vite-analytics.ts.
  const gaSnippet = analyticsSnippet(
    loadEnv(mode, process.cwd(), "").VITE_GA_ID,
  );

  return {
    // Multi-page: "/" serves the static marketing landing (index.html); the
    // React solver app lives at "/app/" (app/index.html). MPA mode disables the
    // SPA history fallback so the two entries are served independently.
    appType: "mpa",
    define: { __KOFEM_ENGINE_BYTES__: JSON.stringify(engineBytes()) },
    plugins: [
      {
        name: "site-layout",
        transformIndexHtml: {
          order: "pre",
          handler: (html, context) => injectSiteLayout(html, context.path),
        },
      },
      localeChunks(),
      react(),
      copyStaticPages(gaSnippet),
      serveGallery(),
      analyticsPlugin(gaSnippet),
      serviceWorker({ startScreenFiles: startScreenFigures }),
      ...coveragePlugins,
    ],
    worker: {
      format: "es",
      plugins: () => [localeChunks(), ...coveragePlugins],
    },
    build: {
      target: "esnext",
      // Fail closed: source maps and unminified output are an explicit
      // `--mode development` opt-in (see the build:dev script). Every other
      // invocation — the default production build, CI, or any custom/empty mode
      // a deploy host might pass — ships minified and map-free. Keying these off
      // `mode === "production"` instead leaks readable, mapped source whenever
      // the mode is anything but that exact string.
      sourcemap: mode === "development",
      minify: mode === "development" ? false : "esbuild",
      rollupOptions: {
        input: {
          app: htmlEntry("./app/index.html"),
        },
      },
    },
  };
});
