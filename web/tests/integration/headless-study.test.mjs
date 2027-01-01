// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// `kofem.js run`: a study file solved without a window, what it leaves in its
// folder, and what it refuses. Two published examples come out as published.

import { beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import published from "../../public/examples/results.json";
import { resolveFaceAt } from "../../src/lib/faceAtPoint.ts";
import { buildHeadless, runHeadless } from "../support/headless.mjs";

// The store behind these reads a browser's globals while it loads.
await import("../support/browser-globals.mjs");
const { parseAnalysisFile } = await import("../../src/lib/analysisFile.ts");
const { evaluateProbe, rustFem } =
  await import("../../../examples/validation/lib/pipeline.mjs");
const { default: plateCase } =
  await import("../../../examples/validation/cases/plate-with-hole.mjs");

const SITE = fileURLToPath(
  new URL("../../../examples/gallery/site/", import.meta.url),
);
const dir = mkdtempSync(join(tmpdir(), "kofem-study-"));
const program = join(dir, "program");
const sha256 = (file) =>
  createHash("sha256").update(readFileSync(file)).digest("hex");
const yaml = (file) => parse(readFileSync(file, "utf8"));

/** A project folder of its own with one example's study and geometry. */
function project(name, change) {
  const folder = mkdtempSync(join(dir, `${name}-`));
  const study = join(folder, `${name}.study.yaml`);
  const text = readFileSync(join(SITE, `${name}.study.yaml`), "utf8");
  const edited = change ? change(text) : text;
  if (change && edited === text)
    throw new Error("the change does not fit the study");
  writeFileSync(study, edited);
  cpSync(join(SITE, `${name}.step`), join(folder, `${name}.step`));
  return { folder, study, out: join(folder, "out") };
}

async function solve({ folder, study, out }) {
  const { lines, code } = await runHeadless(
    program,
    ["run", study, "--out", out],
    folder,
  );
  return { ...lines.at(-1), lines, code };
}

const caseOf = (id) => published.cases.find((each) => each.id === id);

beforeAll(() => buildHeadless(program));

test("the cantilever beam comes out as published, twice the same", async () => {
  const first = project("cantilever-beam");
  const second = project("cantilever-beam");
  const solved = await solve(first);
  await solve(second);
  expect(solved.error).toBeUndefined();
  expect(solved.code).toBe(0);
  expect(solved.answer).toMatchObject({ ready: true, solved: true });
  expect(readdirSync(first.out).sort()).toEqual([
    "provenance.yaml",
    "result.vtu",
    "summary.yaml",
  ]);

  const { fe, mesh } = caseOf("cantilever-beam");
  const summary = yaml(join(first.out, "summary.yaml"));
  const [load] = summary.movement.loads;
  expect(load.load).toBe("Tip load");
  expect(load.moved.unit).toBe("mm");
  expect(Math.abs(load.moved.value[1] / fe - 1)).toBeLessThan(1e-3);
  expect(summary.reactions[0].support).toBe("Clamp");
  expect(summary.reactions[0].force.value[1]).toBeCloseTo(10000, 0);

  const { times, ...record } = yaml(join(first.out, "provenance.yaml"));
  const { times: again, ...repeated } = yaml(
    join(second.out, "provenance.yaml"),
  );
  expect(repeated).toEqual(record);
  expect(again).not.toEqual(times);
  expect(record).toMatchObject({
    format: "kofem-provenance",
    version: 1,
    study: {
      name: "Cantilever beam under tip load",
      sha256: sha256(first.study),
    },
    geometry: { sha256: sha256(join(SITE, "cantilever-beam.step")) },
    solver: {
      method: "amg",
      convergence: { tolerance: 1e-6 },
    },
    mesh: { elements: mesh.elements, order: 2 },
    materials: [{ name: "Steel", young: { value: 210000, unit: "MPa" } }],
    regions: [
      { name: "Clamped end", faces: [{ face: expect.any(Number) }] },
      { name: "Loaded end", faces: [{ face: expect.any(Number) }] },
    ],
  });
  const { iterations, residual } = record.solver.convergence;
  expect(iterations).toBeGreaterThan(0);
  expect(residual).toBeLessThan(1e-6);
  expect(record.results).toContainEqual({
    path: "result.vtu",
    format: "vtu",
    sha256: sha256(join(first.out, "result.vtu")),
  });
  const engine = readFileSync(
    fileURLToPath(
      new URL("../../src/wasm/fem/kofem_wasm_bg.wasm", import.meta.url),
    ),
  );
  expect(record.program.solver.sha256).toBe(
    createHash("sha256").update(engine).digest("hex"),
  );
});

// KOF-685: the beam is linear, so half the load moves it half as far.
test("every load case of a study is solved and summed up", async () => {
  const beam = project("cantilever-beam", (text) =>
    text.replace("order: 2", "order: 1").replace(
      /\nloads:[\s\S]*?\n\nmesh:/,
      `
loadCases:
  - { id: 27f5b0a9-4c63-4d1e-8e72-5b9a1c3d7f07, name: Full }
  - { id: 27f5b0a9-4c63-4d1e-8e72-5b9a1c3d7f08, name: Half }

loads:
  - id: 27f5b0a9-4c63-4d1e-8e72-5b9a1c3d7f06
    name: Tip load
    region: Loaded end
    force: { value: [0, -5, 0], unit: kN }
    loadCases: [Full, Half]
  - id: 27f5b0a9-4c63-4d1e-8e72-5b9a1c3d7f09
    name: More
    region: Loaded end
    force: { value: [0, -5, 0], unit: kN }
    loadCases: [Full]

mesh:`,
    ),
  );
  const solved = await solve(beam);
  expect(solved.error).toBeUndefined();
  const [full, half] = yaml(join(beam.out, "summary.yaml")).loadCases;
  expect([full.loadCase, half.loadCase]).toEqual(["Full", "Half"]);
  expect(full.reactions[0].force.value[1]).toBeCloseTo(10000, 0);
  expect(half.reactions[0].force.value[1]).toBeCloseTo(5000, 0);
  expect(full.movement.largest.value / half.movement.largest.value).toBeCloseTo(
    2,
    3,
  );
  const { solver } = yaml(join(beam.out, "provenance.yaml"));
  expect(
    solver.loadCases.map((each) => [
      each.loadCase,
      each.convergence.residual < 1e-6,
    ]),
  ).toEqual([
    ["Full", true],
    ["Half", true],
  ]);
  const state = parseAnalysisFile(
    readFileSync(join(beam.out, "result.vtu"), "utf8"),
  );
  expect(state.loadCases.map(({ name }) => name)).toEqual(["Full", "Half"]);
  expect(state.loadCaseResults).toHaveLength(2);
});

test("a topology optimization leaves its shape beside the results", async () => {
  const beam = project("cantilever-beam", (text) =>
    text
      .replace("order: 2", "order: 1")
      .replace("analysis: static", "analysis: topology-optimization")
      .replace("method: amg", "method: auto").concat(`
optimization:
  objective: min-compliance
  volumeFraction: { value: 0.5, unit: "1" }
  maxIterations: 3
`),
  );
  const solved = await solve(beam);
  expect(solved.error).toBeUndefined();
  expect(solved.code).toBe(0);
  expect(readdirSync(beam.out).sort()).toEqual([
    "provenance.yaml",
    "result.vtu",
    "shape.stl",
    "summary.yaml",
  ]);
  const { optimization } = yaml(join(beam.out, "summary.yaml"));
  expect(optimization).toMatchObject({
    outcome: "limit",
    iterations: 3,
    // 0.01 m³ of steel.
    mass: { full: { value: 78500, unit: "g" } },
    compliance: { unit: "N*mm" },
    // After three iterations the middle is still grey: nothing holds the end.
    loadPathBroken: true,
    pieces: 2,
  });
  expect(solved.answer.notes.join(" ")).toMatch(
    /The design falls apart.*in 2 pieces/,
  );
  // The full beam's end moves by F·L³/(3·E·I), 1.9 mm, under 10 kN.
  const { fullCompliance } = optimization;
  expect(fullCompliance.value).toBeGreaterThan(0.8 * 19000);
  expect(fullCompliance.value).toBeLessThan(1.02 * 19000);
  const record = yaml(join(beam.out, "provenance.yaml"));
  expect(record.solver).toMatchObject({
    analysis: "topology-optimization",
    optimization: {
      volumeFraction: { value: 0.5, unit: "1" },
      keepLoadsAndSupportsSolid: true,
      filterRadius: { unit: "mm" },
      // What a study does not name, as the Optimize panel has it.
      method: "simp",
      penalty: 3,
      moveLimit: 0.2,
      tolerance: 0.01,
      projection: true,
    },
  });
  expect(record.results).toContainEqual({
    path: "shape.stl",
    format: "stl",
    sha256: sha256(join(beam.out, "shape.stl")),
  });
});

test("a split face is loaded on the piece the region names", async () => {
  const beam = project("cantilever-beam", (text) =>
    text
      .replace("order: 2", "order: 1")
      .replace("[1000, 50, 50]", "[1000, 20, 50]")
      .replace(
        "\nregions:",
        `
splits:
  - id: 27f5b0a9-4c63-4d1e-8e72-5b9a1c3d7f0a
    name: Middle of the end
    faces:
      - at: { value: [1000, 20, 50], unit: mm }
    plane:
      origin: { value: [0, 50, 0], unit: mm }
      normal: [0, 1, 0]

regions:`,
      ),
  );
  expect((await solve(beam)).error).toBeUndefined();
  const { splits, regions } = yaml(join(beam.out, "provenance.yaml"));
  expect(splits).toMatchObject([
    {
      name: "Middle of the end",
      faces: [{ at: { value: [1000, 20, 50] }, face: expect.any(Number) }],
    },
  ]);
  const state = parseAnalysisFile(
    readFileSync(join(beam.out, "result.vtu"), "utf8"),
  );
  expect(state.loadGroups[0].faces.map(({ cadFaceId }) => cadFaceId)).toEqual(
    regions[1].faces.map(({ face }) => face),
  );
  const loaded = new Set(state.loadGroups[0].faces[0].nodeIds);
  const heights = state.nodes.filter(({ id }) => loaded.has(id));
  expect(Math.max(...heights.map(({ y }) => y))).toBeCloseTo(50, 6);
});

test("the plate with a hole comes out as published", async () => {
  const plate = project("plate-with-hole");
  expect((await solve(plate)).error).toBeUndefined();
  const state = parseAnalysisFile(
    readFileSync(join(plate.out, "result.vtu"), "utf8"),
  );
  const { recipe } = plateCase;
  const { probe, reference } = recipe.readout;
  const faces = probe.faces.map(({ at }) =>
    resolveFaceAt(
      {
        points: state.nodes.map(({ x, y, z }) => [x, y, z]),
        triangles: state.surfaceTriangles,
        faceIds: state.surfaceFaceIds,
      },
      at,
    ),
  );
  await rustFem();
  const kt = evaluateProbe(
    {
      spec: {
        kind: "stress",
        field: "vonMises",
        stat: "max",
        cadFaceIds: faces,
      },
      divideBy: probe.divideBy,
    },
    state,
  );
  const { fe, tolPct } = caseOf("plate-with-hole");
  expect(Math.abs(kt / fe - 1)).toBeLessThan(1e-3);
  expect(Math.abs(kt / reference - 1)).toBeLessThan(tolPct / 100);
});

test("a prescribed movement and another method are solved as asked", async () => {
  const beam = project("cantilever-beam", (text) =>
    text
      .replace("method: amg", "method: gauss-seidel")
      .replace("order: 2", "order: 1")
      .replace("y: { value: 0, unit: mm }", "y: { value: 0.1, unit: cm }"),
  );
  expect((await solve(beam)).error).toBeUndefined();
  const state = parseAnalysisFile(
    readFileSync(join(beam.out, "result.vtu"), "utf8"),
  );
  const clamped = state.nodes.findIndex(({ x }) => x === 0);
  expect(state.result.displacements[3 * clamped + 1]).toBeCloseTo(1, 6);
  const record = yaml(join(beam.out, "provenance.yaml"));
  expect(record.solver.method).toBe("gauss-seidel");
});

describe("not solved, and nothing written:", () => {
  const refusals = [
    [
      "another geometry than the study's",
      (text) => text.replace("a9bbfe78", "00000000"),
      /cantilever-beam\.step is not the file of the study.*SHA-256/,
    ],
    [
      "a point on an edge",
      (text) => text.replace("[1000, 50, 50]", "[1000, 0, 50]"),
      /Loaded end.*exactly one CAD face/,
    ],
    [
      "a geometry that is not there",
      (text) => text.replace("cantilever-beam.step", "beam.step"),
      /beam\.step/,
    ],
    [
      "a method the part cannot be solved with",
      (text) => text.replace("method: amg", "method: incomplete-cholesky"),
      /shell|solid|incomplete/i,
    ],
  ];
  test.each(refusals)("%s", async (_, change, reason) => {
    const beam = project("cantilever-beam", change);
    const { error, answer, code } = await solve(beam);
    expect(`${error} ${JSON.stringify(answer)}`).toMatch(reason);
    expect(code).toBe(1);
    expect(existsSync(beam.out)).toBe(false);
  });

  test("a geometry that a link leads out of the project to", async () => {
    const beam = project("cantilever-beam", (text) =>
      text.replace("path: cantilever-beam.step", "path: linked.step"),
    );
    symlinkSync(
      join(SITE, "cantilever-beam.step"),
      join(beam.folder, "linked.step"),
    );
    expect((await solve(beam)).error).toMatch(/outside the project folder/);
  });

  test("a folder that already holds results", async () => {
    const beam = project("cantilever-beam");
    mkdirSync(beam.out);
    writeFileSync(join(beam.out, "summary.yaml"), "kept");
    expect((await solve(beam)).error).toMatch(/summary\.yaml.*already/);
    expect(readFileSync(join(beam.out, "summary.yaml"), "utf8")).toBe("kept");
  });
});

test("paths start at the folder with kofem.yaml", async () => {
  const beam = project("cantilever-beam", (text) =>
    text.replace("path: cantilever-beam.step", "path: parts/beam.step"),
  );
  mkdirSync(join(beam.folder, "parts"));
  mkdirSync(join(beam.folder, "studies"));
  writeFileSync(join(beam.folder, "kofem.yaml"), "format: kofem-project\n");
  cpSync(
    join(SITE, "cantilever-beam.step"),
    join(beam.folder, "parts", "beam.step"),
  );
  const study = join(beam.folder, "studies", "beam.study.yaml");
  cpSync(beam.study, study);
  const { error } = await solve({ ...beam, study });
  expect(error).toBeUndefined();
});
