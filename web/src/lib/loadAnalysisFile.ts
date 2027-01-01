// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useModelStore } from "../store/modelStore";
import { parseAnalysisFile, type AnalysisState } from "./analysisFile";
import { parseReport } from "./bugReport";
import { looksLikeZip } from "./zip";
import { setWorkflow } from "./analytics";
import { markSaved } from "./unsavedWork";
import { clearWorkerLogs } from "../hooks/useWorkerLogs";
import { tr } from "../i18n/useLocale";
import { fileRefusalMessages } from "../i18n/messages/fileRefusals";
import { repeatEdits, type CadSource } from "./geometryEditRequests";
import { sameCadFaces } from "./cadFaceProperties";

// The file inputs that open a saved analysis take these: the analysis file,
// or a problem report holding one.
export const ANALYSIS_FILE_ACCEPT = ".vtu,.zip";

/** The CAD file with the analysis's edits, whose faces the analysis names. */
async function editedSource(
  { geometryEdits, cadFaces }: AnalysisState,
  source: CadSource,
) {
  const edited = await repeatEdits(source, geometryEdits);
  if (
    geometryEdits.length > 0 &&
    !sameCadFaces(edited.cadFaces, cadFaces ?? [])
  )
    throw new Error(tr(fileRefusalMessages).otherCadFile);
  return edited;
}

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
  const edited = source && (await editedSource(analysis, source));
  useModelStore.getState().loadAnalysis(analysis);
  clearWorkerLogs();
  if (edited) {
    const store = useModelStore.getState();
    store.setGeometryFormat(edited.source.format);
    store.setStepBytes(edited.source.bytes, edited.cadFaces);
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
 * Open a saved analysis (.vtu) or a problem report (.zip, lib/bugReport) in
 * place of the current model. Throws when the file cannot be read (a
 * NotKofemFileError when it is no KoFEM file at all); the model is then left
 * as it was.
 */
export async function loadAnalysisFile(file: File): Promise<void> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (looksLikeZip(bytes)) {
    const { analysis, cad } = await parseReport(bytes);
    // A report's CAD file is the edited one.
    await openAnalysis(
      cad ? { ...analysis, geometryEdits: [] } : analysis,
      cad,
    );
  } else {
    const text = new TextDecoder("utf-8").decode(bytes);
    await openAnalysis(parseAnalysisFile(text), null);
  }
}
