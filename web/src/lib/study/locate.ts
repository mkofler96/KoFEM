// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Finds the bodies and CAD faces a study names by points on them.

import {
  cadFaceBodies,
  type StepTessellation,
} from "../../store/geometrySlice";
import type { Vec3 } from "../cadFaceProperties";
import { resolveFaceAt } from "../faceAtPoint";
import type { Study } from "./read";

/** By the study's names: a body's number, and a region's CAD faces. */
export interface Located {
  bodies: Map<string, number>;
  regions: Map<string, number[]>;
}

/**
 * Throws an error with every point that does not name exactly one face or
 * body, and every body the study leaves out.
 */
export function locateStudy(
  study: Pick<Study, "bodies" | "regions">,
  surface: StepTessellation,
): Located {
  const { points, triangles, faceIds, bodyIds } = surface;
  if (!faceIds || !bodyIds)
    throw new Error("the geometry does not name its bodies and CAD faces");
  const reasons: string[] = [];
  const faceAt = (name: string, at: Vec3): number | null => {
    try {
      return resolveFaceAt({ points, triangles, faceIds }, at);
    } catch (err) {
      if (!(err instanceof Error)) throw err;
      reasons.push(`${name}: ${err.message}`);
      return null;
    }
  };

  const owners = cadFaceBodies(surface);
  const bodies = new Map<string, number>();
  for (const { name, at } of study.bodies) {
    const face = faceAt(name, at);
    if (face === null) continue;
    const on = owners.get(face) as number[];
    const already = [...bodies].find(([, body]) => body === on[0])?.[0];
    if (on.length > 1)
      reasons.push(
        `${name}: its point is on a face of bodies ${on.join(", ")}`,
      );
    else if (already !== undefined)
      reasons.push(`${name} and ${already} are the same body`);
    else bodies.set(name, on[0]);
  }
  const listed = new Set(bodies.values());
  if (reasons.length === 0)
    for (const body of new Set(bodyIds))
      if (!listed.has(body))
        reasons.push(`the study does not list body ${body} of the geometry`);

  const regions = new Map<string, number[]>();
  for (const { name, faces } of study.regions) {
    const found: number[] = [];
    for (const at of faces) {
      const face = faceAt(name, at);
      if (face === null) continue;
      if (found.includes(face))
        reasons.push(`${name}: face ${face} is there twice`);
      found.push(face);
    }
    regions.set(name, found);
  }
  if (reasons.length > 0)
    throw new Error(
      `The study does not fit the geometry: ${reasons.join("; ")}`,
    );
  return { bodies, regions };
}
