// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KoFEM without its window (src/headless/main.ts), built and run as a host
// runs it: two bars end to end, 40 × 10 × 10 mm together, held at one end and
// pulled at the other.

import { beforeAll, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { editMeta } from "../support/analysis-meta.mjs";
import { buildHeadless, runHeadless } from "../support/headless.mjs";

const STEP = fileURLToPath(
  new URL("../../../test_files/two_boxes.stp", import.meta.url),
);
const dir = mkdtempSync(join(tmpdir(), "kofem-headless-"));
const program = join(dir, "program");

beforeAll(() => buildHeadless(program));

const IRON = { name: "Iron", young: 1e5, poisson: 0.26, density: 7e-9 };

/** What a job run from another folder than KoFEM's writes, line by line. */
async function started(job) {
  const file = join(dir, `${crypto.randomUUID()}.json`);
  await Bun.write(
    file,
    JSON.stringify({ name: "Bars", step: STEP, bolts: [], ...job }),
  );
  return runHeadless(program, [file], dir);
}

const run = async (job) => (await started(job)).lines.at(-1);

const setup = {
  suppressed: [],
  apart: [],
  maxSize: 5,
  minSize: 1,
  order: 2,
  supports: [{ name: "Wall", faces: [1], directions: ["x", "y", "z"] }],
  loads: [{ name: "Pull", faces: [7], force: [1000, 0, 0] }],
};

test("a part's bodies and faces are named for the supports and loads", async () => {
  const { answer } = await run({
    do: "describe",
    materials: [IRON, null],
    faces: [2],
  });
  expect(answer.bodies).toMatchObject([
    { body: 1, material: "Iron", from: [0, 0, 0], to: [20, 10, 10] },
    { body: 2, material: null },
  ]);
  expect(answer.touching).toEqual([[1, 2]]);
  expect(answer.faces.map(({ face }) => face)).toEqual([2, 7, 8, 9, 10, 11]);
  expect(answer.faces[1]).toMatchObject({
    kind: "plane",
    at: [40, expect.any(Number), expect.any(Number)],
    area: 100,
    normal: [1, 0, 0],
    from: [40, 0, 0],
  });
});

test("only the answer is on stdout", async () => {
  const { lines } = await started({
    do: "solve",
    materials: [IRON, IRON],
    setup,
    out: join(dir, "quiet.vtu"),
  });
  for (const line of lines)
    expect(Object.keys(line)).toEqual([
      line.stage === undefined ? "answer" : "stage",
    ]);
});

test("a case is solved, kept as an analysis and read back", async () => {
  const out = join(dir, "bars.vtu");
  const { answer } = await run({
    do: "solve",
    materials: [IRON, IRON],
    setup,
    out,
  });
  expect(answer).toMatchObject({ ready: true, solved: true });
  // F·L/(E·A), a little less where the wall keeps the end from narrowing.
  const { movement, reactions, stress } = answer.results;
  expect(movement.largest / 0.004).toBeWithin(0.96, 1.03);
  expect(movement.loads[0].moved[0] / 0.004).toBeWithin(0.96, 1.01);
  expect(reactions[0].name).toBe("Wall");
  expect(reactions[0].force[0]).toBeCloseTo(-1000, 3);
  // F/A = 10 MPa, more only at the wall.
  expect(stress.tension.highest[0].value).toBeWithin(10, 16);
  expect(stress.tension.highest[0].beside).toEqual(["Wall"]);

  const saved = await run({ do: "check", analysis: out });
  expect(saved.answer).toMatchObject({
    ready: true,
    setup: {
      order: 2,
      supports: [{ name: "Wall", faces: [1] }],
      loads: [{ name: "Pull", faces: [7], force: [1000, 0, 0] }],
    },
  });
  expect(saved.answer.results.movement).toEqual(movement);
});

// KOF-685: the bars are linear, so the loads of a case add up.
test("every load case is solved, kept and read back", async () => {
  const out = join(dir, "cases.vtu");
  const { answer } = await run({
    do: "solve",
    materials: [IRON, IRON],
    setup: {
      ...setup,
      loadCases: ["Pull", "Push"],
      loads: [
        { ...setup.loads[0], loadCases: ["Pull", "Push"] },
        {
          name: "Back",
          faces: [7],
          force: [-3000, 0, 0],
          loadCases: ["Push"],
        },
      ],
    },
    out,
  });
  expect(answer).toMatchObject({ ready: true, solved: true });
  const [pull, push] = answer.results.loadCases;
  expect([pull.loadCase, push.loadCase]).toEqual(["Pull", "Push"]);
  expect(pull.reactions[0].force[0]).toBeCloseTo(-1000, 3);
  expect(push.reactions[0].force[0]).toBeCloseTo(2000, 3);
  expect(pull.movement.loads.map(({ name }) => name)).toEqual(["Pull"]);
  expect(push.movement.loads.map(({ name }) => name)).toEqual(["Pull", "Back"]);
  const pulled = pull.movement.loads[0].moved[0];
  expect(push.movement.loads[0].moved[0] / pulled).toBeCloseTo(-2, 3);

  const saved = await run({ do: "check", analysis: out });
  expect(saved.answer).toMatchObject({
    ready: true,
    setup: {
      loadCases: ["Pull", "Push"],
      loads: [
        { name: "Pull", loadCases: ["Pull", "Push"] },
        { name: "Back", loadCases: ["Push"] },
      ],
    },
  });
  expect(
    saved.answer.results.loadCases.map(({ movement }) => movement),
  ).toEqual([pull.movement, push.movement]);

  // A mesh refinement study leaves a result for the shown case only.
  const partly = join(dir, "partly.vtu");
  await Bun.write(
    partly,
    editMeta(await Bun.file(out).text(), ({ loadCases }) => {
      expect(loadCases.otherResults).toHaveLength(1);
      loadCases.otherResults = [];
    }),
  );
  const part = await run({ do: "check", analysis: partly });
  const [shown, unsolved] = part.answer.results.loadCases;
  expect(shown).toMatchObject({ loadCase: "Pull", movement: pull.movement });
  expect(unsolved).toEqual({ loadCase: "Push", solved: false });
});

test("a setup whose loads and cases do not fit is refused", async () => {
  const solve = { do: "solve", materials: [IRON, IRON], out: join(dir, "no") };
  const [load] = setup.loads;
  for (const [loadCases, loads, reason] of [
    [["Only"], [{ ...load, loadCases: ["Only"] }], "two or more"],
    [["A", "A"], [{ ...load, loadCases: ["A"] }], "twice"],
    [["A", "B"], [load], "Pull"],
    [["A", "B"], [{ ...load, loadCases: ["C"] }], '"C"'],
  ])
    expect(
      (await run({ ...solve, setup: { ...setup, loadCases, loads } })).error,
    ).toContain(reason);
  const idle = await run({
    ...solve,
    setup: {
      ...setup,
      loadCases: ["A", "B"],
      loads: [{ ...load, loadCases: ["A"] }],
    },
  });
  expect(idle.answer).toMatchObject({ ready: false, solved: false });
  expect(idle.answer.checks).toContainEqual({
    ok: false,
    says: "B: No loads, prescribed displacement or temperature change",
  });
});

test("what the Solve panel refuses is not solved", async () => {
  const job = { do: "solve", materials: [IRON, null], out: join(dir, "no") };
  const open = await run({ ...job, setup });
  expect(open.answer).toMatchObject({ ready: false, solved: false });
  expect(open.answer.checks).toContainEqual({
    ok: false,
    says: "Choose the material of body 2",
  });
  // Left out, the body needs none.
  const without = {
    ...setup,
    suppressed: [2],
    loads: [{ name: "Pull", faces: [2], force: [1000, 0, 0] }],
  };
  expect((await run({ ...job, setup: without })).answer.solved).toBe(true);
});

test("a job that cannot be done says why", async () => {
  const solve = { do: "solve", materials: [IRON, IRON], out: join(dir, "no") };
  const suppressed = await run({
    ...solve,
    setup: { ...setup, suppressed: [2] },
  });
  expect(suppressed.error).toContain("Pull: CAD face 7 is on no body");
  const untouched = await run({ ...solve, setup: { ...setup, order: 3 } });
  expect(untouched.error).toContain("the element order is 1 or 2");
});
