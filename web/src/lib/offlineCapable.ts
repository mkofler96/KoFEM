// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Whether this build has a service worker and this browser can run it, so
 * that the app is stored on the device after one visit (KOF-395). Its own
 * module, free of imports, because the engine status (store/engineStore.ts)
 * that the solver worker shares asks it too.
 */
export function offlineCapable(): boolean {
  return __KOFEM_SERVICE_WORKER__ !== null && "serviceWorker" in navigator;
}
