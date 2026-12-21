// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useId, useState, type ReactNode } from "react";
import type { BcFaceEntry } from "../../store/modelStore";
import type { SummaryText } from "../../lib/groupSummary";
import { requestDelete } from "../../store/confirmDelete";
import { useT } from "../../i18n/useLocale";
import { boundaryMessages } from "../../i18n/messages/boundary";
import { BoundarySymbolIcon, type BoundarySymbol } from "./BoundarySymbolIcon";
import { faceEntryName } from "../../lib/facePick";
import { HintIcon } from "./HintIcon";
import styles from "./Panel.module.css";

// One entry in the BC / load group list: name + summary header with the
// add-face / edit / delete actions, the Name field when the group can be
// renamed, an optional inline edit form, and the group's face rows. Shared by
// BcSection, LoadSection and CouplingSection.
export function GroupCard({
  name,
  meta,
  summary,
  planeWarning,
  symbol,
  editTitle,
  deleteTitle,
  faces,
  editForm,
  onStartPick,
  onToggleEdit,
  onDelete,
  onRemoveFace,
  onRename,
  deleteAlso = [],
}: {
  name: string;
  meta: string;
  // Absent on groups that have none, and while the Rust module loads.
  summary?: SummaryText;
  planeWarning?: string | null;
  symbol: BoundarySymbol;
  editTitle: string;
  deleteTitle: string;
  faces: BcFaceEntry[];
  editForm: ReactNode;
  onStartPick(): void;
  onToggleEdit(): void;
  onDelete(): void;
  onRemoveFace(faceId: number): void;
  // Given a trimmed, non-blank name. Absent: the group has no Name field.
  onRename?(name: string): void;
  // What deleting the group deletes with it, named when it asks.
  deleteAlso?: string[];
}) {
  const text = useT(boundaryMessages);
  return (
    <div className={styles.bcGroup}>
      <div className={styles.bcGroupHeader}>
        <BoundarySymbolIcon symbol={symbol} />
        <span className={styles.bcGroupName}>{name}</span>
        <span className={styles.bcGroupMeta} title={meta}>
          {meta}
        </span>
        {summary && !summary.missing && (
          <HintIcon
            symbol="ⓘ"
            hint={
              summary.hint === undefined
                ? summary.summary
                : `${summary.summary} (${summary.hint})`
            }
            testId="group-summary"
            tone="hint"
          />
        )}
        <div className={styles.treeItemActions}>
          <button
            className={styles.iconBtn}
            title={text.addFace}
            onClick={onStartPick}
          >
            +
          </button>
          <button
            className={styles.iconBtn}
            title={editTitle}
            onClick={onToggleEdit}
          >
            ✎
          </button>
          <button
            className={`${styles.iconBtn} ${styles.iconBtnDanger}`}
            title={deleteTitle}
            onClick={() => requestDelete(name, onDelete, deleteAlso)}
          >
            ✕
          </button>
        </div>
      </div>
      {(summary?.missing || summary?.warning || planeWarning) && (
        <div className={styles.bcGroupSummary}>
          {summary?.missing && (
            <div title={summary.hint} data-testid="group-summary">
              {summary.summary}
            </div>
          )}
          {summary?.warning && (
            <div
              className={styles.bcGroupWarning}
              data-testid="group-summary-warning"
            >
              {summary.warning}
            </div>
          )}
          {planeWarning && (
            <div
              className={styles.bcGroupWarning}
              data-testid="group-plane-warning"
            >
              {planeWarning}
            </div>
          )}
        </div>
      )}
      {onRename && <GroupNameField name={name} onRename={onRename} />}
      {editForm}
      {faces.map((face, i) => (
        <div key={face.id} className={styles.bcFaceRow}>
          <span className={styles.bcFaceIndent}>└</span>
          <span className={styles.bcFaceName}>{faceEntryName(face, i)}</span>
          <button
            className={`${styles.iconBtn} ${styles.iconBtnDanger}`}
            title={text.removeFace}
            onClick={() =>
              removeFaceAsking(faces, face.id, onRemoveFace, () =>
                requestDelete(name, () => onRemoveFace(face.id), deleteAlso),
              )
            }
          >
            ×
          </button>
        </div>
      ))}
    </div>
  );
}

// Remove face `faceId` of `faces`, or, where it is the last and so removing
// it deletes its group, `ask` first as deleting the group does (KOF-627).
export function removeFaceAsking(
  faces: readonly { id: number }[],
  faceId: number,
  remove: (faceId: number) => void,
  ask: () => void,
): void {
  if (faces.length === 1 && faces[0].id === faceId) ask();
  else remove(faceId);
}

export function GroupNameField(props: {
  name: string;
  onRename(name: string): void;
}) {
  return (
    <div className={styles.groupNameRow}>
      <NameField {...props} />
    </div>
  );
}

// A name, renamed as the user types (KOF-339): the model tree and the panel
// title follow each keystroke. A blank name is never applied; the object
// keeps its last name and the field says so until a name is typed.
export function NameField({
  name,
  onRename,
}: {
  name: string;
  onRename(name: string): void;
}) {
  const [draft, setDraft] = useState(name);
  const inputId = useId();
  const blank = draft.trim() === "";
  const text = useT(boundaryMessages);
  return (
    <>
      <div className={styles.formRow}>
        <label className={styles.formLabel} htmlFor={inputId}>
          {text.name}
        </label>
        <input
          id={inputId}
          className={styles.formInput}
          data-testid="group-name"
          value={draft}
          aria-invalid={blank}
          onChange={(e) => {
            setDraft(e.target.value);
            if (e.target.value.trim() !== "") onRename(e.target.value.trim());
          }}
        />
      </div>
      {blank && (
        <div className={styles.fieldError} data-testid="group-name-error">
          {text.blankName(name)}
        </div>
      )}
    </>
  );
}
