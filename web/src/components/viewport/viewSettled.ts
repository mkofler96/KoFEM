// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { addTail, type RootState } from "@react-three/fiber";
import { applyPendingSceneCommits } from "./pickingEvents";

// The canvas's R3F store, as useStore() returns it.
export interface ViewportStore {
  getState(): RootState;
  subscribe(listener: (state: RootState) => void): () => void;
}

// Resolves once the viewport shows the store as it is now: the canvas has its
// container's size, the scene's React tree has applied every pending change,
// that state has been drawn, and nothing asks for another frame. Draws
// nothing itself.
export async function viewSettled(store: ViewportStore): Promise<void> {
  await canvasSized(store);
  // The scene's tree applies a store change in a scheduled task (see
  // pickingEvents); apply it now, effects included.
  applyPendingSceneCommits();
  // Whatever needs drawing has asked for a frame by now. With none asked
  // for, the canvas already shows this state.
  if (store.getState().internal.frames === 0) return;
  // R3F runs its tail callbacks when a frame finds nothing left to draw and
  // the render loop stops.
  return new Promise<void>((resolve) => {
    const unsubscribe = addTail(() => {
      unsubscribe();
      resolve();
    });
  });
}

// Resolves once R3F has given the canvas and camera the size of the element
// it measures, the canvas's parent (KOF-585). R3F learns of a new size from a
// ResizeObserver and applies it in a later task, so until then the canvas
// keeps its old size: the default 300 × 150 before the first measure.
function canvasSized(store: ViewportStore): Promise<void> {
  const container = store.getState().gl.domElement.parentElement;
  if (!container) throw new Error("the viewport canvas has no container");
  const sized = (state: RootState) => {
    const { width, height } = container.getBoundingClientRect();
    // R3F leaves an empty container's canvas at the size it had: nothing to
    // wait for.
    if (width === 0 || height === 0) return true;
    return state.size.width === width && state.size.height === height;
  };
  if (sized(store.getState())) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const unsubscribe = store.subscribe((state) => {
      if (!sized(state)) return;
      unsubscribe();
      resolve();
    });
  });
}
