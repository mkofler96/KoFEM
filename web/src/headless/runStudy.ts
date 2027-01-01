// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// `kofem.js run <study.yaml> --out <folder>`: solves a study file and leaves
//
//   result.vtu       the analysis, as KoFEM saves it
//   summary.yaml     what it comes to
//   provenance.yaml  what was solved with what, so that it can be repeated
//
// Nothing is written unless it is solved, and nothing is written over. The
// record names no user and no computer; only its `times` differ between two
// runs of one study. For the study's author: docs/formats/README.md.

import { existsSync, realpathSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { useModelStore } from "../store/modelStore";
import { serializeAnalysis } from "../lib/analysisFile";
import { applyHostMaterials } from "../lib/hostMaterials";
import { meshNodeCount } from "../lib/meshStatistics";
import { locateStudy, type Located } from "../lib/study/locate";
import { readStudy, type Study } from "../lib/study/read";
import type { SolvedCase } from "../lib/solve/staticCases";
import {
  linkBolts,
  openPart,
  solveCase,
  solveWarnings,
  stage,
} from "./analysis";
import { programIdentity } from "./identity";
import type { StaticSetup } from "./setup";
import { summarizeCases } from "./summary";
import { summaryFile } from "./summaryFile";
import { quantity, yamlText } from "./yamlText";

const RESULT = "result.vtu";
const SUMMARY = "summary.yaml";
const PROVENANCE = "provenance.yaml";
const MANIFEST = "kofem.yaml";

const store = () => useModelStore.getState();

const sha256 = (data: string | Uint8Array) =>
  new Bun.CryptoHasher("sha256").update(data).digest("hex");

function argumentsOf(args: string[]): { file: string; out: string } {
  const { values, positionals } = parseArgs({
    args,
    options: { out: { type: "string" } },
    allowPositionals: true,
  });
  const [file, ...more] = positionals;
  if (file === undefined || more.length > 0 || values.out === undefined)
    throw new Error("usage: bun kofem.js run <study.yaml> --out <folder>");
  return { file: resolve(file), out: resolve(values.out) };
}

/** The folder a study's paths start at: the project's, else the study's own. */
function projectFolder(file: string): string {
  const own = dirname(file);
  for (let folder = own; ; folder = dirname(folder)) {
    if (existsSync(join(folder, MANIFEST))) return folder;
    if (folder === dirname(folder)) return own;
  }
}

async function readGeometry(study: Study, file: string) {
  const folder = realpathSync(projectFolder(file));
  const { path, sha256: expected } = study.geometry;
  const wanted = join(folder, path);
  if (!existsSync(wanted))
    throw new Error(`there is no ${path} in the project`);
  // A link may lead anywhere on the computer.
  if (!realpathSync(wanted).startsWith(folder + sep))
    throw new Error(`${path} is outside the project folder`);
  const bytes = await Bun.file(wanted).bytes();
  const found = sha256(bytes);
  if (found !== expected)
    throw new Error(
      `${path} is not the file of the study: its SHA-256 is ${found}, not ${expected}`,
    );
  return bytes;
}

/** Opens the part and finds in it what the study names. */
async function openStudy(study: Study, step: Uint8Array<ArrayBuffer>) {
  const { name, bolts } = study;
  // A bolt that does not hold what it goes through is another model.
  await openPart({ name, step, materials: null });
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
  return located;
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

// Several linear solves, with contact say, have no one convergence.
const convergenceOf = ({ result: { convergence } }: SolvedCase) =>
  convergence && {
    convergence: {
      iterations: convergence.iterations,
      residual: convergence.relativeResidual,
      tolerance: convergence.tolerance,
    },
  };

/** The settings and materials are as solved, in KoFEM's units. */
function provenance(
  study: Study,
  { bodies, regions }: Located,
  solved: SolvedCase[],
) {
  const [{ result }] = solved;
  const { run } = result;
  if (!run) throw new Error("the solve does not say how it ran");
  const { nodes, elements, elementOrder } = store();
  return {
    solver: {
      name: study.solver.name,
      analysis: study.solver.analysis,
      method: run.preconditioner,
      ...(solved.length === 1
        ? convergenceOf(solved[0])
        : {
            loadCases: solved.map((each) => ({
              loadCase: each.loadCase?.name,
              ...convergenceOf(each),
            })),
          }),
    },
    mesh: {
      maxSize: quantity(study.mesh.maxSize, "mm"),
      minSize: quantity(study.mesh.minSize, "mm"),
      order: elementOrder,
      elements: elements.length,
      nodes: meshNodeCount(nodes, elements, elementOrder),
    },
    materials: study.materials.map(
      ({ id, name, young, poisson, density, expansion, yieldStrength }) => ({
        id,
        name,
        young: quantity(young, "MPa"),
        poisson: quantity(poisson, "1"),
        density: quantity(density, "t/mm^3"),
        ...(expansion !== undefined && {
          expansion: quantity(expansion, "1/K"),
        }),
        ...(yieldStrength !== undefined && {
          yieldStrength: quantity(yieldStrength, "MPa"),
        }),
      }),
    ),
    // The body and the CAD face each point was found on.
    bodies: study.bodies.map(({ id, name, at }) => ({
      id,
      name,
      at: quantity(at, "mm"),
      body: bodies.get(name),
    })),
    regions: study.regions.map(({ id, name, faces }) => ({
      id,
      name,
      faces: faces.map((at, index) => ({
        at: quantity(at, "mm"),
        face: regions.get(name)?.[index],
      })),
    })),
    warnings: solveWarnings(solved),
    // Kept in the study; they change nothing here.
    extensions: Object.keys(study.extensions),
  };
}

/** Solves the study and answers as a `solve` job does. */
export async function runStudy(args: string[]): Promise<object> {
  const started = new Date();
  const { file, out } = argumentsOf(args);
  for (const name of [RESULT, SUMMARY, PROVENANCE])
    if (existsSync(join(out, name)))
      throw new Error(`${name} is already in ${out}: choose another folder`);

  stage("Reading the study");
  const text = await Bun.file(file).bytes();
  const study = readStudy(text);
  const step = await readGeometry(study, file);
  const located = await openStudy(study, step);
  const { method } = study.solver;
  if (method !== "auto") store().setSolverMethod(method);

  const { answer, solved } = await solveCase(setupOf(study, located));
  if (solved === null) return { ...answer, solved: false };

  stage("Writing the results");
  const refers = {
    study: { id: study.id, name: study.name, sha256: sha256(text) },
  };
  const results = summarizeCases(store());
  if (results === null) throw new Error("the solve left no result");
  const analysis = serializeAnalysis(store());
  const summary = yamlText({
    format: "kofem-summary",
    version: 1,
    ...refers,
    ...summaryFile(results, located.bodies),
  });
  const { path, sha256: geometry } = study.geometry;
  const record = yamlText({
    format: "kofem-provenance",
    version: 1,
    ...refers,
    geometry: { path, sha256: geometry },
    program: await programIdentity(),
    ...provenance(study, located, solved),
    results: [
      { path: RESULT, format: "vtu", sha256: sha256(analysis) },
      { path: SUMMARY, format: "kofem-summary", sha256: sha256(summary) },
    ],
    times: {
      started: started.toISOString(),
      seconds: (Date.now() - started.getTime()) / 1000,
    },
  });
  await mkdir(out, { recursive: true });
  await Bun.write(join(out, RESULT), analysis);
  await Bun.write(join(out, SUMMARY), summary);
  // Last, so that a folder with it is complete.
  await Bun.write(join(out, PROVENANCE), record);
  return {
    ...answer,
    notes: solveWarnings(solved),
    mesh: { elements: store().elements.length },
    solved: true,
    results,
    files: [RESULT, SUMMARY, PROVENANCE].map((name) => join(out, name)),
  };
}
