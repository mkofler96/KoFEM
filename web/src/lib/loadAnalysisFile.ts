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

// A file that is neither a KoFEM analysis nor a problem report, or one too
// broken to read (KOF-632). The user is told that in a word; the parser's
// reason is kept as the detail.
export class NotKofemFileError extends Error {
  constructor(readonly detail: string) {
    super(detail);
    this.name = "NotKofemFileError";
  }
}

async function parsed<T>(parse: () => T | Promise<T>): Promise<T> {
  try {
    return await parse();
  } catch (err) {
    throw new NotKofemFileError(
      err instanceof Error ? err.message : String(err),
    );
  }
}

/**
 * Open a saved analysis (.vtu) or a problem report (.zip) in place of the
 * current model. Throws when the file cannot be read, a NotKofemFileError
 * when it is no KoFEM file; the model is then left as it was.
 */
export async function loadAnalysisFile(file: File): Promise<void> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const { loadAnalysis } = useModelStore.getState();
  if (looksLikeZip(bytes)) {
    // A problem report (lib/bugReport): its analysis, then the CAD file it
    // was built from, so the model can be re-meshed and solved again.
    const report = await parsed(() => parseReport(bytes));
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
    loadAnalysis(
      await parsed(() =>
        parseAnalysisFile(new TextDecoder("utf-8").decode(bytes)),
      ),
    );
    clearWorkerLogs();
  }
  markSaved(useModelStore.getState());
  setWorkflow("saved_file");
}
