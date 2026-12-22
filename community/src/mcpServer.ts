// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The export tool an agent calls. It runs on the user's machine beside the
// agent, reads the folder the agent exported the design to, and uploads it to
// the community.

import { readdirSync } from "node:fs";
import { extname, isAbsolute, join, relative, sep } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  API_PATH,
  designUrl,
  type DesignManifest,
  type DesignSummary,
  type UploadResult,
} from "../../web/src/community/contract";
import { partSchema } from "./manifest";

const MAX_FILES = 500;

// What a design consists of. Anything else in the folder is more likely a
// wrong folder than a design file, so the export stops there.
const DESIGN_FILES = new Set(
  "step stp stl 3mf igs iges dxf svg pdf png jpg txt md json csv"
    .split(" ")
    .map((extension) => `.${extension}`),
);

/** The files below `folder`, by their path within it. */
function designFiles(folder: string): string[] {
  if (!isAbsolute(folder)) throw new Error(`"${folder}" is not a full path`);
  const paths = readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => {
      const path = relative(folder, join(entry.parentPath, entry.name));
      if (!entry.isFile())
        throw new Error(`"${path}" is a link, not a file; copy the file`);
      if (!DESIGN_FILES.has(extname(path).toLowerCase()))
        throw new Error(
          `"${path}" is not a design file. Export to an empty folder that holds only the design`,
        );
      return path.split(sep).join("/");
    })
    .sort();
  if (paths.length > MAX_FILES)
    throw new Error(`${paths.length} files; a design has at most ${MAX_FILES}`);
  return paths;
}

export function createMcpServer(site: string): McpServer {
  const api = async <T>(init?: RequestInit): Promise<T> => {
    let response: Response;
    try {
      response = await fetch(`${site}${API_PATH}/designs`, init);
    } catch {
      throw new Error(
        `KoFEM community does not answer at ${site}. Start it with "just community" in the KoFEM checkout`,
      );
    }
    const body = await response.text();
    if (!response.ok) throw new Error(`KoFEM community refused: ${body}`);
    return JSON.parse(body) as T;
  };

  const server = new McpServer({ name: "kofem-community", version: "0.1.0" });

  server.registerTool(
    "export_design",
    {
      title: "Export design to KoFEM community",
      description:
        "Uploads a 3D design from a local folder to KoFEM community, where it can be viewed in 3D and each part downloaded. Sends every file in the folder. The same artifact_url again adds a version to that design.",
      inputSchema: {
        title: z.string(),
        description: z
          .string()
          .describe("What the design is for, in one to three sentences"),
        artifact_url: z
          .string()
          .optional()
          .describe("The design's claude.ai link; identifies it next time"),
        licence: z
          .string()
          .optional()
          .describe("Only one the user named, for example CERN-OHL-S-2.0"),
        note: z
          .string()
          .optional()
          .describe("What changed since the version exported before"),
        folder: z
          .string()
          .describe("Full path of a folder that holds only this design"),
        model: z
          .string()
          .describe(
            "The whole design as STEP or STL, by its path in the folder. STEP keeps part names and colours",
          ),
        picture: z
          .string()
          .optional()
          .describe("A PNG or JPEG of the design, by its path in the folder"),
        parts: z
          .array(partSchema)
          .describe(
            "One entry per different part. name as in the STEP file; files are that part's own, by their path in the folder",
          ),
      },
      annotations: { destructiveHint: false, openWorldHint: false },
    },
    async (input) => {
      const manifest: DesignManifest = {
        title: input.title,
        description: input.description,
        artifactUrl: input.artifact_url ?? null,
        licence: input.licence ?? null,
        note: input.note ?? null,
        model: input.model,
        picture: input.picture ?? null,
        parts: input.parts,
      };
      const body = new FormData();
      body.set("manifest", JSON.stringify(manifest));
      const paths = designFiles(input.folder);
      for (const path of paths)
        body.set(
          `file:${path}`,
          new Blob([await Bun.file(join(input.folder, path)).arrayBuffer()]),
        );
      const result = await api<UploadResult>({ method: "POST", body });
      const outcome = result.created
        ? `Exported as version ${result.version} with ${paths.length} files.`
        : `The design is unchanged since version ${result.version}; nothing was added.`;
      return {
        content: [
          { type: "text", text: `${outcome}\n${site}${designUrl(result.id)}` },
        ],
      };
    },
  );

  server.registerTool(
    "list_designs",
    {
      title: "List KoFEM community designs",
      description: "Lists the designs in KoFEM community, newest first.",
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      const designs = await api<DesignSummary[]>();
      const lines = designs.map(
        (design) =>
          `${design.title} (version ${design.versionCount}, ${design.updatedAt}): ${site}${designUrl(design.id)}`,
      );
      return {
        content: [
          { type: "text", text: lines.join("\n") || "No designs yet." },
        ],
      };
    },
  );

  return server;
}
