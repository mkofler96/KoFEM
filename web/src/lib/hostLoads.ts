// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The loads a page around KoFEM hands over with a part (lib/embedMessages):
// what acts on it where it is joined to its neighbours. The host knows the
// joints, not the CAD faces, so each takes the round faces around its axis. A
// coupling grips them at the joint, one joint is held there, and the forces and
// moments of the others act on theirs. All of it waits for the first mesh
// (lib/waitingGroups).

import { tr } from "../i18n/useLocale";
import { boundaryMessages } from "../i18n/messages/boundary";
import { useModelStore } from "../store/modelStore";
import type { BodyAcceleration } from "../workers/solverTypes";
import type { Vec3 } from "./cadFaceProperties";
import { ALL_DOFS, type CouplingKind } from "./coupling";
import { selectionName } from "./facePick";
import { facePicks, withRoundFaces } from "./roundFaces";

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

/** Couples the joint's faces to its point, and gives the point to put the
 *  support or load on. */
function grip(joint: HostJoint, faces: Uint32Array, kind: CouplingKind) {
  const node = useModelStore
    .getState()
    .prepareCouplingGroup(
      joint.name,
      facePicks(faces),
      joint.at,
      kind,
      ALL_DOFS,
    );
  const pick = { nodeIds: [node] };
  const label = selectionName("point", pick, 1);
  return [{ ...pick, geometry: "point" as const, label }];
}

/** Puts the loads on the open part. Throws before it has put any on, naming a
 *  joint without a round face. */
export async function prepareHostLoads({
  held,
  acting,
  acceleration,
}: HostLoads): Promise<void> {
  const joints = [held, ...acting];
  const faces = await withRoundFaces((round) =>
    joints.map(({ at, axis }) =>
      round.around(Float64Array.from(at), Float64Array.from(axis)),
    ),
  );
  const missing = joints.find((_, index) => faces[index].length === 0);
  if (missing) throw new Error(tr(boundaryMessages).noRoundFace(missing.name));

  const { createBcGroup, createLoadGroup, setAcceleration } =
    useModelStore.getState();
  // The held joint has to be fixed, which only a kinematic coupling allows;
  // the others leave the faces they grip as flexible as they are.
  createBcGroup(
    grip(held, faces[0], "kinematic"),
    ALL_DOFS,
    ALL_DOFS.map(() => 0),
    held.name,
  );
  acting.forEach((joint, index) => {
    const point = grip(joint, faces[index + 1], "distributing");
    for (const kind of ["force", "moment"] as const) {
      const vector = joint[kind];
      if (vector.every((value) => value === 0)) continue;
      const dof = kind === "force" ? 0 : 3;
      createLoadGroup(point, dof, 0, kind, vector, joint.name);
    }
  });
  setAcceleration(acceleration);
}
