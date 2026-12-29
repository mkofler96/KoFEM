// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { tr } from "../i18n/useLocale";
import { studyFileMessages } from "../i18n/messages/studyFiles";
import { useModelStore } from "../store/modelStore";
import { parseAnalysisFile, type AnalysisState } from "./analysisFile";
import { parseReport } from "./bugReport";
import { looksLikeZip } from "./zip";
import { setWorkflow } from "./analytics";
import { markSaved } from "./unsavedWork";
import { clearWorkerLogs } from "../hooks/useWorkerLogs";
import { sendToWorker } from "../workers/sharedWorker";
import type { CadFaceProperties } from "./cadFaceProperties";
import type { GeometryFormat } from "../store/geometrySlice";

// The file inputs that open a saved analysis take these: the analysis file, a
// problem report holding one, or a study with its CAD file.
export const ANALYSIS_FILE_ACCEPT = ".vtu,.zip,.yaml,.yml,.stp,.step";

type CadSource = { bytes: Uint8Array; format: GeometryFormat };

/**
 * Put `analysis` in place of the current model, with the CAD file it was
 * built from where there is one, so it can be re-meshed and solved again.
 */
async function openAnalysis(
  analysis: AnalysisState,
  source: CadSource | null,
): Promise<void> {
  // Loaded into the engine first, so a file it cannot read leaves the
  // current model as it was.
  const faces =
    source &&
    (
      await sendToWorker<{ cadFaces: CadFaceProperties[] }>(
        "parse_step",
        { bytes: source.bytes, format: source.format },
        "geometry",
      )
    ).cadFaces;
  useModelStore.getState().loadAnalysis(analysis);
  clearWorkerLogs();
  if (source && faces) {
    const store = useModelStore.getState();
    store.setGeometryFormat(source.format);
    store.setStepBytes(source.bytes, faces);
  }
  markSaved(useModelStore.getState());
  setWorkflow("saved_file");
}

/** Open an analysis kept next to its CAD file (lib/embed). */
export async function openAnalysisText(
  text: string,
  source: CadSource,
): Promise<void> {
  await openAnalysis(parseAnalysisFile(text), source);
}

/**
 * Open a saved analysis (.vtu), a problem report (.zip, lib/bugReport) or a
 * study with its CAD file (lib/study/open) in place of the current model.
 * Throws when the files cannot be read (a NotKofemFileError when it is no
 * KoFEM file at all); the model is then left as it was.
 */
export async function loadAnalysisFiles(files: File[]): Promise<void> {
  const [study, ...studies] = files.filter(({ name }) =>
    /\.ya?ml$/i.test(name),
  );
  if (studies.length > 0 || (study === undefined && files.length > 1))
    throw new Error(tr(studyFileMessages).oneAtATime);
  if (study !== undefined) {
    // With its YAML and schema readers, which nothing else needs.
    const { openStudy } = await import("./study/open");
    await openStudy(
      study,
      files.filter((file) => file !== study),
    );
    return;
  }
  const bytes = new Uint8Array(await files[0].arrayBuffer());
  if (looksLikeZip(bytes)) {
    const { analysis, cad } = await parseReport(bytes);
    await openAnalysis(analysis, cad);
  } else {
    const text = new TextDecoder("utf-8").decode(bytes);
    await openAnalysis(parseAnalysisFile(text), null);
  }
}
