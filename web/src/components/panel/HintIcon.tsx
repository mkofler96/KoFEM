// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import styles from "./Panel.module.css";

// A symbol whose hint shows on hover (KOF-622). It is named by the hint, so a
// screen reader reads it, and takes focus, so the keyboard reaches it. A
// warning (KOF-631) is drawn in the error colour: a result the user must not
// take as it is.
export function HintIcon({
  hint,
  symbol,
  testId,
  tone,
}: {
  hint: string;
  symbol: string;
  testId?: string;
  tone: "hint" | "warning";
}) {
  return (
    <span
      className={`${styles.hintIcon} ${tone === "warning" ? styles.hintIconWarning : ""}`}
      role="img"
      aria-label={hint}
      title={hint}
      tabIndex={0}
      data-testid={testId}
    >
      {symbol}
    </span>
  );
}
