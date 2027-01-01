// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Contact in the Boundary conditions panel (KOF-485), on linear or quadratic
// elements (KOF-505): two picked surfaces
// that carry load where they touch and separate where they pull apart. A
// contact is its own kind under + Add, named Contact 1, Contact 2 … like a
// tie is Tie 1, and the static solve reports its pressure and status as results.
//
// Face picking needs 3D clicks, so the picked faces are written into the
// pick-session state the viewport writes (selectedFace); everything from the
// side toggle on is driven through the real UI.

import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";
import { boxHexMesh } from "../../examples/validation/lib/mesh.mjs";
import {
  hexBoxPart,
  nodesAtX,
  openInConstraints,
  pickFace,
} from "./fixtures/injectedModel";
import { addBoundary, openTree } from "./fixtures/tree";
import { saveReport } from "./fixtures/report";

interface ContactGroupState {
  id: number;
  name: string;
  facesA: { id: number; label: string; nodeIds: number[] }[];
  facesB: { id: number; label: string; nodeIds: number[] }[];
  finiteSliding: boolean;
}

interface ContactResultState {
  nodeIds: number[];
  pressure: Float64Array;
  closed: Uint8Array;
  force: number;
}

type Store = {
  getState(): {
    contactGroups: ContactGroupState[];
    result: {
      contact?: ContactResultState | null;
      run?: { elementOrder: number };
    } | null;
    resultType: string;
  };
  setState(s: object): void;
};

const GAP = 0.5;
const LENGTH = 10;
const SIDE = 4;
const PUSH = 1;
const YOUNG = 210000;
const OFFSET = 1000;

// Two hex boxes along x, 0.5 mm apart, meshed independently (box B finer).
function twoGappedBoxes() {
  const boxA = hexBoxPart(boxHexMesh(LENGTH, SIDE, SIDE, 4, 2, 2), {
    nodeOffset: 0,
    elementOffset: 1,
    propertyId: 1,
    shiftX: 0,
  });
  const boxB = hexBoxPart(boxHexMesh(LENGTH, SIDE, SIDE, 4, 3, 3), {
    nodeOffset: OFFSET,
    elementOffset: OFFSET + 1,
    propertyId: 2,
    shiftX: LENGTH + GAP,
  });
  const nodes = [...boxA.nodes, ...boxB.nodes];
  return {
    name: "Two boxes",
    nodes,
    elements: [...boxA.elements, ...boxB.elements],
    properties: [
      { id: 1, materialId: 1 },
      { id: 2, materialId: 1 },
    ],
    materials: [
      {
        id: 1,
        name: "Steel",
        young: 210000,
        poisson: 0.3,
        density: 7.85e-9,
        law: "linearElastic",
        color: "#4e79a7",
      },
    ],
    facingA: nodesAtX(nodes, LENGTH),
    facingB: nodesAtX(nodes, LENGTH + GAP),
    farB: nodesAtX(nodes, 2 * LENGTH + GAP),
  };
}

async function openConstraintsMode(page: Page) {
  const model = twoGappedBoxes();
  await openInConstraints(page, model);
  return model;
}

const contactState = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { __kofemStore: Store }).__kofemStore.getState()
        .contactGroups,
  );

// + Add → Contact, the two facing surfaces, Create Contact.
async function createContact(
  page: Page,
  model: ReturnType<typeof twoGappedBoxes>,
) {
  await addBoundary(page, "contact");
  await pickFace(page, model.facingA);
  await page.getByTestId("contact-side-b").click();
  await pickFace(page, model.facingB);
  await expect(page.getByTestId("contact-side-a")).toContainText("(1)");
  await expect(page.getByTestId("contact-side-b")).toContainText("(1)");
  await page.getByTestId("apply-contact").click();
}

test("a contact is its own kind: picked, named Contact 1, and deletable", async ({
  page,
}) => {
  const model = await openConstraintsMode(page);
  await createContact(page, model);

  const groups = await contactState(page);
  expect(groups).toHaveLength(1);
  expect(groups[0].name).toBe("Contact 1");
  expect(groups[0].facesA[0].nodeIds).toEqual(model.facingA);
  expect(groups[0].facesB[0].nodeIds).toEqual(model.facingB);
  await expect(page.getByTestId("tree-contact-1")).toHaveText("Contact 1");
  // Before a solve the contact's view shows no summary line.
  await page.getByTestId("tree-contact-1").click();
  await expect(page.getByTestId("panel-title")).toHaveText("Contact 1");
  await expect(page.getByTestId("contact-summary-1")).toHaveCount(0);

  await page.getByTestId("tree-delete-contact-1").click();
  await page
    .getByRole("dialog", { name: /^Delete / })
    .getByRole("button", { name: "Delete" })
    .click();
  await expect(page.getByTestId("tree-contact-1")).toHaveCount(0);
  expect(await contactState(page)).toHaveLength(0);
});

test("a contact needs both surfaces", async ({ page }) => {
  const model = await openConstraintsMode(page);
  await addBoundary(page, "contact");
  await pickFace(page, model.facingA);
  await page.getByTestId("apply-contact").click();
  await expect(page.getByTestId("constraints-error")).toContainText(
    "Surface B",
  );
  expect(await contactState(page)).toHaveLength(0);
});

// Roller supports, box B's far end pushed 1 mm towards box A across the
// 0.5 mm gap, a contact between the facing surfaces, solved at element order
// `order`, the contact sliding finitely where `finiteSliding` (KOF-597, set
// on the contact since KOF-613).
async function solvePushedAcrossGap(
  page: Page,
  order = 1,
  finiteSliding = false,
) {
  const model = await openConstraintsMode(page);
  await page.evaluate(
    ({ nodes, farB, order }) => {
      const constraints: object[] = [];
      for (const node of nodes) {
        if (node.x === 0) constraints.push({ nodeId: node.id, dof: 0 });
        if (node.y === 0) constraints.push({ nodeId: node.id, dof: 1 });
        if (node.z === 0) constraints.push({ nodeId: node.id, dof: 2 });
      }
      for (const nodeId of farB)
        constraints.push({ nodeId, dof: 0, prescribedValue: -1 });
      (window as unknown as { __kofemStore: Store }).__kofemStore.setState({
        constraints,
        elementOrder: order,
      });
    },
    { nodes: model.nodes, farB: model.farB, order },
  );
  await createContact(page, model);
  if (finiteSliding) {
    await page.getByTestId("tree-contact-1").click();
    await page.getByTestId("contact-sliding-1").check();
  }

  await openTree(page, "static");
  await page.getByRole("button", { name: /Run static solve/ }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __kofemStore: Store }).__kofemStore.getState()
            .result?.contact?.force ?? null,
      ),
    )
    .not.toBeNull();

  return model;
}

// Two bars in series: F = E·A·(push − gap) / 2L.
const EXPECTED_FORCE = (YOUNG * SIDE * SIDE * (PUSH - GAP)) / (2 * LENGTH);

test("the static solve reports the contact pressure and force", async ({
  page,
}) => {
  const model = await solvePushedAcrossGap(page);
  const contact = await page.evaluate(() => {
    const result = (
      window as unknown as { __kofemStore: Store }
    ).__kofemStore.getState().result;
    const found = result?.contact;
    if (!found) throw new Error("no contact result");
    return {
      nodeIds: found.nodeIds,
      pressure: Array.from(found.pressure),
      closed: Array.from(found.closed),
      force: found.force,
    };
  });
  expect(
    Math.abs(contact.force - EXPECTED_FORCE) / EXPECTED_FORCE,
  ).toBeLessThan(1e-4);
  // Box B's facing surface is the finer one: its 16 nodes carry the contact,
  // all touching, in store node ids.
  expect([...contact.nodeIds].sort((a, b) => a - b)).toEqual(
    [...model.facingB].sort((a, b) => a - b),
  );
  expect(contact.closed.every((closed) => closed === 1)).toBe(true);

  // The contact's own view says what it carried.
  await page.getByTestId("tree-contact-1").click();
  await expect(page.getByTestId("contact-summary-1")).toContainText(
    "16 of 16 nodes touching",
  );

  // Results → + Add offers the contact pressure, and plotting it colours
  // the mesh by it.
  await page.getByTestId("tree-add-results").click();
  await page.getByTestId("add-plot-contact-pressure").click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __kofemStore: Store }).__kofemStore.getState()
            .resultType,
      ),
    )
    .toBe("Contact pressure");
  await page.getByTestId("tree-add-results").click();
  await expect(page.getByTestId("add-plot-contact-status")).toBeVisible();
});

// At element order 2 (KOF-505) the same two bars: the conditions sit on the
// 9-node faces, and the facing vertices report the same force at one
// uniform pressure.
test("at element order 2 the two bars carry the same force at a uniform pressure", async ({
  page,
}) => {
  const model = await solvePushedAcrossGap(page, 2);
  const contact = await page.evaluate(() => {
    const result = (
      window as unknown as { __kofemStore: Store }
    ).__kofemStore.getState().result;
    const found = result?.contact;
    if (!found) throw new Error("no contact result");
    return {
      order: result.run?.elementOrder,
      nodeIds: found.nodeIds,
      pressure: Array.from(found.pressure),
      closed: Array.from(found.closed),
      force: found.force,
    };
  });
  expect(contact.order).toBe(2);
  expect(
    Math.abs(contact.force - EXPECTED_FORCE) / EXPECTED_FORCE,
  ).toBeLessThan(1e-4);
  expect([...contact.nodeIds].sort((a, b) => a - b)).toEqual(
    [...model.facingB].sort((a, b) => a - b),
  );
  expect(contact.closed.every((closed) => closed === 1)).toBe(true);
  const uniform = EXPECTED_FORCE / (SIDE * SIDE);
  for (const pressure of contact.pressure)
    expect(Math.abs(pressure - uniform) / uniform).toBeLessThan(1e-4);
  await page.getByTestId("tree-contact-1").click();
  await expect(page.getByTestId("contact-summary-1")).toContainText(
    "16 of 16 nodes touching",
  );
});

// Finite sliding (KOF-597) is set on each contact (KOF-613), and pairs that
// contact anew on the displaced surfaces: the bars, which do not slide,
// carry the same force, and the tree and the report say how the contact was
// paired.
test("a contact set to slide finitely keeps it and carries the same force", async ({
  page,
  browser,
}) => {
  await solvePushedAcrossGap(page, 1, true);
  const solved = await page.evaluate(() => {
    const state = (
      window as unknown as { __kofemStore: Store }
    ).__kofemStore.getState();
    return {
      finiteSliding: state.contactGroups.map((group) => group.finiteSliding),
      force: state.result?.contact?.force ?? null,
    };
  });
  expect(solved.finiteSliding).toEqual([true]);
  if (solved.force === null) throw new Error("no contact result");
  expect(Math.abs(solved.force - EXPECTED_FORCE) / EXPECTED_FORCE).toBeLessThan(
    1e-4,
  );
  // The Solve panel no longer holds it.
  await expect(page.getByTestId("finite-sliding")).toHaveCount(0);
  await expect(page.getByTestId("tree-contact-1")).toContainText(
    "Finite sliding",
  );
  await page.getByTestId("tree-contact-1").click();
  await expect(page.getByTestId("contact-sliding-1")).toBeChecked();
  const { report } = await saveReport(page, browser);
  await expect(report.getByTestId("report-contact-sliding-1")).toHaveAttribute(
    "data-sliding",
    "finite",
  );

  // Large deformation always pairs on the deformed surfaces: no choice.
  // Switching it clears the solve above, which the report already holds.
  await openTree(page, "static");
  await page.getByTestId("large-deformation").check();
  await page.getByTestId("tree-contact-1").click();
  await expect(page.getByTestId("contact-sliding-1")).toHaveCount(0);
  await expect(page.getByTestId("contact-sliding-1-large")).toBeVisible();
});

// The report of a contact model (KOF-504) names the contact, what it
// carried and how the solve found it, and draws the contact pressure plot.
test("a contact model's report lists the contact, its force and its pressure figure", async ({
  page,
  browser,
}) => {
  const model = await solvePushedAcrossGap(page);
  const iterations = await page.evaluate(
    () =>
      (window as unknown as { __kofemStore: Store }).__kofemStore.getState()
        .result?.contact?.iterations ?? null,
  );
  if (iterations === null) throw new Error("the solve has no contact result");
  await page.getByTestId("tree-add-results").click();
  await page.getByTestId("add-plot-contact-pressure").click();

  const { report, requests } = await saveReport(page, browser);
  expect(requests.filter((url) => !url.startsWith("data:"))).toEqual([]);

  const definition = report.getByTestId("report-contact-def-1");
  await expect(definition).toHaveText("Contact 1");
  // Surface A, surface B as the contact names them, each face with the body
  // it is on (KOF-632), their node counts (box A's coarser face has 3 × 3
  // nodes, box B's finer one 4 × 4), and how far the contact let them slide.
  const [group] = await contactState(page);
  const labels = (faces: { label: string }[], body: number) =>
    faces.map((face) => `${face.label} · Body ${body}`).join(", ");
  await expect(report.locator("tr", { has: definition })).toHaveText(
    `Contact 1${labels(group.facesA, 1)}${labels(group.facesB, 2)}${model.facingA.length}/${model.facingB.length}Small sliding`,
  );

  const result = report.getByTestId("report-contact-1");
  const force = Number(await result.getAttribute("data-force"));
  expect(Math.abs(force - EXPECTED_FORCE) / EXPECTED_FORCE).toBeLessThan(1e-4);
  await expect(result).toHaveAttribute("data-touching", "16");
  await expect(result).toHaveAttribute("data-total", "16");
  expect(Number(await result.getAttribute("data-peak"))).toBeGreaterThan(0);
  await expect(report.getByTestId("report-contact-iterations")).toHaveAttribute(
    "data-value",
    String(iterations),
  );

  const path = report.getByTestId("report-solver-path");
  await expect(path).toHaveAttribute("data-contact", "active-set");
  await expect(path).toHaveText(
    "Solid with frictionless contact (nonlinear: active set; static)",
  );

  const figure = report.getByTestId("report-figure-contact-pressure");
  await expect(figure).toHaveAttribute("src", /^data:image\/png;base64,/);
  expect(
    await figure.evaluate((img: HTMLImageElement) => img.naturalWidth),
  ).toBeGreaterThan(0);
});

// A report saved from the contact pressure plot with the legend limits set
// by hand: the figure is drawn in those limits, so its legend states them.
test("the contact pressure figure's legend is the range its plot draws", async ({
  page,
  browser,
}) => {
  await solvePushedAcrossGap(page);
  await page.getByTestId("tree-add-results").click();
  await page.getByTestId("add-plot-contact-pressure").click();
  // The plot keeps its limits (KOF-631), so they are set as the legend
  // editor sets them, on the plot shown.
  await page.evaluate(() =>
    (
      window as unknown as {
        __kofemStore: {
          getState(): {
            setLegendRange(range: { min: number; max: number }): void;
          };
        };
      }
    ).__kofemStore
      .getState()
      .setLegendRange({ min: 0, max: 1000 }),
  );

  const { report } = await saveReport(page, browser, "tree-plot-2");

  const legend = report.getByTestId("report-contact-legend");
  await expect(legend).toContainText("1.00e+3");
  await expect(legend).not.toContainText("5.25e+3");
});

// Box B on no support, pushed by a force (KOF-501): only the contact holds
// it, and only along x. It is pressed onto box A across the gap all the
// same; a load across the contact is refused, naming the body and motion.
test("a box only the contact holds is pressed on, and a load across it is refused", async ({
  page,
}) => {
  const model = await openConstraintsMode(page);
  const push = async (sideways: number) => {
    await page.evaluate(
      ({ nodes, farB, offset, sideways }) => {
        const constraints: object[] = [];
        for (const node of nodes) {
          if (node.id >= offset) continue;
          if (node.x === 0) constraints.push({ nodeId: node.id, dof: 0 });
          if (node.y === 0) constraints.push({ nodeId: node.id, dof: 1 });
          if (node.z === 0) constraints.push({ nodeId: node.id, dof: 2 });
        }
        const loads = farB.flatMap((nodeId) => [
          { nodeId, dof: 0, value: -1000 / farB.length },
          { nodeId, dof: 1, value: sideways / farB.length },
        ]);
        (window as unknown as { __kofemStore: Store }).__kofemStore.setState({
          constraints,
          loads,
          result: null,
        });
      },
      { nodes: model.nodes, farB: model.farB, offset: OFFSET, sideways },
    );
  };
  await push(0);
  await createContact(page, model);
  await openTree(page, "static");
  await page.getByRole("button", { name: /Run static solve/ }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __kofemStore: Store }).__kofemStore.getState()
            .result?.contact?.force ?? null,
      ),
    )
    .not.toBeNull();
  const force = await page.evaluate(
    () =>
      (window as unknown as { __kofemStore: Store }).__kofemStore.getState()
        .result?.contact?.force ?? null,
  );
  expect(Math.abs((force ?? 0) - 1000) / 1000).toBeLessThan(1e-4);

  await push(10);
  await openTree(page, "static");
  await page.getByRole("button", { name: /Run static solve/ }).click();
  await expect(
    page.getByText(
      "Body 2 is held only by contact, which cannot stop it: its load would make it move along Y.",
    ),
  ).toBeVisible();
});

test("a model without contact offers no contact results", async ({ page }) => {
  const model = await openConstraintsMode(page);
  await page.evaluate((count) => {
    const store = (
      window as unknown as {
        __kofemStore: {
          getState(): { setResult(result: object): void };
        };
      }
    ).__kofemStore;
    store.getState().setResult({
      displacements: new Float64Array(count * 3),
    });
  }, model.nodes.length);
  await page.getByTestId("tree-add-results").click();
  await expect(page.getByTestId("add-plot-contact-pressure")).toHaveCount(0);
  await expect(page.getByTestId("add-plot-contact-status")).toHaveCount(0);
  await expect(page.getByTestId("add-plot-ux")).toBeVisible();
});

// KOF-683: a plot keeps its field through a solve that no longer has it. The
// dropdown names that field, the panel says that the result lacks it, and
// every field the result has can be picked from there.
test("a contact pressure plot names its field after a solve without the contact", async ({
  page,
}) => {
  await solvePushedAcrossGap(page);
  const field = page.getByTestId("plot-field");
  await field.selectOption("Contact pressure");
  await expect(page.getByTestId("plot-field-missing")).toHaveCount(0);

  await page.getByTestId("tree-delete-contact-1").click();
  await page
    .getByRole("dialog", { name: /^Delete / })
    .getByRole("button", { name: "Delete" })
    .click();
  // Without the contact nothing stops box B, so it moves the full push.
  await openTree(page, "static");
  await page.getByRole("button", { name: /Run static solve/ }).click();
  const solved = () =>
    page.evaluate(() => {
      const { result, resultPlots } = (
        window as unknown as {
          __kofemStore: {
            getState(): {
              result: { contact?: object | null } | null;
              resultPlots: { field: string }[];
            };
          };
        }
      ).__kofemStore.getState();
      return {
        withoutContact: result !== null && !result.contact,
        fields: resultPlots.map((plot) => plot.field),
      };
    });
  await expect
    .poll(solved)
    .toEqual({ withoutContact: true, fields: ["Contact pressure"] });

  await expect(field).toHaveValue("Contact pressure");
  await expect(page.getByTestId("plot-field-missing")).toHaveText(
    "This result has no “Contact pressure”.",
  );

  await field.selectOption("Displacement (magnitude)");
  expect((await solved()).fields).toEqual(["Displacement (magnitude)"]);
  await expect(page.getByTestId("plot-field-missing")).toHaveCount(0);
  await expect(page.getByTestId("probe-row-max")).toBeVisible();
});
