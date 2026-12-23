// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { Element, Material, Property } from "../workers/solverTypes.js";

function materialResolver(materials: Material[], properties: Property[]) {
  const propertyById = new Map(
    properties.map((property) => [property.id, property]),
  );
  const materialById = new Map(
    materials.map((material) => [material.id, material]),
  );
  return (propertyId: number, context: string): Material => {
    const property = propertyById.get(propertyId);
    if (!property)
      throw new Error(
        `${context}: body ${propertyId} has no property — the model is inconsistent`,
      );
    const material = materialById.get(property.materialId);
    if (!material)
      throw new Error(
        `${context}: property ${propertyId} references material ${property.materialId}, which does not exist`,
      );
    return material;
  };
}

function engineMaterial(material: Material) {
  return { young_modulus: material.young, poisson_ratio: material.poisson };
}

// One domain of a coupled model: the body (property id) of each of its
// elements, in the order the solve takes them, and how an error names the
// element at an index.
export interface DomainBodies {
  bodies: readonly number[];
  describe: (index: number) => string;
}

// The distinct materials a domain's elements use (in first-use order) plus one
// 1-based index into them per element — the engine's attributes contract.
function domainMaterials(
  domain: DomainBodies,
  resolve: (propertyId: number, context: string) => Material,
) {
  const order: Material[] = [];
  const indexById = new Map<number, number>();
  const attributes = domain.bodies.map((body, index) => {
    const material = resolve(body, domain.describe(index));
    let known = indexById.get(material.id);
    if (known === undefined) {
      known = order.push(material);
      indexById.set(material.id, known);
    }
    return known;
  });
  return { order, attributes };
}

// A coupled model selects materials with 1-based attributes: one per tet into
// `mat.solid` and one per shell facet into `mat.shell`, so each body keeps its
// own material in both domains. A model without shell facets (pure-solid
// RBE2/RBE3 couplings, beams) has no shell material to select, so the unused
// `mat.shell` repeats the first solid material.
export function coupledDomainMaterials(
  materials: Material[],
  properties: Property[],
  solid: DomainBodies,
  shell: DomainBodies,
  context: string,
) {
  const resolve = materialResolver(materials, properties);
  if (solid.bodies.length === 0)
    throw new Error(`${context}: the model has no solid element`);
  const solidMaterials = domainMaterials(solid, resolve);
  const shellMaterials = domainMaterials(shell, resolve);
  return {
    mat: {
      solid: solidMaterials.order.map(engineMaterial),
      shell:
        shell.bodies.length === 0
          ? [engineMaterial(solidMaterials.order[0])]
          : shellMaterials.order.map(engineMaterial),
    },
    solidAttributes: solidMaterials.attributes,
    shellAttributes: shellMaterials.attributes,
    solidMaterialNames: solidMaterials.order.map((material) => material.name),
    shellMaterialNames: shellMaterials.order.map((material) => material.name),
  };
}

// The bodies of a list of store elements, named by element id in errors.
function elementBodies(elements: Element[], context: string): DomainBodies {
  return {
    bodies: elements.map((element) => element.propertyId),
    describe: (index) => `${context} element ${elements[index].id}`,
  };
}

// The materials of an explicit mixed model: its CTETRA and CTRIA3 elements.
export function mixedCoupledMaterials(
  materials: Material[],
  properties: Property[],
  shellElements: Element[],
  solidElements: Element[],
) {
  return coupledDomainMaterials(
    materials,
    properties,
    elementBodies(solidElements, "mixed solve: solid"),
    elementBodies(shellElements, "mixed solve: shell"),
    "mixed solve",
  );
}
