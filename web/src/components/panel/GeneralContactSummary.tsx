// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useModelStore } from "../../store/modelStore";
import { useIntlTag, useT } from "../../i18n/useLocale";
import { solveMessages } from "../../i18n/messages/solve";
import { bodyOfNode } from "../../lib/solve/rigidBody";
import styles from "./Panel.module.css";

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
  // The narrowest of the gaps the mesh does not resolve; the log lists all.
  const narrowest = general.narrowGaps.reduce<
    (typeof general.narrowGaps)[number] | null
  >(
    (best, gap) => (best === null || gap.width < best.width ? gap : best),
    null,
  );
  const row = (key: string, value: string, testId: string) => (
    <div className={styles.statRow} key={testId} data-testid={testId}>
      <span className={styles.statKey}>{key}</span>
      <span className={styles.statVal}>{value}</span>
    </div>
  );
  return (
    <div data-testid="general-contact-summary">
      {row(
        text.contactTouching,
        text.contactTouchingValue(
          general.touchingInterfaces,
          general.interfaces,
        ),
        "general-contact-touching",
      )}
      {row(
        text.contactForce,
        `${number(contact.force, 4)} N`,
        "general-contact-force",
      )}
      {general.overlaps.map(({ nodeIds: [first, second], depth }) => {
        const [low, high] = [body(first), body(second)].sort((a, b) => a - b);
        return row(
          text.contactOverlap(low, high),
          `${number(depth, 2)} mm`,
          `general-contact-overlap-${low}-${high}`,
        );
      })}
      {narrowest !== null &&
        row(
          text.contactNarrowGap,
          `${number(narrowest.width, 2)} / ${number(narrowest.elementSize, 2)} mm`,
          "general-contact-narrow",
        )}
      {general.leftOut > 0 &&
        row(
          text.contactLeftOut,
          String(general.leftOut),
          "general-contact-left-out",
        )}
    </div>
  );
}
