// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-632: Save report works after a solve with "Contact between all
// bodies", which picks no contacts. The QA case of 13 Dec: the hook-interlock
// fixture meshed at 1 mm, the bracket (body 2) clamped at its foot, −100 N on
// the clip (body 1), contact between all bodies. Save report failed 3 of 3
// times with "the model has no contacts to name in the report".

import { test, expect } from "./coverage";
import { fileURLToPath } from "node:url";
import { importStep } from "./fixtures/app";
import { addBoundary, openTree } from "./fixtures/tree";
import { saveReport } from "./fixtures/report";

type Store = {
  getState(): {
    nodes: { id: number; x: number; y: number; z: number }[];
    elements: { nodeIds: number[]; propertyId: number }[];
    result: {
      contact?: { general: { interfaces: number } | null } | null;
    } | null;
    createBcGroup(
      faces: { label: string; nodeIds: number[]; geometry: string }[],
      dofs: number[],
      values: number[],
    ): void;
    createLoadGroup(
      faces: { label: string; nodeIds: number[]; geometry: string }[],
      dof: number,
      totalForce: number,
      kind: string,
      components: [number, number, number],
    ): void;
  };
};

test("a report saves after a solve with contact between all bodies @pipeline", async ({
  page,
  browser,
}) => {
  await importStep(
    page,
    fileURLToPath(new URL("./fixtures/hook-interlock.step", import.meta.url)),
  );
  await page.getByTestId("max-element-size").fill("1");
  await page.getByRole("button", { name: /Generate mesh/i }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __kofemStore: Store }).__kofemStore.getState()
            .elements.length,
      ),
    )
    .toBeGreaterThan(0);
  // Supports and loads on node sets: the report, not face picking, is under
  // test. The bracket's foot (z = 0) is clamped; the clip's outer end
  // (x = −1.2 mm) is pulled −100 N along x, into the bracket.
  await page.evaluate(() => {
    const store = (window as unknown as { __kofemStore: Store }).__kofemStore;
    const { nodes, elements } = store.getState();
    const onBody = (body: number) =>
      new Set(
        elements.filter((e) => e.propertyId === body).flatMap((e) => e.nodeIds),
      );
    const bracket = onBody(2);
    const clip = onBody(1);
    const at = (
      set: Set<number>,
      test: (n: (typeof nodes)[number]) => boolean,
    ) => nodes.filter((n) => set.has(n.id) && test(n)).map((n) => n.id);
    store.getState().createBcGroup(
      [
        {
          label: "Foot",
          nodeIds: at(bracket, (n) => Math.abs(n.z) < 1e-6),
          geometry: "face",
        },
      ],
      [0, 1, 2],
      [0, 0, 0],
    );
    store.getState().createLoadGroup(
      [
        {
          label: "Clip end",
          nodeIds: at(clip, (n) => Math.abs(n.x + 1.2) < 1e-6),
          geometry: "face",
        },
      ],
      0,
      -100,
      "force",
      [-100, 0, 0],
    );
  });
  await addBoundary(page, "generalContact");
  await page.getByTestId("add-general-contact").click();
  await expect(page.getByTestId("tree-generalContact-1")).toBeVisible();
  await page.getByTestId("tree-add-studies").click();
  await page.getByTestId("add-study-static").click();
  await openTree(page, "static");
  await page.getByRole("button", { name: /Run static solve/ }).click();
  await expect(page.getByTestId("colorbar")).toBeVisible();
  const interfaces = await page.evaluate(
    () =>
      (window as unknown as { __kofemStore: Store }).__kofemStore.getState()
        .result?.contact?.general?.interfaces ?? 0,
  );
  expect(interfaces).toBeGreaterThan(0);

  const { report } = await saveReport(page, browser);
  await expect(report.getByTestId("report-contact")).toBeVisible();
  await expect(report.getByTestId("report-contact-general")).toBeVisible();
  await expect(report.getByTestId("report-contact-interfaces")).toHaveAttribute(
    "data-total",
    String(interfaces),
  );
  await expect(report.getByTestId("report-general-contact")).toBeVisible();
});
