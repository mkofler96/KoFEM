// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The app's side of embedding (lib/embedMessages.ts): opens the host's part
// and hands the analysis back.

import type { AnalysisState } from "./analysisFile";
import { serializeAnalysis } from "./analysisFile";
import { openAnalysisText } from "./loadAnalysisFile";
import { applyHostLoads, findHostLoads, type HostLoads } from "./hostLoads";
import { prepareHostBolts } from "./hostBolts";
import { applyHostMaterials } from "./hostMaterials";
import { meshOpenModel } from "./meshOpenModel";
import { followUnsavedWork, markSaved } from "./unsavedWork";
import { showLoadFailure } from "../store/loadFailure";
import { useModelStore } from "../store/modelStore";
import { parseHostMessage, type HostMessage } from "./embedMessages";

let hostOrigin: string | null = null;
let sent: AnalysisState | null = null;

function toHost(message: Record<string, unknown>): void {
  if (hostOrigin === null) throw new Error("no host has opened a part yet");
  window.parent.postMessage(message, hostOrigin);
}

/** Hands the analysis to the host, which answers "saved". */
function saveToHost(): void {
  sent = useModelStore.getState();
  toHost({ kofem: "save", analysis: serializeAnalysis(sent) });
}

// Loads sit on a mesh, so the part is meshed at the sizes KoFEM suggests. If
// the user stops that, their own mesh gets the loads.
async function meshWithLoads(loads: HostLoads): Promise<void> {
  const found = findHostLoads(loads);
  const { beginRun, endRun, runIsActive } = useModelStore.getState();
  const stop = useModelStore.subscribe(({ surfaceFaceIds, elements }) => {
    if (surfaceFaceIds === null || elements.length === 0) return;
    stop();
    applyHostLoads(found);
  });
  const run = beginRun("mesh");
  if (run === null) return;
  try {
    const overlaps = await meshOpenModel(() => runIsActive(run));
    if (overlaps !== null && runIsActive(run))
      useModelStore.getState().setMeshOverlaps(overlaps);
  } catch (err) {
    if (runIsActive(run)) throw err;
  } finally {
    endRun(run);
  }
}

/** Opens what the host sends. `importCadFile` imports a STEP file. */
export function connectHost(
  importCadFile: (file: File) => Promise<boolean>,
): () => void {
  let stopFollowing: (() => void) | null = null;
  let disconnected = false;

  async function open(message: Extract<HostMessage, { kofem: "open" }>) {
    const { name, step, analysis, materials, bolts, loads } = message;
    if (analysis === null) {
      // A failed import shows its reason in the geometry panel.
      if (!(await importCadFile(new File([step], `${name}.step`)))) return;
      // What it cannot take is said, and the part opens without.
      try {
        if (materials) applyHostMaterials(materials);
        prepareHostBolts(bolts);
      } catch (err) {
        showLoadFailure(err);
      }
      if (loads) await meshWithLoads(loads).catch(showLoadFailure);
      // The host has all of this already: it is no work to lose.
      markSaved(useModelStore.getState());
    } else {
      await openAnalysisText(analysis, { bytes: step, format: "step" });
    }
    if (!disconnected)
      stopFollowing = followUnsavedWork((unsaved) =>
        toHost({ kofem: "work", unsaved }),
      );
  }

  const listen = (event: MessageEvent<unknown>) => {
    if (event.source !== window.parent) return;
    try {
      const message = parseHostMessage(event.data);
      if (message === null) return;
      if (message.kofem === "open") {
        if (hostOrigin !== null)
          throw new Error("this frame already holds a part");
        hostOrigin = event.origin;
        open(message).catch(showLoadFailure);
      } else if (event.origin !== hostOrigin) {
        return;
      } else if (message.kofem === "save") {
        saveToHost();
      } else if (sent !== null) {
        markSaved(sent);
        sent = null;
      }
    } catch (err) {
      showLoadFailure(err);
    }
  };
  window.addEventListener("message", listen);
  // The host is not known yet; the message holds nothing of the user's.
  window.parent.postMessage({ kofem: "ready" }, "*");
  return () => {
    disconnected = true;
    window.removeEventListener("message", listen);
    stopFollowing?.();
  };
}
