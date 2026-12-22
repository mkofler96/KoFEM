// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect, type Page } from "@playwright/test";

// Model-tree navigation. The dividers (Geometry, Mesh, …) only collapse; the
// entries under them open their editor in the properties panel, and each group
// ends in "+ Add".

type StudyKind = "static" | "topopt" | "refinement";

// The id of the first study of `kind`, or null.
function studyId(page: Page, kind: StudyKind): Promise<number | null> {
  return page.evaluate((k) => {
    const state = (
      window as unknown as {
        __kofemStore: {
          getState(): { studies: { id: number; kind: string }[] };
        };
      }
    ).__kofemStore.getState();
    return state.studies.find((st) => st.kind === k)?.id ?? null;
  }, kind);
}

// Open a study of `kind`, adding it through Studies → + Add when the model has
// none yet — an optimization or a refinement study on the first static study,
// added first if needed.
async function openStudy(page: Page, kind: StudyKind): Promise<void> {
  const existing = await studyId(page, kind);
  if (existing !== null) {
    await page.getByTestId(`tree-study-${existing}`).click();
    return;
  }
  if (kind !== "static" && (await studyId(page, "static")) === null)
    await openStudy(page, "static");
  await page.getByTestId("tree-add-studies").click();
  if (kind === "static") await page.getByTestId("add-study-static").click();
  else {
    await page.getByTestId(`add-study-${kind}`).click();
    await page.getByTestId("add-study-create").click();
  }
  await expect(page.getByTestId("panel-title")).toHaveText(
    /^(Static|Optimization|Mesh refinement) \d+$/,
  );
}

// The mesh controls: "add-mesh" is Mesh → + Add, before the model has a mesh;
// "mesh" is the mesh's own entry. The caller says which, because a mesh can
// still be on its way (an opened analysis, a meshing that finishes) and replaces
// + Add when it lands: a choice read off the tree of the moment clicks + Add
// just before it goes, and waits for it forever (KOF-482).
export type MeshEntry = "add-mesh" | "mesh";

// Open a step's editor: the mesh controls, the split tool (an edit of Body 1),
// or a study.
export async function openTree(
  page: Page,
  view: "split" | MeshEntry | StudyKind,
): Promise<void> {
  if (view === "split") {
    await openBody(page, 1);
    return;
  }
  if (view === "add-mesh") {
    await page.getByTestId("tree-add-mesh").click();
    return;
  }
  if (view === "mesh") {
    await page.getByTestId("tree-mesh-1").click();
    return;
  }
  await openStudy(page, view);
}

// Boundary conditions → + Add → <kind>. The creation pick starts right away.
export async function addBoundary(
  page: Page,
  kind:
    | "bc"
    | "load"
    | "tie"
    | "contact"
    | "generalContact"
    | "coupling"
    | "temperature",
): Promise<void> {
  await page.getByTestId("tree-add-boundary").click();
  await page.getByTestId(`add-boundary-${kind}`).click();
}

// Materials → + Add: the new-material form.
export async function addMaterial(page: Page): Promise<void> {
  await page.getByTestId("tree-add-materials").click();
}

// Geometry → Body <id>: that body's visibility, material, element type and
// the split tool.
export async function openBody(page: Page, id: number): Promise<void> {
  // A solid a split made a region of its body is listed as a region; its
  // body keeps the entry of its first region's number.
  const region = page.getByTestId(`tree-region-${id}`);
  await (
    (await region.count()) > 0 ? region : page.getByTestId(`tree-body-${id}`)
  ).click();
  // Hovering a body entry highlights the body (others dim); leave the entry so
  // the viewport shows the model as it is.
  await page.mouse.move(0, 0);
}

// Geometry → Body <id> → Element type: the per-body Solid / Shell choice, the
// only way a body becomes shells.
export async function setElementType(
  page: Page,
  id: number,
  type: "solid" | "shell",
): Promise<void> {
  await openBody(page, id);
  await page.getByTestId(`body-type-${id}`).selectOption(type);
}
