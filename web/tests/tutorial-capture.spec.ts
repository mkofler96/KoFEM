// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { test, expect } from "./coverage";
import path from "path";
import fs from "fs";
import { fixturePath, gotoApp, startEmptyAnalysis } from "./fixtures/app";
import { openTree } from "./fixtures/tree";
import { settleViewport, viewportBox } from "./fixtures/viewport";

// Captures the landing-page tutorial figures by driving the real app through a
// full analysis, exactly like the e2e showcase. Unlike showcase.spec.ts (whose
// screenshots are throwaway CI artifacts), these are committed under
// web/public/tutorial/ and embedded in index.html, so the tutorial is graphical
// and always reflects the current UI. Regenerate with:
//
//   bun run capture:tutorial
//
// Models the Wall Bracket: the three mounting-bolt holes are fixed and a
// downward load is applied to the cylindrical hub ("the tube"). Faces are
// selected by their OCC face index (1-based, from Netgen's STEP integration),
// which is stable across mesh densities for a given STEP file:
//   HOLE_FACES — the three bolt-hole bores (radius ~8 mm, on the mounting plate)
//   TUBE_FACES — the coaxial bore cylinders of the hub at the far end
const OUT_DIR = path.resolve("public", "tutorial");
const BRACKET_FIXTURE = "Wall Bracket.stp";
const HOLE_FACES = [34, 35, 36];
const TUBE_FACES = [3, 37];

test.describe("Tutorial figure capture", () => {
  test.beforeAll(() => {
    fs.mkdirSync(OUT_DIR, { recursive: true });
  });

  test.use({ viewport: { width: 1280, height: 820 } });

  test("full workflow → committed tutorial figures @capture", async ({
    page,
  }) => {
    const BRACKET = fixturePath(BRACKET_FIXTURE);

    const shot = (name: string) =>
      page.screenshot({ path: path.join(OUT_DIR, name) });

    // Fail fast on any browser console error or uncaught page exception.
    let rejectOnError: ((err: Error) => void) | null = null;
    const fatalError = new Promise<never>((_, rej) => {
      rejectOnError = rej;
    });
    page.on("console", (msg) => {
      if (msg.type() !== "error") return;
      const text = msg.text();
      // Ignore network/resource failures (e.g. blocked web-font CDN in sandboxed
      // capture environments) — only real engine/JS errors should fail capture.
      if (text.includes("Failed to load resource")) return;
      rejectOnError?.(new Error(`Browser console.error: ${text}`));
    });
    page.on("pageerror", (err) => rejectOnError?.(err));

    await gotoApp(page);
    await startEmptyAnalysis(page);

    // 1. Import — the empty geometry card.
    await Promise.race([
      expect(page.getByRole("button", { name: "Import STEP" })).toBeVisible(),
      fatalError,
    ]);
    await shot("01-import.png");

    await page
      .locator('input[type="file"][accept=".stp,.step"]')
      .setInputFiles(BRACKET);
    await Promise.race([
      expect(
        page.getByRole("button").filter({ hasText: "Generate mesh" }),
      ).toBeVisible(),
      fatalError,
    ]);
    const stepErr = page.getByTestId("step-error");
    if (await stepErr.isVisible()) {
      throw new Error(`STEP import failed: ${await stepErr.textContent()}`);
    }
    await settleViewport(page);

    // 2. Geometry — the tessellated CAD surface in the viewport.
    await shot("02-geometry.png");

    // 3. Mesh — fill the solid with tetrahedra.
    await page.getByRole("button").filter({ hasText: "Generate mesh" }).click();
    const meshErr = page.getByTestId("meshing-error");
    await Promise.race([
      expect(page.getByTestId("mesh-summary")).toBeVisible(),
      meshErr.waitFor({ state: "visible" }).then(async () => {
        throw new Error(
          `Volume meshing failed: ${await meshErr.textContent()}`,
        );
      }),
      fatalError,
    ]);
    await settleViewport(page);
    await shot("03-mesh.png");

    // 4. Constraints & loads — fix the three bolt holes, load the hub. Injected
    // through the store (the same path the showcase uses) so the capture does
    // not depend on interactive face-picking. Nodes are gathered per OCC face
    // from the surface triangulation the mesher tags with face indices.
    await page.evaluate(
      ({ holeFaces, tubeFaces }) => {
        type FaceEntry = { label: string; nodeIds: number[] };
        const store = (
          window as unknown as {
            __kofemStore: {
              getState(): {
                surfaceTriangles: [number, number, number][] | null;
                surfaceFaceIds: number[] | null;
                createBcGroup(
                  f: FaceEntry[],
                  dofs: number[],
                  values: number[],
                ): void;
                createLoadGroup(
                  f: FaceEntry[],
                  dof: number,
                  force: number,
                ): void;
              };
            };
          }
        ).__kofemStore;
        const { surfaceTriangles, surfaceFaceIds } = store.getState();
        if (!surfaceTriangles || !surfaceFaceIds) {
          throw new Error("surface face data missing — STEP mesh required");
        }
        const nodesOf = (faces: number[]): number[] => {
          const want = new Set(faces);
          const ids = new Set<number>();
          for (let t = 0; t < surfaceTriangles.length; t++) {
            if (want.has(surfaceFaceIds[t]))
              for (const v of surfaceTriangles[t]) ids.add(v);
          }
          return [...ids];
        };
        store.getState().createBcGroup(
          holeFaces.map((f, i) => ({
            label: `Hole ${i + 1}`,
            nodeIds: nodesOf([f]),
          })),
          [0, 1, 2],
          [0, 0, 0],
        );
        // dof 1 = Uy; negative force pulls the hub down.
        store
          .getState()
          .createLoadGroup(
            [{ label: "Hub bore", nodeIds: nodesOf(tubeFaces) }],
            1,
            -5000,
          );
      },
      { holeFaces: HOLE_FACES, tubeFaces: TUBE_FACES },
    );

    const bc = await page.evaluate(() => {
      const state = (
        window as unknown as {
          __kofemStore: {
            getState(): {
              constraints: unknown[];
              loads: unknown[];
              surfaceLoads: unknown[];
            };
          };
        }
      ).__kofemStore.getState();
      // Force loads now reach the solver as surface tractions, so count both.
      return {
        constraints: state.constraints.length,
        loads: state.loads.length + state.surfaceLoads.length,
      };
    });
    if (bc.constraints === 0 || bc.loads === 0) {
      throw new Error(
        `BC/load injection failed: constraints=${bc.constraints} loads=${bc.loads}`,
      );
    }

    await page.locator('[data-testid^="tree-bc-"]').first().click();
    await Promise.race([
      expect(page.getByTitle("Delete support")).toBeVisible(),
      fatalError,
    ]);
    await settleViewport(page);
    await shot("04-constraints.png");

    // 5. Solve → results. Trigger via the exposed hook (the showcase documents
    // why clicking the button stalls under Promise.race in CI).
    await openTree(page, "static");
    await Promise.race([
      page.waitForFunction(
        () =>
          typeof (window as unknown as { __kofemTriggerSolve?: () => void })
            .__kofemTriggerSolve === "function",
      ),
      fatalError,
    ]);
    await page.evaluate(() => {
      (
        window as unknown as { __kofemTriggerSolve?: () => void }
      ).__kofemTriggerSolve?.();
    });
    await Promise.race([
      expect(page.getByText("Min and max", { exact: true })).toBeVisible(),
      fatalError,
    ]);
    await settleViewport(page);
    await shot("05-results.png");

    // The start screen's Tutorial tile (KOF-529): the result alone, in the
    // examples page's 16:10 frame. The panel closes so the canvas is wide, and
    // the overlays on it are hidden.
    await page.evaluate(() => {
      const state = (
        window as unknown as {
          __kofemStore: {
            getState(): {
              setShowUndeformedOverlay(v: boolean): void;
              setShowExtremeProbes(v: boolean): void;
              setSidebarOpen(v: boolean): void;
              triggerFitView(): void;
            };
          };
        }
      ).__kofemStore.getState();
      state.setShowUndeformedOverlay(false);
      state.setShowExtremeProbes(false);
      state.setSidebarOpen(false);
      state.triggerFitView();
    });
    await page.addStyleTag({
      content:
        '[data-testid="colorbar"] { visibility: hidden; } canvas { background: #ffffff !important; }',
    });
    await settleViewport(page);
    // Frame the part again in the canvas the closed panel widened.
    await page.evaluate(() => {
      (
        window as unknown as {
          __kofemStore: { getState(): { triggerFitView(): void } };
        }
      ).__kofemStore
        .getState()
        .triggerFitView();
    });
    await settleViewport(page);
    // Frame the part itself: the bounds of the pixels that differ from the
    // background, found in the browser from a shot of the canvas, padded and
    // widened to 16:10. The search keeps clear of the canvas edges, where the
    // Fit View button and the axis gizmo sit.
    const canvas = await viewportBox(page);
    const full = await page.screenshot({ clip: canvas });
    const part = await page.evaluate(async (png) => {
      const img = new Image();
      img.src = `data:image/png;base64,${png}`;
      await img.decode();
      const ctx = new OffscreenCanvas(img.width, img.height).getContext("2d");
      if (!ctx) throw new Error("no 2D context");
      ctx.drawImage(img, 0, 0);
      const { data } = ctx.getImageData(0, 0, img.width, img.height);
      const edge = 56;
      const gizmo = { x: img.width - 140, y: img.height - 140 };
      const bgAt = (Math.floor(edge / 2) * img.width + edge) * 4;
      const bg = [data[bgAt], data[bgAt + 1], data[bgAt + 2]];
      let x0 = img.width;
      let y0 = img.height;
      let x1 = 0;
      let y1 = 0;
      for (let y = edge; y < img.height - edge; y++) {
        for (let x = edge; x < img.width - edge; x++) {
          if (x > gizmo.x && y > gizmo.y) continue;
          const i = (y * img.width + x) * 4;
          const diff =
            Math.abs(data[i] - bg[0]) +
            Math.abs(data[i + 1] - bg[1]) +
            Math.abs(data[i + 2] - bg[2]);
          if (diff < 24) continue;
          x0 = Math.min(x0, x);
          y0 = Math.min(y0, y);
          x1 = Math.max(x1, x);
          y1 = Math.max(y1, y);
        }
      }
      if (x1 <= x0 || y1 <= y0) throw new Error("no part in the viewport");
      return { x0, y0, x1, y1 };
    }, full.toString("base64"));
    const pad = 16;
    let width = part.x1 - part.x0 + 2 * pad;
    let height = part.y1 - part.y0 + 2 * pad;
    if (width / height < 16 / 10) width = (height * 16) / 10;
    else height = (width * 10) / 16;
    // Shifted, where needed, to stay inside the canvas.
    const clamp = (v: number, lo: number, hi: number) =>
      Math.min(Math.max(v, lo), hi);
    await page.screenshot({
      path: path.resolve("public", "samples", "wall-bracket.png"),
      clip: {
        x: clamp(
          canvas.x + (part.x0 + part.x1) / 2 - width / 2,
          canvas.x,
          canvas.x + canvas.width - width,
        ),
        y: clamp(
          canvas.y + (part.y0 + part.y1) / 2 - height / 2,
          canvas.y,
          canvas.y + canvas.height - height,
        ),
        width,
        height,
      },
    });
  });
});
