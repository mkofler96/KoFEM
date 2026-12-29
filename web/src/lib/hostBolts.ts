// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The bolts a page around KoFEM hands over in place of their bodies
// (lib/embedMessages): each becomes a kinematic coupling (RBE2) of the holes it
// sits in, so the parts it goes through move there as one rigid piece. It is
// put on the mesh once there is one (lib/waitingGroups).

import { tr } from "../i18n/useLocale";
import { boundaryMessages } from "../i18n/messages/boundary";
import type { StepTessellation } from "../store/geometrySlice";
import { useModelStore } from "../store/modelStore";
import type { CadFaceProperties, Vec3 } from "./cadFaceProperties";
import { ALL_DOFS } from "./coupling";
import { selectionName } from "./facePick";
import { roundFaces } from "./hostLoads";

/** A bolt from end to end (mm), and half its thread's nominal diameter. */
export interface HostBolt {
  name: string;
  from: Vec3;
  to: Vec3;
  radius: number;
}

// From the core hole of a thread to a wide clearance hole, as a share of the
// bolt's radius. A counterbore for the head is wider than that.
const NARROW = 0.75;
const WIDE = 1.25;
// The seat of a countersunk head, whose theoretical diameter is 2.24 times the
// thread's (ISO 10642). A wider cone is the part's own shape.
const HEAD = 2.4;

/** The CAD faces of the holes along the bolt, and of its countersunk head's
 *  seat. */
export function holesOf(
  { name, from, to, radius }: HostBolt,
  surface: StepTessellation,
  cadFaces: readonly CadFaceProperties[],
): number[] {
  const axis = to.map((value, i) => value - from[i]) as Vec3;
  const length = Math.hypot(...axis);
  return roundFaces({ name, at: from, axis }, surface, cadFaces)
    .filter(
      (face) =>
        face.radius >= NARROW * radius &&
        face.radius <= (face.kind === "cone" ? HEAD : WIDE) * radius &&
        face.start < length &&
        face.end > 0,
    )
    .map(({ id }) => id);
}

/** Couples the holes of every bolt on the open geometry. Throws once the others
 *  are in, naming those without a hole. */
export function prepareHostBolts(bolts: readonly HostBolt[]): void {
  const { stepSurface, cadFaces, prepareCouplingGroup } =
    useModelStore.getState();
  if (bolts.length === 0) return;
  if (!stepSurface || !cadFaces)
    throw new Error("the assembly has no geometry to put its bolts in");
  const loose: string[] = [];
  for (const bolt of bolts) {
    const holes = holesOf(bolt, stepSurface, cadFaces);
    if (holes.length === 0) {
      loose.push(bolt.name);
      continue;
    }
    prepareCouplingGroup(
      bolt.name,
      holes.map((cadFaceId, index) => {
        const pick = { nodeIds: [], cadFaceId };
        return {
          ...pick,
          geometry: "face" as const,
          label: selectionName("face", pick, index + 1),
        };
      }),
      bolt.from.map((value, i) => (value + bolt.to[i]) / 2) as Vec3,
      "kinematic",
      ALL_DOFS,
    );
  }
  if (loose.length > 0)
    throw new Error(tr(boundaryMessages).noBoltHole(loose.join(", ")));
}
