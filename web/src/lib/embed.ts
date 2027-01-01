// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The app's side of embedding (lib/embedMessages.ts): opens the host's part
// and hands the analysis back.

import type { AnalysisState } from "./analysisFile";
import { serializeAnalysis } from "./analysisFile";
import { openAnalysisText } from "./loadAnalysisFile";
import { prepareHostLoads } from "./hostLoads";
import { prepareHostBolts } from "./hostBolts";
import { applyHostMaterials } from "./hostMaterials";
import { meshOpenModel } from "./meshOpenModel";
import { followUnsavedWork, markSaved } from "./unsavedWork";
import {
  closeLoadFailure,
  reasonOf,
  showLeftOff,
  showLoadFailure,
} from "../store/loadFailure";
import { tr } from "../i18n/useLocale";
import { topbarMessages } from "../i18n/messages/topbar";
import { useModelStore } from "../store/modelStore";
import {
  parseHostMessage,
  type HostMessage,
  type MessageToHost,
} from "./embedMessages";

type OpenMessage = Extract<HostMessage, { kofem: "open" }>;

let hostOrigin: string | null = null;
let sent: AnalysisState | null = null;

function toHost(message: MessageToHost): void {
  if (hostOrigin === null) throw new Error("no host has opened a part yet");
  window.parent.postMessage(message, hostOrigin);
}

/** Hands the analysis to the host, which answers "saved". */
function saveToHost(): void {
  sent = useModelStore.getState();
  toHost({ kofem: "save", analysis: serializeAnalysis(sent) });
}

// The loads wait for a mesh, so the part is meshed at the sizes KoFEM suggests.
// If the user stops that, their own mesh gets them.
async function meshPart(): Promise<void> {
  const { beginRun, endRun, runIsActive } = useModelStore.getState();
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

/** Puts the host's materials, bolts and loads on the open part. Each is tried
 *  whatever became of the others, and all that failed is shown together. */
async function addWhatCameWith({
  materials,
  bolts,
  loads,
}: OpenMessage): Promise<void> {
  const text = tr(topbarMessages);
  const leftOff: string[] = [];
  const attempt = async (
    step: () => void | Promise<void>,
    say: (reason: string) => string,
  ): Promise<boolean> => {
    try {
      await step();
      return true;
    } catch (err) {
      leftOff.push(say(reasonOf(err)));
      return false;
    }
  };

  if (materials)
    await attempt(
      () => applyHostMaterials(materials),
      (reason) => {
        const [{ name }] = useModelStore.getState().materials;
        return text.hostMaterialsLeftOff(name, reason);
      },
    );
  await attempt(() => prepareHostBolts(bolts), text.hostBoltsFailed);
  const loaded =
    loads !== null &&
    (await attempt(() => prepareHostLoads(loads), text.hostLoadsLeftOff));
  // Said before the mesh, which can take minutes, and again with its failure.
  if (leftOff.length > 0) showLeftOff([...leftOff]);
  if (loaded && !(await attempt(meshPart, text.hostPartNotMeshed)))
    showLeftOff([...leftOff]);
}

/** Opens what the host sends. `importCadFile` imports a STEP file. */
export function connectHost(
  importCadFile: (file: File) => Promise<boolean>,
): () => void {
  const { endHostPart } = useModelStore.getState();
  let stopFollowing: (() => void) | null = null;
  let disconnected = false;

  async function open(message: OpenMessage) {
    const { name, step, analysis } = message;
    closeLoadFailure();
    if (analysis === null) {
      if (!(await importCadFile(new File([step], `${name}.step`)))) {
        // Its reason is in the geometry panel, which is closed on a phone.
        useModelStore.getState().setSidebarOpen(true);
        return;
      }
      await addWhatCameWith(message);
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
        open(message).catch(showLoadFailure).finally(endHostPart);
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
      if (hostOrigin === null) endHostPart();
    }
  };
  window.addEventListener("message", listen);
  // The host is not known yet; the message holds nothing of the user's.
  window.parent.postMessage({ kofem: "ready" } satisfies MessageToHost, "*");
  return () => {
    disconnected = true;
    window.removeEventListener("message", listen);
    stopFollowing?.();
  };
}
