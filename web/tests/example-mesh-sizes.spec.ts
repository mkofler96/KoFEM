// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// An opened example's Mesh panel shows the sizes the example was meshed with,
// and regenerating the mesh without changing them gives about the mesh the
// example opened with (KOF-621). Before, the examples did not record their
// sizes, so the panel showed the geometry's suggestion: the cantilever beam,
// meshed at 25 mm, showed 11.2 mm and re-meshed from 2,991 to 38,899
// elements.

import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";
import { openTree } from "./fixtures/tree";
import { showcaseRecipe } from "../../examples/validation/catalog.mjs";
import cases from "../../examples/validation/cases/index.mjs";

interface MeshRecipe {
  maxElementSize: number;
  minElementSize?: number;
}

function meshOf(id: string): MeshRecipe {
  const mod = (cases as { id: string; recipe?: { mesh: MeshRecipe } }[]).find(
    (c) => c.id === id,
  );
  const recipe = (mod?.recipe ?? showcaseRecipe(id)) as
    { mesh: MeshRecipe } | undefined;
  if (recipe === undefined) throw new Error(`example "${id}" has no recipe`);
  return recipe.mesh;
}

function meshState(page: Page) {
  return page.evaluate(() => {
    const st = (
      window as unknown as {
        __kofemStore: {
          getState(): {
            stepBytes: Uint8Array | null;
            activeRun: { kind: string } | null;
            elements: unknown[];
            remeshNotice: string | null;
          };
        };
      }
    ).__kofemStore.getState();
    return {
      geometry: (st.stepBytes?.length ?? 0) > 0,
      meshing: st.activeRun?.kind === "mesh",
      elements: st.elements.length,
      remeshNotice: st.remeshNotice,
    };
  });
}

// A re-mesh of the same geometry at the same sizes is the same Netgen run;
// the tolerance only allows for the engine not being bit-reproducible across
// builds, not for a different size.
const SAME_MESH = 0.05;

for (const id of ["cantilever-beam", "mbb-beam-topopt", "axial-bar"]) {
  test(`${id} shows the sizes it was meshed with and re-meshes to about the same mesh @pipeline`, async ({
    page,
  }) => {
    const mesh = meshOf(id);
    const min = mesh.minElementSize ?? mesh.maxElementSize / 10;
    await page.goto(`/app/?example=${id}`);
    await expect(page.locator("nav")).toBeVisible();
    await expect.poll(async () => (await meshState(page)).geometry).toBe(true);
    const opened = await meshState(page);
    expect(opened.elements).toBeGreaterThan(0);

    await openTree(page, "mesh");
    await expect(page.getByTestId("max-element-size")).toHaveValue(
      String(mesh.maxElementSize),
    );
    await expect(page.getByTestId("min-element-size")).toHaveValue(String(min));
    await expect(page.getByTestId("mesh-sizes-unrecorded")).toHaveCount(0);
    await expect(page.getByTestId("mesh-sizes-changed")).toHaveCount(0);

    expect(opened.remeshNotice).toBeNull();
    await page.getByTestId("mesh-generate").click();
    // A re-mesh of a model with supports and loads reports what it kept.
    await expect
      .poll(async () => {
        const st = await meshState(page);
        return !st.meshing && st.remeshNotice !== null;
      })
      .toBe(true);
    await expect(page.getByTestId("meshing-error")).toHaveCount(0);
    const remeshed = await meshState(page);
    expect(
      Math.abs(remeshed.elements - opened.elements) / opened.elements,
      `${opened.elements} elements opened, ${remeshed.elements} re-meshed`,
    ).toBeLessThanOrEqual(SAME_MESH);
  });
}
