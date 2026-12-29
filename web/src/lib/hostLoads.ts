// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The loads a page around KoFEM hands over with a part (lib/embedMessages):
// what acts on it where it is joined to its neighbours. The host knows the
// joints, not the CAD faces, so each is found here: the round faces around the
// joint's axis. A coupling grips them at the joint, one joint is held there,
// and the forces and moments of the others act on theirs.

import { tr } from "../i18n/useLocale";
import { boundaryMessages } from "../i18n/messages/boundary";
import type { StepTessellation } from "../store/geometrySlice";
import { useModelStore } from "../store/modelStore";
import type { BodyAcceleration } from "../workers/solverTypes";
import type { CadFaceProperties, Vec3 } from "./cadFaceProperties";
import { ALL_DOFS } from "./coupling";
import { selectionName } from "./facePick";

/** A joint of the part: a point on its axis (mm) and the axis' direction. */
export interface HostJoint {
  name: string;
  at: Vec3;
  axis: Vec3;
}

export interface HostLoads {
  held: HostJoint;
  /** On the part, N and N·mm, the moment about the joint's point. */
  acting: (HostJoint & { force: Vec3; moment: Vec3 })[];
  /** Its own weight and inertia. */
  acceleration: BodyAcceleration;
}

const ALIGNED = 1 - 1e-6;
// How far a round face may be off the joint, in mm and as a share of its
// radius: hosts and STEP files round their numbers.
const OFF = 0.01;
const OFF_SHARE = 1e-3;

/** A cylindrical or conical CAD face, and from where to where along the axis it
 *  goes. */
export interface RoundFace {
  id: number;
  kind: "cylinder" | "cone";
  /** A cone's where it is widest. */
  radius: number;
  /** In mm from the joint's point, the way its axis points. */
  start: number;
  end: number;
}

const mean = (values: readonly number[]): number =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

/** How far the points are at most from the straight line that fits them best
 *  (least squares), measured in y. */
function offLine(points: readonly (readonly [number, number])[]): number {
  const x0 = mean(points.map(([x]) => x));
  const y0 = mean(points.map(([, y]) => y));
  const spread = mean(points.map(([x]) => (x - x0) ** 2));
  const slope =
    spread > 0 ? mean(points.map(([x, y]) => (x - x0) * (y - y0))) / spread : 0;
  return points.reduce(
    (most, [x, y]) => Math.max(most, Math.abs(y - y0 - slope * (x - x0))),
    0,
  );
}

/** The cylindrical and conical CAD faces around `joint`'s axis. */
export function roundFaces(
  { name, at, axis }: HostJoint,
  { points, triangles, faceIds }: StepTessellation,
  cadFaces: readonly CadFaceProperties[],
): RoundFace[] {
  if (!faceIds) throw new Error("the geometry does not name its CAD faces");
  const length = Math.hypot(...axis);
  if (!(length > 0)) throw new Error(`the axis of ${name} has no direction`);
  const along = axis.map((value) => value / length);
  const downAxis = (point: readonly number[]): number =>
    point.reduce((sum, value, i) => sum + (value - at[i]) * along[i], 0);
  const away = (point: readonly number[]): number => {
    const down = downAxis(point);
    return Math.hypot(
      ...point.map((value, i) => value - at[i] - down * along[i]),
    );
  };
  const allowed = (radius: number) => Math.max(OFF, OFF_SHARE * radius);
  const found = new Map<number, RoundFace>();
  // How far down the axis and away from it each cone's corners are.
  const cones = new Map<number, [number, number][]>();
  cadFaces.forEach((face, index) => {
    if (face.kind !== "cylinder" && face.kind !== "cone") return;
    const turned = face.axis.reduce((sum, v, i) => sum + v * along[i], 0);
    if (Math.abs(turned) > ALIGNED)
      found.set(index + 1, {
        id: index + 1,
        kind: face.kind,
        radius: face.kind === "cylinder" ? face.radius : 0,
        start: Infinity,
        end: -Infinity,
      });
  });
  triangles.forEach((corners, index) => {
    const face = found.get(faceIds[index]);
    if (!face) return;
    for (const corner of corners) {
      const point = points[corner];
      const [down, radius] = [downAxis(point), away(point)];
      if (face.kind === "cone") {
        face.radius = Math.max(face.radius, radius);
        const cone = cones.get(face.id);
        if (cone) cone.push([down, radius]);
        else cones.set(face.id, [[down, radius]]);
      } else if (Math.abs(radius - face.radius) > allowed(face.radius)) {
        found.delete(face.id);
        return;
      }
      face.start = Math.min(face.start, down);
      face.end = Math.max(face.end, down);
    }
  });
  // A cone widens evenly along its own axis, and along no other beside it.
  for (const [id, corners] of cones) {
    const face = found.get(id);
    if (face && offLine(corners) > allowed(face.radius)) found.delete(id);
  }
  return [...found.values()];
}

/**
 * The CAD faces of the innermost cylinder around `joint`'s axis, the bore
 * before the outside around it; empty when none is.
 */
export function facesAround(
  joint: HostJoint,
  surface: StepTessellation,
  cadFaces: readonly CadFaceProperties[],
): number[] {
  const round = roundFaces(joint, surface, cadFaces).filter(
    ({ kind }) => kind === "cylinder",
  );
  const innermost = Math.min(...round.map(({ radius }) => radius));
  return round
    .filter(({ radius }) => radius - innermost <= OFF)
    .map(({ id }) => id);
}

export interface FoundLoads {
  loads: HostLoads;
  /** The CAD faces of each joint, the held one first. */
  faces: number[][];
}

/** The faces of every joint on the open part. Throws, naming one without. */
export function findHostLoads(loads: HostLoads): FoundLoads {
  const { stepSurface, cadFaces } = useModelStore.getState();
  if (!stepSurface || !cadFaces)
    throw new Error("the part has no geometry to put its loads on");
  const joints = [loads.held, ...loads.acting];
  const faces = joints.map((joint) =>
    facesAround(joint, stepSurface, cadFaces),
  );
  const missing = joints.find((_, index) => faces[index].length === 0);
  if (missing) throw new Error(tr(boundaryMessages).noRoundFace(missing.name));
  return { loads, faces };
}

/** Puts the loads on the mesh the model now has. */
export function applyHostLoads({ loads, faces }: FoundLoads): void {
  const { surfaceTriangles, surfaceFaceIds } = useModelStore.getState();
  if (!surfaceTriangles || !surfaceFaceIds)
    throw new Error("the mesh does not say which CAD faces it is on");
  const entries = (wanted: number[]) =>
    wanted.map((cadFaceId, index) => {
      const nodeIds = [
        ...new Set(
          surfaceTriangles
            .filter((_, at) => surfaceFaceIds[at] === cadFaceId)
            .flat(),
        ),
      ].sort((a, b) => a - b);
      if (nodeIds.length === 0)
        throw new Error(`the mesh has no nodes on CAD face ${cadFaceId}`);
      const pick = { nodeIds, cadFaceId };
      return {
        ...pick,
        geometry: "face" as const,
        label: selectionName("face", pick, index + 1),
      };
    });
  const store = () => useModelStore.getState();
  // The held joint has to be fixed, which only a kinematic coupling allows;
  // the others leave the faces they grip as flexible as they are.
  const grip = (
    joint: HostJoint,
    wanted: number[],
    kind: "kinematic" | "distributing",
  ) => {
    store().createCouplingGroup(entries(wanted), joint.at, kind, ALL_DOFS);
    const group = store().couplingGroups[store().couplingGroups.length - 1];
    store().renameCouplingGroup(group.id, joint.name);
    const pick = { nodeIds: [group.refNodeId] };
    return [
      {
        ...pick,
        geometry: "point" as const,
        label: selectionName("point", pick, 1),
      },
    ];
  };

  const { held, acting, acceleration } = loads;
  store().createBcGroup(
    grip(held, faces[0], "kinematic"),
    ALL_DOFS,
    ALL_DOFS.map(() => 0),
  );
  const supports = store().bcGroups;
  store().renameBcGroup(supports[supports.length - 1].id, held.name);
  acting.forEach((joint, index) => {
    const point = grip(joint, faces[index + 1], "distributing");
    for (const kind of ["force", "moment"] as const) {
      const vector = joint[kind];
      if (vector.every((value) => value === 0)) continue;
      store().createLoadGroup(point, kind === "force" ? 0 : 3, 0, kind, vector);
      const groups = store().loadGroups;
      store().renameLoadGroup(groups[groups.length - 1].id, joint.name);
    }
  });
  store().setAcceleration(acceleration);
}
