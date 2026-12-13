// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The support, load and connection symbols of a hidden body go with it
// (KOF-628). A selection is drawn when one of its nodes lies on shown bodies
// only: a face of a hidden body that meets a shown one along an edge goes
// with its body. A node of no element, such as a coupling's reference point,
// belongs to no body and is always drawn. Hiding is a view: the model is
// unchanged.

import type { BcFaceEntry } from "../store/boundaryGroups";

// The bodies each mesh node belongs to. An element of a shell section a mesh
// derived (Property.sourceBodyId) belongs to the body it was derived from.
export function nodeBodies(
  elements: readonly { nodeIds: number[]; propertyId: number }[],
  properties: readonly { id: number; sourceBodyId?: number }[],
): Map<number, number[]> {
  // A CAD body's property id is its body id; a derived section names its body.
  const sourceOf = new Map(
    properties.flatMap((p) =>
      p.sourceBodyId === undefined ? [] : [[p.id, p.sourceBodyId] as const],
    ),
  );
  const out = new Map<number, number[]>();
  for (const element of elements) {
    const body = sourceOf.get(element.propertyId) ?? element.propertyId;
    for (const node of element.nodeIds) {
      const bodies = out.get(node);
      if (!bodies) out.set(node, [body]);
      else if (!bodies.includes(body)) bodies.push(body);
    }
  }
  return out;
}

type Entries = Pick<BcFaceEntry, "nodeIds">[];

// The part of `group` the view draws with the bodies in `hidden` hidden, or
// null when nothing of it is shown. A tie or contact needs both sides shown.
export function shownPart<
  G extends { faces: Entries } | { facesA: Entries; facesB: Entries },
>(
  group: G,
  bodiesOf: ReadonlyMap<number, readonly number[]>,
  hidden: ReadonlySet<number>,
): G | null {
  const shownNode = (node: number) => {
    const bodies = bodiesOf.get(node);
    return bodies === undefined || bodies.every((body) => !hidden.has(body));
  };
  const shown = <E extends Entries[number]>(entries: E[]) =>
    entries.filter((entry) => entry.nodeIds.some(shownNode));
  if ("facesA" in group) {
    const facesA = shown(group.facesA);
    const facesB = shown(group.facesB);
    if (facesA.length === 0 || facesB.length === 0) return null;
    if (
      facesA.length === group.facesA.length &&
      facesB.length === group.facesB.length
    )
      return group;
    return { ...group, facesA, facesB };
  }
  const faces = shown(group.faces);
  if (faces.length === 0) return null;
  return faces.length === group.faces.length ? group : { ...group, faces };
}
