// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A coupling's reference point on a beam's axis is a node of that beam
// (KOF-658): a bolt modelled as a beam, passing through a bore or an open
// slot, is tied to the surface it bears on at the bolt's own node there. The
// coupling keeps its reference node, which the beam's elements are split to
// pass through; the run between the nodes that must stay (the beam's ends and
// other couplings' nodes) is meshed again either side of it at the beam's own
// element size, so no element is left much shorter than the others. When the
// coupling moves or goes, a plain beam node takes its place.

import type { Element, Node } from "../store/geometrySlice.js";
import type { BeamBody } from "./beamBodies.js";
import { tr } from "../i18n/useLocale.js";
import { boundaryChecksMessages } from "../i18n/messages/boundaryChecks.js";

type Vec3 = [number, number, number];

// The beam mesher (kofem_fem::beam::beam_axis_points, through the Rust
// module's beamAxisPoints): the nodes from `start` to `end` in the fewest
// equal elements no longer than `maxSize`, ends included.
export type AxisPoints = (start: Vec3, end: Vec3, maxSize: number) => Vec3[];

interface Mesh {
  nodes: Node[];
  elements: Element[];
}

export type BeamProperty = {
  id: number;
  beamBody?: BeamBody;
  suppressed?: boolean;
};

// The tolerance of a point on a beam's axis, as a fraction of its length: the
// one beamEndNodes finds a beam's end nodes to.
const ON_AXIS = 1e-6;

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function positionOf(node: Node): Vec3 {
  return [node.x, node.y, node.z];
}

// How far along a beam's axis `point` lies and how far from it.
function placeOnAxis(
  beam: Pick<BeamBody, "start" | "direction">,
  point: Vec3,
): { along: number; across: number; foot: Vec3 } {
  const offset = sub(point, beam.start);
  const along = dot(offset, beam.direction);
  const foot: Vec3 = [
    beam.start[0] + along * beam.direction[0],
    beam.start[1] + along * beam.direction[1],
    beam.start[2] + along * beam.direction[2],
  ];
  return { along, across: Math.hypot(...sub(point, foot)), foot };
}

// The beam body whose axis passes through `point` strictly between its ends,
// or null. A point at a beam's end is the end's joint to its face, made by
// the solve itself, not a reference point on the beam.
export function beamOnAxis(
  point: Vec3,
  properties: readonly BeamProperty[],
): number | null {
  for (const { id, beamBody: beam, suppressed } of properties) {
    if (beam === undefined || suppressed) continue;
    const tolerance = ON_AXIS * beam.length;
    const { along, across } = placeOnAxis(beam, point);
    if (
      across <= tolerance &&
      along > tolerance &&
      along < beam.length - tolerance
    )
      return id;
  }
  return null;
}

// The points of beams' axes a coupling's reference point may sit on, for a
// surface whose centroid is `centroid` and whose extent is `reach`: the axis
// point nearest the centroid, of each beam that passes within the surface's
// own extent of it, strictly between the beam's ends.
export function beamAxisOptions(
  centroid: Vec3,
  reach: number,
  properties: readonly BeamProperty[],
): { body: number; point: Vec3 }[] {
  const options: { body: number; point: Vec3 }[] = [];
  for (const { id, beamBody: beam, suppressed } of properties) {
    if (beam === undefined || suppressed) continue;
    const tolerance = ON_AXIS * beam.length;
    const { along, across, foot } = placeOnAxis(beam, centroid);
    if (along <= tolerance || along >= beam.length - tolerance) continue;
    if (across > reach) continue;
    options.push({ body: id, point: foot });
  }
  return options;
}

// The beam's nodes from its start to its end. The beam mesher orients every
// element from start to end, and so does threadBeamNode.
function beamChain(elements: readonly Element[], body: number): number[] {
  const next = new Map<number, number>();
  const second = new Set<number>();
  for (const element of elements) {
    if (element.type !== "CBEAM" || element.propertyId !== body) continue;
    const [from, to] = element.nodeIds;
    if (next.has(from) || second.has(to))
      throw new Error(
        `beam body ${body}: node ${next.has(from) ? from : to} joins more than two of its elements — the mesh is inconsistent`,
      );
    next.set(from, to);
    second.add(to);
  }
  const starts = [...next.keys()].filter((id) => !second.has(id));
  if (starts.length !== 1)
    throw new Error(
      `beam body ${body}: its elements form ${starts.length} chains, not one — the mesh is inconsistent`,
    );
  const chain = [starts[0]];
  for (let id = next.get(starts[0]); id !== undefined; id = next.get(id))
    chain.push(id);
  if (chain.length !== next.size + 1)
    throw new Error(
      `beam body ${body}: its elements close a loop — the mesh is inconsistent`,
    );
  return chain;
}

// Make node `nodeId` (in `model.nodes`, on body `body`'s axis strictly between
// its ends) a node of that beam. `anchors` are the other couplings' nodes on
// the beam, by node id, with their couplings' names: they stay where they
// are, and with the beam's ends bound the run that is meshed again. A beam
// node already at the point gives its place to `nodeId`. New nodes are
// numbered from `firstNodeId`, new elements after the model's highest.
export function threadBeamNode(
  model: Mesh,
  body: number,
  nodeId: number,
  name: string,
  anchors: ReadonlyMap<number, string>,
  axisPoints: AxisPoints,
  firstNodeId: number,
): Mesh {
  const byId = new Map(model.nodes.map((node) => [node.id, node]));
  const at = (id: number): Vec3 => {
    const node = byId.get(id);
    if (node === undefined)
      throw new Error(
        `node ${id} of beam body ${body} is not in the mesh — the mesh is inconsistent`,
      );
    return positionOf(node);
  };
  const chain = beamChain(model.elements, body);
  const start = at(chain[0]);
  const end = at(chain[chain.length - 1]);
  const length = Math.hypot(...sub(end, start));
  const direction = sub(end, start).map((value) => value / length) as Vec3;
  const tolerance = ON_AXIS * length;
  const point = at(nodeId);
  const { along, across } = placeOnAxis({ start, direction }, point);
  if (across > tolerance || along <= tolerance || along >= length - tolerance)
    throw new Error(
      `node ${nodeId} at (${point.join(", ")}) is not on the axis of beam body ${body} between its ends`,
    );
  const alongOf = chain.map((id) => dot(sub(at(id), start), direction));
  const pinned = (k: number) =>
    k === 0 || k === chain.length - 1 || anchors.has(chain[k]);

  const same = alongOf.findIndex(
    (value) => Math.abs(value - along) <= tolerance,
  );
  if (same !== -1) {
    const taken = chain[same];
    if (pinned(same)) {
      const other = anchors.get(taken);
      if (other === undefined)
        throw new Error(
          `node ${nodeId} lies on beam body ${body}'s end node ${taken}`,
        );
      throw new Error(tr(boundaryChecksMessages).beamNodeShared(other, name));
    }
    return {
      nodes: model.nodes.filter((node) => node.id !== taken),
      elements: model.elements.map((element) =>
        element.nodeIds.includes(taken)
          ? {
              ...element,
              nodeIds: element.nodeIds.map((id) =>
                id === taken ? nodeId : id,
              ),
            }
          : element,
      ),
    };
  }

  let from = 0;
  for (let k = 1; alongOf[k] < along; k++) if (pinned(k)) from = k;
  let to = from + 1;
  while (!pinned(to)) to++;
  const run = new Set(chain.slice(from, to + 1));
  const runElements = model.elements.filter(
    (element) =>
      element.type === "CBEAM" &&
      element.propertyId === body &&
      element.nodeIds.every((id) => run.has(id)),
  );
  const size = Math.max(
    ...runElements.map((element) =>
      Math.hypot(...sub(at(element.nodeIds[1]), at(element.nodeIds[0]))),
    ),
  );

  let nextNodeId = firstNodeId;
  const added: Node[] = [];
  const inside = (points: Vec3[]): number[] =>
    points.slice(1, -1).map(([x, y, z]) => {
      const id = nextNodeId++;
      added.push({ id, x, y, z });
      return id;
    });
  const ids = [
    chain[from],
    ...inside(axisPoints(at(chain[from]), point, size)),
    nodeId,
    ...inside(axisPoints(point, at(chain[to]), size)),
    chain[to],
  ];
  const removedNodes = new Set(chain.slice(from + 1, to));
  const removedElements = new Set(runElements);
  let nextElementId =
    model.elements.reduce(
      (highest, element) => Math.max(highest, element.id),
      -1,
    ) + 1;
  const elements = ids.slice(1).map((id, k): Element => ({
    id: nextElementId++,
    type: "CBEAM",
    nodeIds: [ids[k], id],
    propertyId: body,
  }));
  return {
    nodes: [
      ...model.nodes.filter((node) => !removedNodes.has(node.id)),
      ...added,
    ],
    elements: [
      ...model.elements.filter((element) => !removedElements.has(element)),
      ...elements,
    ],
  };
}

// Hand a coupling's node `nodeId` back from the beams it belongs to: a plain
// node `newId` at the same point takes its place in their elements, and the
// coupling's node stays for the coupling to move or delete. A node no beam
// uses is no business of this.
export function releaseBeamNode(
  model: Mesh,
  nodeId: number,
  newId: number,
): Mesh {
  const onBeam = model.elements.some(
    (element) => element.type === "CBEAM" && element.nodeIds.includes(nodeId),
  );
  if (!onBeam) return model;
  const node = model.nodes.find((candidate) => candidate.id === nodeId);
  if (node === undefined)
    throw new Error(
      `beam node ${nodeId} is not in the mesh — the mesh is inconsistent`,
    );
  return {
    nodes: [...model.nodes, { ...node, id: newId }],
    elements: model.elements.map((element) =>
      element.type === "CBEAM" && element.nodeIds.includes(nodeId)
        ? {
            ...element,
            nodeIds: element.nodeIds.map((id) => (id === nodeId ? newId : id)),
          }
        : element,
    ),
  };
}

// Make coupling `coupling`'s reference node a node of the beam its point lies
// on (beamOnAxis), if any; `couplings` are the model's couplings, whose nodes
// already on that beam stay where they are.
export function placeReferenceOnBeam(
  model: Mesh,
  coupling: { refNodeId: number; name: string; point: Vec3 },
  couplings: readonly { refNodeId: number; name: string }[],
  properties: readonly BeamProperty[],
  axisPoints: AxisPoints,
  firstNodeId: number,
): Mesh {
  const body = beamOnAxis(coupling.point, properties);
  if (body === null) return model;
  const onBeam = new Set(
    model.elements
      .filter(
        (element) => element.type === "CBEAM" && element.propertyId === body,
      )
      .flatMap((element) => element.nodeIds),
  );
  const anchors = new Map(
    couplings
      .filter(
        (other) =>
          other.refNodeId !== coupling.refNodeId && onBeam.has(other.refNodeId),
      )
      .map((other) => [other.refNodeId, other.name]),
  );
  return threadBeamNode(
    model,
    body,
    coupling.refNodeId,
    coupling.name,
    anchors,
    axisPoints,
    firstNodeId,
  );
}

// The regions (property ids) each coupling at a beam node joins: the beam's
// and those of the surface it grips, for the bodies held together
// (unconnectedBodies in lib/interfaces.ts). A coupling at a free reference
// point joins no body to another here.
export function beamCoupledBodies(
  couplings: readonly { refNodeId: number; faces: { nodeIds: number[] }[] }[],
  elements: readonly Pick<Element, "type" | "nodeIds" | "propertyId">[],
): number[][] {
  const beamOf = new Map<number, number>();
  for (const element of elements)
    if (element.type === "CBEAM")
      for (const id of element.nodeIds) beamOf.set(id, element.propertyId);
  if (beamOf.size === 0) return [];
  const gripped = couplings.filter((coupling) =>
    beamOf.has(coupling.refNodeId),
  );
  if (gripped.length === 0) return [];
  const bodiesOf = new Map<number, Set<number>>();
  for (const element of elements)
    for (const id of element.nodeIds) {
      let set = bodiesOf.get(id);
      if (!set) bodiesOf.set(id, (set = new Set()));
      set.add(element.propertyId);
    }
  return gripped.map((coupling) => {
    const regions = new Set([beamOf.get(coupling.refNodeId) as number]);
    for (const face of coupling.faces)
      for (const id of face.nodeIds)
        for (const body of bodiesOf.get(id) ?? []) regions.add(body);
    return [...regions].sort((first, second) => first - second);
  });
}
