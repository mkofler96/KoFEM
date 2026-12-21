// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A beam bolt through an open cavity, tied to the cavity's inner surface
// (KOF-658): the crane hook's bolt in its eye (TU Wien FE-Lab 317.051,
// Aufgabe 7), as a pin through the open slot of a plate. The pin is set to
// Beam, rests on the slot's bottom with 0.1 mm of clearance, carries 1000 N
// on each of its end faces, and an RBE3 ties the slot's bottom to the pin's
// own node there. The plate's clamp must carry both loads, and the pin must
// count as held.

import { expect, test, type Page } from "@playwright/test";
import {
  extrudedSpansStep,
  line,
  circleLoop,
} from "../../examples/gallery/step-prism.mjs";
import { APP_STEEL } from "../../examples/validation/lib/recipe.mjs";
import {
  buildByHand,
  fillCoupling,
  snapshot,
  type BuildSteps,
  type CouplingStep,
  type FaceRef,
} from "./fixtures/recipe";
import { openBody } from "./fixtures/tree";

// The plate: 24 mm wide (x), 20 mm tall (y), 8 mm thick (z), its slot open to
// the top, 8 mm wide, its bottom at y = 10. The pin: 6 mm round, from
// z = −12 to 20 mm, its axis 3.1 mm above the slot's bottom.
const SLOT_BOTTOM = 10;
const AXIS: [number, number] = [12, SLOT_BOTTOM + 3.1];
const PIN: [number, number] = [-12, 20];
const END_FORCE = 1000;

function pinInSlot(): string {
  return extrudedSpansStep(
    [
      {
        profile: {
          outer: [
            line([24, 0]),
            line([24, 20]),
            line([16, 20]),
            line([16, SLOT_BOTTOM]),
            line([8, SLOT_BOTTOM]),
            line([8, 20]),
            line([0, 20]),
            line([0, 0]),
          ],
          holes: [],
        },
        from: 0,
        to: 8,
      },
      {
        profile: { outer: circleLoop(AXIS, 3, true), holes: [] },
        from: PIN[0],
        to: PIN[1],
      },
    ],
    "Pin in an open slot",
  );
}

const pinEnd = (z: number): FaceRef => ({ at: [AXIS[0], AXIS[1], z] });

// An RBE3 from the slot's bottom to the pin's axis point over it.
const SLOT_COUPLING: CouplingStep = {
  faces: [{ at: [12, SLOT_BOTTOM, 4] }],
  kind: "distributing",
  placeAt: "Beam axis (body 2)",
};

const recipe: BuildSteps = {
  step: pinInSlot,
  splits: [],
  discretization: {
    kind: "mixed",
    bodies: [
      { body: { at: [12, 0, 4] }, kind: "solid" },
      { body: pinEnd(PIN[1]), kind: "beam" },
    ],
  },
  mesh: { maxElementSize: 2, order: 1 },
  material: APP_STEEL,
  supports: [
    { name: "Clamp", faces: [{ at: [12, 0, 4] }], dofs: [0, 1, 2], value: 0 },
  ],
  loads: PIN.map((z, k) => ({
    name: `End ${k + 1}`,
    kind: "force",
    faces: [pinEnd(z)],
    components: [0, -END_FORCE, 0],
  })),
  couplings: [SLOT_COUPLING],
};

const couplingCount = (page: Page): Promise<number> =>
  page.evaluate(
    () =>
      (
        window as unknown as {
          __kofemStore: { getState(): { couplingGroups: unknown[] } };
        }
      ).__kofemStore.getState().couplingGroups.length,
  );

// Σ of the support reactions as Results → Reactions lists them.
async function shownReactionSum(page: Page): Promise<number[]> {
  await page.getByTestId("tree-add-results").click();
  await page.getByTestId("add-reactions").click();
  const rows = page.locator("[data-testid^='reaction-'][data-force]");
  await expect(rows.first()).toBeVisible();
  const sum = [0, 0, 0];
  for (const force of await rows.evaluateAll((all) =>
    all.map((row) => row.getAttribute("data-force") ?? ""),
  ))
    force.split(",").forEach((value, axis) => (sum[axis] += Number(value)));
  return sum;
}

test("a beam bolt through an open slot carries its end loads into the slot's bottom through a coupling at its own node @pipeline", async ({
  page,
}) => {
  await buildByHand(page, recipe);
  const snap = await snapshot(page);

  // The coupling's reference point is a node of the pin's beam, at the axis
  // point over the slot bottom's centroid.
  const ref = await page.evaluate(() => {
    const st = (
      window as unknown as {
        __kofemStore: {
          getState(): {
            couplingGroups: {
              refNodeId: number;
              name: string;
              point: number[];
            }[];
            elements: { type: string; nodeIds: number[] }[];
          };
        };
      }
    ).__kofemStore.getState();
    const [coupling] = st.couplingGroups;
    return {
      name: coupling.name,
      point: coupling.point,
      beamElements: st.elements.filter(
        (e) => e.type === "CBEAM" && e.nodeIds.includes(coupling.refNodeId),
      ).length,
    };
  });
  // The beam's own axis points come from Rust in floating point.
  [AXIS[0], AXIS[1], 4].forEach((value, axis) =>
    expect(ref.point[axis]).toBeCloseTo(value, 9),
  );
  expect(ref.beamElements).toBe(2);
  expect(snap.elements.some((e) => e.type === "CBEAM")).toBe(true);

  // The clamp carries both end loads.
  const sum = await shownReactionSum(page);
  console.log(`[beam-bolt] Σ reactions ${sum.join(", ")} N`);
  expect(Math.abs(sum[0])).toBeLessThan(1e-6 * END_FORCE);
  expect(Math.abs(sum[1] - 2 * END_FORCE)).toBeLessThan(1e-6 * END_FORCE);
  expect(Math.abs(sum[2])).toBeLessThan(1e-6 * END_FORCE);

  // The pin is held by the coupling: the Body panel does not call it unbonded.
  await openBody(page, 2);
  await expect(page.getByTestId("body-unbonded-note")).toHaveCount(0);

  // A second coupling at the same point of the pin is refused before the
  // model changes: two couplings cannot share one beam node.
  await fillCoupling(page, { ...SLOT_COUPLING, kind: "kinematic" });
  await page.getByTestId("apply-coupling").click();
  await expect(page.getByTestId("constraints-error")).toContainText(
    `Coupling "${ref.name}" already sits at this point of the beam.`,
  );
  expect(await couplingCount(page)).toBe(1);
  await expect(page.getByText("unbonded", { exact: true })).toHaveCount(0);
});
