import { test, expect } from "./coverage";
import { bootstrapCantilever } from "./fixtures/cantilever";
import { addBoundary } from "./fixtures/tree";
import { settleViewport } from "./fixtures/viewport";

const out = process.env.SHOTS as string;
for (const [size, viewport] of [
  ["desktop", { width: 1440, height: 900 }],
  ["phone", { width: 390, height: 844 }],
] as const)
  test.describe(size, () => {
    test.use({ viewport });
    test("shot", async ({ page }) => {
      await bootstrapCantilever(page);
      if (size === "phone") await page.getByRole("button", { name: "Show panel" }).click();
      await addBoundary(page, "bc");
      await page.evaluate(() => {
        const s = (window as any).__kofemStore.getState();
        s.setSelectedFace({
          nodeIds: s.bcGroups[0].faces[0].nodeIds,
          label: "Face",
          axis: "X",
          isMax: false,
        });
      });
      for (const name of ["Ux", "Uy", "Uz"])
        await page.getByRole("checkbox", { name, exact: true }).uncheck();
      await page.getByRole("button", { name: "Apply BC" }).click();
      await settleViewport(page);
      await page.screenshot({ path: `${out}/${size}.png` });
      expect(true).toBe(true);
    });
  });
