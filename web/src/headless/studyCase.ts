// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A study on its part, from the command line (runStudy) or in a job (main):
// opened, split, found in it by the study's points, meshed and solved.

import { applyHostMaterials } from "../lib/hostMaterials";
import { locateStudy, type Located } from "../lib/study/locate";
import type { Study } from "../lib/study/read";
import { useModelStore } from "../store/modelStore";
import { linkBolts, openPart, solveCase, stage } from "./analysis";
import { optimizeCase } from "./design";
import type { StaticSetup } from "./setup";
import { sha256 } from "./sha256";
import { splitFaces } from "./splitFaces";

const store = () => useModelStore.getState();

/** Refuses another file than the one the study was written for. */
export function checkGeometry({ geometry }: Study, bytes: Uint8Array): void {
  const found = sha256(bytes);
  if (found !== geometry.sha256)
    throw new Error(
      `${geometry.path} is not the file of the study: its SHA-256 is ${found}, not ${geometry.sha256}`,
    );
}

/** Opens the part and finds in it what the study names. */
async function openStudy(study: Study, step: Uint8Array<ArrayBuffer>) {
  const { name, bolts } = study;
  await openPart({ name, step, materials: null });
  if (study.splits.length > 0) stage("Splitting faces");
  const splits = await splitFaces(study.splits);
  // A bolt that does not hold what it goes through is another model.
  const [bolt] = await linkBolts(bolts);
  if (bolt !== undefined) throw new Error(bolt);
  const { stepSurface, properties } = store();
  if (!stepSurface) throw new Error("the part is not open");
  const located = locateStudy(study, stepSurface);
  const named = new Map(
    study.bodies.map((body) => [located.bodies.get(body.name), body]),
  );
  applyHostMaterials(
    properties.map(({ id }) => {
      const material = named.get(id)?.material;
      // Only a body left out of the analysis may have none (the schema).
      if (material === undefined) return null;
      const { id: _, ...values } = study.materials.find(
        (each) => each.name === material,
      ) as Study["materials"][number];
      return values;
    }),
  );
  return { ...located, splits };
}

function setupOf(study: Study, { bodies, regions }: Located): StaticSetup {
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
    loadCases: study.loadCases.map(({ name }) => name),
    loads: study.loads.map(({ region, ...load }) => ({
      ...load,
      faces: facesOf(region),
    })),
  };
}

/** Refuses a study of the other analysis, before the part is opened. */
export function checkAnalysis(
  { solver }: Study,
  analysis: Study["solver"]["analysis"],
): void {
  if (solver.analysis !== analysis)
    throw new Error(
      `the study's solver.analysis is ${solver.analysis}, and this job does ${analysis} only`,
    );
}

export async function solveStudy(study: Study, step: Uint8Array<ArrayBuffer>) {
  const located = await openStudy(study, step);
  const { method } = study.solver;
  if (method !== "auto") store().setSolverMethod(method);
  return { located, ...(await solveCase(setupOf(study, located))) };
}

export async function optimizeStudy(
  study: Study,
  step: Uint8Array<ArrayBuffer>,
) {
  const { optimization } = study;
  if (optimization === null)
    throw new Error("the study has no topology optimization");
  const located = await openStudy(study, step);
  const roles = study.bodies.flatMap(({ name, role }) =>
    role === undefined
      ? []
      : [{ body: located.bodies.get(name) as number, role }],
  );
  return {
    located,
    ...(await optimizeCase({
      ...setupOf(study, located),
      optimization,
      roles,
    })),
  };
}
