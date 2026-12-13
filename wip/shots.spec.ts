import { test, expect } from "@playwright/test";
import { gotoExample } from "./fixtures/app";
import { openTree } from "./fixtures/tree";
import { holdAfter, installWorkerGate, releaseGate, waitUntilHeld } from "./fixtures/workerGate";
const DIR = process.env.SHOTS as string;
const after = process.env.SIDE === "after";
for (const [name, width, height] of [["desktop", 1440, 900], ["phone", 390, 844]] as const) {
  test.describe(name, () => {
    test.use({ viewport: { width, height } });
    const panel = async (page: import("@playwright/test").Page, open: boolean) => {
      if (name !== "phone") return;
      const show = page.getByRole("button", { name: "Show panel" });
      const model = page.getByRole("button", { name: "Show model" });
      void model;
      if (open && (await show.isVisible())) await show.click();
    };
    const shot = (page: import("@playwright/test").Page, what: string) =>
      page.screenshot({ path: `${DIR}/${process.env.SIDE}-${what}-${name}.png` });
    const study = (page: import("@playwright/test").Page, view: "static" | "mesh" | "topopt") =>
      page.evaluate((v) => {
        const st = (window as any).__kofemStore.getState();
        if (v === "mesh") st.selectTreeNode({ step: "mesh", target: { type: "item", kind: "mesh", id: 1 } });
        else st.openStudy?.(st.studies.find((s: any) => s.kind === v).id);
      }, view);
    void study;
    test("shots", async ({ page }) => {
      await installWorkerGate(page);
      await page.addInitScript(() => localStorage.setItem("kofem_analytics_consent", "denied"));
      await gotoExample(page, "cantilever-beam");
      await panel(page, true);
      await openTree(page, "mesh");
      await holdAfter(page, { stageProgress: { stage: "meshing" } });
      await page.getByTestId("mesh-generate").click();
      await waitUntilHeld(page);
      await shot(page, "meshing");
      await openTree(page, "static");
      await shot(page, "solve-during-mesh");
      const solve = page.getByRole("button", { name: /Run static solve|Solving/ });
      if (!after) {
        await solve.click();
        await releaseGate(page);
        await expect(page.getByText(/Worker reset/).first()).toBeVisible();
        await shot(page, "solve-error");
      } else {
        await releaseGate(page);
        await expect(solve).toBeEnabled();
      }
      await openTree(page, "mesh");
      await page.getByTestId("max-element-size").fill("0.5");
      await shot(page, "estimate");
      if (after) {
        await page.getByTestId("mesh-generate").click();
        await expect(page.getByRole("dialog")).toBeVisible();
        await shot(page, "question");
        await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
      }
    });
  });
}
