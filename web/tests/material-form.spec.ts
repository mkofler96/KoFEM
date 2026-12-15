// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The material form (KOF-633). Every field has an accessible name that
// contains its visible symbol, so a screen reader and a test reach "E (MPa)"
// as Young's modulus. The density says on hover what it is used for, the
// body masses in the Mesh panel and the report, and no longer shows a note
// that the solver ignores it.

import { test, expect } from "./coverage";
import { gotoApp, startEmptyAnalysis } from "./fixtures/app";

test("every material field is named, and the density explains itself on hover", async ({
  page,
}) => {
  await gotoApp(page);
  await startEmptyAnalysis(page);
  await page.getByTestId("tree-material-1").click();

  const field = (name: string) =>
    page.getByRole("textbox", { name, exact: true });
  await expect(field("Name")).toHaveValue(/\S/);
  await expect(field("Young's modulus E (MPa)")).toHaveValue("210000");
  await expect(field("Poisson's ratio ν")).toHaveValue("0.3");
  const density = field("Density ρ (t/mm³)");
  await expect(density).toHaveValue(/\d/);
  await expect(field("Thermal expansion coefficient α (1/°C)")).toHaveValue(
    "0.000012",
  );
  await expect(field("Yield strength σy (MPa)")).toHaveValue("235");
  await expect(
    page.getByRole("combobox", { name: "Law", exact: true }),
  ).toBeVisible();

  await expect(density).toHaveAttribute("title", /mass/);
  await expect(page.getByText(/not used by the current/i)).toHaveCount(0);
});
