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

type Question = (
  tessellation: PackedTessellation,
  properties: Property[],
  sizes: MeshSizes,
) => Promise<number>;

export interface Estimator {
  estimate: Question;
  // The answer already given to this question, if any: the Mesh panel asks
  // again each time it opens, and an answer can take a second (KOF-630).
  known: (
    tessellation: PackedTessellation,
    properties: Property[],
    sizes: MeshSizes,
  ) => number | undefined;
}

// The answers kept per tessellation, the oldest dropped first.
const KEPT_ANSWERS = 32;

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
  const answers = new WeakMap<PackedTessellation, Map<string, number>>();
  const questionOf = (properties: Property[], sizes: MeshSizes) =>
    JSON.stringify([properties, sizes]);
  const known: Estimator["known"] = (tessellation, properties, sizes) =>
    answers.get(tessellation)?.get(questionOf(properties, sizes));
  const keep = (
    tessellation: PackedTessellation,
    question: string,
    elements: number,
  ) => {
    const kept = answers.get(tessellation) ?? new Map<string, number>();
    kept.delete(question);
    kept.set(question, elements);
    for (const oldest of kept.keys()) {
      if (kept.size <= KEPT_ANSWERS) break;
      kept.delete(oldest);
    }
    answers.set(tessellation, kept);
  };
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

  const estimate: Question = (tessellation, properties, sizes) => {
    const question = questionOf(properties, sizes);
    const answered = answers.get(tessellation)?.get(question);
    if (answered !== undefined) return Promise.resolve(answered);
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
    return answer.then((elements) => {
      keep(tessellation, question, elements);
      return elements;
    });
  };
  return { estimate, known };
}

let shared: Estimator | null = null;

function app(): Estimator {
  shared ??= createEstimator(
    () =>
      new Worker(new URL("./estimate.worker.ts", import.meta.url), {
        type: "module",
      }),
  );
  return shared;
}

/** The element estimate of `sizes`, from the app's estimate worker. */
export const estimateOffThread: Question = (...question) =>
  app().estimate(...question);

/** The estimate of `sizes` the worker already gave, if any. */
export const knownEstimate: Estimator["known"] = (...question) =>
  app().known(...question);
