// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useModelStore } from "../store/modelStore";
import type { LoadPathCheck } from "./solve/topOptRust.js";
import { alsoSaved } from "./unsavedWork";

/** Complete the opened file's design with what its run would have reported. */
export function recordLoadPathCheck({
  loadPathBroken,
  lengthScale,
}: LoadPathCheck): void {
  const { densityResult, parkedDesign, completeDesign } =
    useModelStore.getState();
  // A look at other settings while it was checked has set the design aside.
  const design = densityResult ?? parkedDesign;
  if (design === null)
    throw new Error("recordLoadPathCheck: there is no design it was made of");
  const completed = { ...design, loadPathBroken, lengthScale };
  alsoSaved("densityResult", design, completed);
  completeDesign(completed);
}
