// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import styles from "./Panel.module.css";

// What a setting means, one hover away instead of a line of grey text under
// it (KOF-622). The symbol is named by the hint, so a screen reader reads it,
// and it takes focus, so the keyboard reaches it too.
export function HintIcon({ hint }: { hint: string }) {
  return (
    <span
      className={styles.hintIcon}
      role="img"
      aria-label={hint}
      title={hint}
      tabIndex={0}
    >
      ⓘ
    </span>
  );
}
