// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The beams article reviews the beam code at this revision. Update the
// snapshot and the line numbers together.
export const beamRevision = "6a5f3913d809e2fdb6a00acc2b194be60e73a4e9";
export const beamSource = (path, line, label) =>
  `<a href="https://github.com/mkofler96/KoFEM/blob/${beamRevision}/${path}#L${line}">${label}</a>`;
