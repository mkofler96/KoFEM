// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Design } from "../../web/src/community/contract";
import { createMcpServer } from "../src/mcpServer";
import { createHandler } from "../src/server";
import { DesignStore } from "../src/store";

let folder: string;
let exported: string;
let store: DesignStore;
let site: ReturnType<typeof Bun.serve>;
let client: Client;

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), "kofem-export-"));
  exported = join(folder, "exported");
  mkdirSync(join(exported, "parts"), { recursive: true });
  await Bun.write(join(exported, "bracket.step"), "ISO-10303-21;\n");
  await Bun.write(join(exported, "parts", "bracket.stl"), "solid x");
  store = new DesignStore(join(folder, "data"));
  site = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: createHandler(store),
  });
  client = new Client({ name: "test", version: "1" });
  const [near, far] = InMemoryTransport.createLinkedPair();
  await Promise.all([
    createMcpServer(site.url.origin).connect(far),
    client.connect(near),
  ]);
});

afterEach(async () => {
  await client.close();
  await site.stop(true);
  store.close();
  rmSync(folder, { recursive: true });
});

async function call(name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  const [block] = result.content as { type: string; text: string }[];
  return { failed: result.isError === true, text: block.text };
}

const design = (over: Record<string, unknown> = {}) => ({
  title: "Bracket",
  description: "Holds a shelf",
  artifact_url: "https://claude.ai/artifact/abc",
  folder: exported,
  model: "bracket.step",
  parts: [
    {
      name: "L-bracket",
      quantity: 1,
      material: "6061-T6",
      process: "machine",
      bought: false,
      files: ["parts/bracket.stl"],
    },
  ],
  ...over,
});

const stored = () => store.get(store.list()[0].id) as Design;

test("export_design sends the whole folder and answers with the page", async () => {
  const { failed, text } = await call("export_design", design());
  expect(failed).toBe(false);
  expect(text).toContain(`${site.url.origin}/community/?design=${stored().id}`);
  expect(stored().versions[0].files.map((file) => file.path)).toEqual([
    "bracket.step",
    "parts/bracket.stl",
  ]);
});

test("exporting twice says whether anything was new", async () => {
  await call("export_design", design());
  expect((await call("export_design", design())).text).toContain("unchanged");
  await Bun.write(join(exported, "bracket.step"), "ISO-10303-21;\nnew\n");
  const { text } = await call("export_design", design({ note: "Thicker" }));
  expect(text).toContain("version 2");
  expect(stored().versions[0].note).toBe("Thicker");
});

test("a file that is no design file is refused, and nothing is sent", async () => {
  await Bun.write(join(exported, "id_rsa"), "key");
  const { failed, text } = await call("export_design", design());
  expect(failed).toBe(true);
  expect(text).toContain("id_rsa");
  expect(store.list()).toEqual([]);
});

test("a link out of the folder is refused", async () => {
  symlinkSync("/etc/hostname", join(exported, "notes.txt"));
  const { failed, text } = await call("export_design", design());
  expect(failed).toBe(true);
  expect(text).toContain("notes.txt");
});

test("the server's reason for refusing reaches the agent", async () => {
  const { failed, text } = await call(
    "export_design",
    design({ model: "other.step" }),
  );
  expect(failed).toBe(true);
  expect(text).toContain("other.step");
});

test("a community that is not running is said so", async () => {
  await site.stop(true);
  const { failed, text } = await call("list_designs");
  expect(failed).toBe(true);
  expect(text).toContain("just community");
});

test("list_designs names each design and its page", async () => {
  await call("export_design", design());
  const { text } = await call("list_designs");
  expect(text).toContain("Bracket");
  expect(text).toContain(stored().id);
});
