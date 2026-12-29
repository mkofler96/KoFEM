// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A static case as a job (headless/main) describes it, on the CAD faces of the
// open part: read, put on the model and, from an analysis, written back.

import type { Vec3 } from "../lib/cadFaceProperties";
import { selectionName } from "../lib/facePick";
import { loadComponents, loadKind } from "../store/boundaryGroups";
import { useModelStore, type ModelState } from "../store/modelStore";

const DIRECTIONS = ["x", "y", "z"] as const;
type Direction = (typeof DIRECTIONS)[number];

interface OnFaces {
  name: string;
  /** CAD face numbers, as `describe` lists them. */
  faces: number[];
}

export type CaseLoad = OnFaces &
  /** N, N·mm and MPa; a positive pressure pushes on the face. */
  ({ force: Vec3 } | { moment: Vec3 } | { pressure: number });

export interface StaticSetup {
  /** Bodies left out of the analysis. */
  suppressed: number[];
  /** Pairs of bodies that touch without being joined. */
  apart: [number, number][];
  /** mm; null takes what KoFEM suggests for the part. */
  maxSize: number | null;
  minSize: number | null;
  order: 1 | 2;
  supports: (OnFaces & { directions: Direction[] })[];
  loads: CaseLoad[];
}

function fail(what: string): never {
  throw new Error(`the setup is not valid: ${what}`);
}

const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

function record(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    fail(`${what} is not an object`);
  return value as Record<string, unknown>;
}

function list<T>(value: unknown, what: string, read: (each: unknown) => T) {
  if (!Array.isArray(value)) fail(`${what} is not a list`);
  return value.map(read);
}

const id = (value: unknown): number =>
  Number.isInteger(value) && (value as number) > 0
    ? (value as number)
    : fail(`${JSON.stringify(value)} is not a body or face number`);

function vector(value: unknown, what: string): Vec3 {
  const numbers = list(value, what, (each) =>
    isNumber(each) ? each : fail(`${what} holds ${JSON.stringify(each)}`),
  );
  if (numbers.length !== 3) fail(`${what} is not three numbers`);
  return numbers as Vec3;
}

function size(value: unknown, what: string): number | null {
  if (value === null) return null;
  return isNumber(value) && value >= 0
    ? value
    : fail(`${what} is ${JSON.stringify(value)}`);
}

function onFaces(sent: Record<string, unknown>): OnFaces {
  const { name } = sent;
  if (typeof name !== "string" || name.trim() === "")
    fail("a support or load has no name");
  const faces = list(sent.faces, `the faces of ${name}`, id);
  if (faces.length === 0) fail(`${name} has no faces`);
  return { name, faces };
}

function load(value: unknown): CaseLoad {
  const sent = record(value, "a load");
  const base = onFaces(sent);
  const given = ["force", "moment", "pressure"].filter(
    (kind) => sent[kind] !== undefined,
  );
  if (given.length !== 1)
    fail(`${base.name} needs one of force, moment and pressure`);
  if (given[0] === "force")
    return { ...base, force: vector(sent.force, `the force of ${base.name}`) };
  if (given[0] === "moment")
    return {
      ...base,
      moment: vector(sent.moment, `the moment of ${base.name}`),
    };
  return isNumber(sent.pressure)
    ? { ...base, pressure: sent.pressure }
    : fail(`the pressure of ${base.name} is no number`);
}

export function parseSetup(value: unknown): StaticSetup {
  const sent = record(value, "it");
  const { order } = sent;
  if (order !== 1 && order !== 2) fail("the element order is 1 or 2");
  return {
    suppressed: list(sent.suppressed, "suppressed", id),
    apart: list(sent.apart, "apart", (pair) => {
      const [a, b, ...more] = list(pair, "a pair of bodies", id);
      if (b === undefined || more.length > 0) fail("a pair is two bodies");
      return [a, b];
    }),
    maxSize: size(sent.maxSize, "the largest element size"),
    minSize: size(sent.minSize, "the smallest element size"),
    order,
    supports: list(sent.supports, "supports", (each) => {
      const support = record(each, "a support");
      const directions = list(support.directions, "directions", (direction) =>
        DIRECTIONS.includes(direction as Direction)
          ? (direction as Direction)
          : fail(`${JSON.stringify(direction)} is no direction`),
      );
      return { ...onFaces(support), directions };
    }),
    loads: list(sent.loads, "loads", load),
  };
}

const DEGREES = ["Ux", "Uy", "Uz", "Rx", "Ry", "Rz"];

const store = () => useModelStore.getState();

/** What the mesh depends on; before meshing. */
export function prepareMesh(setup: StaticSetup): void {
  for (const body of setup.suppressed) store().setBodySuppressed(body, true);
  for (const [a, b] of setup.apart) {
    const { interfaces } = store();
    if (interfaces === null) throw new Error("the part names no interfaces");
    const between = interfaces.find(
      ({ bodyA, bodyB }) =>
        (bodyA === a && bodyB === b) || (bodyA === b && bodyB === a),
    );
    if (!between) throw new Error(`bodies ${a} and ${b} do not touch`);
    store().removeInterface(between.id);
  }
  if (setup.maxSize !== null) store().setMaxElementSize(String(setup.maxSize));
  if (setup.minSize !== null) store().setMinElementSize(String(setup.minSize));
  store().setElementOrder(setup.order);
}

/** The whole CAD faces as the app picks them on the mesh. */
function picksOn({ name, faces }: OnFaces) {
  const { surfaceTriangles, surfaceFaceIds, elements } = store();
  if (!surfaceTriangles || !surfaceFaceIds)
    throw new Error("the mesh does not say which CAD faces it is on");
  const meshed = new Set(elements.flatMap(({ nodeIds }) => nodeIds));
  return faces.map((cadFaceId, index) => {
    const nodeIds = [
      ...new Set(
        surfaceTriangles
          .filter((_, at) => surfaceFaceIds[at] === cadFaceId)
          .flat(),
      ),
    ]
      .filter((node) => meshed.has(node))
      .sort((a, b) => a - b);
    if (nodeIds.length === 0)
      throw new Error(
        `${name}: CAD face ${cadFaceId} is on no body of the analysis`,
      );
    const pick = { nodeIds, cadFaceId };
    return {
      ...pick,
      geometry: "face" as const,
      label: selectionName("face", pick, index + 1),
    };
  });
}

/** The supports and loads; once there is a mesh. */
export function applyCase({ supports, loads }: StaticSetup): void {
  for (const support of supports) {
    const dofs = support.directions.map((each) => DIRECTIONS.indexOf(each));
    store().createBcGroup(
      picksOn(support),
      dofs,
      dofs.map(() => 0),
    );
    const groups = store().bcGroups;
    store().renameBcGroup(groups[groups.length - 1].id, support.name);
  }
  for (const each of loads) {
    const picks = picksOn(each);
    if ("pressure" in each)
      store().createLoadGroup(picks, 0, each.pressure, "pressure");
    else if ("force" in each)
      store().createLoadGroup(picks, 0, 0, "force", each.force);
    else store().createLoadGroup(picks, 3, 0, "moment", each.moment);
    const groups = store().loadGroups;
    store().renameLoadGroup(groups[groups.length - 1].id, each.name);
  }
}

/** The supports and loads the model has, however they were made. */
export function describeCase(
  model: Pick<
    ModelState,
    | "bcGroups"
    | "loadGroups"
    | "couplingGroups"
    | "properties"
    | "elementOrder"
    | "maxElementSize"
    | "minElementSize"
  >,
) {
  const faces = (group: { faces: { cadFaceId?: number; label: string }[] }) =>
    group.faces.map(({ cadFaceId, label }) => cadFaceId ?? label);
  return {
    suppressed: model.properties
      .filter(({ suppressed }) => suppressed)
      .map((property) => property.id),
    maxSize: Number(model.maxElementSize),
    minSize: Number(model.minElementSize),
    order: model.elementOrder,
    supports: model.bcGroups.map((group) => ({
      name: group.name,
      faces: faces(group),
      degrees: group.dofs.map((dof) => DEGREES[dof]),
    })),
    loads: model.loadGroups.map((group) => {
      const kind = loadKind(group);
      return {
        name: group.name,
        faces: faces(group),
        [kind]: kind === "pressure" ? group.totalForce : loadComponents(group),
      };
    }),
    couplings: model.couplingGroups.map(({ name }) => name),
  };
}
