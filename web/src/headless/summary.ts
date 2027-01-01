// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What a solved case comes to, in the numbers someone would read off its plots.
// In TypeScript like the result fields themselves (lib/stressFields): it reads
// what the store holds, once per solve.

import { loadsInCase } from "../lib/loadCases";
import { safetyFactors, safetyModel } from "../lib/safetyFactor";
import { cornerCount, principalStresses } from "../lib/stressFields";
import type { ModelState, Property } from "../store/modelStore";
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

/** The body the user knows; a derived shell section is of the one it is from. */
const bodyOf = ({ id, sourceBodyId }: Property): number => sourceBodyId ?? id;

/** The factors against yield that Results shows, from the highest and the 99th
 *  percentile of the von Mises stress; and the materials that have none for
 *  want of a yield strength. */
function safetyOf(model: ModelState, result: SolverResult) {
  const { nodes, elements, resultAveraging } = model;
  const solved = safetyModel(result.run, model.properties, model.materials);
  const used = new Set(elements.map(({ propertyId }) => propertyId));
  const bodies = (of: (property: Property) => boolean) => [
    ...new Set(
      solved.properties
        .filter((each) => used.has(each.id) && of(each))
        .map(bodyOf),
    ),
  ];
  const material = (id: number) => {
    const found = solved.materials.find((each) => each.id === id);
    if (!found) throw new Error(`the model has no material ${id}`);
    return found.name;
  };
  // No stress at all leaves no factor to give.
  const factor = (value: number) =>
    Number.isFinite(value) ? rounded(value) : null;
  const rows = safetyFactors(
    ...([result, nodes, elements] as const),
    ...([solved.properties, solved.materials, resultAveraging] as const),
  );
  return {
    yield: rows.map((row) => ({
      bodies: bodies(
        ({ id }) => row.propertyId === null || row.propertyId === id,
      ),
      material: material(row.materialId),
      yieldStrength: row.yieldStrength,
      vonMises: {
        highest: rounded(row.maxVonMises),
        percentile99: rounded(row.p99VonMises),
      },
      factor: {
        highest: factor(row.maxFactor),
        percentile99: factor(row.p99Factor),
      },
    })),
    noYieldStrength: solved.materials
      .filter(({ yieldStrength }) => yieldStrength === undefined)
      .map(({ id, name }) => ({
        bodies: bodies(({ materialId }) => materialId === id),
        material: name,
      }))
      .filter((each) => each.bodies.length > 0),
  };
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
  if (!stress || !vonMises)
    return { movement, reactions, stress: null, safety: null };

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
  const bodyIds = new Map(properties.map((each) => [each.id, bodyOf(each)]));
  const bodies = elements.map(({ propertyId }) => {
    const body = bodyIds.get(propertyId);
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
    safety: safetyOf(model, result),
  };
}
