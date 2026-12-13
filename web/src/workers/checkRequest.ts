// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The app's sender of pre-flight checks (checkSender.ts): it waits until no
// run is going on and the solver worker is free.

import { useModelStore } from "../store/modelStore";
import { sendToWorker, whenWorkerIdle } from "./sharedWorker";
import { createCheckSender, type CheckSender } from "./checkSender";

/** Resolves once no run is going on. */
function whenNoRun(): Promise<void> {
  if (useModelStore.getState().activeRun === null) return Promise.resolve();
  return new Promise((resolve) => {
    const stop = useModelStore.subscribe(({ activeRun }) => {
      if (activeRun !== null) return;
      stop();
      resolve();
    });
  });
}

/** Sends a check once no run is going on and the worker is free. */
export const sendCheck: CheckSender = createCheckSender({
  idle: async () => {
    await whenNoRun();
    await whenWorkerIdle();
  },
  send: <T>(type: string, payload: unknown) =>
    sendToWorker<T>(type, payload, "solve"),
});
