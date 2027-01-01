// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A static case as a job (headless/main) describes it, on the CAD faces of the
// open part: read, put on the model and, from an analysis, written back.

import type { Vec3 } from "../lib/cadFaceProperties";
import {
  isNumber,
  list,
  nameOf,
  onlyKnown,
  record,
  vector,
} from "../lib/checkedValues";
import { selectionName } from "../lib/facePick";
import { casesOfLoad } from "../lib/loadCases";
import { loadComponents, loadKind } from "../store/boundaryGroups";
import { useModelStore, type ModelState } from "../store/modelStore";
import { boxes, short } from "./boxes";

const DIRECTIONS = ["x", "y", "z"] as const;
type Direction = (typeof DIRECTIONS)[number];

/** What of a CAD face is within a box along the axes, in mm. */
export interface FacePart {
  face: number;
  from: Vec3;
  to: Vec3;
}

/** A CAD face by its number, as `describe` lists them, or a part of one. */
export type PickedFace = number | FacePart;

interface OnFaces<Face> {
  name: string;
  faces: Face[];
}

export type CaseLoad<Face = number> = OnFaces<Face> &
  /** N, N·mm and MPa; a positive pressure pushes on the face. */
  ({ force: Vec3 } | { moment: Vec3 } | { pressure: number }) & {
    /** The load cases it acts in, of a setup that has them. */
    loadCases?: string[];
  };

/** On whole CAD faces; what a job sends may have parts of them (faceParts). */
export interface StaticSetup<Face = number> {
  /** Bodies left out of the analysis. */
  suppressed: number[];
  /** Pairs of bodies that touch without being joined. */
  apart: [number, number][];
  /** mm; null takes what KoFEM suggests for the part. */
  maxSize: number | null;
  minSize: number | null;
  order: 1 | 2;
  /** mm; a direction left out is free. */
  supports: (OnFaces<Face> & {
    displacement: Partial<Record<Direction, number>>;
  })[];
  /** Sets of loads that act one at a time (KOF-685): none, or two or more. */
  loadCases: string[];
  loads: CaseLoad<Face>[];
}

function fail(what: string): never {
  throw new Error(what);
}

const id = (value: unknown): number =>
  Number.isInteger(value) && (value as number) > 0
    ? (value as number)
    : fail(`${JSON.stringify(value)} is not a body or face number`);

function size(value: unknown, what: string): number | null {
  if (value === null) return null;
  return isNumber(value) && value >= 0
    ? value
    : fail(`${what} is ${JSON.stringify(value)}`);
}

function pickedFace(value: unknown, name: string): PickedFace {
  if (typeof value !== "object") return id(value);
  const sent = record(value, `a face of ${name}`);
  onlyKnown(sent, `a face of ${name}`, ["face", "from", "to"]);
  const face = id(sent.face);
  const from = vector(sent.from, `the box of ${name} on face ${face}`);
  const to = vector(sent.to, `the box of ${name} on face ${face}`);
  if (from.some((low, axis) => low > to[axis]))
    fail(`the box of ${name} on face ${face} ends before it starts`);
  return { face, from, to };
}

function onFaces(sent: Record<string, unknown>): OnFaces<PickedFace> {
  const name = nameOf(sent, "a support or load");
  const faces = list(sent.faces, `the faces of ${name}`, (each) =>
    pickedFace(each, name),
  );
  if (faces.length === 0) fail(`${name} has no faces`);
  return { name, faces };
}

function loadCases(value: unknown): string[] {
  // A setup without them has the one case of all its loads.
  if (value === undefined) return [];
  const names = list(value, "the setup's load cases", (name) =>
    nameOf({ name }, "a load case"),
  );
  if (names.length < 2) fail("load cases are two or more");
  if (new Set(names).size !== names.length)
    fail("a load case's name is there twice");
  return names;
}

function casesOf(value: unknown, load: string, cases: string[]): string[] {
  const names = list(value, `the load cases of ${load}`, (name) =>
    cases.includes(name as string)
      ? (name as string)
      : fail(`${load}: there is no load case ${JSON.stringify(name)}`),
  );
  return names.length > 0 ? names : fail(`${load} acts in no load case`);
}

const KINDS = ["force", "moment", "pressure"];

function load(value: unknown, cases: string[]): CaseLoad<PickedFace> {
  const sent = record(value, "a load");
  const on = onFaces(sent);
  onlyKnown(sent, on.name, ["name", "faces", "loadCases", ...KINDS]);
  if (cases.length === 0 && sent.loadCases !== undefined)
    fail(`${on.name} names load cases, of which the setup has none`);
  const base =
    cases.length === 0
      ? on
      : { ...on, loadCases: casesOf(sent.loadCases, on.name, cases) };
  const given = KINDS.filter((kind) => sent[kind] !== undefined);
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

export function parseSetup(value: unknown): StaticSetup<PickedFace> {
  const sent = record(value, "the setup");
  onlyKnown(sent, "the setup", [
    ...["suppressed", "apart", "maxSize", "minSize", "order"],
    ...["supports", "loadCases", "loads"],
  ]);
  const { order } = sent;
  if (order !== 1 && order !== 2) fail("the element order is 1 or 2");
  const cases = loadCases(sent.loadCases);
  return {
    suppressed: list(sent.suppressed, "the setup's suppressed", id),
    apart: list(sent.apart, "the setup's apart", (pair) => {
      const [a, b, ...more] = list(pair, "a pair of bodies", id);
      if (b === undefined || more.length > 0) fail("a pair is two bodies");
      return [a, b];
    }),
    maxSize: size(sent.maxSize, "the largest element size"),
    minSize: size(sent.minSize, "the smallest element size"),
    order,
    supports: list(sent.supports, "the setup's supports", (each) => {
      const support = record(each, "a support");
      const directions = list(
        support.directions,
        "a support's directions",
        (direction) =>
          DIRECTIONS.includes(direction as Direction)
            ? (direction as Direction)
            : fail(`${JSON.stringify(direction)} is no direction`),
      );
      const on = onFaces(support);
      onlyKnown(support, on.name, ["name", "faces", "directions"]);
      return {
        ...on,
        displacement: Object.fromEntries(directions.map((each) => [each, 0])),
      };
    }),
    loadCases: cases,
    loads: list(sent.loads, "the setup's loads", (each) => load(each, cases)),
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
function picksOn({ name, faces }: OnFaces<number>) {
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
export function applyCase(setup: StaticSetup): void {
  const { supports, loads } = setup;
  for (const support of supports) {
    const held = DIRECTIONS.flatMap((direction, dof) => {
      const value = support.displacement[direction];
      return value === undefined ? [] : [{ dof, value }];
    });
    store().createBcGroup(
      picksOn(support),
      held.map(({ dof }) => dof),
      held.map(({ value }) => value),
      support.name,
    );
  }
  const cases = applyLoadCases(setup.loadCases);
  for (const each of loads) {
    const [first, ...others] = (each.loadCases ?? []).map((name) => {
      const loadCase = cases.get(name);
      return loadCase ?? fail(`${each.name}: there is no load case ${name}`);
    });
    if (first !== undefined) store().selectLoadCase(first);
    const picks = picksOn(each);
    const { createLoadGroup } = store();
    if ("pressure" in each)
      createLoadGroup(
        picks,
        0,
        each.pressure,
        "pressure",
        undefined,
        each.name,
      );
    else if ("force" in each)
      createLoadGroup(picks, 0, 0, "force", each.force, each.name);
    else createLoadGroup(picks, 3, 0, "moment", each.moment, each.name);
    // It was made last, in the first of its cases.
    const made = store().loadGroups.at(-1);
    if (made === undefined) throw new Error(`${each.name} was not applied`);
    for (const other of others) store().setLoadInCase(made.id, other, true);
  }
  const [shown] = cases.values();
  if (shown !== undefined) store().selectLoadCase(shown);
}

/** The model's load cases under these names, by name. */
function applyLoadCases(names: string[]): Map<string, number> {
  // The first one added makes the model's own case the first of two.
  for (const _ of names.slice(1)) store().addLoadCase();
  const ids = store().loadCases.map(({ id: loadCase }) => loadCase);
  return new Map(
    names.map((name, index) => {
      store().renameLoadCase(ids[index], name);
      return [name, ids[index]];
    }),
  );
}

/** The supports and loads the model has, however they were made. */
export function describeCase(
  model: Pick<
    ModelState,
    | "bcGroups"
    | "loadGroups"
    | "loadCases"
    | "couplingGroups"
    | "properties"
    | "elementOrder"
    | "maxElementSize"
    | "minElementSize"
    | "geometryEdits"
    | "stepSurface"
  >,
) {
  const cased = model.loadCases.length > 0;
  // Edits number the faces anew, so the part's own numbers do not name them.
  const { stepSurface } = model;
  const extents =
    model.geometryEdits.length > 0 && stepSurface?.faceIds
      ? boxes(stepSurface, stepSurface.faceIds)
      : null;
  const faces = (group: { faces: { cadFaceId?: number; label: string }[] }) =>
    group.faces.map(({ cadFaceId, label }) => {
      const extent =
        cadFaceId === undefined ? undefined : extents?.get(cadFaceId);
      return extent
        ? {
            faceAfterEdits: cadFaceId,
            from: short(extent.from),
            to: short(extent.to),
          }
        : (cadFaceId ?? label);
    });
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
    ...(cased && { loadCases: model.loadCases.map(({ name }) => name) }),
    loads: model.loadGroups.map((group) => {
      const kind = loadKind(group);
      return {
        name: group.name,
        ...(cased && {
          loadCases: model.loadCases
            .filter(({ id: loadCase }) => casesOfLoad(group).includes(loadCase))
            .map(({ name }) => name),
        }),
        faces: faces(group),
        [kind]: kind === "pressure" ? group.totalForce : loadComponents(group),
      };
    }),
    couplings: model.couplingGroups.map(({ name }) => name),
  };
}

/** What the bodies of the analysis are made of. */
export function describeMaterials({
  materials,
  properties,
}: Pick<ModelState, "materials" | "properties">) {
  return materials.flatMap(({ id: material, color: _, ...values }) => {
    const bodies = properties
      .filter(
        ({ materialId, suppressed, materialUnconfirmed }) =>
          materialId === material && !suppressed && !materialUnconfirmed,
      )
      .map((property) => property.id);
    return bodies.length > 0 ? [{ bodies, ...values }] : [];
  });
}
