// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The bodies' own weight and inertia: the density of every element, and what
// the material feels, as the Rust module's body load takes them.

import type { ElasticModel } from "../../wasm/fem/kofem_wasm.js";
import type {
  BodyAcceleration,
  Element,
  Material,
  Property,
} from "../../workers/solverTypes.js";

/** `value` as an acceleration, or null when it is none. */
export function bodyAccelerationOf(value: unknown): BodyAcceleration | null {
  if (typeof value !== "object" || value === null) return null;
  const { atOrigin, gradient } = value as Record<string, unknown>;
  const numbers = (list: unknown, count: number): list is number[] =>
    Array.isArray(list) &&
    list.length === count &&
    list.every((entry) => typeof entry === "number" && Number.isFinite(entry));
  if (!numbers(atOrigin, 3) || !numbers(gradient, 9)) return null;
  return {
    atOrigin: [atOrigin[0], atOrigin[1], atOrigin[2]],
    gradient: [...gradient],
  };
}

/** The density (t/mm³) of every element, from its body's material. */
export function elementDensities(
  elements: readonly Element[],
  materials: readonly Material[],
  properties: readonly Property[],
): Float64Array {
  const propertyById = new Map(properties.map((p) => [p.id, p]));
  const materialById = new Map(materials.map((m) => [m.id, m]));
  return Float64Array.from(elements, (element) => {
    const property = propertyById.get(element.propertyId);
    const material = property && materialById.get(property.materialId);
    if (!material)
      throw new Error(
        `Element ${element.id} has no material to take its weight from`,
      );
    return material.density;
  });
}

/** The nodal forces of the load, 3 per node of `elastic`. */
export function bodyForces(
  elastic: Pick<ElasticModel, "bodyLoad">,
  densities: Float64Array,
  acceleration: BodyAcceleration,
): Float64Array {
  return elastic.bodyLoad(
    densities,
    Float64Array.from(acceleration.atOrigin),
    Float64Array.from(acceleration.gradient),
  );
}
