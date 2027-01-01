// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { create } from "zustand";
import {
  missingFrom,
  type PrecacheManifest,
  type WorkerRequest,
} from "../serviceWorker/precache";
import { requestsQuiet } from "./requestsQuiet";
import { updateStep, type UpdateState } from "../serviceWorker/update";

// Chromium's install prompt; not in the DOM typings.
interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

interface OfflineState {
  update: UpdateState;
  install: InstallPromptEvent | null;
}

export const useOffline = create<OfflineState>(() => ({
  update: "none",
  install: null,
}));

function ask<Reply>(
  worker: ServiceWorker,
  request: WorkerRequest,
): Promise<Reply> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = (event: MessageEvent<Reply>) =>
      resolve(event.data);
    worker.postMessage(request, [channel.port2]);
  });
}

const manifestOf = (worker: ServiceWorker) =>
  ask<PrecacheManifest>(worker, { type: "manifest" });

// The entry script this page loaded: what identifies its build.
function pageEntryScript(): string {
  const script = document.querySelector<HTMLScriptElement>(
    'script[type="module"][src^="/assets/"]',
  );
  const src = script?.getAttribute("src");
  if (!src) throw new Error("the app page loads no entry script from /assets/");
  return src;
}

async function waitingWorker(): Promise<ServiceWorker | null> {
  const registration = await navigator.serviceWorker.getRegistration();
  return registration?.waiting ?? null;
}

async function handOver(
  waiting: ServiceWorker,
  version: string,
): Promise<void> {
  await requestsQuiet();
  const activated = await ask<boolean>(waiting, { type: "activate-if-alone" });
  if (!activated)
    console.info(
      `[offline] this page runs KoFEM build ${version}, which waits to take over until no other tab runs KoFEM.`,
    );
}

let checks = 0;

async function checkReleases(): Promise<void> {
  const check = ++checks;
  const { controller } = navigator.serviceWorker;
  if (controller === null) return;
  const waiting = await waitingWorker();
  const [current, next] = await Promise.all([
    manifestOf(controller),
    waiting && manifestOf(waiting),
  ]);
  const missing = await missingFrom(caches, current);
  // A later check has seen the workers as they are now.
  if (check !== checks) return;

  const page = pageEntryScript();
  const step = updateStep({
    page,
    controller: {
      entryScript: current.entryScript,
      stored: missing.length === 0,
    },
    waiting: next?.entryScript ?? null,
  });
  if (step === "mismatch")
    console.error(
      `[offline] this page runs ${page}, but the service worker serves KoFEM build ${current.version}, which runs ${current.entryScript}.`,
    );
  useOffline.setState({ update: step === "hand-over" ? "none" : step });
  if (step === "hand-over" && waiting && next)
    await handOver(waiting, next.version);
}

function recheckReleases(): void {
  checkReleases().catch((error: unknown) => {
    console.error("[offline] the KoFEM releases could not be compared:", error);
  });
}

let reloadRequested = false;

/** How long a release may take to take over before the page reloads anyway. */
const TAKE_OVER_MS = 3000;

/** Reload into the newest stored release. */
export async function reloadToUpdate(): Promise<void> {
  const waiting = await waitingWorker();
  if (waiting === null) {
    window.location.reload();
    return;
  }
  // The page reloads once that release controls it. Chromium can drop the
  // takeover (lib/requestsQuiet.ts), and the reload then completes it.
  reloadRequested = true;
  const request: WorkerRequest = { type: "activate" };
  waiting.postMessage(request);
  setTimeout(() => window.location.reload(), TAKE_OVER_MS);
}

function watchInstalling(registration: ServiceWorkerRegistration): void {
  const worker = registration.installing;
  if (!worker) return;
  worker.addEventListener("statechange", () => {
    if (worker.state === "installed") recheckReleases();
  });
}

const UPDATE_CHECK_MS = 60 * 60 * 1000;

/**
 * Register the service worker. Called once the engine is ready, so the
 * worker's precache finds the engine in the HTTP cache instead of
 * downloading it a second time alongside the page.
 */
export async function registerServiceWorker(): Promise<void> {
  const url = __KOFEM_SERVICE_WORKER__;
  if (url === null || !("serviceWorker" in navigator)) return;
  const container = navigator.serviceWorker;
  container.addEventListener("controllerchange", () => {
    if (reloadRequested) {
      window.location.reload();
      return;
    }
    recheckReleases();
  });

  const registration = await container.register(url, { scope: "/" });
  watchInstalling(registration);
  registration.addEventListener("updatefound", () =>
    watchInstalling(registration),
  );
  window.setInterval(() => {
    registration.update().catch((error: unknown) => {
      // Offline, or the server is down: the next check tries again.
      console.warn("[offline] update check failed:", error);
    });
  }, UPDATE_CHECK_MS);
  await checkReleases();
}

/** Keep the browser's install prompt for the Install button. */
export function listenForInstallPrompt(): void {
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    useOffline.setState({ install: event as InstallPromptEvent });
  });
  window.addEventListener("appinstalled", () =>
    useOffline.setState({ install: null }),
  );
}

/** Show the browser's install dialog. */
export async function installApp(): Promise<void> {
  const prompt = useOffline.getState().install;
  if (!prompt) throw new Error("the browser offers no installation now");
  await prompt.prompt();
  const { outcome } = await prompt.userChoice;
  // A prompt can be shown once; the browser fires a new one if it may.
  useOffline.setState({ install: null });
  console.info(`[offline] install ${outcome}`);
}
