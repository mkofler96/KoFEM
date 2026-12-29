// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useModelStore } from "../store/modelStore";
import { meshOpenModel } from "./meshOpenModel";

/** Meshes the part that supports and loads wait for, at the sizes the store
 *  has. If the user stops that, their own mesh gets them. */
export async function meshPart(): Promise<void> {
  const { beginRun, endRun, runIsActive } = useModelStore.getState();
  const run = beginRun("mesh");
  if (run === null) return;
  try {
    const overlaps = await meshOpenModel(() => runIsActive(run));
    if (overlaps !== null && runIsActive(run))
      useModelStore.getState().setMeshOverlaps(overlaps);
  } catch (err) {
    if (runIsActive(run)) throw err;
  } finally {
    endRun(run);
  }
}
