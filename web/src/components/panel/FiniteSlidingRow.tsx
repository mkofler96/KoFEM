// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useModelStore } from "../../store/modelStore";
import { useT } from "../../i18n/useLocale";
import { boundaryMessages } from "../../i18n/messages/boundary";
import styles from "./Panel.module.css";

// A contact's finite sliding (KOF-597, per contact since KOF-613): a linear
// solve pairs its surfaces anew on the displaced geometry. A large-deformation
// solve always does, so there the row says so instead of offering the choice.
export function FiniteSlidingRow({
  checked,
  onChange,
  testId,
}: {
  checked: boolean;
  onChange(finite: boolean): void;
  testId: string;
}) {
  const largeDeformation = useModelStore((s) => s.largeDeformation);
  const text = useT(boundaryMessages);
  if (largeDeformation)
    return (
      <div className={styles.formNote} data-testid={`${testId}-large`}>
        {text.slidesFinitelyUnderLargeDeformation}
      </div>
    );
  return (
    <label className={styles.formRow} title={text.finiteSlidingHint}>
      <span className={styles.formLabel}>{text.finiteSliding}</span>
      <input
        type="checkbox"
        data-testid={testId}
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
    </label>
  );
}
