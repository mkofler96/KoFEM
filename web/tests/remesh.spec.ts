// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Import from ./coverage (not @playwright/test) so the fixture harvests the
// solver.worker Istanbul counters after each test — these tests exercise the
// worker directly, so without this their coverage (describeError, the reload
// guard) is never collected.
import { test, expect } from "./coverage";
import { gotoApp, waitForStore } from "./fixtures/app";
import fs from "fs";
import { fileURLToPath } from "url";
import { openTree } from "./fixtures/tree";

// Regression test for issue #250: clicking "Re-mesh" failed with an opaque
// "Error: <pointer>". The worker is torn down after every mesh (so Netgen's
// global state can't reach the MFEM solve), so the re-mesh ran in a fresh WASM
// module with no STEP geometry loaded and generate_fem_mesh threw. The fix
// reloads the geometry from the retained STEP bytes before meshing.
//
// This drives the worker directly (window.__kofem) and reproduces the real UI
// sequence exactly: parse_step (import) → volume_mesh (mesh) → resetWorker
// (what LeftPanel does after each mesh) → volume_mesh (the re-mesh that
// regressed). Both meshes must produce a non-empty mesh.

const STEP_FILE = fileURLToPath(
  new URL("./fixtures/tube.stp", import.meta.url),
);

test("re-mesh succeeds after the worker is reset (issue #250)", async ({
  page,
}) => {
  await page.goto("/app/", { waitUntil: "domcontentloaded" });
  await waitForStore(page);
  await page.waitForFunction(
    () => !!(window as Window & { __kofem?: unknown }).__kofem,
  );

  const stepBytes = Array.from(fs.readFileSync(STEP_FILE));
  const result = (await page.evaluate(async (bytes) => {
    const k = (
      window as Window & {
        __kofem: {
          sendToWorker: (t: string, p: unknown) => Promise<unknown>;
          resetWorker: () => void;
        };
      }
    ).__kofem;
    const u8 = new Uint8Array(bytes);
    const opts = {
      mesher: "netgen",
      bytes: u8,
      format: "step",
      maxElementSize: 20,
      minElementSize: 2,
    };

    // Import + first mesh.
    await k.sendToWorker("parse_step", { bytes: u8 });
    const first = (await k.sendToWorker("volume_mesh", opts)) as {
      nodes: unknown[];
    };

    // LeftPanel resets the worker after every successful mesh — so the re-mesh
    // below runs in a brand-new module with no geometry, the exact #250 setup.
    k.resetWorker();
    const second = (await k.sendToWorker("volume_mesh", opts)) as {
      nodes: unknown[];
    };

    return { first: first.nodes.length, second: second.nodes.length };
  }, stepBytes)) as { first: number; second: number };

  expect(result.first).toBeGreaterThan(0);
  expect(result.second).toBeGreaterThan(0);
});

// Guard path: meshing with no geometry loaded and no STEP bytes to reload from
// (e.g. re-meshing a loaded analysis) must fail with an actionable message, not
// an opaque pointer. A fresh worker has no geometry, so volume_mesh without
// bytes hits the reload guard directly.
test("volume_mesh without STEP bytes fails with an actionable message", async ({
  page,
}) => {
  await page.goto("/app/", { waitUntil: "domcontentloaded" });
  await waitForStore(page);
  await page.waitForFunction(
    () => !!(window as Window & { __kofem?: unknown }).__kofem,
  );

  const message = await page.evaluate(async () => {
    const k = (
      window as Window & {
        __kofem: { sendToWorker: (t: string, p: unknown) => Promise<unknown> };
      }
    ).__kofem;
    try {
      await k.sendToWorker("volume_mesh", {
        mesher: "netgen",
        maxElementSize: 20,
        minElementSize: 2,
      });
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  });

  expect(message).not.toBeNull();
  expect(message).toContain("no STEP geometry");
  expect(message).toContain("re-import");
});

// A C++ engine error (here: feeding the OCCT reader invalid STEP bytes) used to
// reach JS as a bare heap pointer, rendering as the meaningless "Error: 12190840"
// from issue #250. The engine's getExceptionMessage decodes it to readable
// text, and a decoding failure is reported as one (KOF-567).
test("a C++ engine error surfaces as readable text, not a bare pointer (issue #250)", async ({
  page,
}) => {
  await page.goto("/app/", { waitUntil: "domcontentloaded" });
  await waitForStore(page);
  await page.waitForFunction(
    () => !!(window as Window & { __kofem?: unknown }).__kofem,
  );

  const message = await page.evaluate(async () => {
    const k = (
      window as Window & {
        __kofem: { sendToWorker: (t: string, p: unknown) => Promise<unknown> };
      }
    ).__kofem;
    const garbage = new TextEncoder().encode("this is not a STEP file");
    try {
      await k.sendToWorker("parse_step", { bytes: garbage });
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  });

  expect(message).not.toBeNull();
  expect(message).toMatch(/[a-zA-Z]/);
  expect(message?.trim()).not.toMatch(/^\d+$/);
  expect(message).not.toContain("could not be decoded");
});

// Main-thread guard (LeftPanel.handleVolMesh): a loaded analysis carries a mesh
// and a tessellated surface but no original STEP bytes, so clicking Re-mesh must
// show an actionable banner rather than dispatching a doomed mesh. Driven through
// the rendered UI so the guard is exercised where it lives.
test("re-meshing without the original STEP shows an actionable banner (issue #250)", async ({
  page,
}) => {
  await gotoApp(page);

  // Reproduce the post-"open saved analysis" state: nodes + surface present,
  // stepBytes absent.
  await page.evaluate(() => {
    const store = (
      window as unknown as {
        __kofemStore: { setState(partial: Record<string, unknown>): void };
      }
    ).__kofemStore;
    store.setState({
      hasStarted: true,
      mode: "geometry",
      nodes: [
        { id: 0, x: 0, y: 0, z: 0 },
        { id: 1, x: 1, y: 0, z: 0 },
      ],
      elements: [],
      stepSurface: { points: [[0, 0, 0]], triangles: [[0, 0, 0]] },
      stepBytes: null,
    });
  });

  await openTree(page, "mesh");
  await page.getByRole("button", { name: /Regenerate mesh/ }).click();

  await expect(page.getByTestId("meshing-error")).toContainText(
    "original STEP file is no longer available",
  );
});

// KOF-432: a mesh request missing its max element size, or STEP/IGES bytes
// missing their format, is refused naming the field. It used to mesh at 20 mm
// and read the bytes as STEP. A request without its mesher is refused too
// (KOF-612), rather than meshed with C++ Netgen.
test("volume_mesh without a max element size, a mesher or a format names what is missing", async ({
  page,
}) => {
  await page.goto("/app/", { waitUntil: "domcontentloaded" });
  await waitForStore(page);
  await page.waitForFunction(
    () => !!(window as Window & { __kofem?: unknown }).__kofem,
  );

  const stepBytes = Array.from(fs.readFileSync(STEP_FILE));
  const messages = await page.evaluate(async (bytes) => {
    const k = (
      window as Window & {
        __kofem: {
          sendToWorker: (t: string, p: unknown) => Promise<unknown>;
          resetWorker: () => void;
        };
      }
    ).__kofem;
    const u8 = new Uint8Array(bytes);
    const failure = async (payload: unknown) => {
      // A fresh worker has no geometry, so the bytes are read again.
      k.resetWorker();
      try {
        await k.sendToWorker("volume_mesh", payload);
        return null;
      } catch (err) {
        return err instanceof Error ? err.message : String(err);
      }
    };
    return {
      size: await failure({
        mesher: "netgen",
        bytes: u8,
        format: "step",
        minElementSize: 2,
      }),
      mesher: await failure({ bytes: u8, format: "step", maxElementSize: 20 }),
      format: await failure({
        mesher: "netgen",
        bytes: u8,
        maxElementSize: 20,
      }),
    };
  }, stepBytes);

  expect(messages.size).toMatch(/max_element_size/);
  expect(messages.mesher).toMatch(/mesher/);
  expect(messages.format).toMatch(/format/);
});
