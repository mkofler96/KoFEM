// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What a solved case comes to, in the numbers someone would read off its plots.
// In TypeScript like the result fields themselves (lib/stressFields): it reads
// what the store holds, once per solve.

import { loadsInCase } from "../lib/loadCases";
import { cornerCount, principalStresses } from "../lib/stressFields";
import type { ModelState } from "../store/modelStore";
import type { SolverResult } from "../store/resultsSlice";

type Point = [number, number, number];

/** How many places a stress is listed at. */
const PLACES = 6;

interface Place {
  value: number;
  at: Point;
  body: number;
  /** Supports, loads and couplings whose faces are within an element or two: an
   *  idealised hold there can raise the stress beyond the real one. */
  beside: string[];
}

const rounded = (value: number, digits = 4) =>
  Number(value.toPrecision(digits));
const place = (point: Point): Point =>
  point.map((value) => Number(value.toFixed(1))) as Point;
const distance = (a: Point, b: Point) =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

const SURFACES = ["top", "middle", "bottom"] as const;

/** One value for each element: the mean of its corners, the highest of a
 *  shell's surfaces. Tension is σ1. */
function elementStresses(
  elements: ModelState["elements"],
  stress: NonNullable<SolverResult["stress"]>,
  vonMises: Float64Array,
) {
  let offset = 0;
  return elements.map((element, index) => {
    const corners = cornerCount(element);
    // A solid holds one array on all three surfaces.
    const surfaces = [...new Set(SURFACES.map((name) => stress[name]))];
    const tension = Math.max(
      ...surfaces.map((tensors) => {
        const mean = new Float64Array(6);
        for (let corner = 0; corner < corners; corner++)
          for (let i = 0; i < 6; i++)
            mean[i] += tensors[offset + 6 * corner + i] / corners;
        return principalStresses(mean, 0)[0];
      }),
    );
    offset += 6 * corners;
    return { tension, vonMises: vonMises[index] };
  });
}

/** The highest values in places apart from each other. */
function highest(
  values: number[],
  centres: Point[],
  bodies: number[],
  apart: number,
  beside: (point: Point) => string[],
): Place[] {
  const order = values.map((_, index) => index);
  order.sort((a, b) => values[b] - values[a]);
  const found: number[] = [];
  for (const index of order) {
    if (found.length === PLACES) break;
    if (found.every((each) => distance(centres[each], centres[index]) > apart))
      found.push(index);
  }
  return found.map((index) => ({
    value: rounded(values[index]),
    at: place(centres[index]),
    body: bodies[index],
    beside: beside(centres[index]),
  }));
}

/** 99.9 % of the elements are below it. */
function mostlyBelow(values: number[]): number {
  const sorted = Float64Array.from(values).sort();
  return rounded(sorted[Math.floor(0.999 * (sorted.length - 1))]);
}

type Summary = ReturnType<typeof summarize>;

type CaseSummary = { loadCase: string } & (Summary | { solved: false });

/** The answers of the solve; of each load case by its name where the model
 *  has several (KOF-685), of which a mesh refinement study solves the shown
 *  one only. Null for an unsolved model. */
export function summarizeCases(
  model: ModelState,
): Summary | { loadCases: CaseSummary[] } | null {
  if (model.loadCases.length === 0)
    return model.result === null ? null : summarize(model, model.result);
  if (model.loadCaseResults.length === 0) return null;
  return {
    loadCases: model.loadCases.map(({ id, name }) => {
      const solved = model.loadCaseResults.find((r) => r.loadCaseId === id);
      if (!solved) return { loadCase: name, solved: false };
      const loadGroups = loadsInCase(model.loadGroups, id);
      return {
        loadCase: name,
        ...summarize({ ...model, loadGroups }, solved.result),
      };
    }),
  };
}

export function summarize(model: ModelState, result: SolverResult) {
  const { nodes, elements, properties } = model;
  const { displacements, stress, vonMises } = result;
  const at = new Map(
    nodes.map(({ id, x, y, z }, index) => [
      id,
      { index, point: [x, y, z] as Point },
    ]),
  );
  const nodeOf = (id: number) => {
    const node = at.get(id);
    if (!node) throw new Error(`the mesh has no node ${id}`);
    return node;
  };
  const moved = (id: number): Point => {
    const first = 3 * nodeOf(id).index;
    return [0, 1, 2].map((i) => displacements[first + i]) as Point;
  };
  const used = new Set(elements.flatMap(({ nodeIds }) => nodeIds));
  let largest = { size: 0, at: [0, 0, 0] as Point };
  for (const id of used) {
    const size = Math.hypot(...moved(id));
    if (size > largest.size) largest = { size, at: nodeOf(id).point };
  }

  const movement = {
    largest: rounded(largest.size),
    at: place(largest.at),
    // The mean over each load's faces.
    loads: model.loadGroups.map(({ name, faces }) => {
      const ids = [...new Set(faces.flatMap(({ nodeIds }) => nodeIds))];
      const mean = [0, 1, 2].map((i) =>
        rounded(ids.reduce((sum, id) => sum + moved(id)[i], 0) / ids.length),
      );
      return { name, moved: mean };
    }),
  };
  const reactions =
    result.reactions?.supports.map(({ support, force }) => ({
      name: model.bcGroups[support].name,
      force: force.map((value) => rounded(value)),
    })) ?? null;
  // Read from a file that was saved without them.
  if (!stress || !vonMises) return { movement, reactions, stress: null };

  const near = 2 * Number(model.maxElementSize);
  const held = [
    ...model.bcGroups,
    ...model.loadGroups,
    ...model.couplingGroups,
  ].map(({ name, faces }) => ({
    name,
    points: faces
      .flatMap(({ nodeIds }) => nodeIds)
      .filter((id) => used.has(id))
      .map((id) => nodeOf(id).point),
  }));
  const beside = (point: Point) =>
    held
      .filter(({ points }) =>
        points.some((each) => distance(each, point) < near),
      )
      .map(({ name }) => name);
  const bodyOf = new Map(
    // Set on derived shell sections only: a CAD body is its own.
    properties.map(({ id, sourceBodyId }) => [id, sourceBodyId ?? id]),
  );
  const bodies = elements.map(({ propertyId }) => {
    const body = bodyOf.get(propertyId);
    if (body === undefined) throw new Error(`no body has the id ${propertyId}`);
    return body;
  });
  const centres = elements.map(({ nodeIds }) => {
    const points = nodeIds.map((id) => nodeOf(id).point);
    return [0, 1, 2].map(
      (i) => points.reduce((sum, point) => sum + point[i], 0) / points.length,
    ) as Point;
  });
  const values = elementStresses(elements, stress, vonMises);
  const read = (each: number[]) => ({
    highest: highest(each, centres, bodies, near, beside),
    mostlyBelow: mostlyBelow(each),
  });
  return {
    movement,
    reactions,
    stress: {
      tension: read(values.map(({ tension }) => tension)),
      vonMises: read(values.map(({ vonMises: value }) => value)),
    },
  };
}
