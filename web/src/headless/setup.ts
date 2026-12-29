// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A static case as a job (headless/main) describes it, on the CAD faces of the
// open part: read, picked on the mesh and, from an analysis, written back.

import {
  DIRECTIONS,
  type CaseLoad,
  type Direction,
  type OnFaces,
  type StaticSetup,
} from "../lib/staticSetup";
import { isNumber, list, nameOf, record, vector } from "../lib/checkedValues";
import { selectionName } from "../lib/facePick";
import { loadComponents, loadKind } from "../store/boundaryGroups";
import { useModelStore, type ModelState } from "../store/modelStore";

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

function onFaces(sent: Record<string, unknown>): OnFaces {
  const name = nameOf(sent, "a support or load");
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
  const sent = record(value, "the setup");
  const { order } = sent;
  if (order !== 1 && order !== 2) fail("the element order is 1 or 2");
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
      return {
        ...onFaces(support),
        displacement: Object.fromEntries(directions.map((each) => [each, 0])),
      };
    }),
    loads: list(sent.loads, "the setup's loads", load),
  };
}

const DEGREES = ["Ux", "Uy", "Uz", "Rx", "Ry", "Rz"];

const store = () => useModelStore.getState();

/** The whole CAD faces as the app picks them on the mesh. */
export function picksOnMesh({ name, faces }: OnFaces) {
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
