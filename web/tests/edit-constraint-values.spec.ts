// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { test, expect } from "./coverage";
import { bootstrapCantilever } from "./fixtures/cantilever";
import { addBoundary } from "./fixtures/tree";

// Coverage for issue #258: the ✎ button on a BC / load group must open an
// inline editor for the group's values (force components, pressure magnitude,
// constrained DOFs, prescribed displacement) — not just allow face changes.

type Store = {
  getState(): {
    bcGroups: {
      id: number;
      dofs: number[];
      values: number[];
      faces: { nodeIds: number[] }[];
    }[];
    loadGroups: {
      id: number;
      kind?: string;
      dof: number;
      totalForce: number;
      components?: [number, number, number];
      faces: { nodeIds: number[] }[];
    }[];
    constraints: { nodeId: number; dof: number; prescribedValue?: number }[];
    surfaceLoads: {
      type: string;
      force?: [number, number, number];
      pressure?: number;
    }[];
    result: unknown;
    updateLoadGroup(
      id: number,
      kind: string,
      totalForce: number,
      components?: [number, number, number],
    ): void;
    setResult(r: { displacements: Float64Array }): void;
    setSelectedFace(face: {
      nodeIds: number[];
      label: string;
      axis: "X" | "Y" | "Z";
      isMax: boolean;
    }): void;
  };
  setState(s: object): void;
};

test("editing a load group's force components updates the surface loads", async ({
  page,
}) => {
  await bootstrapCantilever(page);

  // The load's tree entry opens it with its editor already expanded.
  await page.locator('[data-testid^="tree-load-"]').click();
  const form = page.getByTestId("load-edit-form");
  await expect(form).toBeVisible();

  // The form opens pre-filled with the group's current vector (legacy
  // single-axis Fy = −10000 reconstructed componentwise).
  const inputs = form.locator("input");
  await expect(inputs.nth(0)).toHaveValue("0");
  await expect(inputs.nth(1)).toHaveValue("-10000");
  await expect(inputs.nth(2)).toHaveValue("0");

  await inputs.nth(0).fill("100");
  await inputs.nth(1).fill("-200");
  await inputs.nth(2).fill("300");
  await form.getByRole("button", { name: "Save" }).click();

  await expect(form).not.toBeVisible();
  const state = await page.evaluate(() => {
    const storeState = (
      window as unknown as { __kofemStore: Store }
    ).__kofemStore.getState();
    return {
      group: storeState.loadGroups[0],
      surfaceLoads: storeState.surfaceLoads,
    };
  });
  expect(state.group.components).toEqual([100, -200, 300]);
  expect(state.group.kind).toBe("force");
  expect(state.surfaceLoads.length).toBeGreaterThan(0);
  for (const sl of state.surfaceLoads) {
    expect(sl.type).toBe("force");
    expect(sl.force).toEqual([100, -200, 300]);
  }
});

test("editing a load group can switch its kind to pressure", async ({
  page,
}) => {
  await bootstrapCantilever(page);

  // The load's tree entry opens it with its editor already expanded.
  await page.locator('[data-testid^="tree-load-"]').click();
  const form = page.getByTestId("load-edit-form");
  await form.locator("select").selectOption("pressure");
  await form.locator("input").fill("25");
  await form.getByRole("button", { name: "Save" }).click();

  const state = await page.evaluate(() => {
    const storeState = (
      window as unknown as { __kofemStore: Store }
    ).__kofemStore.getState();
    return {
      group: storeState.loadGroups[0],
      surfaceLoads: storeState.surfaceLoads,
    };
  });
  expect(state.group.kind).toBe("pressure");
  expect(state.group.totalForce).toBe(25);
  // Switching to pressure drops the stale force vector.
  expect(state.group.components).toBeUndefined();
  for (const sl of state.surfaceLoads) {
    expect(sl.type).toBe("pressure");
    expect(sl.pressure).toBe(25);
  }
});

// KOF-626: a moment and a force are different quantities (N·mm, N), so
// switching the Type keeps each kind's own values, as the create form does,
// rather than carrying 100000 N·mm over as 100000 N.
test("switching a load's type keeps the moment and the force values apart", async ({
  page,
}) => {
  await bootstrapCantilever(page);
  await page.evaluate(() => {
    const state = (
      window as unknown as { __kofemStore: Store }
    ).__kofemStore.getState();
    state.updateLoadGroup(state.loadGroups[0].id, "moment", 0, [0, 0, 100000]);
  });

  await page.locator('[data-testid^="tree-load-"]').click();
  const form = page.getByTestId("load-edit-form");
  const inputs = form.locator("input");
  await expect(inputs.nth(2)).toHaveValue("100000");

  // Force starts from the create form's force, not from the moment.
  await form.locator("select").selectOption("force");
  await expect(inputs.nth(0)).toHaveValue("0");
  await expect(inputs.nth(1)).toHaveValue("-10000");
  await expect(inputs.nth(2)).toHaveValue("0");

  // A force typed in, then back to Moment: the moment is still there.
  await inputs.nth(1).fill("-500");
  await form.locator("select").selectOption("moment");
  await expect(inputs.nth(2)).toHaveValue("100000");
  await form.locator("select").selectOption("force");
  await expect(inputs.nth(1)).toHaveValue("-500");
});

test("an all-zero force vector is rejected with an error", async ({ page }) => {
  await bootstrapCantilever(page);

  // The load's tree entry opens it with its editor already expanded.
  await page.locator('[data-testid^="tree-load-"]').click();
  const form = page.getByTestId("load-edit-form");
  const inputs = form.locator("input");
  await inputs.nth(1).fill("0");
  await form.getByRole("button", { name: "Save" }).click();

  await expect(page.getByTestId("load-edit-error")).toContainText(
    "non-zero force component",
  );
  // The group is untouched.
  const group = await page.evaluate(
    () =>
      (window as unknown as { __kofemStore: Store }).__kofemStore.getState()
        .loadGroups[0],
  );
  expect(group.totalForce).toBe(-10000);
});

test("editing a BC group's DOFs and values rebuilds the constraints", async ({
  page,
}) => {
  await bootstrapCantilever(page);

  // The BC's tree entry opens it with its editor already expanded.
  await page.locator('[data-testid^="tree-bc-"]').click();
  const form = page.getByTestId("bc-edit-form");
  await expect(form).toBeVisible();

  // Pre-filled from the group: Ux, Uy, Uz all fixed at 0.
  const direction = (name: string) =>
    form.getByRole("checkbox", { name, exact: true });
  const valueOf = (name: string) =>
    form.getByRole("textbox", { name: `${name} value` });
  for (const name of ["Ux", "Uy", "Uz"]) {
    await expect(direction(name)).toBeChecked();
    await expect(valueOf(name)).toHaveValue("0");
  }

  // Release Uz, whose value goes with its tick, and prescribe Ux and Uy.
  await direction("Uz").uncheck();
  await expect(valueOf("Uz")).toHaveCount(0);
  await valueOf("Ux").fill("0.5");
  await valueOf("Uy").fill("0.1");
  await form.getByRole("button", { name: "Save" }).click();

  await expect(form).not.toBeVisible();
  const state = await page.evaluate(() => {
    const storeState = (
      window as unknown as { __kofemStore: Store }
    ).__kofemStore.getState();
    return {
      group: storeState.bcGroups[0],
      constraints: storeState.constraints,
    };
  });
  expect(state.group.dofs).toEqual([0, 1]);
  expect(state.group.values).toEqual([0.5, 0.1]);
  expect(state.constraints.every((c) => c.dof !== 2)).toBe(true);
  expect(
    state.constraints.every(
      (c) => c.prescribedValue === (c.dof === 0 ? 0.5 : 0.1),
    ),
  ).toBe(true);
});

test("a new support holds each direction at the value typed beside it", async ({
  page,
}) => {
  await bootstrapCantilever(page);
  await addBoundary(page, "bc");
  await page.evaluate(() => {
    const state = (
      window as unknown as { __kofemStore: Store }
    ).__kofemStore.getState();
    // The loaded end, which no support holds yet.
    state.setSelectedFace({
      nodeIds: state.loadGroups[0].faces[0].nodeIds,
      label: "Face",
      axis: "X",
      isMax: false,
    });
  });
  for (const [name, value] of [
    ["Ux", "0.5"],
    ["Uy", "0.1"],
    ["Uz", "0.6"],
  ])
    await page.getByRole("textbox", { name: `${name} value` }).fill(value);
  // Laid out as the force's components are: one row per direction, its name
  // and unit on the left, the field in one column on the right.
  await expect(page.getByText("Ux (mm)", { exact: true })).toBeVisible();
  const boxes = await Promise.all(
    ["Ux", "Uy", "Uz"].map((name) =>
      page.getByRole("textbox", { name: `${name} value` }).boundingBox(),
    ),
  );
  const [ux, uy, uz] = boxes.map((box) => {
    if (box === null) throw new Error("a direction's field is not laid out");
    return box;
  });
  expect(uy.x).toBe(ux.x);
  expect(uz.x).toBe(ux.x);
  expect(uy.width).toBe(ux.width);
  expect(uy.y).toBeGreaterThanOrEqual(ux.y + ux.height);
  expect(uz.y).toBeGreaterThanOrEqual(uy.y + uy.height);
  await page.getByRole("button", { name: "Apply support" }).click();

  const created = await page.evaluate(() => {
    const state = (
      window as unknown as { __kofemStore: Store }
    ).__kofemStore.getState();
    const group = state.bcGroups[state.bcGroups.length - 1];
    return {
      group,
      held: state.constraints
        .filter((c) => c.nodeId === group.faces[0].nodeIds[0])
        .map((c) => [c.dof, c.prescribedValue]),
    };
  });
  expect(created.group.dofs).toEqual([0, 1, 2]);
  expect(created.group.values).toEqual([0.5, 0.1, 0.6]);
  expect(created.held).toContainEqual([0, 0.5]);
  expect(created.held).toContainEqual([1, 0.1]);
  expect(created.held).toContainEqual([2, 0.6]);
  // The card's header cuts a long label short; hovering it shows it whole.
  const label = "Ux = 0.5, Uy = 0.1, Uz = 0.6";
  await expect(page.getByText(label, { exact: true })).toHaveAttribute(
    "title",
    label,
  );
});

test("unchecking every DOF is rejected with an error", async ({ page }) => {
  await bootstrapCantilever(page);

  // The BC's tree entry opens it with its editor already expanded.
  await page.locator('[data-testid^="tree-bc-"]').click();
  const form = page.getByTestId("bc-edit-form");
  const checks = form.locator("input[type=checkbox]");
  await checks.nth(0).uncheck();
  await checks.nth(1).uncheck();
  await checks.nth(2).uncheck();
  await form.getByRole("button", { name: "Save" }).click();

  await expect(page.getByTestId("bc-edit-error")).toContainText(
    "at least one DOF",
  );
});

test("a new support with every DOF unchecked is rejected with the same error", async ({
  page,
}) => {
  await bootstrapCantilever(page);
  const supportDofs = () =>
    page.evaluate(() =>
      (window as unknown as { __kofemStore: Store }).__kofemStore
        .getState()
        .bcGroups.map((group) => group.dofs),
    );
  const before = await supportDofs();

  await addBoundary(page, "bc");
  // The pick a viewport click writes, on the face the model's support is on.
  await page.evaluate(() => {
    const state = (
      window as unknown as { __kofemStore: Store }
    ).__kofemStore.getState();
    state.setSelectedFace({
      nodeIds: state.bcGroups[0].faces[0].nodeIds,
      label: "Face",
      axis: "X",
      isMax: false,
    });
  });
  const direction = (name: string) =>
    page.getByRole("checkbox", { name, exact: true });
  for (const name of ["Ux", "Uy", "Uz"]) await direction(name).uncheck();
  await page.getByRole("button", { name: "Apply support" }).click();

  await expect(page.getByTestId("constraints-error")).toContainText(
    "Constrain at least one DOF",
  );
  expect(await supportDofs()).toEqual(before);

  // The pick is still there: one direction is all that was missing.
  await direction("Uy").check();
  await page.getByRole("button", { name: "Apply support" }).click();
  await expect(page.getByTestId("constraints-error")).toHaveCount(0);
  expect(await supportDofs()).toEqual([...before, [1]]);
});

test("updating load values invalidates a stale result", async ({ page }) => {
  await bootstrapCantilever(page);

  const resultCleared = await page.evaluate(() => {
    const store = (window as unknown as { __kofemStore: Store }).__kofemStore;
    store.getState().setResult({ displacements: new Float64Array(3) });
    const id = store.getState().loadGroups[0].id;
    store.getState().updateLoadGroup(id, "force", 0, [0, -20000, 0]);
    return store.getState().result === null;
  });
  expect(resultCleared).toBe(true);
});
