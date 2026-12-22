// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fileUrl,
  type Design,
  type DesignManifest,
  type DesignSummary,
  type UploadResult,
} from "../../web/src/community/contract";
import { createHandler } from "../src/server";
import { DesignStore } from "../src/store";

const ORIGIN = "http://localhost:5173";
const STEP = "ISO-10303-21;\nEND-ISO-10303-21;\n";

let folder: string;
let store: DesignStore;
let handle: (request: Request) => Promise<Response>;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "kofem-community-"));
  store = new DesignStore(folder);
  handle = createHandler(store);
});

afterEach(() => {
  store.close();
  rmSync(folder, { recursive: true });
});

const manifest = (over: Partial<DesignManifest> = {}): DesignManifest => ({
  title: "Bracket",
  description: "Holds a shelf",
  artifactUrl: "https://claude.ai/artifact/abc",
  licence: null,
  note: null,
  model: "bracket.step",
  picture: null,
  parts: [
    {
      name: "L-bracket",
      quantity: 2,
      material: "6061-T6",
      process: "machine",
      bought: false,
      files: ["parts/bracket.stl"],
    },
  ],
  ...over,
});

const FILES = { "bracket.step": STEP, "parts/bracket.stl": "solid x" };

function request(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (!headers.has("host")) headers.set("host", "localhost:5173");
  return handle(new Request(`${ORIGIN}${path}`, { ...init, headers }));
}

function upload(
  sent: unknown,
  files: Record<string, string> = FILES,
  headers: Record<string, string> = {},
): Promise<Response> {
  const body = new FormData();
  body.set("manifest", JSON.stringify(sent));
  for (const [path, text] of Object.entries(files))
    body.set(`file:${path}`, new Blob([text]));
  return request("/community/api/designs", { method: "POST", body, headers });
}

const uploaded = async (sent: DesignManifest, files?: Record<string, string>) =>
  (await (await upload(sent, files)).json()) as UploadResult;

const design = async (id: string) =>
  (await (await request(`/community/api/designs/${id}`)).json()) as Design;

test("an uploaded design is listed, with its parts and files", async () => {
  const response = await upload(manifest());
  expect(response.status).toBe(201);
  const { id, version } = (await response.json()) as UploadResult;
  expect(version).toBe(1);

  const list = (await (
    await request("/community/api/designs")
  ).json()) as DesignSummary[];
  expect(list.map((entry) => entry.title)).toEqual(["Bracket"]);

  const [stored] = (await design(id)).versions;
  expect(stored.parts).toEqual(manifest().parts);
  expect(stored.files.map((file) => file.path)).toEqual(Object.keys(FILES));
});

test("a stored file comes back unchanged, as a download only", async () => {
  const { id } = await uploaded(manifest());
  const response = await request(fileUrl(id, 1, "parts/bracket.stl"));
  expect(await response.text()).toBe("solid x");
  expect(response.headers.get("content-disposition")).toStartWith("attachment");
  expect(response.headers.get("content-type")).toBe("application/octet-stream");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
});

test("exporting the same artifact again adds a version and keeps the old", async () => {
  const first = await uploaded(manifest());
  const second = await uploaded(manifest({ note: "Thicker" }), {
    ...FILES,
    "bracket.step": `${STEP}/* thicker */`,
  });
  expect(second).toEqual({ id: first.id, version: 2, created: true });
  expect((await design(first.id)).versions.map((v) => v.number)).toEqual([
    2, 1,
  ]);
  const old = await request(fileUrl(first.id, 1, "bracket.step"));
  expect(await old.text()).toBe(STEP);
});

test("the list shows the newest version's picture", async () => {
  await uploaded(manifest());
  await uploaded(manifest({ picture: "look.png" }), {
    ...FILES,
    "look.png": "png",
  });
  const [entry] = (await (
    await request("/community/api/designs")
  ).json()) as DesignSummary[];
  expect(entry.picture).toBe("look.png");
  expect(entry.versionCount).toBe(2);
});

test("exporting an unchanged design adds nothing", async () => {
  const first = await uploaded(manifest());
  const again = await uploaded(manifest({ note: "Same again" }));
  expect(again).toEqual({ id: first.id, version: 1, created: false });
});

test("the export time in a STEP header is no change, the shape is", async () => {
  const step = (time: string, shape: string) => ({
    ...FILES,
    "bracket.step": `ISO-10303-21;
HEADER;
FILE_NAME('Shelf''s bracket','${time}',(''),(''),'','','');
ENDSEC;
DATA;
#1=${shape};
ENDSEC;
`,
  });
  await uploaded(manifest(), step("2026-12-22T12:33:18", "POINT(1.)"));
  const later = step("2026-12-22T12:33:28", "POINT(1.)");
  expect((await uploaded(manifest(), later)).created).toBe(false);
  const changed = step("2026-12-22T12:33:28", "POINT(2.)");
  expect((await uploaded(manifest(), changed)).version).toBe(2);
});

test("designs without an artifact are never merged", async () => {
  const one = await uploaded(manifest({ artifactUrl: null }));
  const two = await uploaded(manifest({ artifactUrl: null }));
  expect(two.id).not.toBe(one.id);
});

test("equal files are stored once, and deleted with the last design", async () => {
  const one = await uploaded(manifest({ artifactUrl: null }));
  const two = await uploaded(manifest({ artifactUrl: null }));
  const blobs = () => readdirSync(join(folder, "blobs")).length;
  expect(blobs()).toBe(2);

  const remove = (id: string) =>
    request(`/community/api/designs/${id}`, { method: "DELETE" });
  expect((await remove(one.id)).status).toBe(204);
  expect(blobs()).toBe(2);
  expect((await remove(two.id)).status).toBe(204);
  expect(blobs()).toBe(0);
  expect((await request(`/community/api/designs/${two.id}`)).status).toBe(404);
});

test.each([
  ["no title", manifest({ title: " " }), FILES, /title/],
  ["a model it does not hold", manifest({ model: "x.step" }), FILES, /x\.step/],
  [
    "a model the page cannot show",
    manifest({ model: "notes.txt" }),
    { ...FILES, "notes.txt": "hi" },
    /STEP or STL/,
  ],
  [
    "a part file it does not hold",
    manifest({ parts: [{ ...manifest().parts[0], files: ["gone.stl"] }] }),
    FILES,
    /gone\.stl/,
  ],
  [
    "a picture that is none",
    manifest({ picture: "bracket.step" }),
    FILES,
    /PNG or JPEG/,
  ],
  [
    "a path that leaves the design",
    manifest(),
    { ...FILES, "../secret.txt": "x" },
    /secret\.txt/,
  ],
  [
    "a link that is not https",
    manifest({ artifactUrl: "javascript:alert(1)" }),
    FILES,
    /artifactUrl/,
  ],
  [
    "a STEP model that is not a STEP file",
    manifest(),
    { ...FILES, "bracket.step": "<html>" },
    /not a STEP file/,
  ],
])("refuses an upload with %s", async (_what, sent, files, reason) => {
  const response = await upload(sent, files as Record<string, string>);
  expect(response.status).toBe(400);
  expect(((await response.json()) as { error: string }).error).toMatch(reason);
  expect(readdirSync(join(folder, "blobs"))).toEqual([]);
});

test("answers only requests addressed to this computer", async () => {
  const headers = { host: "evil.example" };
  expect((await request("/community/api/designs", { headers })).status).toBe(
    403,
  );
});

test("another website cannot upload", async () => {
  const response = await upload(manifest(), FILES, {
    origin: "https://evil.example",
  });
  expect(response.status).toBe(403);
});
