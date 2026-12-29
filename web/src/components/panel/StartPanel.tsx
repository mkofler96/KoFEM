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
  loadAnalysisFiles,
} from "../../lib/loadAnalysisFile";
import { useT } from "../../i18n/useLocale";
import { geometryMessages } from "../../i18n/messages/geometry";
import { loadFailureOf } from "../../store/loadFailure";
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

// Whether the engine keeps a card from starting, and why (useEngineGate):
// only an import needs the engine.
type Gate = { readonly blocked: boolean; readonly hint: string | undefined };
const UNGATED: Gate = { blocked: false, hint: undefined };

type Card = {
  readonly key: string;
  readonly title: string;
  readonly icon: ReactNode;
  readonly ext?: string;
  // Missing while the start is not available yet ("coming soon").
  readonly onClick?: () => void;
  readonly gate?: Gate;
};

// Shown before a start is picked: App's left column, or the drawer on phones.
export function StartPanel() {
  // Opening a model is a geometry run, which waits for any other.
  const busy = useModelStore((s) => s.activeRun !== null);
  const opening = useModelStore((s) => s.startOpening);
  const selectTreeNode = useModelStore((s) => s.selectTreeNode);
  const loadingExample = useExampleLoad((s) => s.loading);
  const { isImporting, stepImportError, importCadFile } = useGeometry();
  const engine = useEngineGate();
  const [loadError, setLoadError] = useState<string | null>(null);
  // Only an import started here reports its failure here; the tutorial's
  // failure is reported on the start screen.
  const [importedHere, setImportedHere] = useState(false);
  const stepRef = useRef<HTMLInputElement | null>(null);
  const igesRef = useRef<HTMLInputElement | null>(null);
  const analysisRef = useRef<HTMLInputElement | null>(null);
  const titleId = useId();
  const text = useT(geometryMessages);

  const disabled =
    busy || isImporting || opening !== null || loadingExample !== null;
  const error = loadError ?? (importedHere ? stepImportError : null);

  async function handleCadFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = "";
    setLoadError(null);
    setImportedHere(true);
    await importCadFile(file);
  }

  async function handleAnalysisFile(e: ChangeEvent<HTMLInputElement>) {
    // Copied: clearing the input empties its own list.
    const files = [...(e.target.files ?? [])];
    if (files.length === 0) return;
    e.target.value = "";
    setLoadError(null);
    setImportedHere(false);
    try {
      await loadAnalysisFiles(files);
    } catch (err) {
      setLoadError(loadFailureOf(err).title);
    }
  }

  const pick = (input: RefObject<HTMLInputElement | null>) => () =>
    input.current?.click();
  const cadGate: Gate = { blocked: engine.blocked, hint: engine.reason };

  function card({ key, title, icon, ext, onClick, gate = UNGATED }: Card) {
    return (
      <li key={key}>
        <button
          className={styles.card}
          data-testid={`start-tile-${key}`}
          disabled={onClick === undefined || disabled || gate.blocked}
          title={gate.hint}
          onClick={onClick}
        >
          {icon}
          <span className={styles.title}>{title}</span>
          {ext !== undefined && <span className={styles.sub}>{ext}</span>}
          {onClick === undefined && (
            <span className={styles.badge}>{text.comingSoon}</span>
          )}
        </button>
      </li>
    );
  }

  return (
    <aside
      className={styles.panel}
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
        multiple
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
        {card({
          key: "new",
          title: text.newEmptyAnalysis,
          icon: PLUS_ICON,
          onClick: () => selectTreeNode(addSelection("geometry")),
        })}
        {card({
          key: "step",
          title: text.fromStep,
          icon: FILE_ICON,
          ext: ".step / .stp",
          onClick: pick(stepRef),
          gate: cadGate,
        })}
        {card({
          key: "iges",
          title: text.fromIges,
          icon: FILE_ICON,
          ext: ".igs / .iges",
          onClick: pick(igesRef),
          gate: cadGate,
        })}
        {card({
          key: "analysis",
          title: text.openKofemFile,
          icon: FILE_ICON,
          ext: ".vtu / .zip / .yaml",
          onClick: pick(analysisRef),
        })}
        {card({
          key: "stl",
          title: text.fromStl,
          icon: FILE_ICON,
          ext: ".stl",
        })}
      </ul>
      {error !== null && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
    </aside>
  );
}
