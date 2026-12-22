// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// `just community` starts this beside the web app's dev server, which passes
// /community/api/ on to it.

import { homedir } from "node:os";
import { join } from "node:path";
import { createHandler } from "./server";
import { DesignStore } from "./store";

// web/vite.config.ts passes requests on to this port.
const PORT = Number(process.env.KOFEM_COMMUNITY_PORT || 4180);
const MAX_UPLOAD_BYTES = 512 * 1024 * 1024;

// Outside the checkout, so cleaning or deleting it never takes the designs.
const folder =
  process.env.KOFEM_COMMUNITY_DATA || join(homedir(), ".kofem", "community");

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: PORT,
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
