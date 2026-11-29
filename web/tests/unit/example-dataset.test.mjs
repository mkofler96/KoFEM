// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The example files too large for git live in a Hugging Face dataset, pinned
// by commit and sha256 in examples/dataset.json and mirrored into the
// gitignored examples/dataset/ (scripts/example-dataset.mjs, KOF-519). These
// tests run the fetch and the pin against a fake Hugging Face.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fetchDataset,
  formatPin,
  parsePin,
  readRevision,
  resolveUrl,
} from "../../../scripts/example-dataset.mjs";

const REPO = "owner/kofem-examples";
const SHA = "0123456789abcdef0123456789abcdef01234567";
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

const HOOK = "unvalidated/crane-hook/full-crane-hook.vtu";
const HOOK_BYTES = Buffer.from("<VTKFile>crane</VTKFile>\n");
const CARD = "README.md";
const CARD_BYTES = Buffer.from("# KoFEM examples\n");

const pin = {
  repo: REPO,
  revision: SHA,
  files: {
    [HOOK]: { size: HOOK_BYTES.length, sha256: sha256(HOOK_BYTES) },
    [CARD]: { size: CARD_BYTES.length, sha256: sha256(CARD_BYTES) },
  },
};

// A fake Hugging Face: answers the URLs in `routes`, 404 for anything else,
// and records every URL asked for.
function fakeHub(routes) {
  const requested = [];
  const fetch = async (url) => {
    requested.push(String(url));
    const route = routes[String(url)];
    if (route === undefined) return new Response("not found", { status: 404 });
    return typeof route === "function" ? route() : new Response(route);
  };
  return { fetch, requested };
}

const fileRoutes = (files) =>
  Object.fromEntries(
    Object.entries(files).map(([path, bytes]) => [
      resolveUrl(REPO, SHA, path),
      bytes,
    ]),
  );

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kofem-dataset-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("parsePin", () => {
  const text = (over) => JSON.stringify({ ...pin, ...over });

  test("reads a valid pin", () => {
    expect(parsePin(text({}))).toEqual(pin);
  });

  test("refuses a revision that is not a commit sha", () => {
    expect(() => parsePin(text({ revision: "main" }))).toThrow(/revision/);
  });

  test("refuses a repo that is not owner/name", () => {
    expect(() => parsePin(text({ repo: "kofem-examples" }))).toThrow(/repo/);
  });

  test("refuses a file without a sha256", () => {
    expect(() =>
      parsePin(text({ files: { [HOOK]: { size: 3, sha256: "abc" } } })),
    ).toThrow(new RegExp(HOOK));
  });

  test("refuses a file without a whole-number size", () => {
    expect(() =>
      parsePin(
        text({ files: { [HOOK]: { size: 1.5, sha256: sha256(HOOK_BYTES) } } }),
      ),
    ).toThrow(new RegExp(HOOK));
  });

  test.each(["../escape.vtu", "/abs.vtu", "a//b.vtu", "a/./b.vtu", ""])(
    "refuses the path %p, which leaves or blurs examples/dataset/",
    (path) => {
      expect(() =>
        parsePin(
          text({ files: { [path]: { size: 1, sha256: sha256(HOOK_BYTES) } } }),
        ),
      ).toThrow(/path/);
    },
  );
});

test("formatPin writes the files sorted by path, and parsePin reads it back", () => {
  const shuffled = {
    ...pin,
    files: { [HOOK]: pin.files[HOOK], [CARD]: pin.files[CARD] },
  };
  const written = formatPin(shuffled);
  expect(Object.keys(JSON.parse(written).files)).toEqual([CARD, HOOK]);
  expect(written.endsWith("}\n")).toBe(true);
  expect(parsePin(written)).toEqual(pin);
});

test("resolveUrl names the file at the pinned commit", () => {
  expect(resolveUrl(REPO, SHA, "a b/c.vtu")).toBe(
    `https://huggingface.co/datasets/${REPO}/resolve/${SHA}/a%20b/c.vtu`,
  );
});

describe("fetchDataset", () => {
  test("downloads every pinned file into its path under the folder", async () => {
    const hub = fakeHub(fileRoutes({ [HOOK]: HOOK_BYTES, [CARD]: CARD_BYTES }));
    const result = await fetchDataset(pin, dir, { fetch: hub.fetch });
    expect(result.downloaded.sort()).toEqual([CARD, HOOK]);
    expect(readFileSync(join(dir, HOOK))).toEqual(HOOK_BYTES);
    expect(readFileSync(join(dir, CARD))).toEqual(CARD_BYTES);
  });

  test("downloads nothing when every file is already there", async () => {
    const hub = fakeHub(fileRoutes({ [HOOK]: HOOK_BYTES, [CARD]: CARD_BYTES }));
    await fetchDataset(pin, dir, { fetch: hub.fetch });
    const before = hub.requested.length;
    const again = await fetchDataset(pin, dir, { fetch: hub.fetch });
    expect(again.downloaded).toEqual([]);
    expect(again.present.sort()).toEqual([CARD, HOOK]);
    expect(hub.requested.length).toBe(before);
  });

  test("fails on a download whose hash is not the pinned one, and keeps nothing of it", async () => {
    const hub = fakeHub(
      fileRoutes({ [HOOK]: Buffer.from("tampered"), [CARD]: CARD_BYTES }),
    );
    await expect(fetchDataset(pin, dir, { fetch: hub.fetch })).rejects.toThrow(
      new RegExp(HOOK),
    );
    mkdirSync(join(dir, "unvalidated/crane-hook"), { recursive: true });
    expect(readdirSync(join(dir, "unvalidated/crane-hook"))).toEqual([]);
  });

  test("fails on a file Hugging Face does not serve, naming the file and the status", async () => {
    const hub = fakeHub(fileRoutes({ [CARD]: CARD_BYTES }));
    await expect(fetchDataset(pin, dir, { fetch: hub.fetch })).rejects.toThrow(
      new RegExp(`${HOOK}.*404`),
    );
  });

  test("refuses to overwrite a local file that differs from the pinned one", async () => {
    mkdirSync(join(dir, "unvalidated/crane-hook"), { recursive: true });
    const edited = Buffer.from("<VTKFile>edited locally</VTKFile>\n");
    writeFileSync(join(dir, HOOK), edited);
    const hub = fakeHub(fileRoutes({ [HOOK]: HOOK_BYTES, [CARD]: CARD_BYTES }));
    await expect(fetchDataset(pin, dir, { fetch: hub.fetch })).rejects.toThrow(
      new RegExp(`${HOOK}.*differs`),
    );
    expect(readFileSync(join(dir, HOOK))).toEqual(edited);
  });
});

describe("readRevision", () => {
  const api = `https://huggingface.co/api/datasets/${REPO}`;
  const tree = (page) => `${api}/tree/${SHA}?recursive=true${page ?? ""}`;
  const json = (body, headers) =>
    new Response(JSON.stringify(body), {
      headers: { "content-type": "application/json", ...headers },
    });

  test("pins the commit a branch points to, with every file's size and sha256", async () => {
    const hub = fakeHub({
      [`${api}/revision/main`]: () => json({ sha: SHA }),
      [tree()]: () =>
        json(
          [
            { type: "file", path: ".gitattributes", size: 10, oid: "x" },
            { type: "file", path: CARD, size: CARD_BYTES.length, oid: "y" },
            { type: "directory", path: "unvalidated", oid: "z" },
          ],
          { link: `<${tree("&cursor=2")}>; rel="next"` },
        ),
      [tree("&cursor=2")]: () =>
        json([
          {
            type: "file",
            path: HOOK,
            size: HOOK_BYTES.length,
            oid: "w",
            lfs: { oid: sha256(HOOK_BYTES), size: HOOK_BYTES.length },
          },
        ]),
      // Only the small file is downloaded, to hash it: the large one's
      // sha256 is its LFS object id.
      [resolveUrl(REPO, SHA, CARD)]: CARD_BYTES,
    });
    expect(await readRevision(REPO, "main", { fetch: hub.fetch })).toEqual(pin);
    expect(hub.requested).not.toContain(resolveUrl(REPO, SHA, HOOK));
  });

  test("fails when the revision does not exist", async () => {
    const hub = fakeHub({});
    await expect(
      readRevision(REPO, "no-such-branch", { fetch: hub.fetch }),
    ).rejects.toThrow(/no-such-branch.*404/);
  });
});
