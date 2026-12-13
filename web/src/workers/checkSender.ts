// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The pre-flight checks the Solve panel runs in the solver worker: walls too
// thin for linear elements, bodies the supports leave loose (KOF-630). The
// worker runs one thing at a time and refuses a request while it is busy; a
// check also has no business between the steps of a run. So a check waits
// until no run is going on and the worker is free, and asks again when it was
// refused or a cancel ended the worker under it: what did not run is neither
// a pass nor a failure. The app's sender is checkRequest.ts.

import { WorkerBusyError, WorkerResetError } from "../lib/workerError";

type Send = <T>(type: string, payload: unknown) => Promise<T>;

/**
 * Sends a check; `wanted` says whether its answer is still wanted, so a check
 * the model has moved past is not sent at all.
 */
export type CheckSender = <T>(
  type: string,
  payload: unknown,
  wanted?: () => boolean,
) => Promise<T>;

/** What a check no longer wanted rejects with: it was not sent. */
export class CheckDropped extends Error {
  constructor(type: string) {
    super(`${type}: no longer wanted, so not sent`);
  }
}

/** A sender over `send`, waiting for `idle` before each try. */
export function createCheckSender({
  idle,
  send,
}: {
  idle: () => Promise<void>;
  send: Send;
}): CheckSender {
  return async <T>(
    type: string,
    payload: unknown,
    wanted: () => boolean = () => true,
  ): Promise<T> => {
    for (;;) {
      await idle();
      if (!wanted()) throw new CheckDropped(type);
      try {
        return await send<T>(type, payload);
      } catch (err) {
        if (!(
          err instanceof WorkerBusyError || err instanceof WorkerResetError
        ))
          throw err;
      }
    }
  };
}
