// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// `kofem.js run <study.yaml> --out <folder>`: solves a study file, or runs its
// topology optimization, and leaves
//
//   result.vtu       the analysis, as KoFEM saves it
//   shape.stl        of an optimization: the shape it found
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
import { meshNodeCount } from "../lib/meshStatistics";
import type { Located } from "../lib/study/locate";
import type { DensityResult } from "../store/topOptSlice";
import { readStudy, type Study } from "../lib/study/read";
import type { SolvedCase } from "../lib/solve/staticCases";
import { solveWarnings, stage } from "./analysis";
import {
  describeSettings,
  designNotes,
  foundShape,
  summarizeDesign,
} from "./design";
import { programIdentity } from "./identity";
import { sha256 } from "./sha256";
import { checkGeometry, optimizeStudy, solveStudy } from "./studyCase";
import { summarizeCases } from "./summary";
import { designFile, summaryFile } from "./summaryFile";
import { quantity, yamlText } from "./yamlText";

const RESULT = "result.vtu";
const SHAPE = "shape.stl";
const SUMMARY = "summary.yaml";
const PROVENANCE = "provenance.yaml";
const MANIFEST = "kofem.yaml";

const store = () => useModelStore.getState();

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
  const { path } = study.geometry;
  const wanted = join(folder, path);
  if (!existsSync(wanted))
    throw new Error(`there is no ${path} in the project`);
  // A link may lead anywhere on the computer.
  if (!realpathSync(wanted).startsWith(folder + sep))
    throw new Error(`${path} is outside the project folder`);
  const bytes = await Bun.file(wanted).bytes();
  checkGeometry(study, bytes);
  return bytes;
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

/** How the static cases were solved. */
function solverOf(solved: SolvedCase[]) {
  const [{ result }] = solved;
  const { run } = result;
  if (!run) throw new Error("the solve does not say how it ran");
  return {
    method: run.preconditioner,
    ...(solved.length === 1
      ? convergenceOf(solved[0])
      : {
          loadCases: solved.map((each) => ({
            loadCase: each.loadCase?.name,
            ...convergenceOf(each),
          })),
        }),
  };
}

/** How the optimization ran, with what the study left to KoFEM, and what a study
 *  cannot name yet: any of it can change the shape. */
function optimizerOf({ run, lengthScale }: DensityResult) {
  if (!run || lengthScale === undefined)
    throw new Error("the optimization does not say how it ran");
  const { volumeFraction, complianceLimit, stressLimit, ...settings } =
    describeSettings(run);
  const { method, penalty, moveLimit, tolerance, projection, stress } = run;
  return {
    optimization: {
      ...settings,
      method,
      ...(penalty !== undefined && { penalty }),
      ...(moveLimit !== undefined && { moveLimit }),
      tolerance,
      projection,
      ...(stress !== undefined && { stressAggregation: stress }),
      ...(volumeFraction !== undefined && {
        volumeFraction: quantity(volumeFraction, "1"),
      }),
      ...(complianceLimit !== undefined && {
        complianceLimit: quantity(complianceLimit, "N*mm"),
      }),
      ...(stressLimit !== undefined && {
        stressLimit: quantity(stressLimit, "MPa"),
      }),
      filterRadius: quantity(lengthScale, "mm"),
    },
  };
}

/** The settings and materials are as solved, in KoFEM's units. */
function provenance(
  study: Study,
  { bodies, regions, splits }: Located & { splits: number[][] },
  solver: object,
  warnings: string[],
) {
  const { nodes, elements, elementOrder } = store();
  return {
    solver: {
      name: study.solver.name,
      analysis: study.solver.analysis,
      ...solver,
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
    ...(study.splits.length > 0 && {
      splits: study.splits.map(({ id, name, faces }, split) => ({
        id,
        name,
        faces: faces.map((at, index) => ({
          at: quantity(at, "mm"),
          face: splits[split][index],
        })),
      })),
    }),
    regions: study.regions.map(({ id, name, faces }) => ({
      id,
      name,
      faces: faces.map((at, index) => ({
        at: quantity(at, "mm"),
        face: regions.get(name)?.[index],
      })),
    })),
    warnings,
    // Kept in the study; they change nothing here.
    extensions: Object.keys(study.extensions),
  };
}

interface Found {
  located: Located & { splits: number[][] };
  /** What the checks say. */
  answer: object;
  /** Null where the app would not run it. */
  done: {
    solver: object;
    warnings: string[];
    /** In the answer, by its key. */
    results: object;
    summary: object;
    /** Beside the analysis. */
    shape: Uint8Array<ArrayBuffer> | null;
  } | null;
}

async function solved(
  study: Study,
  step: Uint8Array<ArrayBuffer>,
): Promise<Found> {
  const { located, answer, solved: cases } = await solveStudy(study, step);
  if (cases === null) return { located, answer, done: null };
  const results = summarizeCases(store());
  if (results === null) throw new Error("the solve left no result");
  return {
    located,
    answer,
    done: {
      solver: solverOf(cases),
      warnings: solveWarnings(cases),
      results: { results },
      summary: summaryFile(results, located.bodies),
      shape: null,
    },
  };
}

async function optimized(
  study: Study,
  step: Uint8Array<ArrayBuffer>,
): Promise<Found> {
  const { located, answer, design } = await optimizeStudy(study, step);
  if (design === null) return { located, answer, done: null };
  const shape = foundShape(store(), design);
  const optimization = summarizeDesign(store(), design, shape);
  return {
    located,
    answer,
    done: {
      solver: optimizerOf(design),
      warnings: designNotes(design, optimization),
      results: { optimization },
      summary: designFile(optimization),
      shape,
    },
  };
}

/** Solves the study and answers as its job does. */
export async function runStudy(args: string[]): Promise<object> {
  const started = new Date();
  const { file, out } = argumentsOf(args);
  for (const name of [RESULT, SHAPE, SUMMARY, PROVENANCE])
    if (existsSync(join(out, name)))
      throw new Error(`${name} is already in ${out}: choose another folder`);

  stage("Reading the study");
  const text = await Bun.file(file).bytes();
  const study = readStudy(text);
  const step = await readGeometry(study, file);
  const { located, answer, done } = await (study.optimization === null
    ? solved(study, step)
    : optimized(study, step));
  if (done === null) return { ...answer, solved: false };

  stage("Writing the results");
  const refers = {
    study: { id: study.id, name: study.name, sha256: sha256(text) },
  };
  const { shape } = done;
  const analysis = serializeAnalysis(store());
  const summary = yamlText({
    format: "kofem-summary",
    version: 1,
    ...refers,
    ...done.summary,
  });
  const { path, sha256: geometry } = study.geometry;
  const record = yamlText({
    format: "kofem-provenance",
    version: 1,
    ...refers,
    geometry: { path, sha256: geometry },
    program: await programIdentity(),
    ...provenance(study, located, done.solver, done.warnings),
    results: [
      { path: RESULT, format: "vtu", sha256: sha256(analysis) },
      ...(shape ? [{ path: SHAPE, format: "stl", sha256: sha256(shape) }] : []),
      { path: SUMMARY, format: "kofem-summary", sha256: sha256(summary) },
    ],
    times: {
      started: started.toISOString(),
      seconds: (Date.now() - started.getTime()) / 1000,
    },
  });
  await mkdir(out, { recursive: true });
  await Bun.write(join(out, RESULT), analysis);
  if (shape) await Bun.write(join(out, SHAPE), shape);
  await Bun.write(join(out, SUMMARY), summary);
  // Last, so that a folder with it is complete.
  await Bun.write(join(out, PROVENANCE), record);
  return {
    ...answer,
    notes: done.warnings,
    mesh: { elements: store().elements.length },
    solved: true,
    ...done.results,
    files: [RESULT, ...(shape ? [SHAPE] : []), SUMMARY, PROVENANCE].map(
      (name) => join(out, name),
    ),
  };
}
