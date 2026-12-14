// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useModelStore } from "../store/modelStore";
import { parseAnalysisFile } from "./analysisFile";
import { parseReport } from "./bugReport";
import { looksLikeZip } from "./zip";
import { setWorkflow } from "./analytics";
import { markSaved } from "./unsavedWork";
import { clearWorkerLogs } from "../hooks/useWorkerLogs";
import { sendToWorker } from "../workers/sharedWorker";
import type { CadFaceProperties } from "./cadFaceProperties";

// The file inputs that open a saved analysis take these: the analysis file,
// or a problem report holding one.
export const ANALYSIS_FILE_ACCEPT = ".vtu,.zip";

/**
 * Open a saved analysis (.vtu) or a problem report (.zip) in place of the
 * current model. Throws when the file cannot be read (a NotKofemFileError
 * when it is no KoFEM file at all); the model is then left as it was.
 */
export async function loadAnalysisFile(file: File): Promise<void> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const { loadAnalysis } = useModelStore.getState();
  if (looksLikeZip(bytes)) {
    // A problem report (lib/bugReport): its analysis, then the CAD file it
    // was built from, so the model can be re-meshed and solved again.
    const report = await parseReport(bytes);
    // Loaded into the engine first, so a file it cannot read leaves the
    // current model as it was.
    const cad = report.cad && {
      ...report.cad,
      faces: (
        await sendToWorker<{ cadFaces: CadFaceProperties[] }>(
          "parse_step",
          { bytes: report.cad.bytes, format: report.cad.format },
          "geometry",
        )
      ).cadFaces,
    };
    loadAnalysis(report.analysis);
    clearWorkerLogs();
    if (cad) {
      const { bytes: cadBytes, format, faces: cadFaces } = cad;
      const store = useModelStore.getState();
      store.setGeometryFormat(format);
      store.setStepBytes(cadBytes, cadFaces);
    }
  } else {
    loadAnalysis(parseAnalysisFile(new TextDecoder("utf-8").decode(bytes)));
    clearWorkerLogs();
  }
  markSaved(useModelStore.getState());
  setWorkflow("saved_file");
}
