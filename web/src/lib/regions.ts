// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Bodies and their regions (KOF-257).
//
// Every CAD solid of the geometry is a region: it carries its own material,
// element type, mesh size and optimization role, and its id (Property.id) is
// the id the mesh, the interfaces and suppression use. Regions are grouped into
// bodies. An import makes every solid a body of its own; splitting a body
// makes more regions of the same body, which stay connected at the cut — the
// cut face is shared, so the mesh is conforming across it — and are not
// listed as interfaces. A region can be promoted to a body of its own.

import { parseStored } from "../i18n/numbers";
import type { Element, Property } from "../store/geometrySlice";
import { isCadBody } from "../store/geometrySlice";
import { orderedDesignElements } from "./designElements";
import { tr } from "../i18n/useLocale";
import { geometryMessages } from "../i18n/messages/geometry";
import { meshMessages } from "../i18n/messages/mesh";
import { faceEntryName, type PickGeometry } from "./facePick";

export type OptimizationRole = "design" | "solid" | "void";

export const OPTIMIZATION_ROLES: readonly OptimizationRole[] = [
  "design",
  "solid",
  "void",
];

// The body a CAD solid is a region of.
export function bodyOf(prop: Property): number {
  // A solid without a body number is a body of its own: every import starts
  // that way, and files saved before regions carry none.
  return prop.body ?? prop.id;
}

// A region's optimization role; absent means the optimizer may shape it.
export function roleOf(prop: Property): OptimizationRole {
  // eslint-disable-next-line kofem/no-silent-fallback -- "design" is the role every region starts with, not a guess: the whole model is the design domain unless the user fixes a region
  return prop.optimizationRole ?? "design";
}

export interface BodyGroup {
  body: number;
  // The body's regions in solid-id order; their position is the region number.
  regions: Property[];
}

// The bodies of the model, in body-number order.
export function bodyGroups(properties: Property[]): BodyGroup[] {
  const byBody = new Map<number, Property[]>();
  for (const p of properties.filter(isCadBody)) {
    const body = bodyOf(p);
    const list = byBody.get(body);
    if (list) list.push(p);
    else byBody.set(body, [p]);
  }
  return [...byBody.entries()]
    .sort(([a], [b]) => a - b)
    .map(([body, regions]) => ({
      body,
      regions: regions.sort((a, b) => a.id - b.id),
    }));
}

function groupOf(properties: Property[], solidId: number): BodyGroup {
  const group = bodyGroups(properties).find((g) =>
    g.regions.some((r) => r.id === solidId),
  );
  if (!group)
    throw new Error(`Region ${solidId} is not a CAD solid of the model`);
  return group;
}

// The body that holds `solidId` and its regions.
export function bodyGroupOf(
  properties: Property[],
  solidId: number,
): BodyGroup {
  return groupOf(properties, solidId);
}

// What the user calls a solid: "Body 2" when it is the body's only region,
// "Body 1 · Region 2" when the body has several.
export function solidName(properties: Property[], solidId: number): string {
  const group = groupOf(properties, solidId);
  const text = tr(geometryMessages);
  if (group.regions.length === 1) return text.bodyName(group.body);
  const k = group.regions.findIndex((r) => r.id === solidId) + 1;
  return text.bodyRegionName(group.body, k);
}

// What the user calls the body of an element property: the CAD solid's name,
// or "Body 2, shell" for the shell sections a mesh derived from Body 2.
export function elementBodyName(
  properties: Property[],
  property: Property,
): string {
  if (property.sourceBodyId === undefined)
    return solidName(properties, property.id);
  return tr(geometryMessages).shellOf(
    solidName(properties, property.sourceBodyId),
  );
}

export function sameBody(
  properties: Property[],
  solidA: number,
  solidB: number,
): boolean {
  return (
    bodyOf(groupOf(properties, solidA).regions[0]) ===
    bodyOf(groupOf(properties, solidB).regions[0])
  );
}

// A body number no body uses yet.
export function nextBodyNumber(properties: Property[]): number {
  return Math.max(0, ...properties.filter(isCadBody).map((p) => bodyOf(p))) + 1;
}

// The CAD solids' properties after a geometry edit that knows where each new
// solid came from (a split, a Boolean, a hinge repair): entry j of
// `bodySources` is the old id of new solid j+1, whose settings it inherits, or
// 0 for a solid that was none before (faces whose gaps were closed): it starts
// as `imported` has it.
// The pieces of one solid join its body as regions — connected at the cut —
// or, after a hinge repair, every piece past the first becomes a body of its
// own. Bodies are then numbered 1, 2, … in the order of their first solid, so
// a Boolean that fuses bodies leaves no gap.
export function propertiesAfterEdit(
  cadBodies: Property[],
  bodySources: number[],
  piecesAs: "regions" | "bodies",
  imported: Property[] = [],
): Property[] {
  let nextBody = nextBodyNumber(cadBodies);
  const seen = new Set<number>();
  const properties = bodySources.map((sourceId, j) => {
    if (sourceId === 0) {
      const added = imported.find((p) => p.id === j + 1);
      if (!added)
        throw new Error(
          `Geometry edit: new Body ${j + 1} was no body before, and has no settings to start with`,
        );
      return { ...added, body: nextBody++ };
    }
    const source = cadBodies.find((p) => p.id === sourceId);
    if (!source)
      throw new Error(
        `Geometry edit: new Body ${j + 1} comes from Body ${sourceId}, which does not exist`,
      );
    const extraPiece = seen.has(sourceId);
    seen.add(sourceId);
    const body =
      extraPiece && piecesAs === "bodies" ? nextBody++ : bodyOf(source);
    return { ...source, id: j + 1, body };
  });
  const renumber = new Map<number, number>();
  for (const p of properties)
    if (!renumber.has(p.body)) renumber.set(p.body, renumber.size + 1);
  return properties.map((p) => ({ ...p, body: renumber.get(p.body) }));
}

// The max element size of every CAD solid, in solid-id order, as the mesher
// takes them: the region's own size, else the global one. Undefined when no
// region has a size of its own, so the mesher uses the global size alone.
export function solidMaxSizes(
  solidIds: number[],
  regionSizes: Record<number, number>,
  globalMax: number,
): number[] | undefined {
  if (Object.keys(regionSizes).length === 0) return undefined;
  return [...solidIds]
    .sort((a, b) => a - b)
    .map((id) => {
      const own = regionSizes[id];
      return own === undefined ? globalMax : own;
    });
}

// The CAD solids that set a max element size of their own, in solid-id order:
// the ones the global size in the Mesh settings does not reach.
export function solidsWithOwnSize(properties: Property[]): Property[] {
  return properties
    .filter(isCadBody)
    .filter(
      (p) => p.maxElementSize !== undefined && p.maxElementSize.trim() !== "",
    )
    .sort((a, b) => a.id - b.id);
}

// The region max element sizes as numbers, keyed by solid id: only the regions
// that set one. Throws, naming the region, on a size that is not a positive
// number — meshing must not guess what was meant.
export function regionMaxSizes(properties: Property[]): Map<number, number> {
  const sizes = new Map<number, number>();
  for (const { id, raw, size } of typedRegionSizes(properties)) {
    if (size === null)
      throw new Error(
        tr(meshMessages).regionSizeInvalid(solidName(properties, id), raw),
      );
    sizes.set(id, size);
  }
  return sizes;
}

/** The regions with a size of their own as typed; `size` is null for text that is not one. */
export function typedRegionSizes(
  properties: Property[],
): { id: number; raw: string; size: number | null }[] {
  return properties.filter(isCadBody).flatMap((p) => {
    const raw = p.maxElementSize?.trim();
    if (raw === undefined || raw === "") return [];
    return [{ id: p.id, raw, size: parseElementSize(raw) }];
  });
}

/** A max element size as typed, or null for text that is not one. */
export function parseElementSize(text: string): number | null {
  const size = parseStored(text);
  return Number.isFinite(size) && size > 0 ? size : null;
}

// The elements topology optimization must keep solid or empty, as indices in
// the optimizer's design-element order (orderedDesignElements), from the
// regions' roles. A shell section the mesh derived takes the role of the region
// it came from. Undefined when every region is a design region.
export function passiveElements(
  elements: Element[],
  properties: Property[],
): { solid: number[]; void: number[] } | undefined {
  const byId = new Map(properties.map((p) => [p.id, p]));
  const regionRole = (propertyId: number): OptimizationRole => {
    const prop = byId.get(propertyId);
    if (!prop)
      throw new Error(
        `Element property ${propertyId} is not in the model's property table`,
      );
    if (prop.sourceBodyId === undefined) return roleOf(prop);
    const region = byId.get(prop.sourceBodyId);
    if (!region)
      throw new Error(
        `Shell section ${propertyId} comes from region ${prop.sourceBodyId}, which does not exist`,
      );
    return roleOf(region);
  };
  const solid: number[] = [];
  const empty: number[] = [];
  orderedDesignElements(elements).forEach((e, i) => {
    const role = regionRole(e.propertyId);
    if (role === "solid") solid.push(i);
    else if (role === "void") empty.push(i);
  });
  if (solid.length === 0 && empty.length === 0) return undefined;
  return { solid, void: empty };
}

// A face of a contact or tie as its list names it (KOF-632): the face, and
// the body it is on, "Face 7 · Body 2". A face picked between two bodies
// names the body it was picked on; any other is on the body of its elements.
export function connectionFaceName(
  entry: {
    label: string;
    nodeIds: readonly number[];
    geometry?: PickGeometry;
    cadFaceId?: number;
    solidId?: number;
  },
  index: number,
  elements: readonly Pick<Element, "nodeIds" | "propertyId">[],
  properties: Property[],
): string {
  const face = faceEntryName(entry, index);
  if (entry.solidId !== undefined)
    return `${face} · ${solidName(properties, entry.solidId)}`;
  const [first] = entry.nodeIds;
  const element = elements.find((e) => e.nodeIds.includes(first));
  if (element === undefined)
    throw new Error(`${face} lies on no element — the model is inconsistent`);
  const property = properties.find((p) => p.id === element.propertyId);
  if (property === undefined)
    throw new Error(
      `${face} lies on elements of property ${element.propertyId}, which the model does not have`,
    );
  return `${face} · ${elementBodyName(properties, property)}`;
}
