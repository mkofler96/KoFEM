// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Beam elements (CBEAM) in the coupled solve (KOF-550): their ends, the
// supports and loads on their end faces, and the arrays the Rust mixed model
// takes for them (MixedModel.addBeams). A beam is a row of two-node elements
// on its region's centroidal axis; its end faces are its two ends, and a
// support or load picked on an end face acts on the end node.

import type {
  BeamJoint,
  BeamSection,
  Constraint,
  Element,
  Material,
  Property,
} from "../../workers/solverTypes.js";
import { prescribedValueOf } from "./messageDefaults.js";
import { couplingDofMask, couplingMpcCode } from "../coupling.js";

// A beam's end face as the solve sees it: the section's area and the unit
// normal pointing out of the beam, along its axis.
export interface BeamEndFace {
  area: number;
  outward: [number, number, number];
}

// The nodes at which exactly one beam element ends — a beam's ends — with
// the other node of that element.
export function beamEndNodes(
  elements: readonly Pick<Element, "type" | "nodeIds">[],
): Map<number, number> {
  const count = new Map<number, number>();
  const other = new Map<number, number>();
  for (const element of elements) {
    if (element.type !== "CBEAM") continue;
    if (element.nodeIds.length !== 2)
      throw new Error(
        `a beam (CBEAM) element has ${element.nodeIds.length} nodes — expected 2`,
      );
    const [first, second] = element.nodeIds;
    for (const [node, far] of [
      [first, second],
      [second, first],
    ]) {
      count.set(node, (count.get(node) ?? 0) + 1);
      other.set(node, far);
    }
  }
  const ends = new Map<number, number>();
  for (const [node, elementsAtNode] of count)
    if (elementsAtNode === 1) ends.set(node, other.get(node) as number);
  return ends;
}

// The beam section of a CBEAM element's property; a beam without one has
// no stiffness to solve with.
export function beamSectionOf(
  element: Pick<Element, "id" | "propertyId">,
  properties: readonly Property[],
): BeamSection {
  const property = properties.find((p) => p.id === element.propertyId);
  if (property?.beam === undefined)
    throw new Error(
      `beam element ${element.id} belongs to body ${element.propertyId}, which has no ` +
        "beam section — the model is inconsistent",
    );
  return property.beam;
}

// Every beam end face, by its end node: the section's area and the outward
// axis.
export function beamEndFaces(
  elements: readonly Element[],
  properties: readonly Property[],
  positionOf: (nodeId: number) => [number, number, number],
): Map<number, BeamEndFace> {
  const elementAt = new Map<number, Element>();
  for (const element of elements)
    if (element.type === "CBEAM")
      for (const node of element.nodeIds) elementAt.set(node, element);
  const faces = new Map<number, BeamEndFace>();
  for (const [end, other] of beamEndNodes(elements)) {
    const [ex, ey, ez] = positionOf(end);
    const [ox, oy, oz] = positionOf(other);
    const axis: [number, number, number] = [ex - ox, ey - oy, ez - oz];
    const length = Math.hypot(...axis);
    if (!(length > 0))
      throw new Error(`beam end node ${end}: its element has no length`);
    const element = elementAt.get(end) as Element;
    faces.set(end, {
      area: beamSectionOf(element, properties).area,
      outward: [axis[0] / length, axis[1] / length, axis[2] / length],
    });
  }
  return faces;
}

// The supports with every beam end clamped in all three translations also
// clamped in rotation, in the same support group: a clamp on a beam's end
// face builds the end in, so it holds all six DOFs of its end node. A
// support that holds fewer translations, or drives one, holds what it names.
export function withBeamEndClamps(
  constraints: readonly Constraint[],
  ends: ReadonlyMap<number, BeamEndFace>,
): Constraint[] {
  const onEnd = new Map<number, Constraint[]>();
  for (const constraint of constraints) {
    if (!ends.has(constraint.nodeId)) continue;
    const list = onEnd.get(constraint.nodeId) ?? [];
    list.push(constraint);
    onEnd.set(constraint.nodeId, list);
  }
  const added: Constraint[] = [];
  for (const [nodeId, list] of onEnd) {
    if (list.some((c) => prescribedValueOf(c) !== 0)) continue;
    const translation = (dof: number) => list.find((c) => c.dof === dof);
    const clamp = [0, 1, 2].map(translation);
    if (clamp.some((c) => c === undefined)) continue;
    const group = (clamp[0] as Constraint).group;
    for (const dof of [3, 4, 5])
      if (!list.some((c) => c.dof === dof))
        added.push(
          group === undefined ? { nodeId, dof } : { nodeId, dof, group },
        );
  }
  return [...constraints, ...added];
}

// The beam elements as MixedModel.addBeams takes them: pool node pairs, a
// section y direction per element, one section and one material per beam
// body (A, Iy, Iz, Iyz, J, shear areas; E, ν).
export interface BeamArrays {
  elements: Uint32Array;
  sectionY: Float64Array;
  sections: Float64Array;
  sectionOf: Uint32Array;
  materialOf: Uint32Array;
  materials: Float64Array;
}

export function beamArrays(
  beamElements: readonly Element[],
  properties: readonly Property[],
  materials: readonly Material[],
  poolOf: (nodeId: number) => number,
): BeamArrays {
  const bodies = new Map<number, number>();
  const sections: number[] = [];
  const materialPairs: number[] = [];
  const elements: number[] = [];
  const sectionY: number[] = [];
  const sectionOf: number[] = [];
  for (const element of beamElements) {
    let body = bodies.get(element.propertyId);
    if (body === undefined) {
      const section = beamSectionOf(element, properties);
      const property = properties.find((p) => p.id === element.propertyId);
      const material = materials.find((m) => m.id === property?.materialId);
      if (material === undefined)
        throw new Error(
          `beam element ${element.id}: body ${element.propertyId} names material ` +
            `${String(property?.materialId)}, which the model does not have`,
        );
      body = bodies.size;
      bodies.set(element.propertyId, body);
      sections.push(
        section.area,
        section.iy,
        section.iz,
        section.iyz,
        section.torsionConstant,
        ...section.shearAreas,
      );
      materialPairs.push(material.young, material.poisson);
    }
    elements.push(...element.nodeIds.map(poolOf));
    sectionY.push(...beamSectionOf(element, properties).sectionY);
    sectionOf.push(body);
  }
  return {
    elements: Uint32Array.from(elements),
    sectionY: Float64Array.from(sectionY),
    sections: Float64Array.from(sections),
    sectionOf: Uint32Array.from(sectionOf),
    materialOf: Uint32Array.from(sectionOf),
    materials: Float64Array.from(materialPairs),
  };
}

// The beam joints as distributing couplings over a surface, over pool nodes:
// each from a beam's end node
// over the solid face it shares, weighted by area in the solve. The Rust solve
// checks that the end node sits at the face's centroid.
export function beamJointCouplings(
  joints: readonly BeamJoint[],
  ends: ReadonlyMap<number, BeamEndFace>,
  poolOf: (nodeId: number, context: string) => number,
): {
  ref: number[];
  offsets: number[];
  solid: number[];
  mpc: number[];
  dofMask: number[];
} {
  const ref: number[] = [];
  const offsets = [0];
  const solid: number[] = [];
  for (const joint of joints) {
    if (!ends.has(joint.endNodeId))
      throw new Error(
        `beam joint: node ${joint.endNodeId} is not the end of a beam — a beam joins a ` +
          "solid at an end node only",
      );
    if (joint.faceNodeIds.length < 3)
      throw new Error(
        `beam joint at node ${joint.endNodeId}: the solid face has ` +
          `${joint.faceNodeIds.length} node(s) — a face has at least three`,
      );
    ref.push(poolOf(joint.endNodeId, "beam joint end node"));
    for (const nodeId of joint.faceNodeIds)
      solid.push(poolOf(nodeId, "beam joint face"));
    offsets.push(solid.length);
  }
  return {
    ref,
    offsets,
    solid,
    mpc: ref.map(() => couplingMpcCode("distributing")),
    dofMask: ref.map(() => couplingDofMask("distributing", [])),
  };
}
