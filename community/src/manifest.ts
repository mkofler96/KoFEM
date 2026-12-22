// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { z } from "zod";
import {
  isPicture,
  modelFormat,
  type DesignManifest,
} from "../../web/src/community/contract";

/** An upload the sender has to change; its message is shown to them. */
export class UploadError extends Error {}

const text = (max: number) => z.string().trim().min(1).max(max);
const optional = (max: number) => text(max).nullable();

export const partSchema = z.strictObject({
  name: text(200),
  quantity: z.int().min(1).max(100_000),
  material: optional(200),
  process: optional(200),
  bought: z.boolean(),
  files: z.array(z.string()).max(20),
});

const manifestSchema = z.strictObject({
  title: text(200),
  description: z.string().trim().max(5000),
  // Shown as a link, so nothing but a web address.
  artifactUrl: z.url({ protocol: /^https$/ }).nullable(),
  licence: optional(200),
  note: optional(1000),
  model: z.string(),
  picture: z.string().nullable(),
  parts: z.array(partSchema).max(2000),
});

/** Whether `path` names a file inside a design: relative, no way out. */
export function isDesignPath(path: string): boolean {
  return (
    path.length <= 300 &&
    !/[\\\u0000-\u001f\u007f]/.test(path) &&
    path
      .split("/")
      .every((part) => part !== "" && part !== "." && part !== "..")
  );
}

export function parseManifest(raw: unknown): DesignManifest {
  if (typeof raw !== "string") throw new UploadError("manifest is missing");
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new UploadError("manifest is not JSON");
  }
  const parsed = manifestSchema.safeParse(json);
  if (!parsed.success)
    throw new UploadError(
      parsed.error.issues
        .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
        .join("; "),
    );
  return parsed.data;
}

/** Checks the files against the manifest that describes them. */
export function checkFiles(
  manifest: DesignManifest,
  files: ReadonlyMap<string, Uint8Array>,
): void {
  for (const path of files.keys())
    if (!isDesignPath(path))
      throw new UploadError(`"${path}" is not a valid file path`);

  const model = files.get(manifest.model);
  if (!model)
    throw new UploadError(`model: "${manifest.model}" was not uploaded`);
  const format = modelFormat(manifest.model);
  if (format === null)
    throw new UploadError(`model: "${manifest.model}" is not STEP or STL`);
  if (
    format === "step" &&
    !new TextDecoder().decode(model.subarray(0, 64)).includes("ISO-10303-21")
  )
    throw new UploadError(`model: "${manifest.model}" is not a STEP file`);

  if (manifest.picture !== null) {
    if (!files.has(manifest.picture))
      throw new UploadError(`picture: "${manifest.picture}" was not uploaded`);
    if (!isPicture(manifest.picture))
      throw new UploadError(
        `picture: "${manifest.picture}" is not PNG or JPEG`,
      );
  }

  for (const part of manifest.parts)
    for (const path of part.files)
      if (!files.has(path))
        throw new UploadError(
          `parts: "${path}" of "${part.name}" was not uploaded`,
        );
}
