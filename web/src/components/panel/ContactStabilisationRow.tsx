// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useModelStore } from "../../store/modelStore";
import { useIntlTag, useT } from "../../i18n/useLocale";
import { solveMessages } from "../../i18n/messages/solve";
import { bodyOfNode } from "../../lib/solve/rigidBody";
import styles from "./Panel.module.css";

// What the weak springs that stabilise a body only contact holds carry of
// its load at a large-deformation solution (KOF-597): the body they carry
// the largest share of.
export function ContactStabilisationRow() {
  const held = useModelStore((s) => s.result?.contact?.stabilisation ?? null);
  const elements = useModelStore((s) => s.elements);
  const properties = useModelStore((s) => s.properties);
  const text = useT(solveMessages);
  const locale = useIntlTag();
  if (held === null) return null;
  const percent = (share: number) =>
    (100 * share).toLocaleString(locale, { maximumSignificantDigits: 2 });
  return (
    <div
      className={styles.statRow}
      data-testid="contact-stabilisation"
      title={text.contactStabilisationHint(percent(held.limit))}
    >
      <span className={styles.statKey}>{text.contactStabilisation}</span>
      <span className={styles.statVal}>
        {text.contactStabilisationValue(
          percent(held.share),
          bodyOfNode(held.nodeId, elements, properties),
        )}
      </span>
    </div>
  );
}
