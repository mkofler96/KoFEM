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
  chooseElementType,
  meshIt,
  resolveFace,
  snapshot,
  type Recipe,
} from "./fixtures/recipe";
import { openBody, openTree } from "./fixtures/tree";
import { saveReport } from "./fixtures/report";
import { drawnLinePoints, drawnSegments } from "./fixtures/viewport";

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
  // The corner at 2 mm, the arms' axes at 5.
  mesh: {
    ...solid.mesh,
    order: 1,
    regionSizes: [{ faces: [{ at: [100, 7.5, MID_Z] }], size: 2 }],
  },
};

// The displacement along x of the beam node on CAD face `face`: the node at
// the centroid of a Beam body's end face.
function endDisplacementX(page: Page, face: number): Promise<number> {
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

  // Each arm goes on into the corner, which is no thin plate.
  await openTree(page, "static");
  await expect(page.getByTestId("check-ok").first()).toBeVisible();
  await expect(page.getByTestId("check-fail")).toHaveCount(0);
});

test("the report lists each beam arm with its section, and says its stress numbers cover the corner only @pipeline", async ({
  page,
  browser,
}) => {
  await buildByHand(page, recipe);
  await openTree(page, "mesh");
  const rows = page.getByTestId(/^mesh-beam-/);
  await expect(rows).toHaveCount(2);
  const shown = await rows.evaluateAll((all) =>
    all.map((row) => ({
      id: Number(row.getAttribute("data-testid")?.replace("mesh-beam-", "")),
      area: Number(
        row
          .querySelector("[data-testid='beam-section-area']")
          ?.getAttribute("data-value"),
      ),
      j: Number(
        row
          .querySelector("[data-testid='beam-section-j']")
          ?.getAttribute("data-value"),
      ),
    })),
  );

  const { elements } = await snapshot(page);
  const { report } = await saveReport(page, browser);
  const fourDigits = (value: number) => String(Number(value.toPrecision(4)));
  for (const { id, area, j } of shown) {
    expect(area).toBeGreaterThan(0);
    const row = report.getByTestId(`report-body-${id}`);
    await expect(row).toHaveAttribute("data-element", "beam");
    await expect(row).toContainText("Beam, 2-node Timoshenko");
    await expect(row).toContainText(`A ${fourDigits(area)} mm²`);
    await expect(row).toContainText(`J ${fourDigits(j)} mm⁴`);
    // The bodies table's last column: the body's element count.
    await expect(row.locator("td").last()).toHaveText(
      String(
        elements.filter((e) => e.type === "CBEAM" && e.propertyId === id)
          .length,
      ),
    );
  }
  await expect(report.getByTestId("report-solid-stress-only")).toHaveText(
    "Solid regions only: the beams' stress is in the plot, not in these numbers yet.",
  );
  await report.context().close();
});

test("the angle bracket with beam arms and a quadratic corner moves its top as the all-solid bracket does @pipeline", async ({
  page,
}) => {
  await buildByHand(page, { ...recipe, mesh: { ...recipe.mesh, order: 2 } });
  const snap = await snapshot(page);
  const top = resolveFace(snap, [95, 100, MID_Z]).cadFaceId;
  const value = await endDisplacementX(page, top);
  console.log(
    `[beams] quadratic corner: top displacement along the load ${value} mm (all solid ${ALL_SOLID_TOP} mm)`,
  );
  expect(Math.abs(value / ALL_SOLID_TOP - 1)).toBeLessThan(0.01);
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

type Vec3 = [number, number, number];

function triples(values: number[]): Vec3[] {
  const out: Vec3[] = [];
  for (let k = 0; k < values.length; k += 3)
    out.push([values[k], values[k + 1], values[k + 2]]);
  return out;
}

// The arms' end-face centroids once the bracket is cut at x = 85 and y = 15:
// the bottom arm from the clamp to the cut, the upright from the cut to the
// top.
const ARM_AXES: [Vec3, Vec3][] = [
  [
    [0, 5, MID_Z],
    [85, 5, MID_Z],
  ],
  [
    [95, 15, MID_Z],
    [95, 100, MID_Z],
  ],
];
const SIDE = 10;
// Saint-Venant torsion constant of a solid rectangle by its series,
// J = (c³a/3)·[1 − (192c/(π⁵a)) Σ_{n odd} tanh(nπa/(2c))/n⁵] with a the long
// and c the short side (the series in
// <https://en.wikipedia.org/wiki/Torsion_constant>; derived in Timoshenko &
// Goodier, Theory of Elasticity, §109, a closed book), as
// crates/kofem-fem/tests/cross_section.rs checks the Rust section solve
// against it.
function rectangleTorsion(long: number, short: number): number {
  let series = 0;
  for (let k = 0; k < 50; k++) {
    const n = 2 * k + 1;
    series += Math.tanh((n * Math.PI * long) / (2 * short)) / n ** 5;
  }
  return (
    ((short ** 3 * long) / 3) *
    (1 - ((192 * short) / (Math.PI ** 5 * long)) * series)
  );
}

// The arms' 10 × 10 mm square section in closed form: A = a², I = a⁴/12 and
// J by the series. The Rust section solve the beam solve uses (kofem_fem
// beam_face_section) meets J within 0.1 % on its section mesh.
const SECTION = {
  area: SIDE ** 2,
  iy: SIDE ** 4 / 12,
  iz: SIDE ** 4 / 12,
  j: rectangleTorsion(SIDE, SIDE),
};

test("a Beam region shows its axis and section before meshing, and its A, I and J in the Mesh panel after @pipeline", async ({
  page,
}) => {
  await importStepText(page, recipe.step());
  for (const split of recipe.splits) await applySplit(page, split);
  await chooseElementType(page, recipe.discretization);

  // Before meshing: one axis per arm, between its end faces' centroids.
  await expect
    .poll(() => drawnSegments(page, "beam-preview-axis"))
    .toBe(ARM_AXES.length);
  const axisPoints = triples(await drawnLinePoints(page, "beam-preview-axis"));
  const sortedEnds = (points: Vec3[]) =>
    points.map((p) => p.map((v) => Math.round(v * 1e6) / 1e6).join(",")).sort();
  expect(sortedEnds(axisPoints)).toEqual(sortedEnds(ARM_AXES.flat()));

  // And its section's outline, on the plane of one of its end faces, no
  // farther from that end's centroid than the square's corners.
  expect(
    await drawnSegments(page, "beam-preview-section"),
  ).toBeGreaterThanOrEqual(4 * ARM_AXES.length);
  const section = triples(await drawnLinePoints(page, "beam-preview-section"));
  const corner = (SIDE / 2) * Math.SQRT2;
  for (const point of section) {
    const onAnEnd = ARM_AXES.some(([start, end]) => {
      const length = Math.hypot(...end.map((v, k) => v - start[k]));
      const along = end.map((v, k) => (v - start[k]) / length);
      return [start, end].some((centroid) => {
        const offset = point.map((v, k) => v - centroid[k]);
        const axial = offset.reduce((sum, v, k) => sum + v * along[k], 0);
        return Math.abs(axial) < 1e-4 && Math.hypot(...offset) <= corner + 1e-4;
      });
    });
    expect(onAnEnd, `section point ${point.join(", ")}`).toBe(true);
  }

  await meshIt(page, "add-mesh", recipe.mesh);
  // The mesh draws the beam elements instead.
  await expect.poll(() => drawnSegments(page, "beam-preview-axis")).toBe(0);

  // After meshing: each arm's A, Iy, Iz and J beside its element count.
  await openTree(page, "mesh");
  const rows = page.getByTestId(/^mesh-beam-\d+$/);
  await expect(rows).toHaveCount(ARM_AXES.length);
  for (const row of await rows.all()) {
    await expect(row).toContainText("beam elements");
    for (const [key, label, unit] of [
      ["area", "A", "mm²"],
      ["iy", "Iy", "mm⁴"],
      ["iz", "Iz", "mm⁴"],
      ["j", "J", "mm⁴"],
    ] as const) {
      const cell = row.getByTestId(`beam-section-${key}`);
      await expect(cell).toContainText(label);
      await expect(cell).toContainText(unit);
      const value = Number(await cell.getAttribute("data-value"));
      console.log(
        `[beams] ${label}: ${value} ${unit} (closed form ${SECTION[key]})`,
      );
      expect(Math.abs(value / SECTION[key] - 1)).toBeLessThan(1e-3);
    }
  }
});
