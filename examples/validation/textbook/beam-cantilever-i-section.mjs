// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Page text: the I-section beam cantilever (cases/beam-cantilever-i-section.mjs).

import { beamCantileverPage } from "./beam-cantilever.mjs";

export default beamCantileverPage({
  section: "i",
  sectionName: "I-section",
  kappa: "κ",
  other: "beam-cantilever-rectangle",
});
