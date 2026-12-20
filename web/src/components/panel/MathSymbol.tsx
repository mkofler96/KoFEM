// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { tex } from "../../lib/tex";
import styles from "./Panel.module.css";

// A symbol set as in the Theory Guide and the analysis report: `markup` is
// lib/tex's $…$ markup, which escapes its text, so the HTML it returns is
// MathML and nothing else. The symbol repeats the name beside it, so it is
// hidden from assistive technology.
export function MathSymbol({ markup }: { markup: string }) {
  return (
    <span
      className={styles.math}
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: tex(markup) }}
    />
  );
}
