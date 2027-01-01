// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Reading a study file (docs/formats): what it means in KoFEM's units, and
// what is refused, with a reason that names the place.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { pointOnFace, resolveFaceAt } from "../../src/lib/faceAtPoint";
import { locateStudy } from "../../src/lib/study/locate";
import { readStudy } from "../../src/lib/study/read";
import { UNITS } from "../../src/lib/study/units";
import schema from "../../src/lib/study/study-1.schema.json";

const file = (name: string) =>
  readFileSync(
    new URL(
      `../../../examples/gallery/site/${name}.study.yaml`,
      import.meta.url,
    ),
    "utf8",
  );
const BEAM = file("cantilever-beam");
const read = (text: string) => readStudy(new TextEncoder().encode(text));

/** The beam's study with one passage changed. */
function changed(from: string, to: string): string {
  if (!BEAM.includes(from)) throw new Error(`the study has no "${from}"`);
  return BEAM.replace(from, to);
}

describe("a study file", () => {
  test("is read in N, mm, MPa and t", () => {
    const study = read(BEAM);
    expect(study.materials).toEqual([
      {
        id: "0c0a7a0e-3a86-4a55-8f0b-5a6b7d9f2c01",
        name: "Steel",
        young: 210000,
        poisson: 0.3,
        density: 7.85e-9,
      },
    ]);
    expect(study.supports[0].displacement).toEqual({ x: 0, y: 0, z: 0 });
    expect(study.loads[0]).toMatchObject({
      name: "Tip load",
      region: "Loaded end",
      force: [0, -10000, 0],
    });
    expect(study.mesh).toEqual({ maxSize: 25, minSize: 2.5, order: 2 });
    expect(study.solver).toEqual({
      name: "kofem",
      analysis: "static",
      method: "amg",
    });
  });

  test("keeps what is under extensions", () => {
    const extensions = `extensions:
  org.example.review:
    ticket: ENG-12
`;
    expect(read(BEAM + extensions).extensions).toEqual({
      "org.example.review": { ticket: "ENG-12" },
    });
  });

  test("leaves a direction it does not name free", () => {
    const { supports } = read(file("plate-with-hole"));
    expect(supports.map(({ displacement }) => displacement)).toEqual([
      { x: 0 },
      { y: 0 },
      { z: 0 },
    ]);
  });

  test("converts every unit the schema allows, and no other", () => {
    for (const [quantity, units] of Object.entries(UNITS)) {
      const { properties } =
        schema.$defs[
          quantity as keyof typeof UNITS & keyof typeof schema.$defs
        ];
      expect(Object.keys(units).sort()).toEqual(
        [...properties.unit.enum].sort(),
      );
    }
  });
});

describe("a study's splits", () => {
  const SPLITS = `splits:
  - id: 27f5b0a9-4c63-4d1e-8e72-5b9a1c3d7f0a
    name: Edge of the pad
    faces:
      - at: { value: [5, 2, 1], unit: cm }
    plane:
      origin: { value: [4, 0, 0], unit: cm }
      normal: [1, 0, 1]
`;
  const withSplits = (splits: string) =>
    changed("\nregions:\n", `\n${splits}\nregions:\n`);

  test("are none in a study without them", () => {
    expect(read(BEAM).splits).toEqual([]);
  });

  test("are read in mm, with any direction", () => {
    expect(read(withSplits(SPLITS)).splits).toEqual([
      {
        id: "27f5b0a9-4c63-4d1e-8e72-5b9a1c3d7f0a",
        name: "Edge of the pad",
        faces: [[50, 20, 10]],
        plane: { origin: [40, 0, 0], normal: [1, 0, 1] },
      },
    ]);
  });

  test("need a plane with a direction", () => {
    expect(() =>
      read(withSplits(SPLITS.replace("[1, 0, 1]", "[0, 0, 0]"))),
    ).toThrow("splits[0].plane.normal has no direction");
    expect(() =>
      read(withSplits(SPLITS.replace(/ {4}plane:[\s\S]*/, ""))),
    ).toThrow('splits[0] has no "plane"');
  });
});

// KOF-685: the beam's load in two cases, with a second load in one of them.
const CASES = `loadCases:
  - id: 27f5b0a9-4c63-4d1e-8e72-5b9a1c3d7f07
    name: Lifting
  - id: 27f5b0a9-4c63-4d1e-8e72-5b9a1c3d7f08
    name: Pushing
`;
const SIDE = `  - id: 27f5b0a9-4c63-4d1e-8e72-5b9a1c3d7f09
    name: Side load
    region: Loaded end
    force: { value: [0, 0, 5], unit: kN }
`;
const TIP = "force: { value: [0, -10, 0], unit: kN }\n";

/** The beam's study with load cases, and these cases for each load. */
const withCases = (tip: string, side: string, cases = CASES) =>
  changed("\nloads:\n", `\n${cases}\nloads:\n`).replace(
    TIP,
    `${TIP}${tip}${SIDE}${side}`,
  );
const acts = (...names: string[]) => `    loadCases: [${names.join(", ")}]\n`;

describe("a study's load cases", () => {
  test("are none in a study without them", () => {
    const { loadCases, loads } = read(BEAM);
    expect(loadCases).toEqual([]);
    expect(loads[0]).not.toHaveProperty("loadCases");
  });

  test("are read with the loads that act in them", () => {
    const { loadCases, loads } = read(
      withCases(acts("Lifting", "Pushing"), acts("Pushing")),
    );
    expect(loadCases.map(({ name }) => name)).toEqual(["Lifting", "Pushing"]);
    expect(loads.map((load) => load.loadCases)).toEqual([
      ["Lifting", "Pushing"],
      ["Pushing"],
    ]);
  });

  test.each([
    [
      "a load names none",
      withCases(acts("Lifting", "Pushing"), ""),
      'loads[1] has no "loadCases"',
    ],
    [
      "a load names an unknown one",
      withCases(acts("Lifting", "Pushing"), acts("Pulling")),
      'loads[1].loadCases: there is no "Pulling"',
    ],
    [
      "one has no load",
      withCases(acts("Lifting"), acts("Lifting")),
      'the load case "Pushing" has no load',
    ],
    [
      "loads name them and the study does not",
      withCases(acts("Lifting"), acts("Lifting"), ""),
      'loads[0].loadCases: there is no "Lifting"',
    ],
    [
      "two have one name",
      withCases(
        acts("Lifting"),
        acts("Lifting"),
        CASES.replace("Pushing", "Lifting"),
      ),
      'loadCases: "Lifting" is there twice',
    ],
  ])("are refused where %s", (_, text, reason) => {
    expect(() => read(text)).toThrow(reason);
  });
});

// The beam as the space a lighter one is looked for in.
const optimized = (
  settings: string,
  { order = 1, method = "auto", role = "" } = {},
) =>
  changed("analysis: static", "analysis: topology-optimization")
    .replace("method: amg", `method: ${method}`)
    .replace("order: 2", `order: ${order}`)
    .replace("    material: Steel\n", `    material: Steel\n${role}`)
    .concat(settings);
const STIFFEST = `
optimization:
  objective: min-compliance
  volumeFraction: { value: 0.3, unit: "1" }
`;

describe("a study's topology optimization", () => {
  test("is none in a static study", () => {
    expect(read(BEAM).optimization).toBeNull();
  });

  test("is read as it is given, and nothing is filled in", () => {
    const { solver, optimization } = read(optimized(STIFFEST));
    expect(solver.analysis).toBe("topology-optimization");
    expect(optimization).toEqual({
      objective: "min-compliance",
      volumeFraction: 0.3,
    });
  });

  test("is read in N, mm and MPa", () => {
    const settings = `
optimization:
  objective: min-volume
  complianceLimit: { value: 2, unit: N*m }
  stressLimit: { value: 0.1, unit: GPa }
  filterRadius: { value: 4, unit: cm }
  maxIterations: 60
  keepLoadsAndSupportsSolid: false
`;
    expect(read(optimized(settings)).optimization).toEqual({
      objective: "min-volume",
      complianceLimit: 2000,
      stressLimit: 100,
      filterRadius: 40,
      maxIterations: 60,
      keepLoadsAndSupportsSolid: false,
    });
  });

  test("can keep a body solid or empty", () => {
    const text = optimized(STIFFEST, { role: "    role: keep-solid\n" });
    expect(read(text).bodies[0].role).toBe("keep-solid");
  });

  const minVolume = "\noptimization:\n  objective: min-volume\n";
  test.each([
    [
      "without its settings",
      optimized(""),
      'the study has no "optimization", which its analysis needs',
    ],
    [
      "in a static study",
      BEAM + STIFFEST,
      'optimization: solver.analysis is "static", which takes none',
    ],
    [
      "without the material to keep",
      optimized("\noptimization:\n  objective: min-compliance\n"),
      'optimization has no "volumeFraction", which min-compliance needs',
    ],
    [
      "with a limit its objective does not take",
      optimized(`${STIFFEST}  complianceLimit: { value: 2, unit: N*mm }\n`),
      "optimization.complianceLimit is for min-volume only",
    ],
    [
      "without a limit to make it lighter to",
      optimized(minVolume),
      "optimization needs complianceLimit or stressLimit, or both, for min-volume",
    ],
    [
      "with a fraction its objective does not take",
      optimized(
        `${minVolume}  stressLimit: { value: 9, unit: MPa }\n  volumeFraction: { value: 0.3, unit: "1" }\n`,
      ),
      "optimization.volumeFraction is for min-compliance only",
    ],
    [
      "that keeps all of it",
      optimized(STIFFEST.replace("0.3", "1")),
      "optimization.volumeFraction.value",
    ],
    [
      "with half an iteration",
      optimized(`${STIFFEST}  maxIterations: 2.5\n`),
      "optimization.maxIterations must be a whole number, is 2.5",
    ],
    [
      "on quadratic elements",
      optimized(STIFFEST, { order: 2 }),
      "mesh.order must be 1 for a topology optimization",
    ],
    [
      "with a method of the static solve",
      optimized(STIFFEST, { method: "amg" }),
      "solver.method must be auto for a topology optimization",
    ],
    [
      "without which a body has no role",
      changed(
        "    material: Steel\n",
        "    material: Steel\n    role: keep-solid\n",
      ),
      "bodies[0].role is for a topology optimization only",
    ],
    [
      "with a role for a body that is left out",
      optimized(STIFFEST, {
        role: "    suppressed: true\n    role: keep-empty\n",
      }),
      "bodies[0] is suppressed, so it has no role",
    ],
  ])("is refused %s", (_, text, reason) => {
    expect(() => read(text)).toThrow(reason);
  });
});

describe("a study is refused", () => {
  const refused: [string, string, RegExp][] = [
    [
      "for a field nobody knows",
      changed("force: {", "presure: {"),
      /loads\[0\].*unknown field "presure"/,
    ],
    [
      "for a value without a unit",
      changed("young: { value: 210, unit: GPa }", "young: 210000"),
      /materials\[0\]\.young must be \{ value, unit \}/,
    ],
    [
      "for a unit of another quantity",
      changed("unit: GPa", "unit: kN"),
      /materials\[0\]\.young\.unit must be one of "Pa".*is "kN"/,
    ],
    [
      "for a number written as text",
      changed("value: 210,", 'value: "210",'),
      /materials\[0\]\.young\.value must be a number, is "210"/,
    ],
    [
      "for a newer version",
      changed("version: 1", "version: 2"),
      /version must be 1, is 2/,
    ],
    [
      "for a key used twice",
      changed("format: kofem-study", "format: kofem-study\nname: Other"),
      /unique/i,
    ],
    [
      "for an anchor",
      changed("name: Steel", "name: &steel Steel"),
      /anchors and aliases/,
    ],
    ["for a tag", changed("name: Steel", "name: !material Steel"), /tag/i],
    [
      "for a tag of YAML's own",
      changed("value: 210,", 'value: !!float "210",'),
      /tag/i,
    ],
    ["for YAML 1.1", `%YAML 1.1\n---\n${BEAM}`, /not YAML 1\.2/],
    ["for a second document", `${BEAM}---\nformat: kofem-study\n`, /document/i],
    [
      "for a number that is not finite",
      changed("value: 210,", "value: .inf,"),
      /finite/,
    ],
    [
      "for a number with a leading zero, which may be meant as text",
      `${BEAM}extensions:\n  org.example: { ticket: 012 }\n`,
      /012.*quotes/,
    ],
    [
      "for a hash that reads as a number",
      changed(/sha256: \w+/.exec(BEAM)?.[0] ?? "", `sha256: ${"1".repeat(64)}`),
      /geometry\.sha256 must be text.*quotes/,
    ],
    [
      "for a merge key, as the unknown field it is",
      changed("name: Beam\n", "name: Beam\n    <<: { material: Steel }\n"),
      /bodies\[0\] has the unknown field "<<"/,
    ],
    [
      "for a field that is missing",
      changed("  order: 2\n", ""),
      /mesh has no "order"/,
    ],
    [
      "for an id that is no UUID",
      changed("id: 5b0f3a52", "id: beam"),
      /id must be a UUID/,
    ],
    [
      "for a number too large to convert",
      changed("value: 210,", "value: 1e308,"),
      /1e\+308 GPa cannot be written in KoFEM's units/,
    ],
    [
      "for a number so small that it would become zero",
      changed("value: 210, unit: GPa", "value: 1e-320, unit: Pa"),
      /1e-320 Pa cannot be written in KoFEM's units/,
    ],
    [
      "for a body with neither a material nor suppressed",
      changed("    material: Steel\n", ""),
      /bodies\[0\] needs at least one of material, suppressed/,
    ],
    [
      "for a region that is not defined",
      changed("region: Loaded end", "region: Free end"),
      /loads\[0\]\.region.*"Free end"/,
    ],
    [
      "for a region nobody uses",
      changed("region: Loaded end", "region: Clamped end"),
      /"Loaded end".*not used/,
    ],
    [
      "for a material that is not defined",
      changed("material: Steel", "material: Aluminium"),
      /bodies\[0\]\.material.*"Aluminium"/,
    ],
    [
      "for a name used twice",
      changed("name: Loaded end", "name: Clamped end"),
      /regions.*"Clamped end".*twice/,
    ],
    [
      "for an id used twice",
      changed(
        "27f5b0a9-4c63-4d1e-8e72-5b9a1c3d7f06",
        "e81c6d34-f09a-4e7b-93d5-4a0f2b8c6e05",
      ),
      /e81c6d34.*twice/,
    ],
    [
      "for two kinds of load in one",
      changed(
        "unit: kN }",
        "unit: kN }\n    pressure: { value: 1, unit: MPa }",
      ),
      /loads\[0\].*one of force, moment, pressure/,
    ],
    [
      "for a smallest element above the largest",
      changed("value: 2.5, unit: mm", "value: 2.5, unit: m"),
      /minSize/,
    ],
    ...["/etc/passwd", "../other.step", "C:/part.step", "a\\\\b.step"].map(
      (path): [string, string, RegExp] => [
        `for the path ${path}`,
        changed("path: cantilever-beam.step", `path: "${path}"`),
        /geometry\.path must be a path inside the project folder/,
      ],
    ),
    [
      "for a web address as the path",
      changed(
        "path: cantilever-beam.step",
        "path: https://example.org/part.step",
      ),
      /geometry\.path must be a path inside the project folder/,
    ],
    [
      "for an extension without a domain name",
      `${BEAM}extensions:\n  review: 1\n`,
      /extensions: "review" is no domain name in reverse/,
    ],
  ];
  test.each(refused)("%s", (_, text, reason) => {
    expect(() => read(text)).toThrow(reason);
  });

  test("when it is not UTF-8", () => {
    const bytes = new TextEncoder().encode(BEAM);
    bytes[bytes.length - 3] = 0xff;
    expect(() => readStudy(bytes)).toThrow(/UTF-8/);
  });
});

// A box of 1000 × 100 × 100 mm as the display tessellation shows it: face 1 is
// x = 0, face 2 is x = 1000, face 3 is y = 0; one body.
const corner = (x: number, y: number, z: number): [number, number, number] => [
  x,
  y,
  z,
];
const box = {
  points: [
    corner(0, 0, 0),
    corner(0, 100, 0),
    corner(0, 100, 100),
    corner(0, 0, 100),
    corner(1000, 0, 0),
    corner(1000, 100, 0),
    corner(1000, 100, 100),
    corner(1000, 0, 100),
  ],
  triangles: [
    corner(0, 1, 2),
    corner(0, 2, 3),
    corner(4, 5, 6),
    corner(4, 6, 7),
    corner(0, 4, 7),
    corner(0, 7, 3),
  ],
  faceIds: [1, 1, 2, 2, 3, 3],
  bodyIds: [1, 1, 1, 1, 1, 1],
};

describe("the faces of a study", () => {
  test("are those its points lie on", () => {
    const { bodies, regions } = locateStudy(read(BEAM), box);
    expect([...bodies]).toEqual([["Beam", 1]]);
    expect([...regions]).toEqual([
      ["Clamped end", [1]],
      ["Loaded end", [2]],
    ]);
  });

  test("are found for any name", () => {
    const study = read(BEAM.replaceAll("Loaded end", "__proto__"));
    expect(locateStudy(study, box).regions.get("__proto__")).toEqual([2]);
  });

  test("have a point each that names them", () => {
    for (const face of [1, 2, 3]) {
      const point = pointOnFace(box, face);
      if (!point) throw new Error(`face ${face} has no point`);
      expect(resolveFaceAt(box, point)).toBe(face);
    }
  });

  test("too narrow for a point of their own have none", () => {
    // A strip of 0.1 mm beside x = 1000, within the tolerance of its edge.
    const strip = {
      ...box,
      points: [...box.points, corner(1000.1, 100, 0), corner(1000.1, 100, 100)],
      triangles: [...box.triangles, corner(5, 8, 9), corner(5, 9, 6)],
      faceIds: [...box.faceIds, 4, 4],
      bodyIds: [...box.bodyIds, 1, 1],
    };
    expect(pointOnFace(strip, 4)).toBeNull();
  });

  test("a point on an edge is refused, naming its region", () => {
    const study = read(
      changed("[1000, 50, 50], unit: mm", "[1000, 0, 50], unit: mm"),
    );
    expect(() => locateStudy(study, box)).toThrow(
      /Loaded end.*exactly one CAD face.*faces \[2, 3\]/s,
    );
  });

  test("a face given twice in one region is refused", () => {
    const point = "      - at: { value: [1000, 50, 50], unit: mm }\n";
    const study = read(
      changed(point, point + point.replace("50, 50", "40, 40")),
    );
    expect(() => locateStudy(study, box)).toThrow(/Loaded end.*face 2.*twice/);
  });

  test("a body the study does not list is refused", () => {
    const two = { ...box, bodyIds: [1, 1, 1, 1, 2, 2] };
    expect(() => locateStudy(read(BEAM), two)).toThrow(/body 2/);
  });

  test("a point on a face two bodies share names neither", () => {
    const shared = {
      ...box,
      triangles: [...box.triangles, corner(0, 1, 2)],
      faceIds: [...box.faceIds, 1],
      bodyIds: [...box.bodyIds, 2],
    };
    expect(() => locateStudy(read(BEAM), shared)).toThrow(/Beam.*bodies 1, 2/);
  });
});
