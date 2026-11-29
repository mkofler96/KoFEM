// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import {
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { useModelStore } from "../../store/modelStore";
import { addSelection, showStartScreen } from "../../store/viewSlice";
import { useEngineGate } from "../../store/engineStore";
import { openExample, useExampleLoad } from "../../lib/examples";
import { useGeometry } from "../../hooks/useGeometry";
import { categorizeError, track } from "../../lib/analytics";
import { SAMPLE, startSampleGuide } from "../../lib/sampleGuide";
import {
  ANALYSIS_FILE_ACCEPT,
  loadAnalysisFile,
} from "../../lib/loadAnalysisFile";
import {
  fetchStartPanel,
  type StartPanelSection,
  type StartPanelSectionId,
} from "../../lib/startPanel";
import { tr, useT } from "../../i18n/useLocale";
import { geometryMessages } from "../../i18n/messages/geometry";
import { topbarMessages } from "../../i18n/messages/topbar";
import styles from "./StartScreen.module.css";

type SectionMessages = {
  showcases: string;
  allShowcases: string;
  validation: string;
  allValidation: string;
  nafems: string;
  allNafems: string;
};

// Each example section's heading and its "all" link into /examples/.
function sectionText(id: StartPanelSectionId, text: SectionMessages) {
  switch (id) {
    case "showcases":
      return {
        title: text.showcases,
        all: text.allShowcases,
        href: "/examples/#examples",
      };
    case "validation":
      return {
        title: text.validation,
        all: text.allValidation,
        href: "/examples/#validation",
      };
    case "nafems":
      return {
        title: text.nafems,
        all: text.allNafems,
        href: "/examples/#nafems",
      };
  }
}

// Whether the engine keeps a tile from starting, and why (useEngineGate):
// only an import needs the engine.
type Gate = { readonly blocked: boolean; readonly hint: string | undefined };
const UNGATED: Gate = { blocked: false, hint: undefined };

type Panel =
  | { readonly state: "loading" }
  | { readonly state: "ready"; readonly sections: StartPanelSection[] }
  | { readonly state: "failed"; readonly reason: string };

const FILE_ICON = (
  <svg
    className={styles.icon}
    width="30"
    height="30"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.4"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M14 3H6v18h12V7z" />
    <path d="M14 3v4h4M12 11v6M9 14h6" />
  </svg>
);

const PLUS_ICON = (
  <svg
    className={styles.icon}
    width="30"
    height="30"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.4"
    strokeLinecap="round"
    aria-hidden="true"
  >
    <path d="M12 5v14M5 12h14" />
  </svg>
);

// What an empty workspace shows (KOF-529), in sections like a desktop app's
// start page: the ways to start your own model, the guided sample (KOF-261),
// and the examples the catalog lists, one row each with a link to all of them.
export function StartScreen() {
  const visible = useModelStore(showStartScreen);
  const busy = useModelStore((s) => s.isRunning);
  const selectTreeNode = useModelStore((s) => s.selectTreeNode);
  const loadingExample = useExampleLoad((s) => s.loading);
  const { isImporting, stepImportError, importCadFile } = useGeometry();
  const engine = useEngineGate();
  const [panel, setPanel] = useState<Panel>({ state: "loading" });
  const [opening, setOpening] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const stepRef = useRef<HTMLInputElement | null>(null);
  const igesRef = useRef<HTMLInputElement | null>(null);
  const analysisRef = useRef<HTMLInputElement | null>(null);
  const text = useT(geometryMessages);

  useEffect(() => {
    let live = true;
    fetchStartPanel().then(
      (sections) => live && setPanel({ state: "ready", sections }),
      (err: unknown) =>
        live && setPanel({ state: "failed", reason: (err as Error).message }),
    );
    return () => {
      live = false;
    };
  }, []);

  if (!visible) return null;

  const disabled =
    busy || isImporting || opening !== null || loadingExample !== null;

  async function openSample() {
    setOpening("tutorial");
    setError(null);
    let bytes: ArrayBuffer;
    try {
      const res = await fetch(SAMPLE.url);
      if (!res.ok)
        throw new Error(tr(geometryMessages).sampleHttpError(res.status));
      bytes = await res.arrayBuffer();
    } catch (err) {
      setError(tr(geometryMessages).sampleFailed((err as Error).message));
      setOpening(null);
      track("example_load_failed", {
        example_id: SAMPLE.exampleId,
        error_category: categorizeError(err),
      });
      return;
    }
    const file = new File([bytes], SAMPLE.fileName);
    if (await importCadFile(file, SAMPLE.exampleId)) {
      const geometry = useModelStore.getState().stepSurface;
      if (geometry) startSampleGuide(geometry);
      return;
    }
    // useGeometry tracked the failure and holds the reason.
    const reason = useModelStore.getState().stepImportError;
    const failed = tr(geometryMessages);
    setError(
      reason ? failed.sampleFailed(reason) : failed.sampleFailedNoReason,
    );
    setOpening(null);
  }

  async function handleCadFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = "";
    setError(null);
    // A failed import keeps the start screen; its reason shows below.
    await importCadFile(file);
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

  const fileTile = (
    key: string,
    title: string,
    ext: string,
    input: RefObject<HTMLInputElement | null> | null,
    cad: boolean,
  ) =>
    tile(
      key,
      title,
      <span className={`${styles.frame} ${styles.iconFrame}`}>
        {FILE_ICON}
        <span className={styles.ext}>{ext}</span>
        {input === null && (
          <span className={styles.badge}>{text.comingSoon}</span>
        )}
      </span>,
      input === null ? null : () => input.current?.click(),
      cad ? { blocked: engine.blocked, hint: engine.reason } : UNGATED,
    );

  function tile(
    key: string,
    title: string,
    picture: ReactNode,
    onClick: (() => void) | null,
    gate: Gate,
  ) {
    return (
      <li key={key}>
        <button
          className={styles.tile}
          data-testid={`start-tile-${key}`}
          disabled={onClick === null || disabled || gate.blocked}
          title={gate.hint}
          aria-busy={opening === key || loadingExample === key || undefined}
          onClick={onClick ?? undefined}
        >
          {picture}
          <span className={styles.label}>
            {opening === key || loadingExample === key ? text.opening : title}
          </span>
        </button>
      </li>
    );
  }

  const thumbnail = (src: string) => (
    <span className={styles.frame}>
      <img className={styles.thumb} src={src} alt="" loading="lazy" />
    </span>
  );

  return (
    <div className={styles.screen} data-testid="start-screen">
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

      <Section title={text.startYourOwn}>
        <ul className={styles.tiles}>
          {tile(
            "new",
            text.newEmptyAnalysis,
            <span className={`${styles.frame} ${styles.iconFrame}`}>
              {PLUS_ICON}
            </span>,
            () => selectTreeNode(addSelection("geometry")),
            UNGATED,
          )}
          {fileTile("step", text.fromStep, ".step / .stp", stepRef, true)}
          {fileTile("iges", text.fromIges, ".igs / .iges", igesRef, true)}
          {fileTile(
            "analysis",
            text.openKofemFile,
            ".vtu / .zip",
            analysisRef,
            false,
          )}
          {fileTile("stl", text.fromStl, ".stl", null, false)}
        </ul>
      </Section>

      {(error ?? stepImportError) !== null && (
        <p className={styles.error} role="alert">
          {error ?? stepImportError}
        </p>
      )}

      <Section title={text.tutorials}>
        <ul className={styles.tiles}>
          {tile(
            "tutorial",
            text.interactiveTutorial,
            thumbnail(SAMPLE.thumbnail),
            () => void openSample(),
            UNGATED,
          )}
        </ul>
      </Section>

      {panel.state === "failed" && (
        <p className={styles.error} role="alert">
          {text.examplesFailed(panel.reason)}
        </p>
      )}
      {panel.state === "ready" &&
        panel.sections
          .filter((s) => s.examples.length > 0)
          .map((s) => {
            const { title, all, href } = sectionText(s.id, text);
            return (
              <Section key={s.id} title={title} all={{ label: all, href }}>
                <ul className={`${styles.tiles} ${styles.oneRow}`}>
                  {s.examples.map((ex) =>
                    tile(
                      ex.id,
                      ex.name,
                      thumbnail(`/examples/${ex.id}.png`),
                      () => void openExample(ex.id),
                      UNGATED,
                    ),
                  )}
                </ul>
              </Section>
            );
          })}
    </div>
  );
}

function Section({
  title,
  all,
  children,
}: {
  title: string;
  all?: { label: string; href: string };
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className={styles.section} aria-labelledby={id}>
      <div className={styles.sectionHead}>
        <h2 id={id} className={styles.heading}>
          {title}
        </h2>
        {all && (
          <a className={styles.all} href={all.href}>
            {all.label} <span aria-hidden="true">→</span>
          </a>
        )}
      </div>
      {children}
    </section>
  );
}
