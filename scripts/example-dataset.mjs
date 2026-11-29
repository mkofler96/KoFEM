// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The example files too large for git (KOF-519): a public Hugging Face dataset,
// pinned in examples/dataset.json by commit and by each file's size and
// sha256, and mirrored into the gitignored examples/dataset/.
//
//   bun scripts/example-dataset.mjs fetch             download what is missing
//   bun scripts/example-dataset.mjs pin [revision]    pin a dataset commit
//
// `just fetch-dataset` and `just pin-dataset` run these. The app never fetches
// from Hugging Face: kofem.org serves every file from its own origin.

import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const HUB = "https://huggingface.co";
const REPO_PATTERN = /^[\w.-]+\/[\w.-]+$/;
const COMMIT_PATTERN = /^[0-9a-f]{40}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;

// Git's own bookkeeping, not an example file.
const UNPINNED = new Set([".gitattributes"]);

function checkPath(path) {
  const segments = path.split("/");
  if (
    path.includes("\\") ||
    path.includes("\0") ||
    segments.some((s) => s === "" || s === "." || s === "..")
  )
    throw new Error(
      `examples/dataset.json: the path "${path}" is not a plain relative path inside examples/dataset/`,
    );
}

/** Reads and checks the text of examples/dataset.json. */
export function parsePin(text) {
  const raw = JSON.parse(text);
  if (typeof raw.repo !== "string" || !REPO_PATTERN.test(raw.repo))
    throw new Error(
      `examples/dataset.json: repo must be a Hugging Face dataset "owner/name", got ${JSON.stringify(raw.repo)}`,
    );
  if (typeof raw.revision !== "string" || !COMMIT_PATTERN.test(raw.revision))
    throw new Error(
      `examples/dataset.json: revision must be a 40-character commit sha, got ${JSON.stringify(raw.revision)}`,
    );
  if (typeof raw.files !== "object" || raw.files === null)
    throw new Error("examples/dataset.json: files must be an object");
  const files = {};
  for (const [path, entry] of Object.entries(raw.files)) {
    checkPath(path);
    if (!Number.isSafeInteger(entry?.size) || entry.size < 0)
      throw new Error(
        `examples/dataset.json: ${path} needs a whole-number size, got ${JSON.stringify(entry?.size)}`,
      );
    if (typeof entry.sha256 !== "string" || !SHA256_PATTERN.test(entry.sha256))
      throw new Error(
        `examples/dataset.json: ${path} needs a 64-character sha256, got ${JSON.stringify(entry.sha256)}`,
      );
    files[path] = { size: entry.size, sha256: entry.sha256 };
  }
  return { repo: raw.repo, revision: raw.revision, files };
}

/** The text of examples/dataset.json, files sorted by path. */
export function formatPin(pin) {
  const files = Object.fromEntries(
    Object.keys(pin.files)
      .sort()
      .map((path) => [path, pin.files[path]]),
  );
  return `${JSON.stringify({ repo: pin.repo, revision: pin.revision, files }, null, 2)}\n`;
}

/** Where Hugging Face serves `path` of the dataset at `revision`. */
export function resolveUrl(repo, revision, path) {
  return `${HUB}/datasets/${repo}/resolve/${revision}/${path.split("/").map(encodeURIComponent).join("/")}`;
}

async function sha256OfFile(file) {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return hash.digest("hex");
}

// Streams the download to a temporary file beside the target while hashing
// it, and moves it into place only once its size and hash are the pinned
// ones, so a failed or tampered download leaves nothing behind.
async function download(pin, path, target, fetch) {
  const expected = pin.files[path];
  const url = resolveUrl(pin.repo, pin.revision, path);
  const res = await fetch(url);
  if (!res.ok || res.body === null)
    throw new Error(`${path}: ${url} returned HTTP ${res.status}`);
  await mkdir(dirname(target), { recursive: true });
  const part = `${target}.part`;
  const hash = createHash("sha256");
  let size = 0;
  const tap = new Transform({
    transform(chunk, _encoding, done) {
      hash.update(chunk);
      size += chunk.length;
      done(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(res.body), tap, createWriteStream(part));
    const sha256 = hash.digest("hex");
    if (size !== expected.size || sha256 !== expected.sha256)
      throw new Error(
        `${path}: the download (${size} bytes, sha256 ${sha256}) is not the pinned file (${expected.size} bytes, sha256 ${expected.sha256})`,
      );
    await rename(part, target);
  } catch (error) {
    await rm(part, { force: true });
    throw error;
  }
}

/**
 * Makes `dir` hold every file of the pin. A file already there is kept if it
 * is the pinned one; one that differs is an error, never overwritten: it may
 * be a change waiting to be published.
 */
export async function fetchDataset(pin, dir, { fetch, log = () => {} }) {
  const downloaded = [];
  const present = [];
  for (const path of Object.keys(pin.files).sort()) {
    const target = join(dir, path);
    const expected = pin.files[path];
    if (existsSync(target)) {
      const { size } = await stat(target);
      if (
        size !== expected.size ||
        (await sha256OfFile(target)) !== expected.sha256
      )
        throw new Error(
          `examples/dataset/${path} differs from the pinned file. Publish it (examples/README.md) or delete it to fetch the pinned one.`,
        );
      present.push(path);
      continue;
    }
    log(`fetching ${path} (${(expected.size / 1e6).toFixed(1)} MB)`);
    await download(pin, path, target, fetch);
    downloaded.push(path);
  }
  return { downloaded, present };
}

async function getJson(fetch, url, what) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${what}: ${url} returned HTTP ${res.status}`);
  return { body: await res.json(), link: res.headers.get("link") };
}

const nextPage = (link) => /<([^>]+)>;\s*rel="next"/.exec(link ?? "")?.[1];

/**
 * The pin of the dataset at `revision` (a branch, tag or commit): the commit
 * it names, and every file's size and sha256. A file stored with LFS or Xet
 * carries its sha256 as its object id; a small one is downloaded and hashed.
 */
export async function readRevision(repo, revision, { fetch }) {
  const api = `${HUB}/api/datasets/${repo}`;
  const { body: info } = await getJson(
    fetch,
    `${api}/revision/${encodeURIComponent(revision)}`,
    `revision "${revision}" of ${repo}`,
  );
  if (typeof info.sha !== "string" || !COMMIT_PATTERN.test(info.sha))
    throw new Error(`revision "${revision}" of ${repo} names no commit`);
  const sha = info.sha;
  const files = {};
  let url = `${api}/tree/${sha}?recursive=true`;
  while (url !== undefined) {
    const page = await getJson(fetch, url, `the files of ${repo}@${sha}`);
    for (const entry of page.body) {
      if (entry.type !== "file" || UNPINNED.has(entry.path)) continue;
      checkPath(entry.path);
      if (entry.lfs !== undefined) {
        files[entry.path] = { size: entry.lfs.size, sha256: entry.lfs.oid };
        continue;
      }
      const fileUrl = resolveUrl(repo, sha, entry.path);
      const res = await fetch(fileUrl);
      if (!res.ok)
        throw new Error(
          `${entry.path}: ${fileUrl} returned HTTP ${res.status}`,
        );
      const bytes = Buffer.from(await res.arrayBuffer());
      files[entry.path] = {
        size: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      };
    }
    url = nextPage(page.link);
  }
  return parsePin(JSON.stringify({ repo, revision: sha, files }));
}

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PIN_FILE = join(ROOT, "examples/dataset.json");
const DATASET_DIR = join(ROOT, "examples/dataset");

async function main([command, revision]) {
  const pin = parsePin(await readFile(PIN_FILE, "utf8"));
  if (command === "fetch") {
    const { downloaded, present } = await fetchDataset(pin, DATASET_DIR, {
      fetch: globalThis.fetch,
      log: console.log,
    });
    console.log(
      `examples/dataset/ holds ${pin.repo}@${pin.revision.slice(0, 12)}: ${downloaded.length} fetched, ${present.length} already there`,
    );
    return;
  }
  if (command === "pin") {
    if (revision === undefined) throw new Error("pin needs a revision");
    const next = await readRevision(pin.repo, revision, {
      fetch: globalThis.fetch,
    });
    await writeFile(PIN_FILE, formatPin(next));
    const paths = new Set([
      ...Object.keys(pin.files),
      ...Object.keys(next.files),
    ]);
    for (const path of [...paths].sort()) {
      const before = pin.files[path]?.sha256;
      const after = next.files[path]?.sha256;
      if (before === after) continue;
      const change =
        before === undefined
          ? "added"
          : after === undefined
            ? "removed"
            : "changed";
      console.log(`${change.padEnd(8)}${path}`);
    }
    console.log(`examples/dataset.json pins ${next.repo}@${next.revision}`);
    return;
  }
  throw new Error(`unknown command "${command}": use fetch or pin <revision>`);
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`ERROR: ${error.message}`);
    process.exit(1);
  });
}
