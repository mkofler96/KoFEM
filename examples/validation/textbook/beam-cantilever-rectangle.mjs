// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Page text: the rectangular beam cantilever (cases/beam-cantilever-rectangle.mjs).

import { beamCantileverPage } from "./beam-cantilever.mjs";

export default beamCantileverPage({
  section: "rectangle",
  sectionName: "rectangular section",
  kappa: "κ = 10(1 + ν)/(12 + 11ν)",
  other: "beam-cantilever-i-section",
});
