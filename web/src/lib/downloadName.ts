// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Download file names, all starting with the model's name (KOF-543).

export function modelNameFromFile(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  return dot > 0 ? fileName.slice(0, dot) : fileName;
}

// Null when nothing of the name is left, so each caller names an unnamed
// model's file itself.
export function modelFileStem(modelName: string): string | null {
  const stem = modelName
    .replace(/[^\p{L}\p{N}_-]+/gu, "_")
    .replace(/^_+|_+$/gu, "");
  return stem === "" ? null : stem;
}

const UNNAMED_STEM = "kofem";

export function downloadName(
  modelName: string,
  suffix: string,
  extension: string,
): string {
  const stem = modelFileStem(modelName);
  return `${stem === null ? UNNAMED_STEM : stem}${suffix}.${extension}`;
}
