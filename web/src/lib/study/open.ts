// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Opens a study in the app. A page cannot follow the study's path to its CAD
// file, so the user chooses both files; which one it is, its SHA-256 says.

import { runningText } from "../../hooks/useRunGate";
import { tr } from "../../i18n/useLocale";
import { geometryMessages } from "../../i18n/messages/geometry";
import { studyFileMessages } from "../../i18n/messages/studyFiles";
import { showLoadFailure } from "../../store/loadFailure";
import { useModelStore } from "../../store/modelStore";
import { setWorkflow } from "../analytics";
import { loadFemModule } from "../femModule";
import { meshPart } from "../meshPart";
import { putCadGeometry, readCadGeometry } from "../openCadGeometry";
import { facePicks } from "../roundFaces";
import { applyCase, prepareMesh } from "../staticSetup";
import { markSaved } from "../unsavedWork";
import { applyStudy, setupOf } from "./apply";
import { locateStudy } from "./locate";
import { readStudy, type Study } from "./read";

const bytesOf = async (file: File) => new Uint8Array(await file.arrayBuffer());

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  // Browsers have it on https and localhost only.
  if (!globalThis.isSecureContext)
    throw new Error(tr(studyFileMessages).needsHttps);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

async function cadFileOf({ geometry }: Study, files: File[]) {
  const text = tr(studyFileMessages);
  if (files.length === 0) throw new Error(text.needsCadFile(geometry.path));
  for (const file of files) {
    const bytes = await bytesOf(file);
    if ((await sha256(bytes)) === geometry.sha256) return bytes;
  }
  const names = files.map(({ name }) => name).join(", ");
  throw new Error(text.otherCadFile(names, geometry.path));
}

/** Reads the part and finds in it what the study names; null when the user
 *  started a new analysis meanwhile. */
async function readPart(study: Study, step: Uint8Array<ArrayBuffer>) {
  const { beginRun, endRun, runIsActive } = useModelStore.getState();
  const run = beginRun("geometry");
  if (run === null) throw new Error(runningText() as string);
  try {
    await loadFemModule();
    const part = await readCadGeometry(step, "step");
    if (!runIsActive(run)) return null;
    if (part === null) throw new Error(tr(geometryMessages).noGeometryFound);
    return { part, located: locateStudy(study, part.surface) };
  } catch (err) {
    if (!runIsActive(run)) return null;
    throw err;
  } finally {
    endRun(run);
  }
}

/** Opens the study in place of the current model, which stays as it was when
 *  the study cannot be used. Its supports and loads wait for the mesh, which
 *  is made last; one that fails is said, and the study stays open. */
export async function openStudy(file: File, others: File[]): Promise<void> {
  const study = readStudy(await bytesOf(file));
  const read = await readPart(study, await cadFileOf(study, others));
  if (read === null) return;
  const before = useModelStore.getState();
  try {
    // An import alone keeps the temperature and others of the model before.
    before.reset();
    putCadGeometry(read.part, study.name);
    await applyStudy(study, read.located);
    const setup = setupOf(study, read.located);
    prepareMesh(setup);
    applyCase(setup, ({ faces }) => facePicks(faces));
  } catch (err) {
    useModelStore.setState(before, true);
    throw err;
  }
  setWorkflow("saved_file");
  // The files have all of it: it is no work to lose.
  markSaved(useModelStore.getState());
  try {
    await meshPart();
    markSaved(useModelStore.getState());
  } catch (err) {
    showLoadFailure(err);
  }
}
