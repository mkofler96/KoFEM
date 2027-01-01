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
import "../support/browser-globals.mjs";
import { parseAnalysisFile } from "../../src/lib/analysisFile.ts";
import { DEFAULT_AVERAGING } from "../../src/lib/resultAveraging.ts";
import { safetyFactors } from "../../src/lib/safetyFactor.ts";
import { loadFem } from "../support/wasm.mjs";
import { editMeta } from "../support/analysis-meta.mjs";
import { buildHeadless, runHeadless } from "../support/headless.mjs";

const STEP = fileURLToPath(
  new URL("../../../test_files/two_boxes.stp", import.meta.url),
);
const TUBE = fileURLToPath(new URL("../fixtures/tube.stp", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "kofem-headless-"));
const program = join(dir, "program");

beforeAll(() => buildHeadless(program));

// F/A is 10 MPa in the pulled bars: 25 times to yield, less at the wall.
const IRON_250 = {
  ...{ name: "Iron 250", young: 1e5, poisson: 0.26, density: 7e-9 },
  yieldStrength: 250,
};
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

test("the factor against yield is that of Results, for each material", async () => {
  const solve = async (materials, name) => {
    const out = join(dir, name);
    const { answer } = await run({ do: "solve", materials, setup, out });
    return { out, safety: answer.results.safety };
  };
  const shown = async (out) => {
    await loadFem();
    const { nodes, elements, properties, materials, result } =
      parseAnalysisFile(await Bun.file(out).text());
    return safetyFactors(
      ...[result, nodes, elements, properties, materials],
      DEFAULT_AVERAGING,
    );
  };
  const four = (value) => Number(value.toPrecision(4));

  // One material: one factor for the whole part, as in Results.
  const one = await solve([IRON_250, IRON_250], "one.vtu");
  const [row] = await shown(one.out);
  expect(one.safety).toEqual({
    yield: [
      {
        bodies: [1, 2],
        material: "Iron 250",
        yieldStrength: 250,
        vonMises: {
          highest: four(row.maxVonMises),
          percentile99: four(row.p99VonMises),
        },
        factor: {
          highest: four(row.maxFactor),
          percentile99: four(row.p99Factor),
        },
      },
    ],
    noYieldStrength: [],
  });
  expect(row.maxFactor).toBeWithin(10, 25);

  const mixed = await solve([IRON, IRON_250], "mixed.vtu");
  const rows = await shown(mixed.out);
  expect(rows).toHaveLength(1);
  expect(mixed.safety.yield).toMatchObject([
    { bodies: [2], factor: { highest: four(rows[0].maxFactor) } },
  ]);
  expect(mixed.safety.noYieldStrength).toEqual([
    { bodies: [1], material: "Iron" },
  ]);
});

test("each load case has a factor of its own", async () => {
  const [load] = setup.loads;
  const { answer } = await run({
    do: "solve",
    materials: [IRON_250, IRON_250],
    setup: {
      ...setup,
      loadCases: ["Once", "Twice"],
      loads: [
        { ...load, loadCases: ["Once"] },
        { ...load, name: "Both", force: [2000, 0, 0], loadCases: ["Twice"] },
      ],
    },
    out: join(dir, "factors.vtu"),
  });
  const [once, twice] = answer.results.loadCases.map(
    ({ safety }) => safety.yield[0].factor.highest,
  );
  expect(once / twice).toBeCloseTo(2, 2);
});

// The free end of the second bar: face 7, 10 × 10 mm at x = 40.
const quarter = { face: 7, from: [40, 0, 0], to: [40, 5, 5] };

test("a load on a part of a face acts there alone, and is saved so", async () => {
  const out = join(dir, "part.vtu");
  const { answer } = await run({
    do: "solve",
    materials: [IRON, IRON],
    setup: {
      ...setup,
      supports: [{ ...setup.supports[0], faces: [1] }],
      loads: [{ ...setup.loads[0], faces: [quarter] }],
    },
    out,
  });
  expect(answer).toMatchObject({
    solved: true,
    faceParts: [{ of: "Pull", ...quarter, area: 25 }],
  });
  const { movement, reactions } = answer.results;
  expect(reactions[0].force[0]).toBeCloseTo(-1000, 3);
  // Off the axis by 2.5 mm in y and z, so the bar bends away from the load.
  expect(movement.loads[0].moved[0]).toBeGreaterThan(0.0045);

  const saved = parseAnalysisFile(await Bun.file(out).text());
  const pull = saved.loadGroups[0].faces.flatMap(({ nodeIds }) => nodeIds);
  const at = new Map(saved.nodes.map((node) => [node.id, node]));
  expect(pull.length).toBeGreaterThan(3);
  for (const node of pull.map((each) => at.get(each))) {
    expect(node.x).toBeCloseTo(40, 6);
    expect(Math.max(node.y, node.z)).toBeLessThan(5 + 1e-6);
  }

  // Opened beside the file without the cuts, it has its faces and results.
  const again = await run({ do: "check", analysis: out });
  expect(again.answer).toMatchObject({
    ready: true,
    setup: {
      supports: [{ name: "Wall", faces: [{ from: [0, 0, 0] }] }],
      loads: [{ faces: [{ from: [40, 0, 0], to: [40, 5, 5] }] }],
    },
  });
  // A file is saved without its reactions.
  expect(again.answer.results).toEqual({ ...answer.results, reactions: null });

  // Another file has other faces after the same cuts.
  const other = join(dir, "other.vtu");
  await Bun.write(
    other,
    editMeta(await Bun.file(out).text(), ({ cadFaces }) => cadFaces.pop()),
  );
  const refused = await run({ do: "check", analysis: other });
  expect(refused.error).toContain("not the one the analysis was made with");
});

test("parts of one face carry a support and a load, and the rest stays whole", async () => {
  const part = (from, to) => ({ face: 7, from, to });
  const { answer } = await run({
    do: "solve",
    materials: [IRON, IRON],
    setup: {
      ...setup,
      supports: [
        setup.supports[0],
        {
          name: "Rail",
          faces: [part([40, 0, 0], [40, 10, 2])],
          directions: ["z"],
        },
      ],
      loads: [
        { ...setup.loads[0], faces: [part([40, 0, 6], [40, 10, 10])] },
        // By its number a face is all of it, cut or not.
        { name: "All", faces: [7], force: [100, 0, 0] },
      ],
    },
    out: join(dir, "parts.vtu"),
  });
  expect(answer.faceParts).toMatchObject([
    { of: "Rail", area: 20 },
    { of: "Pull", area: 40 },
  ]);
  const force = answer.results.reactions.reduce(
    (sum, each) => sum + each.force[0],
    0,
  );
  expect(force).toBeCloseTo(-1100, 2);
});

// Half of a tube's outside, 40 mm across and 60 mm long: the pressure on it
// comes to that of its shadow, 1 MPa × 40 × 60 mm.
test("a part of a curved face is the surface within the box", async () => {
  const { answer } = await run({
    do: "solve",
    step: TUBE,
    materials: [IRON],
    setup: {
      ...setup,
      maxSize: 12,
      supports: [{ ...setup.supports[0], faces: [3] }],
      loads: [
        {
          name: "Wind",
          faces: [{ face: 1, from: [-20, -20, 0], to: [0, 20, 60] }],
          pressure: 1,
        },
      ],
    },
    out: join(dir, "tube.vtu"),
  });
  // Half of 2π·20·60 mm².
  expect(answer.faceParts[0].area).toBe(Math.round(Math.PI * 20 * 60));
  expect(answer.results.reactions[0].force[0] / -2400).toBeWithin(0.99, 1.01);
});

test("a box that holds nothing of its face is refused", async () => {
  const solve = (face) =>
    run({
      do: "solve",
      materials: [IRON, IRON],
      setup: { ...setup, loads: [{ ...setup.loads[0], faces: [face] }] },
      out: join(dir, "no"),
    });
  for (const [face, reason] of [
    [{ ...quarter, from: [0, 0, 0], to: [10, 5, 5] }, "nothing of CAD face 7"],
    [{ ...quarter, from: [40, 6, 0] }, "ends before it starts"],
    [{ ...quarter, face: 99 }, "no CAD face 99"],
    [{ face: 7, from: [0, 0, 0] }, "three numbers"],
  ])
    expect((await solve(face)).error).toContain(reason);
});

test("a field that is not read is refused by its name", async () => {
  const [load] = setup.loads;
  const [support] = setup.supports;
  const solve = {
    ...{ do: "solve", materials: [IRON, IRON], setup },
    out: join(dir, "no"),
  };
  for (const [job, name] of [
    [{ ...solve, springs: [] }, "springs"],
    [{ ...solve, setup: { ...setup, springs: [] } }, "springs"],
    [{ ...solve, setup: { ...setup, loads: [{ ...load, at: 1 }] } }, "at"],
    [
      {
        ...solve,
        setup: { ...setup, supports: [{ ...support, stiffness: 1 }] },
      },
      "stiffness",
    ],
    [
      {
        ...solve,
        setup: {
          ...setup,
          loads: [{ ...load, faces: [{ ...quarter, by: 1 }] }],
        },
      },
      "by",
    ],
    [
      { ...solve, setup: { ...setup, loads: [{ ...load, loadCases: ["A"] }] } },
      "load cases",
    ],
  ])
    expect((await run(job)).error).toContain(name);
});
