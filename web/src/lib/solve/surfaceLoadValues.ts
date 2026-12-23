// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A surface load's values as the Rust module's addSurfaceLoad takes them,
// for the solid solve (amg.ts) and the mixed solve (coupledRust.ts).

import type { SurfaceLoad } from "../../workers/solverTypes.js";

export function surfaceLoadValues(
  surfaceLoad: SurfaceLoad,
  index: number,
): Float64Array {
  // Area scales come only from a shell's CAD mid-surface, whose facets the
  // solid solve never takes.
  if (surfaceLoad.areaScales)
    throw new Error(
      `Surface load ${index} scales the area of shell facets, which the solid solve cannot load`,
    );
  if (surfaceLoad.type === "pressure") {
    if (surfaceLoad.pressure === undefined)
      throw new Error(`Surface load ${index} (pressure) has no pressure value`);
    return Float64Array.of(surfaceLoad.pressure);
  }
  const isMoment = surfaceLoad.type === "moment";
  const force: unknown = isMoment ? surfaceLoad.moment : surfaceLoad.force;
  if (force === undefined)
    throw new Error(
      `Surface load ${index} (${surfaceLoad.type}) has no ${isMoment ? "moment" : "force"} vector`,
    );
  // Exactly three finite numbers: Float64Array.from would read the string
  // "123" as [1, 2, 3] and an object with a length as NaNs.
  if (
    !Array.isArray(force) ||
    force.length !== 3 ||
    !force.every((value) => typeof value === "number" && Number.isFinite(value))
  )
    throw new Error(
      `Surface load ${index} (${surfaceLoad.type}): the ${isMoment ? "moment" : "force"} vector must be three finite numbers, got ${JSON.stringify(force)}`,
    );
  return Float64Array.from(force as number[]);
}
