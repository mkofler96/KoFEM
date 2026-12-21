// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Bodies set to Beam (KOF-552): CBEAM elements on a straight region's
// centroidal axis. The axis and section come from the engine and the Rust
// module; this file maps them to the store's ids. The section is solved at
// solve time because Poisson's ratio, which the material may change after
// meshing, sets its shear areas.

import type { BeamRegionResult, KofemModule } from "../wasm/pkg/kofem_wasm.js";
import type {
  BeamJoint,
  BeamSection,
  Element,
  Material,
  Node,
  Property,
} from "../workers/solverTypes.js";
import { beamAxisPoints, beamFaceSection } from "../wasm/fem/kofem_wasm.js";
import { meshPlaneBasis } from "./planeBasis.js";
import type { AxisPoints } from "./beamReference.js";
import { NETGEN_OPTIONS } from "./engineOptions.js";
import { tr } from "../i18n/useLocale.js";
import { beamMessages } from "../i18n/messages/beams.js";

type Vec3 = [number, number, number];

export type { BeamRegionResult };

export interface BeamBody {
  startFace: number;
  endFace: number;
  start: Vec3;
  end: Vec3;
  // Unit, from start to end.
  direction: Vec3;
  length: number;
  sectionSize: number;
  // The section face's mesh: x,y,z per vertex, three vertex indices per
  // triangle.
  sectionVertices: number[];
  sectionTriangles: number[];
}

// Below this length / depth the section's own deformation and the joint
// matter, and beam theory may not hold.
export const SHORT_BEAM_SLENDERNESS = 5;

// The section's triangles, per its largest dimension: fine enough that the
// torsion constant of a square section is within 0.1 % of its exact value on
// quadratic triangles (crates/kofem-fem/tests/cross_section.rs).
const SECTION_DIVISIONS = 16;

export type BeamCheck =
  | { kind: "beam"; region: Extract<BeamRegionResult, { recognised: true }> }
  | { kind: "refused"; message: string };

// A side face shared with another body would be left out of the joint.
export function checkBeamBody(
  engine: Pick<KofemModule, "beam_region">,
  body: number,
  sharedFaces: readonly number[],
): BeamCheck {
  const region = engine.beam_region(body);
  if (!region.recognised)
    return { kind: "refused", message: beamRefusalText(region) };
  const ends = new Set([region.startFace, region.endFace]);
  const side = sharedFaces.filter((face) => !ends.has(face));
  if (side.length > 0)
    return {
      kind: "refused",
      message: tr(beamMessages).sharedSide(side.join(", ")),
    };
  return { kind: "beam", region };
}

// The engine's own sentence is English only.
export function beamRefusalText(
  region: Extract<BeamRegionResult, { recognised: false }>,
): string {
  const text = tr(beamMessages);
  const ends = region.endFaces.join(", ");
  // "side_curved" and "end_split" always name the face that breaks the prism.
  const face = () => {
    if (region.face === null)
      throw new Error(
        `beam_region refused body ${region.body} for "${region.reason}" without naming the face`,
      );
    return String(region.face);
  };
  switch (region.reason) {
    case "no_end_faces":
      return text.noEndFaces;
    case "ends_not_parallel":
      return text.endsNotParallel(ends);
    case "section_changes":
      return text.sectionChanges(ends);
    case "side_curved":
      return text.sideCurved(face());
    case "end_split":
      return text.endSplit(face());
    case "not_slender":
      return text.notSlender;
  }
}

// Runs Netgen (plane_basis): the caller resets the engine before it meshes.
export function meshBeamBodies(
  engine: Pick<KofemModule, "beam_region" | "plane_basis">,
  bodies: readonly { body: number; sharedFaces: readonly number[] }[],
): Map<number, BeamBody> {
  const meshed = new Map<number, BeamBody>();
  for (const { body, sharedFaces } of bodies) {
    const check = checkBeamBody(engine, body, sharedFaces);
    if (check.kind === "refused")
      throw new Error(tr(beamMessages).notABeam(body, check.message));
    const { region } = check;
    const size = region.sectionSize / SECTION_DIVISIONS;
    const section = meshPlaneBasis(engine, {
      body,
      basis: { kind: "face", face: region.sectionFace },
      mesh: {
        max_element_size: size,
        min_element_size: 0,
        grading: NETGEN_OPTIONS.grading,
        elementsperedge: NETGEN_OPTIONS.elementsperedge,
        elementspercurve: NETGEN_OPTIONS.elementspercurve,
        optsteps_2d: NETGEN_OPTIONS.optsteps_2d,
      },
    });
    meshed.set(body, {
      startFace: region.startFace,
      endFace: region.endFace,
      start: [...region.start],
      end: [...region.end],
      direction: [...region.direction],
      length: region.length,
      sectionSize: region.sectionSize,
      sectionVertices: Array.from(section.vertices),
      sectionTriangles: Array.from(section.triangles),
    });
  }
  return meshed;
}

// Two beams meeting at an end face would each end there on their own.
export function checkBeamEnds(beams: ReadonlyMap<number, BeamBody>): void {
  const owner = new Map<number, number>();
  for (const [body, beam] of beams)
    for (const face of [beam.startFace, beam.endFace]) {
      const other = owner.get(face);
      if (other !== undefined)
        throw new Error(tr(beamMessages).beamsMeet(other, body, face));
      owner.set(face, body);
    }
}

// The beam mesher's nodes on an axis (kofem_fem::beam::beam_axis_points), as
// lib/beamReference takes them.
export const beamAxisNodes: AxisPoints = (start, end, maxSize) => {
  const flat = beamAxisPoints(
    Float64Array.from(start),
    Float64Array.from(end),
    maxSize,
  );
  const points: Vec3[] = [];
  for (let k = 0; k < flat.length; k += 3)
    points.push([flat[k], flat[k + 1], flat[k + 2]]);
  return points;
};

export function beamNodesAndElements(
  beams: ReadonlyMap<number, BeamBody>,
  sizeOf: (body: number) => number,
  firstNodeId: number,
  firstElementId: number,
): { nodes: Node[]; elements: Element[] } {
  checkBeamEnds(beams);
  const nodes: Node[] = [];
  const elements: Element[] = [];
  for (const [body, beam] of beams) {
    const points = beamAxisPoints(
      Float64Array.from(beam.start),
      Float64Array.from(beam.end),
      sizeOf(body),
    );
    const first = firstNodeId + nodes.length;
    for (let k = 0; k < points.length; k += 3)
      nodes.push({
        id: firstNodeId + nodes.length,
        x: points[k],
        y: points[k + 1],
        z: points[k + 2],
      });
    const count = points.length / 3 - 1;
    for (let k = 0; k < count; k++)
      elements.push({
        id: firstElementId + elements.length,
        type: "CBEAM",
        nodeIds: [first + k, first + k + 1],
        propertyId: body,
      });
  }
  return { nodes, elements };
}

type Mesh = {
  nodes: readonly Node[];
  elements: readonly Pick<Element, "type" | "nodeIds" | "propertyId">[];
};

export function beamEndNodes(
  mesh: Mesh,
  properties: readonly Pick<Property, "id" | "beamBody">[],
): Map<number, { body: number; nodeId: number }> {
  const position = new Map(mesh.nodes.map((n) => [n.id, n]));
  const ends = new Map<number, { body: number; nodeId: number }>();
  for (const property of properties) {
    const beam = property.beamBody;
    if (beam === undefined) continue;
    const ids = new Set(
      mesh.elements
        .filter((e) => e.type === "CBEAM" && e.propertyId === property.id)
        .flatMap((e) => e.nodeIds),
    );
    if (ids.size === 0) continue;
    const tolerance = 1e-6 * beam.length;
    const at = (point: Vec3, face: number) => {
      for (const id of ids) {
        const node = position.get(id) as Node;
        const distance = Math.hypot(
          node.x - point[0],
          node.y - point[1],
          node.z - point[2],
        );
        if (distance <= tolerance) return id;
      }
      throw new Error(
        `beam body ${property.id}: no beam node at the centroid of its end face ${face} — the mesh is inconsistent`,
      );
    };
    ends.set(beam.startFace, {
      body: property.id,
      nodeId: at(beam.start, beam.startFace),
    });
    ends.set(beam.endFace, {
      body: property.id,
      nodeId: at(beam.end, beam.endFace),
    });
  }
  return ends;
}

function nodesOnFaces(
  surfaceTriangles: readonly (readonly number[])[],
  surfaceFaceIds: readonly number[],
  faces: ReadonlySet<number>,
): Map<number, number[]> {
  const byFace = new Map<number, Set<number>>();
  surfaceTriangles.forEach((triangle, k) => {
    const face = surfaceFaceIds[k];
    if (!faces.has(face)) return;
    let set = byFace.get(face);
    if (set === undefined) {
      set = new Set();
      byFace.set(face, set);
    }
    for (const node of triangle) set.add(node);
  });
  return new Map(
    [...byFace].map(([face, set]) => [face, [...set].sort((a, b) => a - b)]),
  );
}

export function beamJoints(
  mesh: Mesh & {
    surfaceTriangles: readonly (readonly number[])[] | null;
    surfaceFaceIds: readonly number[] | null;
  },
  properties: readonly Pick<Property, "id" | "beamBody">[],
): BeamJoint[] {
  const ends = beamEndNodes(mesh, properties);
  if (ends.size === 0) return [];
  if (!mesh.surfaceTriangles || !mesh.surfaceFaceIds)
    throw new Error(
      "beam joints: the mesh has beams but no surface mesh to find the solid faces they meet",
    );
  const faces = nodesOnFaces(
    mesh.surfaceTriangles,
    mesh.surfaceFaceIds,
    new Set(ends.keys()),
  );
  const joints: BeamJoint[] = [];
  for (const [face, end] of ends) {
    const faceNodeIds = faces.get(face);
    if (faceNodeIds !== undefined)
      joints.push({ endNodeId: end.nodeId, faceNodeIds });
  }
  return joints;
}

export function freeBeamEndFaceNodes(
  mesh: Mesh & {
    surfaceFaceIds: readonly number[] | null;
  },
  properties: readonly Pick<Property, "id" | "beamBody">[],
): Map<number, number[]> {
  const solidFaces = new Set(mesh.surfaceFaceIds ?? []);
  const free = new Map<number, number[]>();
  for (const [face, end] of beamEndNodes(mesh, properties))
    if (!solidFaces.has(face)) free.set(face, [end.nodeId]);
  return free;
}

// A BeamSection's seven values, then its y axis and its centroid.
const FACE_SECTION_VALUES = 13;

// The rigid-body check and the solve each send the model, so each would
// solve the section's warping and shear functions again; one mesh and
// material solve them once.
const sections = new Map<string, BeamSection>();
const SECTIONS_KEPT = 64;

export function beamSectionOfBody(
  beam: BeamBody,
  material: Pick<Material, "poisson">,
): BeamSection {
  const key = [
    material.poisson,
    beam.direction.join(","),
    beam.sectionVertices.join(","),
    beam.sectionTriangles.join(","),
  ].join("|");
  const kept = sections.get(key);
  if (kept !== undefined) return kept;
  const section = solveSection(beam, material);
  if (sections.size >= SECTIONS_KEPT) sections.clear();
  sections.set(key, section);
  return section;
}

function solveSection(
  beam: BeamBody,
  material: Pick<Material, "poisson">,
): BeamSection {
  const values = beamFaceSection(
    Float64Array.from(beam.sectionVertices),
    Uint32Array.from(beam.sectionTriangles),
    Float64Array.from(beam.direction),
    material.poisson,
  );
  if (values.length !== FACE_SECTION_VALUES)
    throw new Error(
      `beamFaceSection returned ${values.length} values, expected ${FACE_SECTION_VALUES}`,
    );
  return {
    area: values[0],
    iy: values[1],
    iz: values[2],
    iyz: values[3],
    torsionConstant: values[4],
    shearAreas: [values[5], values[6]],
    sectionY: [values[7], values[8], values[9]],
  };
}

export function beamSections(
  properties: readonly Property[],
  materials: readonly Pick<Material, "id" | "poisson">[],
): Map<number, BeamSection> {
  const sections = new Map<number, BeamSection>();
  for (const property of properties) {
    if (property.beamBody === undefined) continue;
    const material = materials.find((m) => m.id === property.materialId);
    if (material === undefined)
      throw new Error(
        `beam body ${property.id} names material ${property.materialId}, which the model does not have`,
      );
    sections.set(property.id, beamSectionOfBody(property.beamBody, material));
  }
  return sections;
}

export function withBeamSections<P extends Property>(
  properties: readonly P[],
  materials: readonly Material[],
): P[] {
  const sections = beamSections(properties, materials);
  return properties.map((property) => {
    const beam = sections.get(property.id);
    return beam === undefined ? property : { ...property, beam };
  });
}

export function withBeamModel<
  M extends {
    nodes: Node[];
    elements: Element[];
    materials: Material[];
    properties: Property[];
    surfaceTriangles?: [number, number, number][] | null;
    surfaceFaceIds?: number[] | null;
    beamJoints?: BeamJoint[];
  },
>(model: M): M {
  if (!model.properties.some((p) => p.beamBody !== undefined)) return model;
  return {
    ...model,
    properties: withBeamSections(model.properties, model.materials),
    beamJoints: beamJoints(
      {
        nodes: model.nodes,
        elements: model.elements,
        surfaceTriangles: model.surfaceTriangles ?? null,
        surfaceFaceIds: model.surfaceFaceIds ?? null,
      },
      model.properties,
    ),
  };
}

export function sharedFacesOf(
  solid: number,
  interfaces: readonly {
    bodyA: number;
    bodyB: number;
    faceIds: number[];
    removed?: true;
  }[],
  suppressed: ReadonlySet<number>,
): number[] {
  const faces = new Set<number>();
  for (const i of interfaces) {
    if (i.removed) continue;
    const other =
      i.bodyA === solid ? i.bodyB : i.bodyB === solid ? i.bodyA : null;
    if (other === null || suppressed.has(other)) continue;
    for (const face of i.faceIds) faces.add(face);
  }
  return [...faces].sort((a, b) => a - b);
}
