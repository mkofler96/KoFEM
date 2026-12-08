// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Contact between all bodies in the Solve panel (KOF-502): an opt-in solver
// setting, off by default. On, the solve finds where the bodies touch with
// no contact picked, and the panel says how many interfaces touch and what
// they carry. The model is the two-bar case of contact-connections.spec.ts:
// 10 × 4 × 4 mm steel bars 0.5 mm apart, the far end of bar B pushed 1 mm,
// which with contact carries 84 000 N at a uniform 5 250 MPa.

import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";
import { boxHexMesh } from "../../examples/validation/lib/mesh.mjs";
import { openTree } from "./fixtures/tree";

interface ContactResultState {
  nodeIds: number[];
  pressure: Float64Array;
  closed: Uint8Array;
  force: number;
  general: { touchingInterfaces: number; rounds: number } | null;
}

type Store = {
  getState(): {
    result: {
      displacements: Float64Array;
      contact?: ContactResultState | null;
    } | null;
    generalContact: boolean;
    contactLimit: number | null;
  };
  setState(s: object): void;
};

const GAP = 0.5;
const LENGTH = 10;
const SIDE = 4;
const OFFSET = 1000;

// Two hex bars along x, 0.5 mm apart, meshed independently (bar B finer), on
// rollers, bar B's far end pushed 1 mm towards bar A. No contact picked.
async function openPushedBars(page: Page, elementOrder = 1) {
  const barA = boxHexMesh(LENGTH, SIDE, SIDE, 4, 2, 2);
  const barB = boxHexMesh(LENGTH, SIDE, SIDE, 4, 3, 3);
  const nodes: { id: number; x: number; y: number; z: number }[] = [];
  barA.vertices.forEach((v: number[], i: number) =>
    nodes.push({ id: i, x: v[0], y: v[1], z: v[2] }),
  );
  barB.vertices.forEach((v: number[], i: number) =>
    nodes.push({ id: OFFSET + i, x: v[0] + LENGTH + GAP, y: v[1], z: v[2] }),
  );
  const elements: {
    id: number;
    type: string;
    nodeIds: number[];
    propertyId: number;
  }[] = [];
  barA.hexahedra.forEach((h: number[], i: number) =>
    elements.push({ id: i + 1, type: "CHEXA", nodeIds: [...h], propertyId: 1 }),
  );
  barB.hexahedra.forEach((h: number[], i: number) =>
    elements.push({
      id: OFFSET + i + 1,
      type: "CHEXA",
      nodeIds: h.map((n) => OFFSET + n),
      propertyId: 2,
    }),
  );
  const constraints: object[] = [];
  for (const node of nodes) {
    if (node.x === 0) constraints.push({ nodeId: node.id, dof: 0 });
    if (node.y === 0) constraints.push({ nodeId: node.id, dof: 1 });
    if (node.z === 0) constraints.push({ nodeId: node.id, dof: 2 });
    if (Math.abs(node.x - (2 * LENGTH + GAP)) < 1e-9)
      constraints.push({ nodeId: node.id, dof: 0, prescribedValue: -1 });
  }
  await page.goto("/app/");
  await page.waitForFunction(
    () => !!(window as unknown as { __kofemStore?: unknown }).__kofemStore,
  );
  await page.evaluate(
    (injected) => {
      (window as unknown as { __kofemStore: Store }).__kofemStore.setState({
        ...injected,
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
        properties: [
          { id: 1, materialId: 1 },
          { id: 2, materialId: 1 },
        ],
        modelName: "Two bars",
        hasStarted: true,
        viewRepr: "surface",
        mode: "constraints",
      });
    },
    { nodes, elements, constraints, elementOrder },
  );
  await openTree(page, "static");
}

async function solved(page: Page) {
  await page.getByRole("button", { name: /Run static solve/ }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __kofemStore: Store }).__kofemStore.getState()
            .result !== null,
      ),
    )
    .toBe(true);
}

test("contact between all bodies is off by default", async ({ page }) => {
  await openPushedBars(page);
  await expect(page.getByTestId("general-contact")).not.toBeChecked();
  await expect(page.getByTestId("contact-limit")).toHaveCount(0);
});

test("with it off, the bars pass through each other: no contact", async ({
  page,
}) => {
  await openPushedBars(page);
  await solved(page);
  const contact = await page.evaluate(
    () =>
      (window as unknown as { __kofemStore: Store }).__kofemStore.getState()
        .result?.contact ?? null,
  );
  expect(contact).toBeNull();
});

test("with it on and no contact picked, the bars carry 84 000 N at a uniform 5 250 MPa", async ({
  page,
}) => {
  await openPushedBars(page);
  await page.getByTestId("general-contact").check();
  await expect(page.getByTestId("contact-limit")).toHaveValue("");
  await expect(page.getByTestId("contact-limit")).toHaveAttribute(
    "placeholder",
    /Auto/,
  );
  await solved(page);
  const contact = await page.evaluate(() => {
    const found = (
      window as unknown as { __kofemStore: Store }
    ).__kofemStore.getState().result?.contact;
    if (!found) throw new Error("no contact result");
    return {
      pressure: Array.from(found.pressure),
      closed: Array.from(found.closed),
      force: found.force,
      general: found.general,
    };
  });
  expect(Math.abs(contact.force - 84000) / 84000).toBeLessThan(1e-4);
  for (const pressure of contact.pressure)
    expect(Math.abs(pressure - 5250) / 5250).toBeLessThan(1e-4);
  expect(contact.closed.every((closed) => closed === 1)).toBe(true);
  expect(contact.general?.touchingInterfaces).toBe(1);
  // The study's Solve panel, where the option is set, says what it found.
  await openTree(page, "static");
  await expect(page.getByTestId("general-contact-touching")).toHaveText(
    "Touching interfaces1 of 1",
  );
  await expect(page.getByTestId("general-contact-force")).toHaveText(
    "Contact force84,000 N",
  );
});

test("a search distance is kept as typed; empty is Auto", async ({ page }) => {
  await openPushedBars(page);
  await page.getByTestId("general-contact").check();
  await page.getByTestId("contact-limit").fill("0.6");
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __kofemStore: Store }).__kofemStore.getState()
          .contactLimit,
    ),
  ).toBe(0.6);
  await page.getByTestId("contact-limit").fill("-1");
  await expect(page.getByTestId("contact-limit-invalid")).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __kofemStore: Store }).__kofemStore.getState()
          .contactLimit,
    ),
  ).toBe(0.6);
  await page.getByTestId("contact-limit").fill("");
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __kofemStore: Store }).__kofemStore.getState()
          .contactLimit,
    ),
  ).toBeNull();
  // 0.6 mm covers the 0.5 mm gap: found before the solve, no round after.
  await page.getByTestId("contact-limit").fill("0.6");
  await solved(page);
  const rounds = await page.evaluate(
    () =>
      (window as unknown as { __kofemStore: Store }).__kofemStore.getState()
        .result?.contact?.general?.rounds ?? null,
  );
  expect(rounds).toBe(0);
});

test("second-order elements refuse it before the solve, by name", async ({
  page,
}) => {
  await openPushedBars(page, 2);
  await page.getByTestId("general-contact").check();
  await expect(
    page.getByText(
      /Contact between all bodies is solved with linear elements only/,
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Run static solve/ }),
  ).toBeDisabled();
});
