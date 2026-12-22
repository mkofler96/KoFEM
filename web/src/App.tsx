// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useRef } from "react";
import { BrowserRouter, Routes, Route } from "react-router-dom";
import { TopBar } from "./components/topbar/TopBar";
import { Sidebar } from "./components/panel/Sidebar";
import { ModelTree } from "./components/panel/ModelTree";
import { StartPanel } from "./components/panel/StartPanel";
import { useTreeSelectionSync } from "./components/panel/modelTreeItems";
import { Viewport } from "./components/viewport/Viewport";
import { StatusBar } from "./components/statusbar/StatusBar";
import { CgContinuationDialog } from "./components/CgContinuationDialog";
import { ConfirmDeleteDialog } from "./components/ConfirmDeleteDialog";
import { TermsDialog } from "./components/TermsDialog";
import { LoadFailedDialog } from "./components/LoadFailedDialog";
import { UpdatePrompt } from "./components/update/UpdatePrompt";
import { useModelStore } from "./store/modelStore";
import { SMALL_SCREEN_QUERY, showStartScreen } from "./store/viewSlice";
import { useMediaQuery } from "./hooks/useMediaQuery";
import { isExampleId, openExample, refuseExampleId } from "./lib/examples";
import { openLinkedDesign } from "./community/openLinkedDesign";
import { useGeometry } from "./hooks/useGeometry";
import { guardUnsavedWork } from "./lib/unsavedWork";
import { cancelOutdatedRuns } from "./workers/cancelRun";
import {
  durationBucket,
  track,
  workflowParams,
  trackOnce,
  writeConsentBanner,
} from "./lib/analytics";
import { useT } from "./i18n/useLocale";
import { consentMessages } from "./i18n/messages/consent";
import styles from "./App.module.css";

// `/app/?example=<id>` loads an example shipped in examples/gallery/site/.
// This is the target of the "Open in KoFEM" links on the example pages.
function useExampleFromUrl() {
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("example");
    const controller = new AbortController();
    if (id && !isExampleId(id)) refuseExampleId(id);
    else if (id) openExample(id, controller.signal);
    return () => controller.abort();
  }, []);
}

// `/app/?design=<file address>` opens a STEP file of KoFEM community, the
// target of its "Analyse in KoFEM" links.
function useDesignFromUrl() {
  const { importCadFile } = useGeometry();
  const importFile = useRef(importCadFile);
  useEffect(() => {
    if (!__KOFEM_FEATURE_FLAGS__) return;
    const controller = new AbortController();
    openLinkedDesign(importFile.current, controller.signal);
    return () => controller.abort();
  }, []);
}

// The funnel's ends: the app opening, and each arrival in the results view
// (from a solve, an optimization, or a pre-solved example or saved file).
function useWorkflowAnalytics() {
  useEffect(() => {
    // performance.now() counts from navigation start: the time until the
    // workspace is on screen and usable.
    trackOnce("solver_opened", {
      entry: new URLSearchParams(window.location.search).has("example")
        ? "example"
        : "direct",
      duration_bucket: durationBucket(performance.now()),
    });
  }, []);
  const inResults = useModelStore(
    (s) =>
      s.mode === "results" && (Boolean(s.result) || Boolean(s.densityResult)),
  );
  useEffect(() => {
    if (inResults) track("results_viewed", workflowParams());
  }, [inResults]);
}

// The cookie banner in the app's language, rewritten when it changes.
function useConsentBannerLanguage() {
  const text = useT(consentMessages);
  useEffect(() => writeConsentBanner(text), [text]);
}

function Workspace() {
  useWorkflowAnalytics();
  useConsentBannerLanguage();
  useExampleFromUrl();
  useDesignFromUrl();
  useEffect(guardUnsavedWork, []);
  useEffect(cancelOutdatedRuns, []);
  useTreeSelectionSync();
  // Model tree left, viewport centre, properties right. Small screens have no
  // room for the tree column; the properties drawer carries it instead.
  const small = useMediaQuery(SMALL_SCREEN_QUERY);
  const onStartScreen = useModelStore(showStartScreen);
  return (
    <div className={styles.layout}>
      <TopBar />
      <div className={styles.main}>
        {!small && !onStartScreen && (
          <div className={styles.treeColumn}>
            <ModelTree />
          </div>
        )}
        {!small && onStartScreen && (
          <div className={styles.startColumn}>
            <StartPanel />
          </div>
        )}
        <main className={styles.viewport}>
          <Viewport />
        </main>
        <Sidebar />
      </div>
      <StatusBar />
      <CgContinuationDialog />
      <ConfirmDeleteDialog />
      <TermsDialog />
      <LoadFailedDialog />
      <UpdatePrompt />
    </div>
  );
}

// The solver app is mounted at /app/ (see app/index.html + vite.config.ts).
// The marketing landing at "/" is a separate static HTML page.
export default function App() {
  return (
    <BrowserRouter basename="/app">
      <Routes>
        <Route path="/" element={<Workspace />} />
      </Routes>
    </BrowserRouter>
  );
}
