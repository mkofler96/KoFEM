// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// `just community` starts this beside the web app's dev server, which passes
// /community/api/ on to it.

import { homedir } from "node:os";
import { join } from "node:path";
import { LOCAL_SERVER } from "../../web/src/community/contract";
import { createHandler } from "./server";
import { DesignStore } from "./store";

const { hostname, port } = new URL(
  process.env.KOFEM_COMMUNITY_SERVER || LOCAL_SERVER,
);
if (hostname !== "127.0.0.1")
  throw new Error(
    "KOFEM_COMMUNITY_SERVER must be on 127.0.0.1: the server has no sign-in",
  );
const MAX_UPLOAD_BYTES = 512 * 1024 * 1024;

// Outside the checkout, so cleaning or deleting it never takes the designs.
const folder =
  process.env.KOFEM_COMMUNITY_DATA || join(homedir(), ".kofem", "community");

const server = Bun.serve({
  hostname,
  port,
  maxRequestBodySize: MAX_UPLOAD_BYTES,
  fetch: createHandler(new DesignStore(folder)),
  error(err) {
    console.error(err);
    return Response.json(
      { error: "The community server failed; see its log" },
      { status: 500 },
    );
  },
});

console.log(`[community] ${server.url} · designs in ${folder}`);
