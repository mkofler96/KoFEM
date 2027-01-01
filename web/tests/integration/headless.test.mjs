// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KoFEM without its window (src/headless/main.ts), built and run as a host
// runs it: two bars end to end, 40 × 10 × 10 mm together, held at one end and
// pulled at the other.

import Bun from "bun";
import { beforeAll, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import "../support/browser-globals.mjs";
import { parseAnalysisFile } from "../../src/lib/analysisFile.ts";
import { readStudy } from "../../src/lib/study/read.ts";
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

/** The study `describe` begins for the two bars, with what its author adds. */
async function study(added, change = (text) => text) {
  const begun = await run({
    ...{ do: "describe", materials: [IRON_250, IRON], faces: [] },
  });
  return change(begun.answer.study) + added;
}
const uuid = () => crypto.randomUUID();
const at = (...value) => `{ at: { value: [${value}], unit: mm } }`;
const zero = "{ value: 0, unit: mm }";
/** The wall at x = 0, a cut of the free end at z = 5, and a pull below it. */
const PULL = `
splits:
  - id: ${uuid()}
    name: Edge of the pad
    faces: [${at(40, 3, 3)}]
    plane: { origin: { value: [0, 0, 5], unit: mm }, normal: [0, 0, 2] }
regions:
  - { id: ${uuid()}, name: Wall, faces: [${at(0, 3, 4)}] }
  - { id: ${uuid()}, name: Pad, faces: [${at(40, 3, 2)}] }
supports:
  - id: ${uuid()}
    name: Clamp
    region: Wall
    displacement: { x: ${zero}, y: ${zero}, z: ${zero} }
loads:
  - id: ${uuid()}
    name: Pull
    region: Pad
    force: { value: [1, 0, 0], unit: kN }
`;
/** A job with a study has its materials and bolts in there. */
const solveStudy = (text, out) =>
  run({
    ...{ do: "solve", study: text, out: join(dir, out) },
    ...{ materials: undefined, bolts: undefined },
  });

test("a study begun for the part is solved as a job, on a part of a face", async () => {
  const { answer, error } = await solveStudy(await study(PULL), "study.vtu");
  expect(error).toBeUndefined();
  expect(answer).toMatchObject({
    solved: true,
    setup: {
      loads: [{ name: "Pull", faces: [{ from: [40, 0, 0], to: [40, 10, 5] }] }],
    },
    materials: [
      { bodies: [1], name: "Iron 250", yieldStrength: 250 },
      { bodies: [2], name: "Iron" },
    ],
  });
  const { movement, reactions, safety } = answer.results;
  expect(reactions[0].force[0]).toBeCloseTo(-1000, 3);
  // Below the axis, so the bar bends up.
  expect(movement.loads[0].moved[2]).toBeGreaterThan(0.01);
  expect(safety.noYieldStrength).toEqual([{ bodies: [2], material: "Iron" }]);

  const out = join(dir, "study.vtu");
  const saved = parseAnalysisFile(await Bun.file(out).text());
  const pull = saved.loadGroups[0].faces.flatMap(({ nodeIds }) => nodeIds);
  const nodes = new Map(saved.nodes.map((node) => [node.id, node]));
  expect(pull.length).toBeGreaterThan(3);
  for (const node of pull.map((each) => nodes.get(each))) {
    expect(node.x).toBeCloseTo(40, 6);
    expect(node.z).toBeLessThan(5 + 1e-6);
  }

  // Opened beside the file without the split, it has its faces and results.
  const again = await run({ do: "check", analysis: out });
  expect(again.answer).toMatchObject({ ready: true, setup: answer.setup });
  // A file is saved without its reactions.
  expect(again.answer.results).toEqual({ ...answer.results, reactions: null });

  // Another file has other faces after the same split.
  const other = join(dir, "other.vtu");
  const text = await Bun.file(out).text();
  for (const change of [
    (cadFaces) => cadFaces.pop(),
    // As many, and one of them larger.
    (cadFaces) => (cadFaces[0].area *= 1.01),
  ]) {
    await Bun.write(
      other,
      editMeta(text, ({ cadFaces }) => change(cadFaces)),
    );
    const refused = await run({ do: "check", analysis: other });
    expect(refused.error).toContain("not the one the analysis was made with");
  }
});

test("what a begun study has as comments is a study once it is uncommented", async () => {
  const begun = await study("");
  const at = begun.indexOf("# splits:");
  const whole = begun.slice(0, at) + begun.slice(at).replace(/^# ?/gm, "");
  const { splits, regions, supports, loads } = readStudy(
    new TextEncoder().encode(whole),
  );
  expect([splits, regions, supports, loads].map((each) => each.length)).toEqual(
    [1, 2, 1, 1],
  );
});

test("a study solves as the setup on the same whole faces", async () => {
  const whole = PULL.replace(/splits:[\s\S]*?regions:/, "regions:");
  const sized = (text) =>
    text
      .replace(/maxSize: .*/, "maxSize: { value: 6, unit: mm }")
      .replace(/minSize: .*/, "minSize: { value: 2, unit: mm }");
  const byStudy = await solveStudy(await study(whole, sized), "whole.vtu");
  const bySetup = await run({
    ...{ do: "solve", materials: [IRON_250, IRON] },
    setup: {
      ...setup,
      ...{ maxSize: 6, minSize: 2, order: 2 },
      supports: [{ name: "Clamp", faces: [1], directions: ["x", "y", "z"] }],
      loads: [{ name: "Pull", faces: [7], force: [1000, 0, 0] }],
    },
    out: join(dir, "setup.vtu"),
  });
  expect(byStudy.answer.results.loadCases).toBeUndefined();
  expect(byStudy.answer.results).toEqual(bySetup.answer.results);
});

test("a study begun for a part with a bolt ties its holes, after a split", async () => {
  const bolt = {
    ...{ name: "Bolt M28", from: [0, 0, -5], to: [0, 0, 65] },
    radius: 14,
  };
  const begun = await run({
    ...{ do: "describe", step: TUBE, materials: [IRON], bolts: [bolt] },
    faces: [1],
  });
  // The split parts a cylinder at its seam too, here at y = 0.
  const [outside] = begun.answer.faces.filter(({ radius }) => radius === 20);
  const added = `
splits:
  - id: ${uuid()}
    name: Windward
    faces: [${at(...outside.at)}]
    plane: { origin: { value: [0, 0, 0], unit: mm }, normal: [1, 0, 0] }
regions:
  - { id: ${uuid()}, name: Lee, faces: [${at(12, 16, 30)}, ${at(12, -16, 30)}] }
  - { id: ${uuid()}, name: Half, faces: [${at(-20, 0, 30)}] }
supports:
  - id: ${uuid()}
    name: Clamp
    region: Lee
    displacement: { x: ${zero}, y: ${zero}, z: ${zero} }
loads:
  - { id: ${uuid()}, name: Wind, region: Half, pressure: { value: 1, unit: MPa } }
`;
  const sized = begun.answer.study.replace(
    /maxSize: .*/,
    "maxSize: { value: 12, unit: mm }",
  );
  const out = join(dir, "bolt.vtu");
  const { answer, error } = await run({
    ...{ do: "solve", step: TUBE, study: sized + added, out },
    ...{ materials: undefined, bolts: undefined },
  });
  expect(error).toBeUndefined();
  expect(answer.setup.couplings).toEqual(["Bolt M28"]);
  // The pressure on half of its outside, 40 mm across and 60 mm long, comes
  // to that of its shadow.
  expect(answer.results.reactions[0].force[0] / -2400).toBeWithin(0.99, 1.01);
});

test("a study that does not fit says what is wrong, and nothing is solved", async () => {
  const text = await study(PULL);
  for (const [wrong, reason] of [
    [await study(""), 'no "regions"'],
    [text.replace("[0, 0, 5]", "[0, 0, 50]"), "Edge of the pad"],
    [text.replace("[0, 0, 2]", "[0, 0, 0]"), "normal has no direction"],
    [text.replace("[40,3,3]", "[20,3,30]"), "Edge of the pad"],
    // On the cut, so on both of its sides.
    [text.replace("[40,3,2]", "[40,3,5]"), "Pad"],
    [text.replace(/sha256: \w/, "sha256: "), "SHA-256"],
    [text.replace("region: Pad", "region: Pad\n    at: 3"), "at"],
  ])
    expect((await solveStudy(wrong, "no")).error).toContain(reason);
  const both = await run({
    ...{ do: "solve", study: text, setup, materials: [IRON, IRON] },
    out: join(dir, "no"),
  });
  expect(both.error).toContain("no setup, materials or bolts");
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
      { ...solve, setup: { ...setup, loads: [{ ...load, loadCases: ["A"] }] } },
      "load cases",
    ],
  ])
    expect((await run(job)).error).toContain(name);
});

// The bars as a space to fill: the first is shaped, the second stays solid.
const OPTIMIZED = `
optimization:
  objective: min-compliance
  volumeFraction: { value: 0.8, unit: "1" }
  maxIterations: 12
`;
const forShape = (text) =>
  text
    .replace("analysis: static", "analysis: topology-optimization")
    .replace("order: 2", "order: 1")
    .replace(/maxSize: .*/, "maxSize: { value: 2.5, unit: mm }")
    .replace("    name: Body 2\n", "    name: Body 2\n    role: keep-solid\n")
    .concat(OPTIMIZED);

const optimize = (text, out, shape) =>
  started({
    ...{ do: "optimize", study: text, out, shape },
    ...{ materials: undefined, bolts: undefined },
  });

/** The corners and the enclosed volume of a binary STL. */
function shapeIn(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const corners = [];
  for (let from = 84; from < bytes.length; from += 50)
    for (let k = 0; k < 3; k++)
      corners.push(
        [0, 4, 8].map((i) => view.getFloat32(from + 12 + 12 * k + i, true)),
      );
  let volume = 0;
  for (let i = 0; i < corners.length; i += 3) {
    const [a, b, c] = corners.slice(i, i + 3);
    volume +=
      (a[0] * (b[1] * c[2] - b[2] * c[1]) +
        a[1] * (b[2] * c[0] - b[0] * c[2]) +
        a[2] * (b[0] * c[1] - b[1] * c[0])) /
      6;
  }
  return { corners, volume };
}

test("a study's topology optimization leaves a lighter shape, which is read back", async () => {
  const [out, shape, again] = ["design.vtu", "design.stl", "again.stl"].map(
    (name) => join(dir, name),
  );
  const whole = PULL.replace(/splits:[\s\S]*?regions:/, "regions:");
  const { lines } = await optimize(await study(whole, forShape), out, shape);
  const { answer, error } = lines.at(-1);
  expect(error).toBeUndefined();
  expect(answer).toMatchObject({ ready: true, solved: true });
  const { optimization } = answer;
  expect(optimization).toMatchObject({
    settings: {
      objective: "min-compliance",
      volumeFraction: 0.8,
      maxIterations: 12,
      keepLoadsAndSupportsSolid: true,
    },
    outcome: "limit",
    iterations: 12,
    loadPathBroken: false,
    pieces: 1,
  });
  expect(answer.notes[0]).toContain("Not converged");
  expect(optimization.volumeFraction).toBeCloseTo(0.8, 2);
  // 4000 mm³ of 7e-9 t/mm³.
  expect(optimization.mass.full).toBeCloseTo(28, 3);
  expect(optimization.mass.kept / 28).toBeCloseTo(0.8, 2);
  expect(optimization.compliance).toBeGreaterThan(optimization.fullCompliance);
  const stages = lines.flatMap(({ stage }) => stage ?? []);
  expect(stages.filter((each) => each.startsWith("Optimizing:"))).toHaveLength(
    12,
  );

  const found = shapeIn(await Bun.file(shape).bytes());
  expect(found.volume).toBeGreaterThan(0.6 * 4000);
  expect(found.volume).toBeLessThan(0.95 * 4000);
  // The body kept solid has its far corners.
  for (const y of [0, 10])
    for (const z of [0, 10])
      expect(
        found.corners.some(
          (c) => Math.hypot(c[0] - 40, c[1] - y, c[2] - z) < 1e-3,
        ),
      ).toBe(true);

  const saved = parseAnalysisFile(await Bun.file(out).text());
  expect(saved.topOpt).toMatchObject({
    volumeFraction: "0.8",
    maxIterations: "12",
  });
  expect(saved.properties[1].optimizationRole).toBe("solid");
  const checked = await run({ do: "check", analysis: out, shape: again });
  expect(checked.answer.results).toBeNull();
  expect(checked.answer.optimization).toEqual(optimization);
  expect(await Bun.file(again).bytes()).toEqual(await Bun.file(shape).bytes());
});

test("each job refuses the other's study, and says which it is", async () => {
  const shaped = await study(PULL, forShape);
  const solved = await solveStudy(shaped, "no.vtu");
  expect(solved.error).toBe(
    "the study's solver.analysis is topology-optimization, and this job does static only",
  );
  const out = join(dir, "no.vtu");
  const { lines } = await optimize(await study(PULL), out, join(dir, "no.stl"));
  expect(lines.at(-1).error).toBe(
    "the study's solver.analysis is static, and this job does topology-optimization only",
  );
  expect(await Bun.file(out).exists()).toBe(false);
});

test("an optimization does not write its shape over its analysis", async () => {
  const same = join(dir, "same.vtu");
  const text = await study(PULL, forShape);
  const { lines } = await optimize(text, same, `${dir}/x/../same.vtu`);
  expect(lines.at(-1).error).toBe("the job's out and shape are the same file");
  expect(await Bun.file(same).exists()).toBe(false);
});

test("what the Optimize panel refuses is not optimized", async () => {
  const pushed = PULL.replace(`x: ${zero}`, "x: { value: 0.1, unit: mm }");
  const out = join(dir, "pushed.vtu");
  const text = await study(pushed, forShape);
  const { lines } = await optimize(text, out, join(dir, "pushed.stl"));
  const { answer } = lines.at(-1);
  expect(answer).toMatchObject({ ready: false, solved: false });
  expect(answer.checks.filter(({ ok }) => !ok)).toEqual([
    { ok: false, says: expect.stringContaining("prescribed") },
  ]);
  expect(await Bun.file(out).exists()).toBe(false);
});
