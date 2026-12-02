// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What a download is called (KOF-543). Every file KoFEM hands the user starts
// with the model's name, so a saved analysis, a report and an exported shape
// of the same part sort together and say which part they belong to.

// The name a model takes from the CAD file it was imported from: the file
// name as the user typed it, without its extension.
export function modelNameFromFile(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  return dot > 0 ? fileName.slice(0, dot) : fileName;
}

// The model's name as a file name holds it: each run of characters other than
// letters, digits, "_" and "-" becomes one "_", and none is left at either
// end. Null when nothing of the name is left, so each caller says what an
// unnamed model's file is called.
export function modelFileStem(modelName: string): string | null {
  const stem = modelName
    .replace(/[^\p{L}\p{N}_-]+/gu, "_")
    .replace(/^_+|_+$/gu, "");
  return stem === "" ? null : stem;
}

// The stem of a download from a model with no name: a fresh analysis, or one
// built without a CAD import.
const UNNAMED_STEM = "kofem";

// `<model><suffix>.<extension>`, e.g. Wall_bracket-report.html.
export function downloadName(
  modelName: string,
  suffix: string,
  extension: string,
): string {
  const stem = modelFileStem(modelName);
  return `${stem === null ? UNNAMED_STEM : stem}${suffix}.${extension}`;
}
