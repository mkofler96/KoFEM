// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Beams in the app (KOF-552): the angle bracket split into arms and corner
// (examples/simulations/winkel.mjs, junction-regions), both arms set to Beam
// in the Geometry panel, meshed, clamped and pushed on the arms' end faces,
// and solved. Its top must move as the all-solid bracket's does: the
// dataset's fillet-refinement result.

import { expect, test, type Page } from "@playwright/test";
import winkel from "../../examples/simulations/winkel.mjs";
import { importStepText } from "./fixtures/split";
import {
  applySplit,
  buildByHand,
  resolveFace,
  snapshot,
  type Recipe,
} from "./fixtures/recipe";
import { openBody, openTree } from "./fixtures/tree";

// examples/dataset/simulations/winkel/fillet-refinement/summary.json.
const ALL_SOLID_TOP = -0.6344635966353317;

const solid = winkel["junction-regions"].recipe as unknown as Recipe;
// Half the bracket's 10 mm thickness: points on its faces at mid-depth.
const MID_Z = 5;
const recipe: Recipe = {
  ...solid,
  discretization: {
    kind: "mixed",
    bodies: [
      { body: { at: [40, 0, MID_Z] }, kind: "beam" },
      { body: { at: [100, 60, MID_Z] }, kind: "beam" },
      { body: { at: [100, 7.5, MID_Z] }, kind: "solid" },
    ],
  },
  // Beams join linear tetrahedra; the corner at 2 mm, the arms' axes at 5.
  mesh: {
    ...solid.mesh,
    order: 1,
    regionSizes: [{ faces: [{ at: [100, 7.5, MID_Z] }], size: 2 }],
  },
};

// The displacement along x of the beam node on CAD face `face`: the node at
// the centroid of a Beam body's end face.
async function endDisplacementX(page: Page, face: number): Promise<number> {
  return page.evaluate((cadFace) => {
    interface State {
      nodes: { x: number; y: number; z: number }[];
      properties: {
        beamBody?: {
          startFace: number;
          endFace: number;
          start: number[];
          end: number[];
        };
      }[];
      result: { displacements: ArrayLike<number> } | null;
    }
    const st = (
      window as unknown as { __kofemStore: { getState(): State } }
    ).__kofemStore.getState();
    const beam = st.properties.find(
      (p) =>
        p.beamBody?.startFace === cadFace || p.beamBody?.endFace === cadFace,
    )?.beamBody;
    if (!beam || !st.result)
      throw new Error(`no beam ends at face ${cadFace}, or no result`);
    const at = beam.startFace === cadFace ? beam.start : beam.end;
    const index = st.nodes.findIndex(
      (n) => Math.hypot(n.x - at[0], n.y - at[1], n.z - at[2]) < 1e-6,
    );
    if (index < 0) throw new Error(`no node at the end face ${cadFace}`);
    return st.result.displacements[3 * index];
  }, face);
}

test("the angle bracket with both arms as beams moves its top as the all-solid bracket does @pipeline", async ({
  page,
}) => {
  await buildByHand(page, recipe);
  const snap = await snapshot(page);
  const top = resolveFace(snap, [95, 100, MID_Z]).cadFaceId;
  const value = await endDisplacementX(page, top);
  const elements = snap.elements.length;
  console.log(
    `[beams] top displacement along the load: ${value} mm (all solid ${ALL_SOLID_TOP} mm), ${elements} elements`,
  );
  expect(Math.abs(value / ALL_SOLID_TOP - 1)).toBeLessThan(0.02);
  expect(snap.elements.filter((e) => e.type === "CBEAM")).toHaveLength(34);

  // The Mesh panel lists each arm as beam elements with its section.
  await openTree(page, "mesh");
  await expect(page.getByTestId(/^mesh-beam-/)).toHaveCount(2);
  await expect(page.getByTestId(/^mesh-beam-/).first()).toContainText(
    "17 beam elements",
  );
});

test("the corner of the angle bracket is refused as a beam, with the reason @pipeline", async ({
  page,
}) => {
  await importStepText(page, recipe.step());
  for (const split of recipe.splits) await applySplit(page, split);
  const snap = await snapshot(page);
  const face = resolveFace(snap, [100, 7.5, MID_Z]).cadFaceId;
  const corner = snap.tess.bodyIds[snap.tess.faceIds.indexOf(face)];
  await openBody(page, corner);
  const select = page.getByTestId(`body-type-${corner}`);
  await select.selectOption("beam");
  await expect(page.getByTestId(`beam-refusal-${corner}`)).toContainText(
    "is curved along the length",
  );
  await expect(select).toHaveValue("solid");
});
