// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The plane solve's input (planeRust.ts) for the 2D model in the store
// (KOF-522): its CPLANE3 mesh, numbered from 0 (applyPlaneMesh), its body's
// idealisation and thickness as they are now, the materials of its
// triangles, and the supports and loads mapped to the section's edges
// (lib/planeLoads). Throws, naming the body or the groups, for a model the
// plane solve cannot take.

import type { ModelState } from "../../store/modelStore";
import type { PlaneSolveInput } from "./planeRust";
import { planeLoadCase } from "../planeLoads";
import {
  isPlaneDiscretization,
  planeIdealisation,
  planeMeshTarget,
  sameBasis,
} from "../planeModel";
import { solidName } from "../regions";
import { tr } from "../../i18n/useLocale";
import { planeMessages } from "../../i18n/messages/plane";

export type PlaneSource = Pick<
  ModelState,
  | "planeMesh"
  | "nodes"
  | "elements"
  | "materials"
  | "properties"
  | "bcGroups"
  | "loadGroups"
  | "elementOrder"
>;

/** A 2D model's solve input, or why it has none; both null in 3D. */
export interface PlaneReading {
  input: PlaneSolveInput | null;
  refusal: string | null;
}

// A 2D model's supports and loads act on the section's edges (KOF-522): its
// plane solve input, or why a group cannot act in the plane, naming it.
export function planeReading(s: PlaneSource): PlaneReading {
  if (s.planeMesh === null) return { input: null, refusal: null };
  try {
    return { input: planeSolveInput(s), refusal: null };
  } catch (err) {
    if (!(err instanceof Error)) throw err;
    return { input: null, refusal: err.message };
  }
}

export function planeSolveInput(s: PlaneSource): PlaneSolveInput {
  const { planeMesh, nodes, elements, properties } = s;
  if (planeMesh === null)
    throw new Error("planeSolveInput: the model has no 2D mesh");
  // The bodies as they are now: still 2D, of one type and one thickness.
  const bodies = planeMesh.bodyIds.map((id, k) => {
    const body = properties.find((p) => p.id === id);
    const meshed = planeMesh.bases[k];
    const discretization = body?.discretization;
    if (
      !body ||
      !isPlaneDiscretization(discretization) ||
      body.planeBasis === undefined ||
      meshed === undefined ||
      !sameBasis(body.planeBasis.basis, meshed)
    )
      throw new Error(tr(planeMessages).meshStale(solidName(properties, id)));
    return { id, discretization };
  });
  const target = planeMeshTarget(properties);
  if (target.kind === "refused") throw new Error(target.message);
  if (
    target.kind !== "plane" ||
    target.bodies.map((p) => p.id).join() !== planeMesh.bodyIds.join()
  )
    throw new Error(
      tr(planeMessages).meshStale(
        bodies.map((p) => solidName(properties, p.id)).join(", "),
      ),
    );
  // planeMeshTarget holds them to one type; the first names it.
  const [{ discretization }] = bodies;
  nodes.forEach((node, index) => {
    if (node.id !== index)
      throw new Error(
        `planeSolveInput: node ${node.id} is at index ${index}; a 2D mesh is numbered from 0`,
      );
  });

  const materialIndex = new Map<number, number>();
  const materials: { young_modulus: number; poisson_ratio: number }[] = [];
  const materialOfTriangle = elements.map((element) => {
    if (element.type !== "CPLANE3")
      throw new Error(
        `planeSolveInput: element ${element.id} is a ${element.type}, not a 2D triangle`,
      );
    const property = properties.find((p) => p.id === element.propertyId);
    const material = s.materials.find((m) => m.id === property?.materialId);
    if (!material)
      throw new Error(
        `planeSolveInput: element ${element.id} has no material (property ${element.propertyId})`,
      );
    let index = materialIndex.get(material.id);
    if (index === undefined) {
      index = materials.length;
      materialIndex.set(material.id, index);
      materials.push({
        young_modulus: material.young,
        poisson_ratio: material.poisson,
      });
    }
    return index;
  });

  return {
    idealisation: planeIdealisation(discretization),
    thickness: target.thickness,
    elementOrder: s.elementOrder === 2 ? 2 : 1,
    frame: planeMesh.frame,
    mesh: {
      vertices: nodes.flatMap((n) => [n.x, n.y, n.z]),
      triangles: elements.flatMap((e) => e.nodeIds),
      edgeMidpoints: planeMesh.edgeMidpoints,
      materialOfTriangle,
    },
    materials,
    ...planeLoadCase(s.bcGroups, s.loadGroups, planeMesh),
  };
}
