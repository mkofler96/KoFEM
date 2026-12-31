// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KoFEM without its window: `bun kofem.js job.json` runs one step of a static
// analysis with the app's own import, mesh, checks and solve, for a program
// that has the parts, such as a PDM. Built with `bun run build:headless`.
//
//   { "do": "describe", name, step, materials, bolts, faces: [body] }
//       the bodies, which of them touch, and the CAD faces of those in `faces`
//   { "do": "solve", name, step, materials, bolts, setup, out }
//       meshes and solves `setup` (setup.ts) and writes the analysis to `out`
//   { "do": "check", name, step, analysis }
//       what a saved analysis holds, and whether it can be solved
//
// `bun kofem.js run <study.yaml> --out <folder>` solves a study file
// (docs/formats) and leaves its results in the folder: runStudy.ts.
//
// `step`, `analysis` and `out` are files; `materials` and `bolts` are those of
// lib/embedMessages. Each line of the output is JSON: { stage } while it works,
// then { answer } or, with exit code 1, { error }. A case the Solve panel would
// not solve is not solved here either: the answer has the checks.

import "./globals";
import { cadFaceBodies, type StepTessellation } from "../store/geometrySlice";
import { useModelStore } from "../store/modelStore";
import { serializeAnalysis } from "../lib/analysisFile";
import { parseHostMessage } from "../lib/embedMessages";
import { pointOnFace } from "../lib/faceAtPoint";
import { openAnalysisText } from "../lib/loadAnalysisFile";
import { logTo } from "../lib/log";
import { useCgContinuation } from "../workers/cgContinuation";
import {
  check,
  openPart,
  say,
  solveCase,
  solveWarnings,
  stage,
  type Part,
} from "./analysis";
import { runStudy } from "./runStudy";
import { describeCase, parseSetup } from "./setup";
import { summarizeCases } from "./summary";

type Point = [number, number, number];

const store = () => useModelStore.getState();

function boxes(
  { points, triangles }: StepTessellation,
  ids: number[],
): Map<number, { from: Point; to: Point }> {
  const found = new Map<number, { from: Point; to: Point }>();
  triangles.forEach((corners, index) => {
    const box = found.get(ids[index]) ?? {
      from: [Infinity, Infinity, Infinity],
      to: [-Infinity, -Infinity, -Infinity],
    };
    for (const corner of corners)
      points[corner].forEach((value, i) => {
        box.from[i] = Math.min(box.from[i], value);
        box.to[i] = Math.max(box.to[i], value);
      });
    found.set(ids[index], box);
  });
  return found;
}

const short = (values: readonly number[]) =>
  values.map((value) => Number(value.toFixed(2)));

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

async function solve(job: Record<string, unknown>, part: Part) {
  const { out } = job;
  if (typeof out !== "string") throw new Error("the job has no out file");
  const setup = parseSetup(job.setup);
  const notes = await openPart(part);
  const { answer, solved } = await solveCase(setup);
  const mesh = { elements: store().elements.length };
  if (solved === null) return { ...answer, notes, mesh, solved: false };
  stage("Writing the results");
  await Bun.write(out, serializeAnalysis(store()));
  return {
    ...answer,
    notes: [...notes, ...solveWarnings(solved)],
    mesh,
    solved: true,
    results: summarizeCases(store()),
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
  return {
    ...answer,
    setup: describeCase(model),
    mesh: { elements: model.elements.length },
    results: summarizeCases(model),
  };
}

async function runJob(file: string | undefined): Promise<object> {
  if (file === undefined)
    throw new Error(
      "usage: bun kofem.js <job.json>, or bun kofem.js run <study.yaml> --out <folder>",
    );
  const job = (await Bun.file(file).json()) as Record<string, unknown>;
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
      const notes = await openPart(part);
      return { ...describe(job.faces as number[]), notes };
    }
    case "solve":
      return solve(job, part);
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
    process.exit(first === "run" && !("results" in answer) ? 1 : 0);
  },
  (err: unknown) => {
    say({ error: err instanceof Error ? err.message : String(err) });
    process.exit(1);
  },
);
