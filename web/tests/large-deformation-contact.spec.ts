// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Large deformation with contact (KOF-487): a contact created in the
// Boundary conditions panel solves with the Solve panel's Large deformation
// option on, instead of being refused. Two rubber boxes of tetrahedra, half a
// millimetre apart, the far end of one pushed until both are compressed by a
// fifth of their length: the contact carries the closed-form force of two
// Neo-Hookean bars in series, and the contact results are offered as for a
// small-deformation solve.
//
// Face picking needs 3D clicks, so the picked faces are written into the
// pick-session state the viewport writes (selectedFace); everything from the
// side toggle on is driven through the real UI.

import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";
import { boxHexMesh } from "../../examples/validation/lib/mesh.mjs";
import { addBoundary, openTree } from "./fixtures/tree";

interface ContactResultState {
  pressure: Float64Array;
  closed: Uint8Array;
  force: number;
}

type Store = {
  getState(): {
    activeRun: { kind: string } | null;
    result: {
      contact?: ContactResultState | null;
      run?: { largeDeformation: { increments: number } | null };
    } | null;
    resultType: string;
    setSelectedFace(face: {
      nodeIds: number[];
      label: string;
      axis: "X" | "Y" | "Z";
      isMax: boolean;
    }): void;
  };
  setState(s: object): void;
};

const GAP = 0.5;
const LENGTH = 10;
const SIDE = 4;
const YOUNG = 100;
const POISSON = 0.3;
const STRETCH = 0.8;
const OFFSET = 1000;

// A hexahedron as six tetrahedra around its 0–6 diagonal.
const KUHN = [
  [0, 1, 2, 6],
  [0, 2, 3, 6],
  [0, 3, 7, 6],
  [0, 7, 4, 6],
  [0, 4, 5, 6],
  [0, 5, 1, 6],
];

// Two boxes of tetrahedra along x, 0.5 mm apart, meshed independently (box
// B finer).
function twoGappedBoxes() {
  const boxA = boxHexMesh(LENGTH, SIDE, SIDE, 4, 2, 2);
  const boxB = boxHexMesh(LENGTH, SIDE, SIDE, 4, 3, 3);
  const nodes: { id: number; x: number; y: number; z: number }[] = [];
  boxA.vertices.forEach((v: number[], i: number) =>
    nodes.push({ id: i, x: v[0], y: v[1], z: v[2] }),
  );
  boxB.vertices.forEach((v: number[], i: number) =>
    nodes.push({ id: OFFSET + i, x: v[0] + LENGTH + GAP, y: v[1], z: v[2] }),
  );
  const elements: {
    id: number;
    type: string;
    nodeIds: number[];
    propertyId: number;
  }[] = [];
  const add = (hex: number[], offset: number, propertyId: number) => {
    for (const tet of KUHN)
      elements.push({
        id: elements.length + 1,
        type: "CTETRA",
        nodeIds: tet.map((k) => offset + hex[k]),
        propertyId,
      });
  };
  boxA.hexahedra.forEach((hex: number[]) => add(hex, 0, 1));
  boxB.hexahedra.forEach((hex: number[]) => add(hex, OFFSET, 2));
  const at = (x: number) =>
    nodes.filter((node) => Math.abs(node.x - x) < 1e-9).map((node) => node.id);
  return {
    nodes,
    elements,
    facingA: at(LENGTH),
    facingB: at(LENGTH + GAP),
    farB: at(2 * LENGTH + GAP),
  };
}

async function openPushedBoxes(page: Page) {
  const model = twoGappedBoxes();
  await page.goto("/app/");
  await page.waitForFunction(() =>
    Boolean((window as unknown as { __kofemStore?: unknown }).__kofemStore),
  );
  const push = GAP + 2 * LENGTH * (1 - STRETCH);
  await page.evaluate(
    ({ injected, push }) => {
      const constraints: object[] = [];
      for (const node of injected.nodes) {
        if (node.x === 0) constraints.push({ nodeId: node.id, dof: 0 });
        if (node.y === 0) constraints.push({ nodeId: node.id, dof: 1 });
        if (node.z === 0) constraints.push({ nodeId: node.id, dof: 2 });
      }
      for (const nodeId of injected.farB)
        constraints.push({ nodeId, dof: 0, prescribedValue: -push });
      (window as unknown as { __kofemStore: Store }).__kofemStore.setState({
        nodes: injected.nodes,
        elements: injected.elements,
        materials: [
          {
            id: 1,
            name: "Rubber",
            young: 100,
            poisson: 0.3,
            density: 1e-9,
            law: "neoHookean",
            color: "#4e79a7",
          },
        ],
        properties: [
          { id: 1, materialId: 1 },
          { id: 2, materialId: 1 },
        ],
        constraints,
        modelName: "Two rubber boxes",
        hasStarted: true,
        viewRepr: "surface",
        mode: "constraints",
      });
    },
    { injected: model, push },
  );
  const pickFace = (nodeIds: number[]) =>
    page.evaluate((ids) => {
      (window as unknown as { __kofemStore: Store }).__kofemStore
        .getState()
        .setSelectedFace({
          nodeIds: ids,
          label: `Face (${ids.length} nodes)`,
          axis: "X",
          isMax: true,
        });
    }, nodeIds);
  await addBoundary(page, "contact");
  await pickFace(model.facingA);
  await page.getByTestId("contact-side-b").click();
  await pickFace(model.facingB);
  await page.getByTestId("apply-contact").click();
  await expect(page.getByTestId("tree-contact-1")).toHaveText("Contact 1");
  return model;
}

// σxx of compressible Neo-Hookean in uniaxial stress at the axial stretch
// STRETCH, and the lateral stretch where σyy vanishes.
function uniaxial() {
  const lambda = (YOUNG * POISSON) / ((1 + POISSON) * (1 - 2 * POISSON));
  const mu = YOUNG / (2 * (1 + POISSON));
  const condition = (lateral: number) =>
    mu * (lateral * lateral - 1) +
    lambda * Math.log(STRETCH * lateral * lateral);
  let [low, high] = [0.1, 3];
  for (let i = 0; i < 200; i++) {
    const middle = (low + high) / 2;
    if (condition(middle) > 0) high = middle;
    else low = middle;
  }
  const lateral = (low + high) / 2;
  const jacobian = STRETCH * lateral * lateral;
  const sigmaXX =
    (mu * (STRETCH * STRETCH - 1) + lambda * Math.log(jacobian)) / jacobian;
  return { lateral, sigmaXX };
}

test("a contact solves with large deformation and carries the uniaxial force", async ({
  page,
}) => {
  await openPushedBoxes(page);
  await openTree(page, "static");
  const runButton = page.getByRole("button", { name: /Run static solve/ });
  await page.getByTestId("large-deformation").check();
  await page.getByTestId("load-increments").fill("5");
  await expect(
    page.getByTestId("check-fail").filter({ hasText: /Large deformation/ }),
  ).toHaveCount(0);
  await expect(runButton).toBeEnabled();
  await runButton.click();
  await page.waitForFunction(() => {
    const state = (
      window as unknown as { __kofemStore: Store }
    ).__kofemStore.getState();
    return state.activeRun === null && state.result !== null;
  }, null);

  const solved = await page.evaluate(() => {
    const result = (
      window as unknown as { __kofemStore: Store }
    ).__kofemStore.getState().result;
    const contact = result?.contact;
    if (!contact) throw new Error("no contact result");
    return {
      largeDeformation: result?.run?.largeDeformation,
      force: contact.force,
      pressure: Array.from(contact.pressure),
      closed: Array.from(contact.closed),
    };
  });
  expect(solved.largeDeformation).toEqual({ increments: 5 });
  const { lateral, sigmaXX } = uniaxial();
  const expected = -sigmaXX * lateral * lateral * SIDE * SIDE;
  expect(Math.abs(solved.force - expected) / expected).toBeLessThan(1e-4);
  expect(solved.closed.every((closed) => closed === 1)).toBe(true);
  for (const pressure of solved.pressure)
    expect(Math.abs(pressure + sigmaXX) / -sigmaXX).toBeLessThan(1e-4);

  // The contact's own view and the results offer what a small-deformation
  // contact solve does.
  await page.getByTestId("tree-contact-1").click();
  await expect(page.getByTestId("contact-summary-1")).toContainText(
    "16 of 16 nodes touching",
  );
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
});

// KOF-597: the weak springs that stabilise a body only contact holds are part
// of a large-deformation solution, up to a share of its load the Solve panel
// states. Both boxes are held by their supports, so their solve states none;
// a result whose springs carried a share shows it with the body it names.
test("the Solve panel states the share of a body's load stabilising springs carry", async ({
  page,
}) => {
  await openPushedBoxes(page);
  await openTree(page, "static");
  await page.getByTestId("large-deformation").check();
  await page.getByTestId("load-increments").fill("5");
  await page.getByRole("button", { name: /Run static solve/ }).click();
  await page.waitForFunction(() => {
    const state = (
      window as unknown as { __kofemStore: Store }
    ).__kofemStore.getState();
    return state.activeRun === null && state.result !== null;
  }, null);
  // The solve opens its result; the row is in the study's Solve panel.
  await openTree(page, "static");
  await expect(page.getByTestId("load-increments")).toBeVisible();
  await expect(page.getByTestId("contact-stabilisation")).toHaveCount(0);

  await page.evaluate(() => {
    const store = (window as unknown as { __kofemStore: Store }).__kofemStore;
    const result = store.getState().result;
    const contact = result?.contact as
      (ContactResultState & { nodeIds: number[] }) | null | undefined;
    if (!result || !contact) throw new Error("no contact result");
    store.setState({
      result: {
        ...result,
        contact: {
          ...contact,
          stabilisation: {
            nodeId: contact.nodeIds[0],
            share: 2.4e-4,
            limit: 1e-3,
          },
        },
      },
    });
  });
  const row = page.getByTestId("contact-stabilisation");
  await expect(row).toHaveText(/^Stabilisation0\.024 % of body [12]'s load$/);
  await expect(row).toHaveAttribute("title", /at most 0\.1 %/);
});
