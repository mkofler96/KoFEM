// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The community's HTTP interface. It has no sign-in, so it answers this
// computer only: main.ts listens on the loopback address, and a request must
// be addressed to it. Files are stored and sent back as they came; nothing
// here reads CAD.

import { API_PATH, type UploadResult } from "../../web/src/community/contract";
import { checkFiles, parseManifest, UploadError } from "./manifest";
import type { DesignStore } from "./store";

const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
const FILE_FIELD = "file:";

const failure = (status: number, error: string) =>
  Response.json({ error }, { status });

// A website open in the same browser can send requests here. Its own name in
// Host (DNS rebinding) or in Origin gives it away.
function isLocal(request: Request): boolean {
  const host = request.headers.get("host");
  if (host === null || !LOCAL_HOST.test(host)) return false;
  const origin = request.headers.get("origin");
  return origin === null || origin === `http://${host}`;
}

async function upload(
  store: DesignStore,
  request: Request,
): Promise<UploadResult> {
  let form: Awaited<ReturnType<Request["formData"]>>;
  try {
    form = await request.formData();
  } catch {
    throw new UploadError("The upload is not multipart form data");
  }
  const manifest = parseManifest(form.get("manifest"));
  const files = new Map<string, Uint8Array>();
  for (const [field, value] of form.entries()) {
    if (field === "manifest") continue;
    if (!field.startsWith(FILE_FIELD) || typeof value === "string")
      throw new UploadError(`Unknown field "${field}"`);
    const path = field.slice(FILE_FIELD.length);
    if (files.has(path)) throw new UploadError(`"${path}" was sent twice`);
    files.set(path, new Uint8Array(await value.arrayBuffer()));
  }
  checkFiles(manifest, files);
  return store.add(manifest, files);
}

function download(
  store: DesignStore,
  id: string,
  version: string,
  path: string,
): Response {
  const stored = store.file(id, Number(version), path);
  if (stored === null) return failure(404, "No such file");
  const name = encodeURIComponent(path.slice(path.lastIndexOf("/") + 1));
  return new Response(Bun.file(stored), {
    headers: {
      // Always a download, never a page: an uploaded file must not run as
      // one on the site's own address.
      "content-type": "application/octet-stream",
      "content-disposition": `attachment; filename*=UTF-8''${name}`,
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox",
      "cache-control": "private, max-age=31536000, immutable",
    },
  });
}

export function createHandler(
  store: DesignStore,
): (request: Request) => Promise<Response> {
  return async (request) => {
    if (!isLocal(request))
      return failure(403, "This server answers this computer only");
    const { pathname } = new URL(request.url);
    if (!pathname.startsWith(`${API_PATH}/`)) return failure(404, "Not found");
    let route: string[];
    try {
      route = pathname
        .slice(API_PATH.length + 1)
        .split("/")
        .map(decodeURIComponent);
    } catch {
      return failure(400, "The address is not valid");
    }
    const [collection, id, version, kind, ...path] = route;
    if (collection !== "designs") return failure(404, "Not found");

    const { method } = request;
    if (id === undefined) {
      if (method === "GET") return Response.json(store.list());
      if (method !== "POST") return failure(405, "Method not allowed");
      try {
        const result = await upload(store, request);
        return Response.json(result, { status: result.created ? 201 : 200 });
      } catch (err) {
        if (err instanceof UploadError) return failure(400, err.message);
        throw err;
      }
    }
    if (version === undefined) {
      if (method === "DELETE")
        return store.remove(id)
          ? new Response(null, { status: 204 })
          : failure(404, "No such design");
      if (method !== "GET") return failure(405, "Method not allowed");
      const design = store.get(id);
      return design ? Response.json(design) : failure(404, "No such design");
    }
    if (kind !== "files" || path.length === 0) return failure(404, "Not found");
    if (method !== "GET") return failure(405, "Method not allowed");
    return download(store, id, version, path.join("/"));
  };
}
