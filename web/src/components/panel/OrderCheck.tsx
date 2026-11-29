// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useState } from "react";
import { useModelStore } from "../../store/modelStore";
import { useOrderCheck } from "../../hooks/useOrderCheck";
import {
  orderCheckVerdict,
  signedPercent,
  type OrderMetrics,
} from "../../lib/orderCheck";
import { resultUnit } from "../../lib/resultField";
import { useT } from "../../i18n/useLocale";
import { orderCheckMessages } from "../../i18n/messages/orderCheck";
import styles from "./Panel.module.css";
import own from "./OrderCheck.module.css";

const ROWS: {
  id: "displacement" | "stress";
  label: string;
  unit: string;
  read: (m: OrderMetrics) => number;
}[] = [
  {
    id: "displacement",
    label: "max |U|",
    unit: resultUnit("Displacement (magnitude)"),
    read: (m) => m.maxDisplacement,
  },
  {
    id: "stress",
    label: "P99 σ_vm",
    unit: resultUnit("Von Mises stress"),
    read: (m) => m.p99VonMises,
  },
];

// Results → Convergence (KOF-492): re-solve the result's mesh at element
// order 2 and show how far the result moved.
export function OrderCheckSection() {
  const { run, refusal, start } = useOrderCheck();
  const isRunning = useModelStore((s) => s.isRunning);
  const [error, setError] = useState<string | null>(null);
  const text = useT(orderCheckMessages);
  const checking = run?.status === "running";
  const verdict =
    run?.status === "done"
      ? orderCheckVerdict(run.linear, run.quadratic)
      : null;
  const check = () => {
    setError(null);
    start().catch((err: unknown) =>
      setError(err instanceof Error ? err.message : String(err)),
    );
  };
  return (
    <div data-testid="order-check">
      <div className={styles.sectionLabel}>{text.title}</div>
      {run?.status === "done" && verdict && (
        <>
          <div className={own.table} data-testid="order-check-table">
            <span className={own.head}>{text.quantity}</span>
            <span className={`${own.head} ${own.value}`}>{text.order(1)}</span>
            <span className={`${own.head} ${own.value}`}>{text.order(2)}</span>
            <span className={`${own.head} ${own.value}`}>{text.change}</span>
            {ROWS.map(({ id, label, unit, read }) => {
              const linear = read(run.linear);
              const quadratic = read(run.quadratic);
              const change =
                id === "displacement"
                  ? verdict.displacementChange
                  : verdict.stressChange;
              return [
                <span key={`${id}-label`} className={own.label}>
                  {label}
                </span>,
                <span
                  key={`${id}-1`}
                  className={own.value}
                  data-testid={`order-check-${id}-1`}
                  data-value={String(linear)}
                >
                  {linear.toPrecision(4)} {unit}
                </span>,
                <span
                  key={`${id}-2`}
                  className={own.value}
                  data-testid={`order-check-${id}-2`}
                  data-value={String(quadratic)}
                >
                  {quadratic.toPrecision(4)} {unit}
                </span>,
                <span
                  key={`${id}-change`}
                  className={own.value}
                  data-testid={`order-check-${id}-change`}
                  data-value={String(change)}
                >
                  {signedPercent(change)} %
                </span>,
              ];
            })}
          </div>
          <div
            className={verdict.converged ? own.converged : own.notConverged}
            data-testid="order-check-verdict"
            data-converged={String(verdict.converged)}
          >
            {verdict.text}
          </div>
        </>
      )}
      {run?.status === "failed" && (
        <div
          className={`${styles.formNote} ${styles.formNoteFull}`}
          data-testid="order-check-error"
          role="alert"
        >
          {run.error}
        </div>
      )}
      {error && (
        <div
          className={`${styles.formNote} ${styles.formNoteFull}`}
          data-testid="order-check-error"
          role="alert"
        >
          {error}
        </div>
      )}
      {run?.status !== "done" && (
        <button
          className={styles.outlineBtn}
          data-testid="order-check-run"
          disabled={refusal !== null || isRunning}
          onClick={check}
        >
          {checking ? text.checking : text.check}
        </button>
      )}
      {refusal !== null ? (
        <div className={own.hint} data-testid="order-check-refusal">
          {refusal}
        </div>
      ) : (
        run === null && <div className={own.hint}>{text.hint}</div>
      )}
    </div>
  );
}
