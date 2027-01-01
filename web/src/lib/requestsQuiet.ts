// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

/** How long no request may have finished for the page to count as quiet. */
export const QUIET_MS = 500;

// Calls `onFinished` for every request of the page that finishes, until the
// returned function is called.
type WatchRequests = (onFinished: () => void) => () => void;

const watchPageRequests: WatchRequests = (onFinished) => {
  const observer = new PerformanceObserver(onFinished);
  observer.observe({ type: "resource" });
  return () => observer.disconnect();
};

/**
 * Resolves once the page's requests have stopped. One request brings the next
 * (the start screen's list, then its pictures), so the page is quiet when
 * none has finished for QUIET_MS.
 *
 * Chromium activates a waiting service worker when the one in control has
 * nothing left to do. A request that reaches the old worker just after the new
 * one called skipWaiting() makes Chromium drop the activation. Asking again
 * does not bring it back, only the next page load does, so the page asks when
 * no request is likely (KOF-672, measured with and without DevTools).
 */
export function requestsQuiet(
  watch: WatchRequests = watchPageRequests,
): Promise<void> {
  return new Promise((resolve) => {
    const settle = () => {
      unwatch();
      resolve();
    };
    let timer = setTimeout(settle, QUIET_MS);
    const unwatch = watch(() => {
      clearTimeout(timer);
      timer = setTimeout(settle, QUIET_MS);
    });
  });
}
