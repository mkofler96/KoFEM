// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useState } from "react";
import { useModelStore } from "../../store/modelStore";
import { GENERAL_CONTACT_ITEM_ID } from "../../store/viewSlice";
import { isContactLimit } from "../../lib/contact";
import { useT } from "../../i18n/useLocale";
import { boundaryMessages } from "../../i18n/messages/boundary";
import { GeneralContactSummary } from "./GeneralContactSummary";
import { FiniteSlidingRow } from "./FiniteSlidingRow";
import styles from "./Panel.module.css";

// Contact between all bodies (KOF-502) as a boundary condition (KOF-613):
// one per model, with its search distance and sliding. Once added, a change
// applies as it is made; before, the form holds it until added.
export function GeneralContactSection() {
  const general = useModelStore((s) => s.generalContact);
  const setGeneralContact = useModelStore((s) => s.setGeneralContact);
  const selectTreeNode = useModelStore((s) => s.selectTreeNode);
  const text = useT(boundaryMessages);
  // The search distance as typed: empty for Auto.
  const [limitDraft, setLimitDraft] = useState<string | null>(null);
  const [finiteDraft, setFiniteDraft] = useState(false);
  const limitText =
    limitDraft ??
    (general === null || general.limit === null ? "" : String(general.limit));
  const limitValid = limitText === "" || isContactLimit(Number(limitText));
  const limit = limitText === "" ? null : Number(limitText);
  const finite = general === null ? finiteDraft : general.finiteSliding;

  function add() {
    setGeneralContact({ limit, finiteSliding: finiteDraft });
    selectTreeNode({
      group: "boundary",
      target: {
        type: "item",
        kind: "generalContact",
        id: GENERAL_CONTACT_ITEM_ID,
        created: true,
      },
    });
  }

  return (
    <div data-testid="general-contact-section">
      <div className={styles.sectionLabel}>{text.kindGeneralContact}</div>
      <div className={`${styles.formNote} ${styles.formNoteFull}`}>
        {text.kindGeneralContactHint}
      </div>
      <div className={styles.formRow}>
        <span className={styles.formLabel}>{text.contactLimit}</span>
        <input
          className={styles.formInput}
          type="number"
          data-testid="contact-limit"
          min={0}
          step="any"
          placeholder={text.contactLimitAuto}
          value={limitText}
          aria-invalid={!limitValid}
          onChange={(e) => {
            const typed = e.target.value;
            setLimitDraft(typed);
            const valid = typed === "" || isContactLimit(Number(typed));
            if (general !== null && valid)
              setGeneralContact({
                ...general,
                limit: typed === "" ? null : Number(typed),
              });
          }}
          onBlur={() => {
            if (general !== null) setLimitDraft(null);
          }}
        />
      </div>
      {!limitValid && (
        <p className={styles.formNote} data-testid="contact-limit-invalid">
          {text.contactLimitInvalid}
        </p>
      )}
      <FiniteSlidingRow
        testId="general-contact-sliding"
        checked={finite}
        onChange={(on) =>
          general === null
            ? setFiniteDraft(on)
            : setGeneralContact({ ...general, finiteSliding: on })
        }
      />
      <div className={styles.formBtns}>
        {general === null ? (
          <button
            className={styles.primaryBtn}
            data-testid="add-general-contact"
            disabled={!limitValid}
            onClick={add}
          >
            {text.addGeneralContact}
          </button>
        ) : (
          <button
            className={styles.cancelBtn}
            data-testid="general-contact-remove"
            onClick={() => setGeneralContact(null)}
          >
            {text.remove}
          </button>
        )}
      </div>
      {general !== null && <GeneralContactSummary />}
    </div>
  );
}
