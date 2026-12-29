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
// `step`, `analysis` and `out` are files; `materials` and `bolts` are those of
// lib/embedMessages. Each line of the output is JSON: { stage } while it works,
// then { answer } or, with exit code 1, { error }. A case the Solve panel would
// not solve is not solved here either: the answer has the checks.

import "./globals";
import type { StepTessellation } from "../store/geometrySlice";
import { useModelStore } from "../store/modelStore";
import { serializeAnalysis } from "../lib/analysisFile";
import { parseHostMessage, type HostMessage } from "../lib/embedMessages";
import { loadFemModule } from "../lib/femModule";
import { prepareHostBolts } from "../lib/hostBolts";
import { applyHostMaterials } from "../lib/hostMaterials";
import { openAnalysisText } from "../lib/loadAnalysisFile";
import { meshNodeCount } from "../lib/meshStatistics";
import { meshOpenModel } from "../lib/meshOpenModel";
import { openCadGeometry } from "../lib/openCadGeometry";
import { solvePayload } from "../lib/solve/payload";
import {
  checkRigidBody,
  incompressibleWarnings,
  NO_THIN_WALLS,
  NOTHING_LOOSE,
  rigidBodyModel,
  solveStatic,
  staticChecks,
  staticRoute,
  thinWallNotes,
} from "../lib/solve/staticCase";
import { useCgContinuation } from "../workers/cgContinuation";
import { applyCase, describeCase, parseSetup, prepareMesh } from "./setup";
import { summarize } from "./summary";

type Part = Extract<HostMessage, { kofem: "open" }>;
type Point = [number, number, number];

const store = () => useModelStore.getState();
const always = () => true;
// The app's own log goes to stderr: the answer stands alone.
const print = console.log;
console.log = console.error;
const say = (line: object) => print(JSON.stringify(line));
const stage = (name: string) => say({ stage: name });

/** Opens the part as a host's page would; what it could not take is answered. */
async function open(part: Part): Promise<string[]> {
  stage("Reading the part");
  if (!(await openCadGeometry(part.step, "step", part.name, always)))
    throw new Error("the STEP file has no geometry");
  if (part.materials) applyHostMaterials(part.materials);
  try {
    prepareHostBolts(part.bolts);
  } catch (err) {
    if (!(err instanceof Error)) throw err;
    return [err.message];
  }
  return [];
}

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
  const owners = new Map<number, Set<number>>();
  faceIds.forEach((face, index) => {
    const owner = owners.get(face) ?? new Set();
    owners.set(face, owner.add(bodyIds[index]));
  });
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
      .filter(([face]) => wanted.some((body) => owners.get(face)?.has(body)))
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
          bodies: [...(owners.get(face) ?? [])],
          kind,
          area: Math.round(area),
          ...shape,
          from: short(from),
          to: short(to),
        };
      }),
  };
}

/** The Solve panel's checks, answered. */
async function check() {
  stage("Checking");
  await loadFemModule();
  const model = store();
  if (model.planeMesh !== null)
    throw new Error("2D models are solved in the app only");
  const plane = { input: null, refusal: null };
  const routed = staticRoute(model, plane);
  const asked = rigidBodyModel(model, null, routed.refusal);
  const rigidBody =
    asked === null ? NOTHING_LOOSE : await checkRigidBody(asked, always);
  const { nodes, elements, elementOrder } = model;
  const count =
    elements.length === 0
      ? null
      : {
          kind: "value" as const,
          nodes: meshNodeCount(nodes, elements, elementOrder),
        };
  const thinWalls = model.result?.thinWalls ?? NO_THIN_WALLS;
  const warnings = [
    ...thinWallNotes(thinWalls, routed.solveModel).map(
      ({ message }) => message,
    ),
    ...incompressibleWarnings(model),
  ];
  const { checks, allOk } = staticChecks(
    model,
    routed.refusal,
    rigidBody,
    count,
    warnings.map((label) => ({ ok: false, label })),
  );
  return {
    routed,
    answer: {
      ready: allOk,
      checks: checks.map(({ ok, label }) => ({ ok, says: label })),
    },
  };
}

async function solve(job: Record<string, unknown>, part: Part) {
  const { out } = job;
  if (typeof out !== "string") throw new Error("the job has no out file");
  const setup = parseSetup(job.setup);
  const notes = await open(part);
  prepareMesh(setup);
  stage("Meshing");
  const overlaps = await meshOpenModel(always);
  if (overlaps !== null)
    throw new Error(
      `the surface mesh runs into itself at ${overlaps.length} places: try smaller elements`,
    );
  applyCase(setup);
  const { routed, answer } = await check();
  const mesh = { elements: store().elements.length };
  if (!answer.ready) return { ...answer, notes, mesh, solved: false };
  stage("Solving");
  const model = store();
  const result = await solveStatic(model, solvePayload(model), routed, always);
  store().setResult(result);
  stage("Writing the results");
  await Bun.write(out, serializeAnalysis(store()));
  return {
    ...answer,
    notes: [...notes, ...(result.run?.warnings ?? [])],
    mesh,
    solved: true,
    results: summarize(store(), result),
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
    results: model.result && summarize(model, model.result),
  };
}

async function run(file: string | undefined): Promise<object> {
  if (file === undefined) throw new Error("usage: bun kofem.js <job.json>");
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
  // Nobody is there to ask for more iterations: the solve fails, saying so.
  useCgContinuation.subscribe(({ prompt }) => prompt?.respond(0));
  switch (job.do) {
    case "describe": {
      if (!Array.isArray(job.faces)) throw new Error("the job has no faces");
      const notes = await open(part);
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

// The worker outlives its answer, so the program ends itself.
run(process.argv[2]).then(
  (answer) => {
    say({ answer });
    process.exit(0);
  },
  (err: unknown) => {
    say({ error: err instanceof Error ? err.message : String(err) });
    process.exit(1);
  },
);
