// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { createElement, type ReactNode } from "react";
import { texNodes, type MathNode } from "../../lib/tex";
import styles from "./Panel.module.css";

function element(node: MathNode, key: number): ReactNode {
  return createElement(
    node.tag,
    { key, ...node.attrs },
    typeof node.children === "string"
      ? node.children
      : node.children.map(element),
  );
}

// A symbol set as in the Theory Guide and the analysis report: `markup` is
// lib/tex's $…$ markup. The symbol repeats the name beside it, so it is
// hidden from assistive technology.
export function MathSymbol({ markup }: { markup: string }) {
  return (
    <span className={styles.math} aria-hidden="true">
      {texNodes(markup).map((part, key) =>
        typeof part === "string" ? part : element(part, key),
      )}
    </span>
  );
}
