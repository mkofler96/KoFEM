// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The app's side of offline use and installation (KOF-395): registers the
// service worker (src/serviceWorker/sw.ts), says when a new release is
// stored and waits for a reload, says when this page and the worker that
// controls it belong to different builds, and keeps the browser's install
// prompt for the top bar's Install button.

import { create } from "zustand";
// The same hashed URL the engine adapter fetches (wasm/pkg/kofem_wasm.js).
import engineUrl from "../wasm/pkg/kofem_wasm_emcc.wasm?url";
import {
  sameBuild,
  type PrecacheManifest,
  type WorkerRequest,
} from "../serviceWorker/precache";

/**
 * - `ready`: a new release is stored and takes over on reload.
 * - `mismatch`: the worker controlling this page serves another build (a
 *   newer release took over in another tab); this page must reload before
 *   it loads anything more.
 */
export type UpdateState = "none" | "ready" | "mismatch";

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

// The manifest of the worker that controls this page.
function controllerManifest(
  controller: ServiceWorker,
): Promise<PrecacheManifest> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = (event: MessageEvent<PrecacheManifest>) =>
      resolve(event.data);
    const request: WorkerRequest = { type: "manifest" };
    controller.postMessage(request, [channel.port2]);
  });
}

async function checkController(): Promise<void> {
  const { controller } = navigator.serviceWorker;
  if (controller === null) return;
  const manifest = await controllerManifest(controller);
  if (!sameBuild(manifest, engineUrl)) {
    console.error(
      `[offline] this page loads the engine ${engineUrl}, but the service worker serves KoFEM build ${manifest.version} with ${manifest.engineUrl}.`,
    );
    useOffline.setState({ update: "mismatch" });
  }
}

let reloadRequested = false;

/** Reload into the newest stored release. */
export async function reloadToUpdate(): Promise<void> {
  if (useOffline.getState().update === "mismatch") {
    window.location.reload();
    return;
  }
  const registration = await navigator.serviceWorker.getRegistration();
  const waiting = registration?.waiting;
  if (!waiting) throw new Error("no new KoFEM release is waiting to take over");
  reloadRequested = true;
  const request: WorkerRequest = { type: "activate" };
  waiting.postMessage(request);
}

function watchInstalling(registration: ServiceWorkerRegistration): void {
  const worker = registration.installing;
  if (!worker) return;
  worker.addEventListener("statechange", () => {
    // Installed while another build controls the page: an update, waiting.
    if (worker.state === "installed" && navigator.serviceWorker.controller)
      useOffline.setState({ update: "ready" });
  });
}

// How often an open app asks the server for a new release.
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
  let controlled = container.controller !== null;
  container.addEventListener("controllerchange", () => {
    if (reloadRequested) {
      window.location.reload();
      return;
    }
    // The first install takes over an uncontrolled page: the same build.
    if (!controlled) {
      controlled = true;
      return;
    }
    useOffline.setState({ update: "mismatch" });
  });

  // Resolves without a registration where registration is blocked (an
  // automated browser); a browser that refuses one rejects instead.
  const registration: ServiceWorkerRegistration | undefined =
    await container.register(url, { scope: "/" });
  if (!registration)
    throw new Error("the browser returned no service worker registration");
  if (registration.waiting && container.controller)
    useOffline.setState({ update: "ready" });
  watchInstalling(registration);
  registration.addEventListener("updatefound", () =>
    watchInstalling(registration),
  );
  await checkController();
  window.setInterval(() => {
    registration.update().catch((error: unknown) => {
      // Offline, or the server is down: the next check tries again.
      console.warn("[offline] update check failed:", error);
    });
  }, UPDATE_CHECK_MS);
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
