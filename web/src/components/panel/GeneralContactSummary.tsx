// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useModelStore } from "../../store/modelStore";
import { useIntlTag, useT } from "../../i18n/useLocale";
import { solveMessages } from "../../i18n/messages/solve";
import { bodyOfNode } from "../../lib/solve/rigidBody";
import styles from "./Panel.module.css";

// What contact between all bodies found in the last solve (KOF-502): how many
// interfaces touch and the force they carry, the bodies that overlapped
// before loading, and the narrowest gap the mesh does not resolve. Nothing
// before a solve with the option on.
export function GeneralContactSummary() {
  const contact = useModelStore((s) => s.result?.contact ?? null);
  const elements = useModelStore((s) => s.elements);
  const properties = useModelStore((s) => s.properties);
  const text = useT(solveMessages);
  const locale = useIntlTag();
  const general = contact?.general ?? null;
  if (contact === null || general === null) return null;
  const number = (value: number, digits: number) =>
    value.toLocaleString(locale, { maximumSignificantDigits: digits });
  const body = (nodeId: number) => bodyOfNode(nodeId, elements, properties);
  const [narrow, ...moreNarrow] = general.narrowGaps;
  return (
    <div data-testid="general-contact-summary">
      <p className={styles.formNote} data-testid="general-contact-touching">
        {text.contactTouching(
          general.touchingInterfaces,
          general.patches,
          number(contact.force, 4),
        )}
      </p>
      {general.overlaps.map(({ nodeIds: [first, second], depth }) => {
        const [low, high] = [body(first), body(second)].sort((a, b) => a - b);
        return (
          <p
            key={`${low}-${high}`}
            className={styles.formNote}
            data-testid="general-contact-overlap"
          >
            {text.contactOverlap(low, high, number(depth, 2))}
          </p>
        );
      })}
      {narrow !== undefined && (
        <p className={styles.formNote} data-testid="general-contact-narrow">
          {text.contactNarrowGap(
            number(narrow.width, 2),
            `(${narrow.point.map((value) => number(value, 4)).join(", ")})`,
            number(narrow.elementSize, 2),
          )}
          {moreNarrow.length > 0 &&
            ` ${text.contactNarrowGapsMore(moreNarrow.length)}`}
        </p>
      )}
    </div>
  );
}
