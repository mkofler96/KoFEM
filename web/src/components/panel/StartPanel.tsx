// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import {
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { useModelStore } from "../../store/modelStore";
import { addSelection } from "../../store/viewSlice";
import { useEngineGate } from "../../store/engineStore";
import { useExampleLoad } from "../../lib/examples";
import { useGeometry } from "../../hooks/useGeometry";
import {
  ANALYSIS_FILE_ACCEPT,
  loadAnalysisFile,
} from "../../lib/loadAnalysisFile";
import { tr, useT } from "../../i18n/useLocale";
import { geometryMessages } from "../../i18n/messages/geometry";
import { topbarMessages } from "../../i18n/messages/topbar";
import panelStyles from "./Panel.module.css";
import styles from "./StartPanel.module.css";

const PLUS_ICON = (
  <svg
    className={styles.icon}
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
    strokeLinecap="round"
    aria-hidden="true"
  >
    <path d="M12 5v14M5 12h14" />
  </svg>
);

const FILE_ICON = (
  <svg
    className={styles.icon}
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M14 3H6v18h12V7z" />
    <path d="M14 3v4h4M12 11v6M9 14h6" />
  </svg>
);

// The ways to start your own model, in the panel's card style (KOF-538). It
// stands where the model tree goes until a start is picked: the left column on
// desktop, the drawer on small screens (see App and Sidebar). The tutorial and
// the examples stay on the start screen in the viewport.
export function StartPanel() {
  const busy = useModelStore((s) => s.isRunning);
  // The tutorial's download, started from the start screen beside it.
  const opening = useModelStore((s) => s.startOpening);
  const selectTreeNode = useModelStore((s) => s.selectTreeNode);
  const loadingExample = useExampleLoad((s) => s.loading);
  const { isImporting, importCadFile } = useGeometry();
  const engine = useEngineGate();
  const [error, setError] = useState<string | null>(null);
  const stepRef = useRef<HTMLInputElement | null>(null);
  const igesRef = useRef<HTMLInputElement | null>(null);
  const analysisRef = useRef<HTMLInputElement | null>(null);
  const titleId = useId();
  const text = useT(geometryMessages);

  const disabled =
    busy || isImporting || opening !== null || loadingExample !== null;

  async function handleCadFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = "";
    setError(null);
    // A failed import keeps the start page; useGeometry holds the reason.
    if (!(await importCadFile(file)))
      setError(useModelStore.getState().stepImportError);
  }

  async function handleAnalysisFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = "";
    setError(null);
    try {
      await loadAnalysisFile(file);
    } catch (err) {
      setError(tr(topbarMessages).loadFailed((err as Error).message));
    }
  }

  function card(
    key: string,
    title: string,
    icon: ReactNode,
    sub: string | null,
    onClick: (() => void) | null,
    gate: { blocked: boolean; hint: string | undefined },
  ) {
    return (
      <li key={key}>
        <button
          className={styles.card}
          data-testid={`start-tile-${key}`}
          disabled={onClick === null || disabled || gate.blocked}
          title={gate.hint}
          onClick={onClick ?? undefined}
        >
          {icon}
          <span className={styles.title}>{title}</span>
          {sub !== null && <span className={styles.sub}>{sub}</span>}
          {onClick === null && (
            <span className={styles.badge}>{text.comingSoon}</span>
          )}
        </button>
      </li>
    );
  }

  const pick = (input: RefObject<HTMLInputElement | null>) => () =>
    input.current?.click();
  const cadGate = { blocked: engine.blocked, hint: engine.reason };
  const open = { blocked: false, hint: undefined };

  return (
    <aside
      className={`${panelStyles.aside} ${styles.panel}`}
      aria-labelledby={titleId}
      data-testid="start-panel"
    >
      <input
        ref={stepRef}
        type="file"
        accept=".stp,.step"
        hidden
        onChange={handleCadFile}
      />
      <input
        ref={igesRef}
        type="file"
        accept=".igs,.iges"
        hidden
        onChange={handleCadFile}
      />
      <input
        ref={analysisRef}
        type="file"
        accept={ANALYSIS_FILE_ACCEPT}
        hidden
        onChange={handleAnalysisFile}
      />
      <header className={panelStyles.panelHeader}>
        <div className={panelStyles.panelCrumb}>{text.startCrumb}</div>
        <h2 id={titleId} className={`${panelStyles.panelTitle} ${styles.h}`}>
          {text.startYourOwn}
        </h2>
      </header>
      <ul className={styles.cards}>
        {card(
          "new",
          text.newEmptyAnalysis,
          PLUS_ICON,
          null,
          () => selectTreeNode(addSelection("geometry")),
          open,
        )}
        {card(
          "step",
          text.fromStep,
          FILE_ICON,
          ".step / .stp",
          pick(stepRef),
          cadGate,
        )}
        {card(
          "iges",
          text.fromIges,
          FILE_ICON,
          ".igs / .iges",
          pick(igesRef),
          cadGate,
        )}
        {card(
          "analysis",
          text.openKofemFile,
          FILE_ICON,
          ".vtu / .zip",
          pick(analysisRef),
          open,
        )}
        {card("stl", text.fromStl, FILE_ICON, ".stl", null, open)}
      </ul>
      {error !== null && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
    </aside>
  );
}
