// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { readFileSync } from "node:fs";

// Pinned source links for the solid-mechanics articles. Update the revision,
// and line numbers together when the implementation changes.
export const revision = "6ba4db0ed963d6c8c0cb3263edf6737763994b6c";
export const mfemVersion = "v4.7";

export const source = (path, line, label) =>
  `<a href="https://github.com/mkofler96/KoFEM/blob/${revision}/${path}#L${line}">${label}</a>`;

export const mfemSource = (path, line, label) =>
  `<a href="https://github.com/mfem/mfem/blob/${mfemVersion}/${path}#L${line}">${label}</a>`;

// The 2D plane stress and plane strain article pins its own revision: the
// develop commit with the Rust plane solver and the engine's 2D basis. Its
// measured numbers come from the record plane-evidence.mjs writes.
export const planeRevision = "be696035ae87212c8c5b06872f43c6bf1b48e3d6";
export const planeSource = (path, line, label) =>
  `<a href="https://github.com/mkofler96/KoFEM/blob/${planeRevision}/${path}#L${line}">${label}</a>`;
export const planeEvidence = JSON.parse(
  readFileSync(
    new URL("../../public/theory/plane.json", import.meta.url),
    "utf8",
  ),
);
