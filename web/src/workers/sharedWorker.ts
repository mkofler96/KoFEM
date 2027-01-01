// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Singleton WASM worker shared across all components.
// Each call gets a unique message ID; the onmessage handler routes
// responses back to the correct Promise via a pending-call map.

import { durationBucket, trackOnce } from "../lib/analytics";
import { log as writeLog } from "../lib/log";
import {
  isFailureStage,
  rustFailureClass,
  WorkerCrashError,
  WorkerResetError,
  WorkerTaskError,
} from "../lib/workerError";
import { askCgContinuation, dismissCgContinuation } from "./cgContinuation";
import type { CgLimitProgress } from "../lib/solve/contracts.js";
import type { StreamedIteration } from "../lib/solve/topOptRust.js";
import type { StageProgress } from "./solverTypes";
import { useEngineStatus, type EngineFailureStage } from "../store/engineStore";
import { useLocaleStore } from "../i18n/useLocale";
import type { Locale } from "../i18n/locale";
import {
  advanceWorkerRun,
  appendWorkerLog,
  type LogChannel,
} from "../hooks/useWorkerLogs";

let _worker: Worker | null = null;
let _msgId = 0;
let _cgTaskId: number | null = null;
// The requests in the worker, in the order they were sent. Each keeps its
// message until it is answered, for restartWorker() to send it again, and the
// log its lines and stages go to (KOF-622).
const _pending = new Map<
  number,
  {
    message: { id: number; type: string; payload: unknown; locale: Locale };
    log: LogChannel | null;
    onLoadCase: ((index: number) => void) | undefined;
    resolve: (v: unknown) => void;
    reject: (e: Error) => void;
  }
>();

// Intermediate results a long-running call streams before it resolves — today
// only the topology optimizer's per-iteration design (KOF-240), complete
// enough to keep when the run is cancelled (KOF-629).
export type WorkerProgress = StreamedIteration;
let _progressCallback: ((progress: WorkerProgress) => void) | null = null;

export function setProgressCallback(
  cb: ((progress: WorkerProgress) => void) | null,
) {
  _progressCallback = cb;
}

// solver.worker's engine load progress (see its EngineStatusMessage).
type EngineStatusMessage =
  | { phase: "downloading" | "compiling"; loaded: number; total: number }
  | { phase: "starting" }
  | { phase: "ready"; initMs: number }
  | { phase: "failed"; stage: EngineFailureStage; detail: string };

function failEngine(stage: EngineFailureStage, detail: string) {
  useEngineStatus.setState({
    phase: "failed",
    failure: {
      stage,
      detail,
      online: navigator.onLine,
    },
  });
}

function applyEngineStatus(status: EngineStatusMessage) {
  if (status.phase === "ready") {
    // The worker is recreated after every mesh; only the first start, the
    // one a visitor waits for, is reported.
    trackOnce("engine_ready", {
      duration_bucket: durationBucket(status.initMs),
    });
    useEngineStatus.setState({ phase: "ready", wasReady: true });
  } else if (status.phase === "failed") {
    failEngine(status.stage, status.detail);
  } else if (status.phase === "starting") {
    useEngineStatus.setState({ phase: "starting" });
  } else {
    useEngineStatus.setState({
      phase: status.phase,
      loaded: status.loaded,
      total: status.total,
    });
  }
}

function createWorker(): Worker {
  const worker = new Worker(new URL("./solver.worker.ts", import.meta.url), {
    type: "module",
  });
  useEngineStatus.setState({ phase: "downloading", loaded: 0 });

  worker.onmessage = (e: MessageEvent) => {
    // Coverage counters shipped by the worker before it can be terminated
    // (see solver.worker's finally block). Stash them for the test fixture.
    const workerCov = (e.data as { __workerCoverage?: unknown })
      .__workerCoverage;
    if (workerCov !== undefined) {
      const scope = globalThis as { __workerCoverage__?: unknown[] };
      if (!scope.__workerCoverage__) scope.__workerCoverage__ = [];
      scope.__workerCoverage__.push(workerCov);
      return;
    }
    const {
      id,
      ok,
      log,
      progress,
      stageProgress,
      engineStatus,
      cgLimit,
      loadCase,
      ...rest
    } = e.data as {
      id: number;
      ok?: boolean;
      log?: string;
      progress?: WorkerProgress;
      stageProgress?: StageProgress;
      engineStatus?: EngineStatusMessage;
      cgLimit?: { requestId: number; progress: CgLimitProgress };
      loadCase?: number;
      [k: string]: unknown;
    };
    if (cgLimit !== undefined) {
      if (!_pending.has(id) || _worker !== worker) return;
      _cgTaskId = id;
      askCgContinuation(cgLimit.progress)
        .catch((error: unknown) => {
          console.error("[worker] continuation prompt failed:", error);
          return -1; // explicit protocol failure, decoded by the engine after resuming
        })
        .then((extraIterations) => {
          if (_worker === worker && _pending.has(id))
            worker.postMessage({
              id,
              type: "cg_continue",
              payload: {
                requestId: cgLimit.requestId,
                extraIterations,
              },
            });
        });
      return;
    }
    if (engineStatus !== undefined) {
      applyEngineStatus(engineStatus);
      return;
    }
    if (stageProgress !== undefined) {
      // A stage of a request no longer pending (resetWorker ended it) is
      // dropped.
      const request = _worker === worker ? _pending.get(id) : undefined;
      if (request?.log) advanceWorkerRun(request.log, stageProgress);
      return;
    }
    // With a failure, the case that failed; alone, the one that starts.
    if (loadCase !== undefined && ok === undefined) {
      if (_worker === worker) _pending.get(id)?.onLoadCase?.(loadCase);
      return;
    }
    if (log !== undefined) {
      // Every line reaches the browser console, where Playwright and DevTools
      // see it. A line of the engine starting (id 0) belongs to no run, and
      // one of a request resetWorker ended to no run still wanted.
      writeLog("[wasm]", log);
      const request = _worker === worker ? _pending.get(id) : undefined;
      if (request?.log) appendWorkerLog(request.log, log);
      return;
    }
    if (progress !== undefined) {
      // Progress does not settle the call. Drop it once the call is no longer
      // pending (resetWorker cleared it), so a cancelled run cannot repaint the
      // viewport after the fact.
      if (_pending.has(id)) _progressCallback?.(progress);
      return;
    }
    // The answer to startEngine()'s "init". Its outcome already arrived as an
    // engineStatus message.
    if (id === 0) return;
    const pending = _pending.get(id);
    if (!pending) {
      console.warn(
        `[worker] dropped response for unknown id ${id} — no pending request` +
          ` (pending ids: [${[..._pending.keys()].join(", ")}]).` +
          " Likely a response that arrived after resetWorker() or a duplicate resolution.",
      );
      return;
    }
    _pending.delete(id);
    if (_cgTaskId === id) {
      dismissCgContinuation();
      _cgTaskId = null;
    }
    if (_worker === worker && needsFreshEngine(pending.message.type, rest))
      restartWorker();
    if (ok) {
      pending.resolve(rest);
    } else {
      // A failure that arrived without a message still needs a text.
      const msg = (rest.error as string | undefined) ?? "Worker error";
      // Only a message the worker sent can be a translation.
      const english = (rest.english as string | undefined) ?? msg;
      console.error("[worker] task failed:", msg);
      const { stage } = rest;
      const rustClass = rustFailureClass(rest);
      if (stage === undefined || isFailureStage(stage))
        pending.reject(
          new WorkerTaskError(
            msg,
            stage ?? null,
            english,
            rustClass,
            // Absent where the failure is of no one load case.
            loadCase ?? null,
          ),
        );
      else {
        const unknownStep = ` (the worker also reported an unknown step "${String(stage)}")`;
        pending.reject(
          new WorkerTaskError(
            `${msg}${unknownStep}`,
            null,
            `${english}${unknownStep}`,
            rustClass,
            loadCase ?? null,
          ),
        );
      }
    }
  };

  worker.onerror = (e: ErrorEvent) => {
    dismissCgContinuation();
    _cgTaskId = null;
    console.error("[worker] crashed:", e.message, e);
    // A worker that died without a message still needs a text.
    const err = new WorkerCrashError(e.message ?? "Worker crashed");
    for (const p of _pending.values()) p.reject(err);
    _pending.clear();
    // An uncaught error does not end a worker by itself; end it, so the
    // replacement below is the only engine holding memory.
    worker.terminate();
    if (_worker === worker) _worker = null;
    // Dying before the engine was ready means the worker script itself did
    // not load or run (a module worker that fails to load reports a bare
    // Event, no message). A crash mid-task leaves a working engine behind:
    // start a fresh one for the next request.
    if (useEngineStatus.getState().phase !== "ready")
      failEngine(
        "worker",
        e.message
          ? `The solver worker failed: ${e.message}`
          : "The solver worker script did not load or run.",
      );
    else startEngine();
  };

  return worker;
}

function getWorker(): Worker {
  if (!_worker) _worker = createWorker();
  return _worker;
}

/**
 * Send a request to the worker. Its log lines and stages go to the `log` of
 * the run that sends it, whichever panel is open; with null, to the browser
 * console only. `onLoadCase` hears of each load case a solve of several starts.
 */
export function sendToWorker<T = unknown>(
  type: string,
  payload: unknown,
  log: LogChannel | null,
  onLoadCase?: (index: number) => void,
): Promise<T> {
  // A failed engine stays failed until retryEngine(); a request must not
  // silently start a second attempt behind the status bar's back.
  const { failure } = useEngineStatus.getState();
  if (failure)
    return Promise.reject(
      new Error(
        `The solver engine failed to load: ${failure.detail} Retry from the status bar.`,
      ),
    );
  return new Promise<T>((resolve, reject) => {
    const id = ++_msgId;
    // The worker has no storage to read the language chosen in Settings from;
    // the refusals and errors it builds are in the language sent along.
    const { locale } = useLocaleStore.getState();
    const message = { id, type, payload, locale };
    _pending.set(id, {
      message,
      log,
      onLoadCase,
      resolve: (v) => resolve(v as T),
      reject,
    });
    getWorker().postMessage(message);
  });
}

/**
 * Start loading the engine now rather than on the first request: the ~35 MB
 * download and its compilation then overlap with the visitor finding their
 * file instead of following it (KOF-263). A no-op while a worker exists.
 */
export function startEngine(): void {
  if (_worker || useEngineStatus.getState().failure) return;
  const { locale } = useLocaleStore.getState();
  getWorker().postMessage({ id: 0, type: "init", locale });
}

/** The status bar's Retry: a fresh worker and a fresh engine load. */
export function retryEngine(): void {
  useEngineStatus.setState({ failure: null });
  resetWorker();
}

// End the worker and start the next one. The replacement starts loading at
// once, so the next request — the solve after a mesh — finds it compiled
// instead of waiting for it.
function replaceWorker(): void {
  dismissCgContinuation();
  _cgTaskId = null;
  if (_worker) {
    _worker.terminate();
    _worker = null;
  }
  startEngine();
}

/**
 * End whatever the worker is doing: the user cancelled it, or the model it
 * works on is gone. Every request in flight is rejected.
 */
export function resetWorker(): void {
  for (const p of _pending.values()) p.reject(new WorkerResetError());
  _pending.clear();
  replaceWorker();
}

// The requests that run Netgen. Its Ng_Init() leaves global C++ state behind,
// and a mesh that ran out of memory leaks the Netgen mesh and OCC geometry, so
// every retry in the same module fails, ending in Aborted() (KOF-418).
const NETGEN_REQUESTS: ReadonlySet<string> = new Set([
  "volume_mesh",
  "beam_bodies",
  "plane_basis",
]);

// Whether the module that gave this answer is used up: Netgen ran in it, or it
// crashed, whatever it was doing (KOF-669).
function needsFreshEngine(
  type: string,
  answer: Record<string, unknown>,
): boolean {
  return NETGEN_REQUESTS.has(type) || answer.moduleLost === true;
}

// Continue in a clean engine module, once the request that used up the last one
// is answered. The requests still waiting behind it have nothing to do with it
// and move to the new worker (KOF-617).
function restartWorker(): void {
  replaceWorker();
  for (const { message } of _pending.values()) getWorker().postMessage(message);
}
