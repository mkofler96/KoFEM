// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A new body refinement picks its body with the mouse in the view (KOF-560),
// one body at a time: a click replaces the body picked before. The picking is
// a tool of its own, so starting it ends a face pick for a refinement or a
// split, and opening anything else in the tree ends it.

import { beforeEach, describe, expect, test } from "bun:test";
import "../support/browser-globals.mjs";

const { useModelStore } = await import("../../src/store/modelStore");
const { addSelection, meshSelection } =
  await import("../../src/store/viewSlice");

describe("body refinement picking (KOF-560)", () => {
  beforeEach(() => {
    useModelStore.getState().stopBodySizePicking();
    useModelStore.getState().stopFaceSizePicking();
  });

  test("nothing is picked until a body is clicked", () => {
    useModelStore.getState().startBodySizePicking();
    const state = useModelStore.getState();
    expect(state.bodySizePicking).toBe(true);
    expect(state.bodySizePickId).toBeNull();
  });

  test("a click on another body replaces the body picked", () => {
    const state = useModelStore.getState();
    state.startBodySizePicking();
    state.pickBodySize(1);
    state.pickBodySize(2);
    expect(useModelStore.getState().bodySizePickId).toBe(2);
  });

  test("a body pick outside body picking is refused", () => {
    expect(() => useModelStore.getState().pickBodySize(1)).toThrow();
  });

  test("starting it ends a face pick, and a face pick ends it", () => {
    const state = useModelStore.getState();
    state.startFaceSizePicking([4]);
    state.startBodySizePicking();
    expect(useModelStore.getState().faceSizePicking).toBe(false);
    expect(useModelStore.getState().faceSizePickIds).toEqual([]);

    state.pickBodySize(2);
    state.startFaceSizePicking([]);
    expect(useModelStore.getState().bodySizePicking).toBe(false);
    expect(useModelStore.getState().bodySizePickId).toBeNull();
  });

  test("a split pick ends it", () => {
    const state = useModelStore.getState();
    state.startBodySizePicking();
    state.pickBodySize(2);
    state.setSplitPicking(true);
    expect(useModelStore.getState().bodySizePicking).toBe(false);
    expect(useModelStore.getState().bodySizePickId).toBeNull();
    state.setSplitPicking(false);
  });

  test("opening another tree entry ends it", () => {
    const state = useModelStore.getState();
    state.selectTreeNode(meshSelection(false));
    state.startBodySizePicking();
    state.pickBodySize(2);
    state.selectTreeNode(addSelection("boundary"));
    expect(useModelStore.getState().bodySizePicking).toBe(false);
    expect(useModelStore.getState().bodySizePickId).toBeNull();
  });
});
