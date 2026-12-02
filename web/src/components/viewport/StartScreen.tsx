// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useId, useState, type ReactNode } from "react";
import { useModelStore } from "../../store/modelStore";
import { showStartScreen } from "../../store/viewSlice";
import { openExample, useExampleLoad } from "../../lib/examples";
import { useGeometry } from "../../hooks/useGeometry";
import { categorizeError, track } from "../../lib/analytics";
import { SAMPLE, startSampleGuide } from "../../lib/sampleGuide";
import {
  fetchStartPanel,
  type StartPanelSection,
  type StartPanelSectionId,
} from "../../lib/startPanel";
import { tr, useT } from "../../i18n/useLocale";
import { geometryMessages } from "../../i18n/messages/geometry";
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

type Panel =
  | { readonly state: "loading" }
  | { readonly state: "ready"; readonly sections: StartPanelSection[] }
  | { readonly state: "failed"; readonly reason: string };

// What an empty workspace shows (KOF-529), in sections like a desktop app's
// start page: the guided sample (KOF-261) and the examples the catalog lists,
// one row each with a link to all of them. The ways to start your own model
// are in the start panel beside it (StartPanel, KOF-538).
export function StartScreen() {
  const visible = useModelStore(showStartScreen);
  const busy = useModelStore((s) => s.isRunning);
  const loadingExample = useExampleLoad((s) => s.loading);
  const { isImporting, importCadFile } = useGeometry();
  const [panel, setPanel] = useState<Panel>({ state: "loading" });
  const opening = useModelStore((s) => s.startOpening);
  const setOpening = useModelStore((s) => s.setStartOpening);
  const [error, setError] = useState<string | null>(null);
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
    const imported = await importCadFile(file, SAMPLE.exampleId);
    // The pending start is shared with the start panel and outlives this
    // screen, so it ends here whatever the import did.
    setOpening(null);
    if (imported) {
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
  }

  function tile(
    key: string,
    title: string,
    picture: ReactNode,
    onClick: () => void,
  ) {
    return (
      <li key={key}>
        <button
          className={styles.tile}
          data-testid={`start-tile-${key}`}
          disabled={disabled}
          aria-busy={opening === key || loadingExample === key || undefined}
          onClick={onClick}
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
      {error !== null && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}

      <Section title={text.tutorials}>
        <ul className={styles.tiles}>
          {tile(
            "tutorial",
            text.interactiveTutorial,
            thumbnail(SAMPLE.thumbnail),
            () => void openSample(),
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
