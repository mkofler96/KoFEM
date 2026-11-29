// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Results → Check convergence (KOF-492): one click re-solves the result's mesh
// at element order 2, exactly as the Solve button sends it (lib/solve/payload)
// but at order 2 and with the materials the result was solved with, and
// compares the max displacement and the P99 von Mises. The result on display
// and the Solve settings stay as they are.

import { useMemo } from "react";
import { useModelStore, type OrderCheckRun } from "../store/modelStore";
import type { ElementStress } from "../lib/stressFields";
import {
  orderCheckPayload,
  orderCheckRefusal,
  orderCheckVerdict,
  orderMetrics,
} from "../lib/orderCheck";
import { loadFemModule } from "../lib/femModule";
import { sendToWorker } from "../workers/sharedWorker";
import { tr, useLocale } from "../i18n/useLocale";
import { orderCheckMessages } from "../i18n/messages/orderCheck";

export function useOrderCheck(): {
  // The check of the result on display, or null when it has none.
  run: OrderCheckRun | null;
  refusal: string | null;
  start(): Promise<void>;
} {
  const result = useModelStore((s) => s.result);
  const orderCheck = useModelStore((s) => s.orderCheck);
  const nodes = useModelStore((s) => s.nodes);
  const elements = useModelStore((s) => s.elements);
  const surfaceLoads = useModelStore((s) => s.surfaceLoads);
  const tieGroups = useModelStore((s) => s.tieGroups);
  const couplingGroups = useModelStore((s) => s.couplingGroups);
  const contactGroups = useModelStore((s) => s.contactGroups);
  const temperature = useModelStore((s) => s.temperature);
  const locale = useLocale();
  const refusal = useMemo(() => {
    if (result === null) return null;
    return orderCheckRefusal(result, useModelStore.getState());
  }, [
    result,
    nodes,
    elements,
    surfaceLoads,
    tieGroups,
    couplingGroups,
    contactGroups,
    temperature,
    locale,
  ]);
  const run =
    orderCheck !== null && orderCheck.result === result ? orderCheck : null;

  async function start(): Promise<void> {
    const get = useModelStore.getState;
    const s0 = get();
    const baseline = s0.result;
    if (baseline === null) throw new Error("There is no result to check");
    const refused = orderCheckRefusal(baseline, s0);
    if (refused !== null) throw new Error(refused);
    if (baseline.run === undefined)
      throw new Error("The result does not record how it was solved");
    const payload = orderCheckPayload(s0, baseline.run);
    s0.setOrderCheck({ status: "running", result: baseline });
    s0.setRunning(true);
    try {
      await loadFemModule();
      const linear = orderMetrics(
        baseline,
        s0.nodes,
        s0.elements,
        payload.properties,
        s0.shellSurface,
      );
      const { displacements, vonMises, stress } = await sendToWorker<{
        displacements: Float64Array;
        vonMises: Float64Array;
        stress: ElementStress;
      }>("solve", payload);
      // Any edit that changes the model clears or replaces its result.
      if (get().result !== baseline)
        throw new Error(tr(orderCheckMessages).resultChanged);
      const quadratic = orderMetrics(
        { displacements, vonMises, stress },
        s0.nodes,
        s0.elements,
        payload.properties,
        s0.shellSurface,
      );
      // The panel builds the verdict from these on every render, in the
      // language shown; built once here, a comparison it cannot make fails
      // the check instead of the panel.
      orderCheckVerdict(linear, quadratic);
      get().setOrderCheck({
        status: "done",
        result: baseline,
        linear,
        quadratic,
      });
    } catch (err) {
      console.error("[order check] failed:", err);
      get().setOrderCheck({
        status: "failed",
        result: baseline,
        error: tr(orderCheckMessages).failed(
          err instanceof Error ? err.message : String(err),
        ),
      });
    } finally {
      get().setRunning(false);
    }
  }

  return { run, refusal, start };
}
