// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import React from "react";
import ReactDOM from "react-dom/client";
import "./reducedMotion.css";
import { StartError } from "./components/StartError";
import { loadLocale } from "./i18n/loadLocale";
import { LOCALE_NAMES } from "./i18n/locale";
import { topbarMessages } from "./i18n/messages/topbar";
import { useLocaleStore } from "./i18n/useLocale";
import { listenForInstallPrompt, registerServiceWorker } from "./lib/offline";
import { EMBEDDED, hostUpAxis } from "./lib/embedded";
import { useEngineStatus } from "./store/engineStore";
import {
  sendToWorker,
  resetWorker,
  setProgressCallback,
  startEngine,
} from "./workers/sharedWorker";

// Exposed for Playwright tests — not part of the public API. A test's request
// is no panel's run: its lines go to the browser console only.
(
  window as Window & {
    __kofem?: {
      sendToWorker: <T>(type: string, payload: unknown) => Promise<T>;
      resetWorker: typeof resetWorker;
      setProgressCallback: typeof setProgressCallback;
    };
  }
).__kofem = {
  sendToWorker: <T,>(type: string, payload: unknown) =>
    sendToWorker<T>(type, payload, null),
  resetWorker,
  setProgressCallback,
};

// The workspace renders once its language has arrived, so it never shows
// English first. A language that cannot be fetched is reported as such; the
// workspace does not open in English in its place (KOF-471). The workspace's
// modules load after it too: the model store names its default material
// when it is created (KOF-470).
const container = document.getElementById("root");
if (!container) throw new Error("app/index.html has no #root element");
const root = ReactDOM.createRoot(container);
const { locale } = useLocaleStore.getState();
loadLocale(locale).then(
  async () => {
    // The workspace's modules read it as they load, too early to show why
    // they fail.
    try {
      hostUpAxis();
    } catch (err) {
      console.error(err);
      root.render(<StartError message={(err as Error).message} />);
      return;
    }
    const { default: App } = await import("./App");
    root.render(
      <React.StrictMode>
        <App />
      </React.StrictMode>,
    );
  },
  (err: unknown) => {
    console.error(err);
    // English is the only text the app holds without fetching.
    root.render(
      <StartError
        message={topbarMessages.en.languageNotLoaded(LOCALE_NAMES[locale])}
      />,
    );
  },
);

// Every workflow but viewing a pre-solved example needs the engine. Loading it
// now overlaps its download with the visitor picking a file; on first request
// the whole wait came after the pick (KOF-263).
startEngine();

// In another page's frame KoFEM is part of that page, which decides the
// version it shows: nothing to install, and nothing kept for offline use.
if (!EMBEDDED) {
  // The browser may offer installation before the workspace mounts.
  listenForInstallPrompt();

  const stopWaiting = useEngineStatus.subscribe(({ phase }) => {
    if (phase !== "ready") return;
    stopWaiting();
    // Online, the app works without it (a private window, a browser policy).
    registerServiceWorker().catch((error: unknown) => {
      console.warn("[offline] KoFEM cannot be stored for offline use:", error);
    });
  });
}
