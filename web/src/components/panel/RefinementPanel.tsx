// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useState } from "react";
import { useModelStore } from "../../store/modelStore";
import { meshSelection, type TreeTarget } from "../../store/viewSlice";
import { faceRefinementKey } from "../../lib/faceSizes";
import { solidName } from "../../lib/regions";
import { useT } from "../../i18n/useLocale";
import { meshMessages } from "../../i18n/messages/mesh";
import { geometryMessages } from "../../i18n/messages/geometry";
import { boundaryMessages } from "../../i18n/messages/boundary";
import { shownText, storedText } from "../../i18n/numbers";
import { useIntlTag } from "../../i18n/useLocale";
import styles from "./Panel.module.css";

type RefinementKind = "face" | "body";

export function isRefinement(target: TreeTarget): boolean {
  return target.type === "add"
    ? target.kind === "refinement"
    : target.kind === "faceRefinement" || target.kind === "bodyRefinement";
}

// A mesh refinement (KOF-517), new or opened from the tree or the Mesh panel,
// set up the way a load is: pick faces or a body (KOF-560) in the view, give a
// size, Save. Save, Cancel and Delete return to the Mesh panel.
export function RefinementPanel({ target }: { target: TreeTarget }) {
  const faceSizes = useModelStore((s) => s.faceSizes);
  const properties = useModelStore((s) => s.properties);
  const hasMesh = useModelStore((s) => s.nodes.length > 0);
  const pickedIds = useModelStore((s) => s.faceSizePickIds);
  const canPickFaces = useModelStore(
    (s) => s.stepSurface?.faceIds !== undefined,
  );
  const selectTreeNode = useModelStore((s) => s.selectTreeNode);
  const startPicking = useModelStore((s) => s.startFaceSizePicking);
  const stopPicking = useModelStore((s) => s.stopFaceSizePicking);
  const toggleFaceSizePick = useModelStore((s) => s.toggleFaceSizePick);
  const pickedBodyId = useModelStore((s) => s.bodySizePickId);
  const startBodyPicking = useModelStore((s) => s.startBodySizePicking);
  const stopBodyPicking = useModelStore((s) => s.stopBodySizePicking);
  const saveFaceRefinement = useModelStore((s) => s.saveFaceRefinement);
  const deleteFaceRefinement = useModelStore((s) => s.deleteFaceRefinement);
  const setRegionMaxElementSize = useModelStore(
    (s) => s.setRegionMaxElementSize,
  );
  const text = useT(meshMessages);
  const geometryText = useT(geometryMessages);
  const boundaryText = useT(boundaryMessages);

  const faceEntry =
    target.type === "item" && target.kind === "faceRefinement"
      ? faceSizes.find((e) => faceRefinementKey(e) === target.id)
      : undefined;
  const bodyEntry =
    target.type === "item" && target.kind === "bodyRefinement"
      ? properties.find((p) => p.id === target.id)
      : undefined;
  const isNew = target.type === "add";

  const [kind, setKind] = useState<RefinementKind>(bodyEntry ? "body" : "face");
  const intl = useIntlTag();
  // Typed in the language's format, stored in the form every language reads.
  const [size, setSize] = useState(() =>
    shownText(faceEntry?.size ?? bodyEntry?.maxElementSize ?? "", intl),
  );
  const solidId = bodyEntry ? bodyEntry.id : pickedBodyId;
  const editedFaces = faceEntry?.faceIds;

  // Faces, or a new refinement's body, are picked in the view while their
  // card is open.
  useEffect(() => {
    if (kind !== "face") return;
    startPicking(editedFaces ?? []);
    return stopPicking;
  }, [kind, editedFaces, startPicking, stopPicking]);

  useEffect(() => {
    if (kind !== "body" || !isNew) return;
    startBodyPicking();
    return stopBodyPicking;
  }, [kind, isNew, startBodyPicking, stopBodyPicking]);

  const back = () => selectTreeNode(meshSelection(hasMesh));
  const typed = size.trim() !== "";
  const canSave =
    typed && (kind === "face" ? pickedIds.length > 0 : solidId !== null);

  function save() {
    if (kind === "face")
      saveFaceRefinement(
        faceEntry ? faceRefinementKey(faceEntry) : null,
        storedText(size, intl),
      );
    else if (solidId !== null)
      setRegionMaxElementSize(solidId, storedText(size, intl));
    back();
  }

  function remove() {
    if (faceEntry) deleteFaceRefinement(faceRefinementKey(faceEntry));
    if (bodyEntry) setRegionMaxElementSize(bodyEntry.id, "");
    back();
  }

  if (!isNew && !faceEntry && !bodyEntry) return null;

  return (
    <div className={styles.pickPanel} data-testid="refinement-panel">
      {isNew && (
        <div
          className={styles.segToggle}
          role="group"
          aria-label={text.refineWhat}
        >
          {(["face", "body"] as const).map((k) => (
            <button
              key={k}
              type="button"
              data-testid={`refinement-kind-${k}`}
              className={`${styles.segBtn} ${kind === k ? styles.segBtnActive : ""}`}
              aria-pressed={kind === k}
              disabled={k === "face" && !canPickFaces}
              onClick={() => setKind(k)}
            >
              {k === "face" ? text.refineFaces : text.refineBody}
            </button>
          ))}
        </div>
      )}

      {kind === "face" ? (
        <div>
          <div className={styles.pickHint}>{text.clickFacesToPick}</div>
          {pickedIds.map((id) => (
            <div
              key={id}
              className={styles.bcFaceRow}
              data-testid={`face-size-pick-${id}`}
            >
              <span className={styles.bcFaceName}>
                {geometryText.faceName(id)}
              </span>
              <button
                className={`${styles.iconBtn} ${styles.iconBtnDanger}`}
                title={geometryText.removeFace}
                aria-label={geometryText.removeFace}
                onClick={() => toggleFaceSizePick(id)}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      ) : (
        <div>
          {isNew && (
            <div className={styles.pickHint}>{text.clickBodyToPick}</div>
          )}
          {solidId !== null && (
            <div
              className={styles.bcFaceRow}
              data-testid={`refinement-body-pick-${solidId}`}
            >
              <span className={styles.bcFaceName}>
                {solidName(properties, solidId)}
              </span>
            </div>
          )}
        </div>
      )}

      <div className={styles.formRow}>
        <span className={styles.formLabel}>{text.refinementSize}</span>
        <input
          className={styles.formInput}
          data-testid="refinement-size"
          type="text"
          inputMode="decimal"
          value={size}
          onChange={(e) => setSize(e.target.value)}
          aria-label={text.refinementSize}
        />
        <span className={styles.toleranceUnit}>mm</span>
      </div>

      <div className={styles.formBtns}>
        <button
          className={styles.cancelBtn}
          data-testid="refinement-cancel"
          onClick={back}
        >
          {boundaryText.cancel}
        </button>
        <button
          className={styles.primaryBtn}
          data-testid="refinement-save"
          disabled={!canSave}
          onClick={save}
        >
          {boundaryText.save}
        </button>
      </div>

      {!isNew && (
        <button
          className={styles.dangerLink}
          data-testid="refinement-delete"
          onClick={remove}
        >
          {text.deleteRefinement}
        </button>
      )}
    </div>
  );
}
