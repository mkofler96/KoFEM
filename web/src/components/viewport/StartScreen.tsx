// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useState, type ReactNode } from "react";
import { useModelStore } from "../../store/modelStore";
import { addSelection, showStartScreen } from "../../store/viewSlice";
import { openExample, useExampleLoad } from "../../lib/examples";
import { useGeometry } from "../../hooks/useGeometry";
import { categorizeError, track } from "../../lib/analytics";
import { SAMPLE, startSampleGuide } from "../../lib/sampleGuide";
import { tr, useT } from "../../i18n/useLocale";
import { geometryMessages } from "../../i18n/messages/geometry";
import styles from "./StartScreen.module.css";

// The gallery examples a new user is offered first (KOF-529), by id under
// /examples/ (the page's thumbnails and the files openExample loads).
const EXAMPLES = [
  { id: "cantilever-beam", title: "exampleCantilever" },
  { id: "plate-with-hole", title: "examplePlateWithHole" },
  { id: "scordelis-lo-roof", title: "exampleScordelisLo" },
  { id: "mbb-beam-topopt", title: "exampleMbbBeam" },
] as const;

// What an empty workspace shows (KOF-529): the logo, carved into the
// background, then the ways to start: the guided sample (KOF-261), a few
// gallery examples, and a new empty analysis, which opens the geometry panel.
export function StartScreen() {
  const visible = useModelStore(showStartScreen);
  const busy = useModelStore((s) => s.isRunning);
  const selectTreeNode = useModelStore((s) => s.selectTreeNode);
  const loadingExample = useExampleLoad((s) => s.loading);
  const { importCadFile } = useGeometry();
  const [openingSample, setOpeningSample] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const text = useT(geometryMessages);
  if (!visible) return null;

  const disabled = busy || openingSample || loadingExample !== null;

  async function openSample() {
    setOpeningSample(true);
    setError(null);
    let bytes: ArrayBuffer;
    try {
      const res = await fetch(SAMPLE.url);
      if (!res.ok)
        throw new Error(tr(geometryMessages).sampleHttpError(res.status));
      bytes = await res.arrayBuffer();
    } catch (err) {
      setError(tr(geometryMessages).sampleFailed((err as Error).message));
      setOpeningSample(false);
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
    setOpeningSample(false);
  }

  function tile(
    key: string,
    title: string,
    opening: boolean,
    onClick: () => void,
    picture: ReactNode,
  ) {
    return (
      <li key={key}>
        <button
          className={styles.tile}
          disabled={disabled}
          aria-busy={opening || undefined}
          onClick={onClick}
        >
          {picture}
          <span className={styles.title}>{opening ? text.opening : title}</span>
        </button>
      </li>
    );
  }

  const thumbnail = (src: string) => (
    <img className={styles.thumb} src={src} alt="" />
  );

  return (
    <div className={styles.screen} data-testid="start-screen">
      <div className={styles.logo} role="img" aria-label="KoFEM" />
      <ul className={styles.tiles} aria-label={text.startTiles}>
        {tile(
          "tutorial",
          text.tutorial,
          openingSample,
          openSample,
          thumbnail(SAMPLE.thumbnail),
        )}
        {EXAMPLES.map(({ id, title }) =>
          tile(
            id,
            text[title],
            loadingExample === id,
            () => void openExample(id),
            thumbnail(`/examples/${id}.png`),
          ),
        )}
        {tile(
          "new",
          text.newEmptyAnalysis,
          false,
          () => selectTreeNode(addSelection("geometry")),
          <span className={`${styles.thumb} ${styles.plus}`} aria-hidden>
            <svg viewBox="0 0 24 24" width="40" height="40" fill="none">
              <path
                d="M12 5v14M5 12h14"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
          </span>,
        )}
      </ul>
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
