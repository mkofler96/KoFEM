// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { TreeItemKind } from "./viewSlice";

// The buttons a model tree row carries at its right end (KOF-573). The eye
// hides in the view; a body is only hidden from the tree, never deleted, and a
// material draws nothing of its own to hide.
export const ROW_ACTIONS: Record<
  TreeItemKind,
  { eye: boolean; cross: boolean }
> = {
  body: { eye: true, cross: false },
  region: { eye: true, cross: false },
  material: { eye: false, cross: true },
  mesh: { eye: false, cross: false },
  faceRefinement: { eye: false, cross: true },
  bodyRefinement: { eye: false, cross: true },
  bc: { eye: true, cross: true },
  // Showing another case is opening it: no eye.
  loadCase: { eye: false, cross: true },
  load: { eye: true, cross: true },
  tie: { eye: true, cross: true },
  contact: { eye: true, cross: true },
  generalContact: { eye: false, cross: true },
  coupling: { eye: true, cross: true },
  temperature: { eye: false, cross: true },
  acceleration: { eye: false, cross: true },
  interface: { eye: false, cross: true },
  study: { eye: false, cross: true },
  plot: { eye: false, cross: true },
  section: { eye: false, cross: true },
  reactions: { eye: false, cross: true },
};
