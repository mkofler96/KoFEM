// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-684: a beam that ends on a thin plate is far too soft there, so the
// Solve panel says so before the solve, with the way out, and the report
// keeps it. Doing what it says clears it. A 50 × 50 × 3 mm tube, 200 mm long,
// stands on a 120 × 120 × 3 mm plate held at its four edges, and is pulled.

import { expect, test, type Page } from "@playwright/test";
import { extrudedSpansStep, line } from "../../examples/gallery/step-prism.mjs";
import { APP_STEEL } from "../../examples/validation/lib/recipe.mjs";
import { buildByHand, type BuildSteps, type Point } from "./fixtures/recipe";
import { openTree } from "./fixtures/tree";
import { saveReport } from "./fixtures/report";

const WARNING =
  "ends on a part only 3 mm thick: results may be far too soft. Split off the 25 mm of the beam next to it and set that piece to Solid.";
const TOP: Point = [23.5, 0, 200];

const square = (side: number): [number, number][] => [
  [-side / 2, -side / 2],
  [side / 2, -side / 2],
  [side / 2, side / 2],
  [-side / 2, side / 2],
];
// The tube in bodies between these heights.
const tubeOnPlate = (...heights: number[]) =>
  extrudedSpansStep(
    [
      {
        profile: { outer: square(120).map(line), holes: [] },
        from: -3,
        to: 0,
      },
      ...heights.slice(1).map((to, k) => ({
        profile: {
          outer: square(50).map(line),
          holes: [square(44).reverse().map(line)],
        },
        from: heights[k],
        to,
      })),
    ],
    "tube-on-plate",
  );

const edges: Point[] = [
  [60, 0, -1.5],
  [-60, 0, -1.5],
  [0, 60, -1.5],
  [0, -60, -1.5],
];
const recipe: BuildSteps = {
  step: () => tubeOnPlate(0, 200),
  splits: [],
  discretization: {
    kind: "mixed",
    bodies: [
      { body: { at: [60, 0, -1.5] }, kind: "solid" },
      { body: { at: [25, 0, 100] }, kind: "beam" },
    ],
  },
  mesh: { maxElementSize: 10, order: 2 },
  material: APP_STEEL,
  supports: [
    {
      name: "Plate edges",
      faces: edges.map((at) => ({ at })),
      dofs: [0, 1, 2],
      value: 0,
    },
  ],
  loads: [
    {
      name: "Pull",
      kind: "force",
      faces: [{ at: TOP }],
      components: [0, 0, 1000],
    },
  ],
};

// How far the beam's end node moves along the pull.
const pulled = (page: Page) =>
  page.evaluate(() => {
    interface State {
      nodes: { x: number; y: number; z: number }[];
      result: { displacements: ArrayLike<number> };
    }
    const { nodes, result } = (
      window as unknown as { __kofemStore: { getState(): State } }
    ).__kofemStore.getState();
    const end = nodes.findIndex(
      ({ x, y, z }) => Math.hypot(x, y, z - 200) < 1e-6,
    );
    return result.displacements[3 * end + 2];
  });

test("a beam that ends on a thin plate is warned of, with the way out, and the report keeps it @pipeline", async ({
  page,
  browser,
}) => {
  await buildByHand(page, recipe);
  console.log(`[beam-on-plate] on the plate: ${await pulled(page)} mm`);
  await openTree(page, "static");
  const warning = page.getByTestId("check-fail");
  await expect(warning).toHaveCount(1);
  await expect(warning).toContainText(WARNING);
  // The reason is on hover.
  await expect(warning.getByRole("img")).toHaveAccessibleName(
    /bends inside the beam's outline/,
  );
  // It does not stop the solve.
  await expect(
    page.getByRole("button", { name: /Run static solve/ }),
  ).toBeEnabled();

  const { report } = await saveReport(page, browser);
  await expect(report.locator("body")).toContainText(WARNING);
  await report.context().close();
});

test("25 mm of the tube kept solid on the plate clears the warning @pipeline", async ({
  page,
}) => {
  await buildByHand(page, {
    ...recipe,
    step: () => tubeOnPlate(0, 25, 200),
    discretization: {
      kind: "mixed",
      bodies: [
        { body: { at: [60, 0, -1.5] }, kind: "solid" },
        { body: { at: [25, 0, 12.5] }, kind: "solid" },
        { body: { at: [25, 0, 100] }, kind: "beam" },
      ],
    },
  });
  console.log(`[beam-on-plate] on a solid piece: ${await pulled(page)} mm`);
  await openTree(page, "static");
  await expect(page.getByTestId("check-ok").first()).toBeVisible();
  await expect(page.getByTestId("check-fail")).toHaveCount(0);
});
