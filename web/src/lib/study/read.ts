// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Reads a study file, version 1: YAML 1.2 that study-1.schema.json describes.
// What it says beyond the schema (names, ids and references) is checked here,
// and every quantity is put in KoFEM's units. A study that is not clear is
// refused with all that is wrong in it, never completed. For its author:
// docs/formats/README.md.
//
// YAML 1.2.2: https://yaml.org/spec/1.2.2/
// JSON Schema 2020-12: https://json-schema.org/draft/2020-12

import { Validator, type OutputUnit, type Schema } from "@cfworker/json-schema";
import { isAlias, isNode, isScalar, parseDocument, visit } from "yaml";
import type { Vec3 } from "../cadFaceProperties";
import type { HostBolt } from "../hostBolts";
import type { HostMaterial } from "../embedMessages";
import schema from "./study-1.schema.json";
import { inKofemUnits, type Given } from "./units";

interface Named {
  id: string;
  name: string;
}

const DIRECTIONS = ["x", "y", "z"] as const;
type Displacement = Partial<Record<(typeof DIRECTIONS)[number], number>>;

export type StudyLoad = Named & {
  region: string;
  /** The load cases it acts in; absent in a study without load cases. */
  loadCases?: string[];
} & ({ force: Vec3 } | { moment: Vec3 } | { pressure: number });

/** Cuts the faces at these points along a plane. */
export type StudySplit = Named & {
  faces: Vec3[];
  plane: { origin: Vec3; normal: Vec3 };
};

/** What a topology optimization does with a body it may not shape. */
export type StudyRole = "keep-solid" | "keep-empty";

interface OptimizationOf<Value> {
  objective: "min-compliance" | "min-volume";
  volumeFraction?: Value;
  complianceLimit?: Value;
  stressLimit?: Value;
  filterRadius?: Value;
  maxIterations?: number;
  keepLoadsAndSupportsSolid?: boolean;
}

/** As the file gives it: what it leaves out is for the optimizer's defaults. */
export type StudyOptimization = OptimizationOf<number>;

/** A study in KoFEM's units: N, mm, MPa and t. */
export interface Study extends Named {
  geometry: { path: string; sha256: string; source?: string };
  materials: (Named & HostMaterial)[];
  bodies: (Named & {
    at: Vec3;
    material?: string;
    suppressed?: true;
    role?: StudyRole;
  })[];
  apart: [string, string][];
  bolts: (Named & HostBolt)[];
  /** Made in this order, before the regions' points are looked up. */
  splits: StudySplit[];
  regions: (Named & { faces: Vec3[] })[];
  supports: (Named & { region: string; displacement: Displacement })[];
  /** Empty, or two or more (KOF-685). */
  loadCases: Named[];
  loads: StudyLoad[];
  mesh: { maxSize: number; minSize: number; order: 1 | 2 };
  solver: {
    name: "kofem";
    analysis: "static" | "topology-optimization";
    method: "auto" | "amg" | "gauss-seidel" | "incomplete-cholesky";
  };
  /** Null in a static study. */
  optimization: StudyOptimization | null;
  /** Of other programs; it changes nothing here. */
  extensions: Record<string, unknown>;
}

type Quantity = Given<number>;
type Vector = Given<Vec3>;

/** The file as the schema lets it be. */
interface StudyFile extends Named {
  geometry: Study["geometry"];
  materials: (Named & {
    young: Quantity;
    poisson: Quantity;
    density: Quantity;
    expansion?: Quantity;
    yieldStrength?: Quantity;
  })[];
  bodies: (Named & {
    at: Vector;
    material?: string;
    suppressed?: true;
    role?: StudyRole;
  })[];
  apart?: [string, string][];
  bolts?: (Named & { from: Vector; to: Vector; radius: Quantity })[];
  splits?: (Named & {
    faces: { at: Vector }[];
    plane: { origin: Vector; normal: Vec3 };
  })[];
  regions: (Named & { faces: { at: Vector }[] })[];
  supports: (Named & {
    region: string;
    displacement: Partial<Record<(typeof DIRECTIONS)[number], Quantity>>;
  })[];
  loadCases?: Named[];
  loads: (Named & {
    region: string;
    loadCases?: string[];
    force?: Vector;
    moment?: Vector;
    pressure?: Quantity;
  })[];
  mesh: { maxSize: Quantity; minSize: Quantity; order: 1 | 2 };
  solver: Study["solver"];
  optimization?: OptimizationOf<Quantity>;
  extensions?: Record<string, unknown>;
}

function refuse(reasons: string[]): never {
  throw new Error(`The study cannot be used: ${reasons.join("; ")}`);
}

function decode(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (err) {
    if (!(err instanceof TypeError)) throw err;
    return refuse(["it is not UTF-8 text"]);
  }
}

/** The one document of the text, with nothing in it that is not plain data. */
function parseYaml(text: string): unknown {
  const document = parseDocument(text, {
    version: "1.2",
    schema: "core",
    stringKeys: true,
  });
  // One mistake in the notation makes the parser stumble again further on.
  const [wrong] = [...document.errors, ...document.warnings];
  if (wrong) refuse([wrong.message.split("\n")[0].replace(/:$/, "")]);
  const reasons: string[] = [];
  // A %YAML 1.1 line would bring back "no" as a boolean.
  if (document.directives?.yaml.version !== "1.2")
    reasons.push("it is not YAML 1.2");
  visit(document, (_, node) => {
    if (isAlias(node) || (isNode(node) && "anchor" in node && node.anchor))
      reasons.push("anchors and aliases are not allowed");
    if (isNode(node) && node.tag !== undefined && node.srcToken !== undefined)
      reasons.push(`the tag ${node.tag} is not allowed`);
    if (isScalar(node) && typeof node.value === "number") {
      const source = String(node.source);
      if (!Number.isFinite(node.value))
        reasons.push(`${source} is not a finite number`);
      else if (/^[-+]?0[0-9ox]/.test(source))
        reasons.push(
          `${source} would be read as ${node.value}: put it in quotes if it is text`,
        );
    }
  });
  if (reasons.length > 0) refuse(reasons);
  return document.toJS();
}

/** The steps of "#/loads/0/force", which JSON pointers in a URI escape. */
const steps = (pointer: string): string[] =>
  pointer
    .slice(2)
    .split("/")
    .filter((step) => step !== "")
    .map((step) =>
      decodeURIComponent(step).replaceAll("~1", "/").replaceAll("~0", "~"),
    );

/** ["loads", "0", "force"] as "loads[0].force"; none is the study itself. */
const place = (path: string[]): string =>
  path
    .map((step) => (/^\d+$/.test(step) ? `[${step}]` : `.${step}`))
    .join("")
    .replace(/^\./, "") || "the study";

function valueAt(data: unknown, path: string[]): unknown {
  return path.reduce<unknown>(
    (value, step) => (value as Record<string, unknown>)[step],
    data,
  );
}

/** What the schema says at a keyword's place, through its references. */
function schemaAt(pointer: string): unknown {
  return steps(pointer.slice(pointer.indexOf("#"))).reduce<unknown>(
    (at, step) => {
      const next = (at as Record<string, unknown>)[step];
      return step === "$ref" ? schemaAt(next as string) : next;
    },
    schema,
  );
}

const KINDS: Record<string, string> = {
  number: "a number",
  string: "text",
  array: "a list",
  object: "a group of fields",
  integer: "a whole number",
  boolean: "true or false",
};

// What a pattern of the schema asks for, by the field it is on.
const PATTERNS: Record<string, string> = {
  id: "a UUID in small letters",
  path: 'a path inside the project folder, written with "/"',
  sha256: "a SHA-256 of 64 small hexadecimal digits",
};

/** The fields a choice of the schema is between; null when it is no choice of
 *  one field each. */
function choiceOf(branches: unknown): string[] | null {
  const fields = (branches as { required?: string[] }[]).map(
    ({ required, ...more }) =>
      required?.length === 1 && Object.keys(more).length === 0
        ? required[0]
        : null,
  );
  return fields.every((field) => field !== null) ? fields : null;
}

// Errors that only say that something inside is wrong, which is listed itself.
const OUTER = new Set([
  "properties",
  "items",
  "$ref",
  "additionalProperties",
  "propertyNames",
]);

function reasonOf(
  { keyword, keywordLocation, instanceLocation, error }: OutputUnit,
  data: unknown,
): string {
  const path = steps(instanceLocation);
  const at = place(path);
  const field = path.at(-1) ?? "";
  if (keyword === "false")
    return `${place(path.slice(0, -1))} has the unknown field ${JSON.stringify(field)}`;
  if (keyword === "oneOf" || keyword === "anyOf") {
    const fields = choiceOf(schemaAt(keywordLocation));
    if (fields !== null)
      return `${at} needs ${keyword === "oneOf" ? "exactly" : "at least"} one of ${fields.join(", ")}`;
  }
  if (keyword === "required")
    return `${at} has no ${/"[^"]*"/.exec(error)?.[0] ?? error}`;
  if (keywordLocation.includes("/propertyNames/"))
    return `${place(path.slice(0, -1))}: ${JSON.stringify(field)} is no domain name in reverse, such as org.example.review`;

  const value = valueAt(data, path);
  const asked = schemaAt(keywordLocation);
  const is = `is ${JSON.stringify(value)}`;
  if (keyword === "type") {
    const quantity = (
      schemaAt(keywordLocation.replace(/type$/, "properties")) as
        Record<string, unknown> | undefined
    )?.unit;
    if (quantity) return `${at} must be { value, unit }, ${is}`;
    const text =
      asked === "string" && typeof value === "number"
        ? ": put it in quotes"
        : "";
    return `${at} must be ${KINDS[String(asked)]}, ${is}${text}`;
  }
  if (keyword === "enum")
    return `${at} must be one of ${(asked as unknown[]).map((each) => JSON.stringify(each)).join(", ")}, ${is}`;
  if (keyword === "const")
    return `${at} must be ${JSON.stringify(asked)}, ${is}`;
  if (keyword === "pattern" && field in PATTERNS)
    return `${at} must be ${PATTERNS[field]}, ${is}`;
  return `${at}: ${error}`;
}

const validator = new Validator(schema as Schema, "2020-12", false);

function checkSchema(data: unknown): StudyFile {
  const { valid, errors } = validator.validate(data);
  if (!valid) {
    const branches = errors.filter(({ keyword }) =>
      /^(one|any)Of$/.test(keyword),
    );
    const reasons = errors
      .filter(({ keyword }) => !OUTER.has(keyword))
      // The branches of a choice say less than the choice.
      .filter(
        ({ keyword, keywordLocation }) =>
          keyword !== "required" ||
          !branches.some((each) =>
            keywordLocation.startsWith(`${each.keywordLocation}/`),
          ),
      )
      .map((unit) => reasonOf(unit, data));
    refuse([...new Set(reasons)]);
  }
  return data as StudyFile;
}

const LISTS = [
  "materials",
  "bodies",
  "bolts",
  "splits",
  "regions",
  "supports",
  "loadCases",
  "loads",
] as const;

/** Every load of a study with load cases acts in some, and every case has a
 *  load. */
function checkLoadCases(
  { loadCases, loads }: StudyFile,
  refer: (at: string, name: string, to: readonly Named[]) => void,
  reasons: string[],
): void {
  loads.forEach((load, i) => {
    if (loadCases !== undefined && load.loadCases === undefined)
      reasons.push(`loads[${i}] has no "loadCases"`);
    load.loadCases?.forEach((name) =>
      refer(
        `loads[${i}].loadCases`,
        name,
        loadCases === undefined ? [] : loadCases,
      ),
    );
  });
  const loaded = new Set(loads.flatMap((load) => load.loadCases ?? []));
  for (const { name } of loadCases ?? [])
    if (!loaded.has(name)) reasons.push(`the load case "${name}" has no load`);
}

/** A topology optimization has its settings, and a static study none. */
function checkOptimization(
  { bodies, mesh, solver, optimization }: StudyFile,
  reasons: string[],
): void {
  if (solver.analysis === "static") {
    if (optimization !== undefined)
      reasons.push(
        'optimization: solver.analysis is "static", which takes none',
      );
    bodies.forEach(({ role }, i) => {
      if (role !== undefined)
        reasons.push(`bodies[${i}].role is for a topology optimization only`);
    });
    return;
  }
  bodies.forEach(({ role, suppressed }, i) => {
    if (role !== undefined && suppressed)
      reasons.push(`bodies[${i}] is suppressed, so it has no role`);
  });
  // The optimizer has one solver of its own, on linear elements.
  if (mesh.order !== 1)
    reasons.push("mesh.order must be 1 for a topology optimization");
  if (solver.method !== "auto")
    reasons.push("solver.method must be auto for a topology optimization");
  if (optimization === undefined) {
    reasons.push('the study has no "optimization", which its analysis needs');
    return;
  }
  const { objective, volumeFraction, complianceLimit, stressLimit } =
    optimization;
  if (objective === "min-compliance") {
    if (volumeFraction === undefined)
      reasons.push(
        'optimization has no "volumeFraction", which min-compliance needs',
      );
    if (complianceLimit !== undefined)
      reasons.push("optimization.complianceLimit is for min-volume only");
  } else {
    if (volumeFraction !== undefined)
      reasons.push("optimization.volumeFraction is for min-compliance only");
    if (complianceLimit === undefined && stressLimit === undefined)
      reasons.push(
        "optimization needs complianceLimit or stressLimit, or both, for min-volume",
      );
  }
}

/** What the schema cannot say: names, ids, references and sizes. */
function checkReferences(file: StudyFile): void {
  const reasons: string[] = [];
  const ids = new Set([file.id]);
  for (const key of LISTS) {
    const names = new Set<string>();
    for (const { id, name } of file[key] ?? []) {
      if (names.has(name)) reasons.push(`${key}: "${name}" is there twice`);
      if (ids.has(id)) reasons.push(`the id ${id} is there twice`);
      names.add(name);
      ids.add(id);
    }
  }
  const refer = (at: string, name: string, to: readonly Named[]) => {
    if (!to.some((each) => each.name === name))
      reasons.push(`${at}: there is no "${name}"`);
  };
  file.bodies.forEach(({ material }, i) => {
    if (material !== undefined)
      refer(`bodies[${i}].material`, material, file.materials);
  });
  file.apart?.forEach((pair, i) =>
    pair.forEach((name) => refer(`apart[${i}]`, name, file.bodies)),
  );
  for (const key of ["supports", "loads"] as const)
    file[key].forEach(({ region }, i) =>
      refer(`${key}[${i}].region`, region, file.regions),
    );
  checkLoadCases(file, refer, reasons);
  checkOptimization(file, reasons);
  file.splits?.forEach(({ plane }, i) => {
    if (plane.normal.every((value) => value === 0))
      reasons.push(`splits[${i}].plane.normal has no direction`);
  });
  const used = new Set(
    [...file.supports, ...file.loads].map(({ region }) => region),
  );
  for (const { name } of file.regions)
    if (!used.has(name)) reasons.push(`the region "${name}" is not used`);
  const { minSize, maxSize } = file.mesh;
  if (inKofemUnits("size", minSize) > inKofemUnits("size", maxSize))
    reasons.push("mesh: minSize is larger than maxSize");
  if (reasons.length > 0) refuse(reasons);
}

function vector(quantity: "point" | "force" | "moment", given: Vector): Vec3 {
  const [x, y, z] = given.value.map((value) =>
    inKofemUnits(quantity, { value, unit: given.unit }),
  );
  return [x, y, z];
}

function loadOf(load: StudyFile["loads"][number]): StudyLoad {
  const { id, name, region, loadCases, force, moment, pressure } = load;
  const base = { id, name, region, ...(loadCases && { loadCases }) };
  if (force) return { ...base, force: vector("force", force) };
  if (moment) return { ...base, moment: vector("moment", moment) };
  if (pressure)
    return { ...base, pressure: inKofemUnits("pressure", pressure) };
  throw new Error(`the load ${name} has no force, moment or pressure`);
}

function optimizationOf({
  volumeFraction,
  complianceLimit,
  stressLimit,
  filterRadius,
  ...settings
}: NonNullable<StudyFile["optimization"]>): StudyOptimization {
  return {
    ...settings,
    ...(volumeFraction && {
      volumeFraction: inKofemUnits("fraction", volumeFraction),
    }),
    ...(complianceLimit && {
      complianceLimit: inKofemUnits("energy", complianceLimit),
    }),
    ...(stressLimit && { stressLimit: inKofemUnits("stress", stressLimit) }),
    ...(filterRadius && { filterRadius: inKofemUnits("size", filterRadius) }),
  };
}

/**
 * Reads a study file.
 *
 * Throws an error that names every place where it is wrong.
 */
export function readStudy(bytes: Uint8Array): Study {
  const file = checkSchema(parseYaml(decode(bytes)));
  checkReferences(file);
  const { apart = [], bolts = [], splits = [] } = file;
  const { loadCases = [], extensions = {} } = file;
  return {
    id: file.id,
    name: file.name,
    geometry: file.geometry,
    materials: file.materials.map(
      ({ id, name, young, poisson, density, expansion, yieldStrength }) => ({
        id,
        name,
        young: inKofemUnits("stress", young),
        poisson: inKofemUnits("ratio", poisson),
        density: inKofemUnits("density", density),
        ...(expansion && { expansion: inKofemUnits("expansion", expansion) }),
        ...(yieldStrength && {
          yieldStrength: inKofemUnits("stress", yieldStrength),
        }),
      }),
    ),
    bodies: file.bodies.map((body) => ({
      ...body,
      at: vector("point", body.at),
    })),
    apart,
    bolts: bolts.map(({ id, name, from, to, radius }) => ({
      id,
      name,
      from: vector("point", from),
      to: vector("point", to),
      radius: inKofemUnits("size", radius),
    })),
    splits: splits.map(({ id, name, faces, plane }) => ({
      id,
      name,
      faces: faces.map(({ at }) => vector("point", at)),
      plane: { origin: vector("point", plane.origin), normal: plane.normal },
    })),
    regions: file.regions.map(({ id, name, faces }) => ({
      id,
      name,
      faces: faces.map(({ at }) => vector("point", at)),
    })),
    supports: file.supports.map(({ id, name, region, displacement }) => ({
      id,
      name,
      region,
      displacement: Object.fromEntries(
        DIRECTIONS.flatMap((direction) => {
          const given = displacement[direction];
          return given ? [[direction, inKofemUnits("length", given)]] : [];
        }),
      ),
    })),
    loadCases,
    loads: file.loads.map(loadOf),
    mesh: {
      maxSize: inKofemUnits("size", file.mesh.maxSize),
      minSize: inKofemUnits("size", file.mesh.minSize),
      order: file.mesh.order,
    },
    solver: file.solver,
    optimization: file.optimization ? optimizationOf(file.optimization) : null,
    extensions,
  };
}
