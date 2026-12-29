// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A static case on the CAD faces of the open part, put on the model: a job's or
// a study's without a window (headless), and a study's in the app.

import type { BcFaceEntry } from "../store/boundaryGroups";
import { useModelStore } from "../store/modelStore";
import type { Vec3 } from "./cadFaceProperties";

type FacePick = Omit<BcFaceEntry, "id">;

export const DIRECTIONS = ["x", "y", "z"] as const;
export type Direction = (typeof DIRECTIONS)[number];

export interface OnFaces {
  name: string;
  /** CAD face numbers, as `describe` lists them. */
  faces: number[];
}

export type CaseLoad = OnFaces &
  /** N, N·mm and MPa; a positive pressure pushes on the face. */
  ({ force: Vec3 } | { moment: Vec3 } | { pressure: number });

export interface StaticSetup {
  /** Bodies left out of the analysis. */
  suppressed: number[];
  /** Pairs of bodies that touch without being joined. */
  apart: [number, number][];
  /** mm; null takes what KoFEM suggests for the part. */
  maxSize: number | null;
  minSize: number | null;
  order: 1 | 2;
  /** mm; a direction left out is free. */
  supports: (OnFaces & {
    displacement: Partial<Record<Direction, number>>;
  })[];
  loads: CaseLoad[];
}

const store = () => useModelStore.getState();

/** What the mesh depends on; before meshing. */
export function prepareMesh(setup: StaticSetup): void {
  for (const body of setup.suppressed) store().setBodySuppressed(body, true);
  for (const [a, b] of setup.apart) {
    const { interfaces } = store();
    if (interfaces === null) throw new Error("the part names no interfaces");
    const between = interfaces.find(
      ({ bodyA, bodyB }) =>
        (bodyA === a && bodyB === b) || (bodyA === b && bodyB === a),
    );
    if (!between) throw new Error(`bodies ${a} and ${b} do not touch`);
    store().removeInterface(between.id);
  }
  if (setup.maxSize !== null) store().setMaxElementSize(String(setup.maxSize));
  if (setup.minSize !== null) store().setMinElementSize(String(setup.minSize));
  store().setElementOrder(setup.order);
}

/** The supports and loads, on the faces as `picksOn` picks them. */
export function applyCase(
  { supports, loads }: StaticSetup,
  picksOn: (on: OnFaces) => FacePick[],
): void {
  for (const support of supports) {
    const held = DIRECTIONS.flatMap((direction, dof) => {
      const value = support.displacement[direction];
      return value === undefined ? [] : [{ dof, value }];
    });
    store().createBcGroup(
      picksOn(support),
      held.map(({ dof }) => dof),
      held.map(({ value }) => value),
      support.name,
    );
  }
  for (const each of loads) {
    const picks = picksOn(each);
    const { createLoadGroup } = store();
    if ("pressure" in each)
      createLoadGroup(
        picks,
        0,
        each.pressure,
        "pressure",
        undefined,
        each.name,
      );
    else if ("force" in each)
      createLoadGroup(picks, 0, 0, "force", each.force, each.name);
    else createLoadGroup(picks, 3, 0, "moment", each.moment, each.name);
  }
}
