// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KoFEM's own code is linked with sourceLink (web/source-links.mjs), at the
// commit the site is built from; MFEM at a pinned release.
export const mfemVersion = "v4.7";

export const mfemSource = (path, line, label) =>
  `<a href="https://github.com/mfem/mfem/blob/${mfemVersion}/${path}#L${line}">${label}</a>`;
