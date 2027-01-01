// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KoFEM without its window: `bun kofem.js job.json` runs one step of a static
// analysis with the app's own import, mesh, checks and solve, for a program
// that has the parts, such as a PDM. Built with `bun run build:headless`.
//
//   { "do": "describe", name, step, materials, bolts, faces: [body] }
//       the bodies, which of them touch, and the CAD faces of those in `faces`,
//       and a study file begun for the part
//   { "do": "solve", name, step, study, out }
//       solves `study`, the text of a study file (docs/formats) for that STEP
//       file, and writes the analysis to `out`
//   { "do": "solve", name, step, materials, bolts, setup, out }
//       the same for a setup on whole faces, by their numbers (setup.ts)
//   { "do": "optimize", name, step, study, out, shape }
//       runs the topology optimization of `study`, writes the analysis with the
//       design to `out`, and its shape, a binary STL in mm, to `shape`
//   { "do": "check", name, step, analysis, shape? }
//       what a saved analysis holds, and whether it can be solved; the shape of
//       a design it has goes to `shape`
//
// `bun kofem.js run <study.yaml> --out <folder>` solves a study file
// (docs/formats) and leaves its results in the folder: runStudy.ts.
//
// `step`, `analysis`, `out` and `shape` are files; `materials` and `bolts` are those of
// lib/embedMessages. Each line of the output is JSON: { stage } while it works,
// then { answer } or, with exit code 1, { error }. A case the Solve panel would
// not solve is not solved here either: the answer has the checks.

import { resolve } from "node:path";
import "./globals";
import { cadFaceBodies } from "../store/geometrySlice";
import { useModelStore } from "../store/modelStore";
import { serializeAnalysis } from "../lib/analysisFile";
import { onlyKnown } from "../lib/checkedValues";
import { parseHostMessage } from "../lib/embedMessages";
import { pointOnFace } from "../lib/faceAtPoint";
import { openAnalysisText } from "../lib/loadAnalysisFile";
import { logTo } from "../lib/log";
import { readStudy, type Study } from "../lib/study/read";
import { useCgContinuation } from "../workers/cgContinuation";
import {
  check,
  linkBolts,
  openPart,
  say,
  solveCase,
  solveWarnings,
  stage,
  type Part,
} from "./analysis";
import { boxes, short } from "./boxes";
import {
  designNotes,
  foundShape,
  shapeOf,
  summarizeDesign,
  withLoadPath,
} from "./design";
import { runStudy } from "./runStudy";
import { describeCase, describeMaterials, parseSetup } from "./setup";
import { startStudy } from "./startStudy";
import {
  checkAnalysis,
  checkGeometry,
  optimizeStudy,
  solveStudy,
} from "./studyCase";
import { summarizeCases } from "./summary";

const store = () => useModelStore.getState();

function describe(wanted: number[]) {
  const { stepSurface, cadFaces, properties, materials, interfaces } = store();
  if (!stepSurface?.bodyIds || !stepSurface.faceIds || !cadFaces)
    throw new Error("the geometry does not name its bodies and CAD faces");
  const { bodyIds, faceIds } = stepSurface;
  const bodies = boxes(stepSurface, bodyIds);
  const faces = boxes(stepSurface, faceIds);
  const missing = wanted.find((body) => !bodies.has(body));
  if (missing !== undefined) throw new Error(`there is no body ${missing}`);
  const owners = cadFaceBodies(stepSurface);
  const { points, triangles } = stepSurface;
  return {
    suggestedSize: Number(store().maxElementSize),
    bodies: properties.map(({ id, materialId, materialUnconfirmed }) => {
      const box = bodies.get(id);
      if (!box) throw new Error(`body ${id} has no surface`);
      const material = materials.find((each) => each.id === materialId);
      return {
        body: id,
        material: materialUnconfirmed ? null : material?.name,
        from: short(box.from),
        to: short(box.to),
      };
    }),
    touching: (interfaces ?? []).map(({ bodyA, bodyB }) => [bodyA, bodyB]),
    faces: [...faces]
      .filter(([face]) =>
        wanted.some((body) => owners.get(face)?.includes(body)),
      )
      .sort(([a], [b]) => a - b)
      .map(([face, { from, to }]) => {
        const { kind, area, ...rest } = cadFaces[face - 1];
        const shape =
          "normal" in rest
            ? { normal: short(rest.normal) }
            : "axis" in rest
              ? {
                  axis: short(rest.axis),
                  ...("radius" in rest && {
                    radius: Number(rest.radius.toFixed(3)),
                  }),
                }
              : {};
        return {
          face,
          // Names the face in a study file.
          at: pointOnFace({ points, triangles, faceIds }, face),
          bodies: owners.get(face),
          kind,
          area: Math.round(area),
          ...shape,
          from: short(from),
          to: short(to),
        };
      }),
  };
}

/** A study has its own materials and bolts; a setup has those of the job. */
async function solveAsked(job: Record<string, unknown>, part: Part) {
  const { study: text, setup } = job;
  if (text === undefined) {
    const asked = parseSetup(setup);
    await openPart(part);
    const notes = await linkBolts(part.bolts);
    return { notes, ...(await solveCase(asked)) };
  }
  if (typeof text !== "string") throw new Error("the job's study is no text");
  const study = readStudyFor(text, part, job, "static");
  return { notes: [], ...(await solveStudy(study, part.step)) };
}

function readStudyFor(
  text: string,
  part: Part,
  { setup, materials, bolts }: Record<string, unknown>,
  analysis: Study["solver"]["analysis"],
): Study {
  if ([setup, materials, bolts].some((each) => each !== undefined))
    throw new Error("a job with a study has no setup, materials or bolts");
  const study = readStudy(new TextEncoder().encode(text));
  checkAnalysis(study, analysis);
  checkGeometry(study, part.step);
  return study;
}

/** A study's topology optimization: the analysis into `out`, and the shape it
 *  found into `shape`. */
async function optimize(job: Record<string, unknown>, part: Part) {
  const { out, shape, study: text } = job;
  if (typeof out !== "string") throw new Error("the job has no out file");
  if (typeof shape !== "string") throw new Error("the job has no shape file");
  if (resolve(out) === resolve(shape))
    throw new Error("the job's out and shape are the same file");
  if (typeof text !== "string") throw new Error("the job has no study");
  const study = readStudyFor(text, part, job, "topology-optimization");
  const { answer, design } = await optimizeStudy(study, part.step);
  const model = store();
  const about = { mesh: { elements: model.elements.length } };
  if (design === null) return { ...answer, notes: [], ...about, solved: false };
  const found = foundShape(model, design);
  const optimization = summarizeDesign(model, design);
  stage("Writing the results");
  await Bun.write(out, serializeAnalysis(model));
  await Bun.write(shape, found);
  return {
    ...answer,
    notes: designNotes(design),
    ...about,
    setup: describeCase(model),
    materials: describeMaterials(model),
    solved: true,
    optimization,
  };
}

async function solve(job: Record<string, unknown>, part: Part) {
  const { out } = job;
  if (typeof out !== "string") throw new Error("the job has no out file");
  const { answer, solved, notes } = await solveAsked(job, part);
  const about = { mesh: { elements: store().elements.length } };
  if (solved === null) return { ...answer, notes, ...about, solved: false };
  stage("Writing the results");
  await Bun.write(out, serializeAnalysis(store()));
  const model = store();
  return {
    ...answer,
    notes: [...notes, ...solveWarnings(solved)],
    ...about,
    setup: describeCase(model),
    materials: describeMaterials(model),
    solved: true,
    results: summarizeCases(model),
  };
}

async function checkSaved(job: Record<string, unknown>, part: Part) {
  if (typeof job.analysis !== "string")
    throw new Error("the job has no analysis");
  stage("Reading the analysis");
  await openAnalysisText(await Bun.file(job.analysis).text(), {
    bytes: part.step,
    format: "step",
  });
  const { answer } = await check();
  const model = store();
  const { densityResult } = model;
  const design = densityResult && (await withLoadPath(model, densityResult));
  const shape = design && shapeOf(model, design);
  if (shape !== null && typeof job.shape === "string")
    await Bun.write(job.shape, shape);
  return {
    ...answer,
    setup: describeCase(model),
    materials: describeMaterials(model),
    mesh: { elements: model.elements.length },
    results: summarizeCases(model),
    ...(design !== null && {
      notes: designNotes(design),
      optimization: summarizeDesign(model, design),
    }),
  };
}

async function runJob(file: string | undefined): Promise<object> {
  if (file === undefined)
    throw new Error(
      "usage: bun kofem.js <job.json>, or bun kofem.js run <study.yaml> --out <folder>",
    );
  const job = (await Bun.file(file).json()) as Record<string, unknown>;
  onlyKnown(job, "the job", [
    "do",
    "name",
    "step",
    "materials",
    "bolts",
    "faces",
    "study",
    "setup",
    "analysis",
    "out",
    "shape",
  ]);
  if (typeof job.step !== "string") throw new Error("the job has no STEP file");
  // Read as a host's part is.
  const part = parseHostMessage({
    kofem: "open",
    name: job.name,
    step: await Bun.file(job.step).bytes(),
    materials: job.materials,
    bolts: job.bolts,
  });
  if (part?.kofem !== "open") throw new Error("the job has no part");
  switch (job.do) {
    case "describe": {
      if (!Array.isArray(job.faces)) throw new Error("the job has no faces");
      await openPart(part);
      const notes = await linkBolts(part.bolts);
      return {
        ...describe(job.faces as number[]),
        study: startStudy(part),
        notes,
      };
    }
    case "solve":
      return solve(job, part);
    case "optimize":
      return optimize(job, part);
    case "check":
      return checkSaved(job, part);
    default:
      throw new Error(`the job cannot be ${JSON.stringify(job.do)}`);
  }
}

// The answer stands alone on stdout.
logTo(console.error);
// Nobody is there to ask for more iterations: the solve fails, saying so.
useCgContinuation.subscribe(({ prompt }) => prompt?.respond(0));
// The worker outlives its answer, so the program ends itself.
const [first, ...rest] = process.argv.slice(2);
(first === "run" ? runStudy(rest) : runJob(first)).then(
  (answer) => {
    say({ answer });
    // A study that is not solved has failed; a job is asked to say so.
    process.exit(first === "run" && !("files" in answer) ? 1 : 0);
  },
  (err: unknown) => {
    say({ error: err instanceof Error ? err.message : String(err) });
    process.exit(1);
  },
);
