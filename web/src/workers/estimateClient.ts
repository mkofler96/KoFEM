// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Asks the estimate worker (estimate.worker.ts) for the element estimate of
// the Mesh settings. Requests are answered in order; each geometry's
// tessellation crosses to the worker once.

import type { PackedTessellation } from "../lib/meshEstimate";
import type { MeshSizes, Property } from "../store/geometrySlice";
import type { EstimateRequest, EstimateResponse } from "./estimateTypes";

/** What the client needs of a worker, so a test can stand in for one. */
export interface EstimatePort {
  postMessage(message: EstimateRequest): void;
  onmessage: ((event: MessageEvent<EstimateResponse>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  terminate(): void;
}

export type Estimator = (
  tessellation: PackedTessellation,
  properties: Property[],
  sizes: MeshSizes,
) => Promise<number>;

/**
 * An estimator over the worker `open` starts. A worker that crashes fails
 * what it was asked and is replaced on the next request.
 */
export function createEstimator(open: () => EstimatePort): Estimator {
  let port: EstimatePort | null = null;
  // The tessellation the current worker holds.
  let held: PackedTessellation | null = null;
  const keys = new WeakMap<PackedTessellation, number>();
  let nextKey = 1;
  let nextId = 1;
  const waiting = new Map<
    number,
    { resolve: (elements: number) => void; reject: (error: Error) => void }
  >();

  function connect(): EstimatePort {
    const opened = open();
    opened.onmessage = ({ data }) => {
      const request = waiting.get(data.id);
      if (request === undefined) return;
      waiting.delete(data.id);
      if (data.ok) request.resolve(data.elements);
      else request.reject(new Error(data.error));
    };
    opened.onerror = (event) => {
      opened.terminate();
      port = null;
      held = null;
      const error = new Error(
        `The mesh estimate stopped: ${event.message || "its worker crashed"}`,
      );
      for (const request of waiting.values()) request.reject(error);
      waiting.clear();
    };
    return opened;
  }

  return (tessellation, properties, sizes) => {
    port ??= connect();
    let key = keys.get(tessellation);
    if (key === undefined) {
      key = nextKey++;
      keys.set(tessellation, key);
    }
    const id = nextId++;
    const send = held !== tessellation;
    held = tessellation;
    const answer = new Promise<number>((resolve, reject) =>
      waiting.set(id, { resolve, reject }),
    );
    port.postMessage({
      id,
      key,
      ...(send ? { tessellation } : {}),
      properties,
      sizes,
    });
    return answer;
  };
}

let shared: Estimator | null = null;

/** The element estimate of `sizes`, from the app's estimate worker. */
export function estimateOffThread(
  tessellation: PackedTessellation,
  properties: Property[],
  sizes: MeshSizes,
): Promise<number> {
  shared ??= createEstimator(
    () =>
      new Worker(new URL("./estimate.worker.ts", import.meta.url), {
        type: "module",
      }),
  );
  return shared(tessellation, properties, sizes);
}
