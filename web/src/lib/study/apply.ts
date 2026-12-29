// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Puts a study on its part, once that is open and its bodies and faces are
// found: the command (headless/runStudy) and the app (./open) do it alike.

import { useModelStore } from "../../store/modelStore";
import { prepareHostBolts } from "../hostBolts";
import { applyHostMaterials } from "../hostMaterials";
import type { StaticSetup } from "../staticSetup";
import type { Located } from "./locate";
import type { Study } from "./read";

/** The bolts, the materials and the solver's method. */
export async function applyStudy(study: Study, { bodies }: Located) {
  const store = useModelStore.getState();
  await prepareHostBolts(study.bolts);
  const named = new Map(
    study.bodies.map((body) => [bodies.get(body.name), body]),
  );
  applyHostMaterials(
    store.properties.map(({ id }) => {
      const material = named.get(id)?.material;
      // Only a body left out of the analysis may have none (the schema).
      if (material === undefined) return null;
      const { id: _, ...values } = study.materials.find(
        (each) => each.name === material,
      ) as Study["materials"][number];
      return values;
    }),
  );
  const { method } = study.solver;
  if (method !== "auto") store.setSolverMethod(method);
}

/** What is meshed, held and loaded. */
export function setupOf(
  study: Study,
  { bodies, regions }: Located,
): StaticSetup {
  const bodyOf = (name: string) => bodies.get(name) as number;
  const facesOf = (region: string) => regions.get(region) as number[];
  return {
    suppressed: study.bodies
      .filter(({ suppressed }) => suppressed)
      .map(({ name }) => bodyOf(name)),
    apart: study.apart.map(([a, b]) => [bodyOf(a), bodyOf(b)]),
    maxSize: study.mesh.maxSize,
    minSize: study.mesh.minSize,
    order: study.mesh.order,
    supports: study.supports.map(({ name, region, displacement }) => ({
      name,
      faces: facesOf(region),
      displacement,
    })),
    loads: study.loads.map(({ region, ...load }) => ({
      ...load,
      faces: facesOf(region),
    })),
  };
}
