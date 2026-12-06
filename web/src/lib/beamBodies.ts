// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Bodies the user set to Beam (KOF-552): a straight extruded region modelled
// as a row of two-node beam elements (CBEAM) on its centroidal axis.
//
// The engine says whether a body is such a region and where its axis and end
// faces are (beam_region), and meshes an end face as the section
// (plane_basis). The mesh step keeps only the solid regions' tetrahedra: a
// beam body's nodes are its axis split at its element size, and each end
// that meets a solid region joins that region's face by a distributing
// coupling (lib/solve/beams beamJointCouplings). The section's properties
// come from the Rust module at solve time, for the body's material as it is
// then (Poisson's ratio sets the shear areas).
//
// TypeScript wires the engine's and the Rust module's answers to the store's
// ids; the geometry (axis, section, end nodes) is theirs.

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
import { NETGEN_OPTIONS } from "./engineOptions.js";
import { tr } from "../i18n/useLocale.js";
import { beamMessages } from "../i18n/messages/beams.js";

type Vec3 = [number, number, number];

export type { BeamRegionResult };

// What the mesh keeps of a beam body: its axis between the centroids of its
// end faces and the mesh of its section, an end face in space.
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

// Beam theory treats a beam as long next to its section; below this
// length / depth the section's own deformation and the joint matter, and the
// Geometry panel says so (KOF-552).
export const SHORT_BEAM_SLENDERNESS = 5;

// The section's triangles, per its largest dimension: fine enough that the
// torsion constant of a square section is within 0.1 % of its exact value on
// quadratic triangles (crates/kofem-fem/tests/cross_section.rs).
const SECTION_DIVISIONS = 16;

export type BeamCheck =
  | { kind: "beam"; region: Extract<BeamRegionResult, { recognised: true }> }
  | { kind: "refused"; message: string };

// Whether body `body` of the engine's cached shape can be a beam: a straight
// prism (beam_region) touching the other bodies at its end faces only. A
// side face shared with another body would be dropped from the joint.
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

// The engine's reason in the user's language; the engine's own sentence is
// English.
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

// The beam bodies of the cached shape as the mesh keeps them. Runs Netgen
// (plane_basis), so the caller resets the engine before it meshes again.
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

// Two beams meeting at an end face would each end there on their own: a
// beam joins a solid region only.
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

// The beam bodies' nodes and elements over a volume mesh whose nodes and
// elements are numbered densely from 0: each axis split into the fewest
// equal elements no longer than its body's size (kofem_fem beam_axis_points).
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

// The node at each end face of every beam body of the mesh: the beam's node
// at that face's centroid.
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

// The solid's nodes on each CAD face of the surface mesh.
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

// Every beam end that meets a solid region: the end node and the solid's
// nodes on the face they share, for the solve's distributing coupling.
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

// The end faces no solid region meets, by CAD face, each the one node a
// support or load picked on it acts on.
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

// Values per section beamFaceSection returns: the seven of a BeamSection,
// then its y axis and its centroid.
const FACE_SECTION_VALUES = 13;

// A beam body's section for its material: the stiffness data the solve
// takes, from the Rust module (kofem_fem beam_face_section).
export function beamSectionOfBody(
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

// The properties with every beam body's section for its material, as the
// solve takes them.
export function withBeamSections<P extends Property>(
  properties: readonly P[],
  materials: readonly Material[],
): P[] {
  return properties.map((property) => {
    const beam = property.beamBody;
    if (beam === undefined) return property;
    const material = materials.find((m) => m.id === property.materialId);
    if (material === undefined)
      throw new Error(
        `beam body ${property.id} names material ${property.materialId}, which the model does not have`,
      );
    return { ...property, beam: beamSectionOfBody(beam, material) };
  });
}

// A volume model as the coupled solve takes it: each Beam body's section
// for its material, and each beam end joined to the solid face it meets. A
// model without Beam bodies is returned as it is.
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

// The faces solid `solid` shares with the other solids it is joined to: the
// faces of every interface it is part of that the user has not removed, to
// a solid that is not suppressed.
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
