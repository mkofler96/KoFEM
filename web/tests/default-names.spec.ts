// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A German user's new model reads German (KOF-470): the default material,
// a new support, load, tie, contact and coupling, the study, and the bodies in
// the tree. A file the app cannot open says why in German too.

import fs from "fs";
import os from "os";
import path from "path";
import type { Page } from "@playwright/test";
import { test, expect } from "./coverage";
import { fixturePath, gotoApp, startEmptyAnalysis } from "./fixtures/app";

interface Face {
  label: string;
  nodeIds: number[];
  geometry: "face";
}

interface NamingStore {
  getState(): {
    createBcGroup(faces: Face[], dofs: number[], value: number): void;
    createLoadGroup(faces: Face[], dof: number, totalForce: number): void;
    createTieGroup(
      a: Face[],
      b: Face[],
      extent: "full",
      distance: number,
      method: "merge",
    ): void;
    createContactGroup(a: Face[], b: Face[]): void;
    createCouplingGroup(
      faces: Face[],
      point: [number, number, number],
      kind: "distributing",
      dofs: number[],
    ): void;
    addStudy(kind: "static"): number;
  };
}

// One item of each kind, made as the panels make them: the store names it.
async function addOneOfEach(page: Page): Promise<void> {
  await page.evaluate(() => {
    const store = (window as unknown as { __kofemStore: NamingStore })
      .__kofemStore;
    const model = store.getState();
    const face: Face = { label: "", nodeIds: [1, 2, 3], geometry: "face" };
    model.createBcGroup([face], [0, 1, 2], 0);
    model.createLoadGroup([face], 1, -100);
    model.createTieGroup([face], [face], "full", 0.1, "merge");
    model.createContactGroup([face], [face]);
    model.createCouplingGroup([face], [0, 0, 0], "distributing", [0, 1, 2]);
    model.addStudy("static");
  });
}

test.describe("German browser", () => {
  test.use({ locale: "de-DE" });

  test("a new model's items are named in German @pipeline", async ({
    page,
  }) => {
    await gotoApp(page);
    await startEmptyAnalysis(page);
    await page
      .locator('input[type="file"][accept=".stp,.step"]')
      .setInputFiles(fixturePath("two_boxes.stp"));
    await expect(page.getByTestId("tree-body-2")).toBeVisible();
    await addOneOfEach(page);

    await expect(page.getByTestId("tree-body-1")).toContainText("Körper 1");
    await expect(page.getByTestId("tree-body-2")).toContainText("Körper 2");
    await expect(page.getByTestId("tree-material-1")).toHaveText("Stahl");
    await expect(page.getByTestId("tree-bc-1")).toHaveText("Lagerung 1");
    await expect(page.getByTestId("tree-load-1")).toHaveText("Last 1");
    await expect(page.getByTestId("tree-tie-1")).toHaveText("Verbindung 1");
    await expect(page.getByTestId("tree-contact-1")).toHaveText("Kontakt 1");
    await expect(page.getByTestId("tree-coupling-1")).toHaveText("Kopplung 1");
    await expect(page.getByTestId("tree-study-1")).toHaveText("Statisch 1");
  });

  test("a file KoFEM did not save is refused in German", async ({ page }) => {
    const file = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), "kofem-refused-")),
      "foreign.vtu",
    );
    fs.writeFileSync(
      file,
      '<VTKFile type="UnstructuredGrid"><UnstructuredGrid></UnstructuredGrid></VTKFile>',
    );
    await gotoApp(page);
    await page
      .getByTestId("start-screen")
      .locator(`input[type="file"][accept=".vtu,.zip"]`)
      .setInputFiles(file);
    await expect(
      page.getByTestId("start-screen").getByRole("alert"),
    ).toHaveText(
      "Analyse konnte nicht geladen werden: Keine KoFEM-Analysedatei: der FieldData-Eintrag „KoFEM“ fehlt – nur von KoFEM gespeicherte .vtu-Dateien können geladen werden",
    );
  });
});
