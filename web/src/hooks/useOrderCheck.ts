// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-492

import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  useModelStore,
  type ModelState,
  type OrderCheckRun,
} from "../store/modelStore";
import type { ElementStress } from "../lib/stressFields";
import type { SolveSource } from "../lib/solve/payload";
import {
  orderCheckable,
  orderCheckPayload,
  orderCheckVerdict,
  orderMetrics,
} from "../lib/orderCheck";
import { loadFemModule } from "../lib/femModule";
import { sendToWorker } from "../workers/sharedWorker";
import { tr, useLocale } from "../i18n/useLocale";
import { orderCheckMessages } from "../i18n/messages/orderCheck";

function solveSource(s: ModelState): SolveSource {
  return {
    nodes: s.nodes,
    elements: s.elements,
    materials: s.materials,
    properties: s.properties,
    constraints: s.constraints,
    loads: s.loads,
    surfaceLoads: s.surfaceLoads,
    temperature: s.temperature,
    elementOrder: s.elementOrder,
    solverMethod: s.solverMethod,
    tieGroups: s.tieGroups,
    couplingGroups: s.couplingGroups,
    contactGroups: s.contactGroups,
    surfaceTriangles: s.surfaceTriangles,
    surfaceFaceIds: s.surfaceFaceIds,
    largeDeformation: s.largeDeformation,
    loadIncrements: s.loadIncrements,
  };
}

export function useOrderCheck(): {
  // The check of the result on display, or null when it has none.
  run: OrderCheckRun | null;
  refusal: string | null;
  start(): Promise<void>;
} {
  const result = useModelStore((s) => s.result);
  const orderCheck = useModelStore((s) => s.orderCheck);
  const source = useModelStore(useShallow(solveSource));
  const locale = useLocale();
  const checkable = useMemo(
    () => (result === null ? null : orderCheckable(result, source)),
    [result, source, locale],
  );
  const refusal =
    checkable !== null && "refusal" in checkable ? checkable.refusal : null;
  const run =
    orderCheck !== null && orderCheck.result === result ? orderCheck : null;

  async function start(): Promise<void> {
    const get = useModelStore.getState;
    const s0 = get();
    const baseline = s0.result;
    if (baseline === null) throw new Error("There is no result to check");
    s0.setOrderCheck({ status: "running", result: baseline });
    s0.setRunning(true);
    try {
      const allowed = orderCheckable(baseline, s0);
      if ("refusal" in allowed) throw new Error(allowed.refusal);
      const payload = orderCheckPayload(s0, allowed.run);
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
      // The panel builds the verdict on every render; built once here, a
      // comparison it cannot make fails the check instead of the panel.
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
