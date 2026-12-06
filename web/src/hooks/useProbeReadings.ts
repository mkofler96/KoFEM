// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useMemo } from "react";
import { useModelStore } from "../store/modelStore";
import {
  fieldExtremes,
  readProbes,
  type ExtremeReading,
  type ProbeReading,
  type ResultProbe,
} from "../lib/resultProbe";
import { useLocale } from "../i18n/useLocale";
import { useFemModule } from "./useFemModule";

export interface ProbeReadings {
  // The placed probes with what each reads; null readings while there is no
  // result (a probe kept through a re-mesh waits for the next solve).
  placed: { probe: ResultProbe; reading: ProbeReading | null }[];
  // The min and max of the plotted field: null without a result, the reason
  // when the field cannot be read. Always read: the panel lists them, and the
  // viewport labels them only while showExtremeProbes is on.
  extremes:
    | { kind: "value"; min: ExtremeReading; max: ExtremeReading }
    | { kind: "unreadable"; reason: string }
    | null;
}

// The probes with what each reads on the current mesh, result and plotted
// field (KOF-389). Shared by the Results panel rows and the viewport labels.
export function useProbeReadings(): ProbeReadings {
  const { ready, error } = useFemModule();
  const probes = useModelStore((s) => s.probes);
  const nodes = useModelStore((s) => s.nodes);
  const elements = useModelStore((s) => s.elements);
  const properties = useModelStore((s) => s.properties);
  const surfaceTriangles = useModelStore((s) => s.surfaceTriangles);
  const surfaceFaceIds = useModelStore((s) => s.surfaceFaceIds);
  const result = useModelStore((s) => s.result);
  const resultType = useModelStore((s) => s.resultType);
  const shellSurface = useModelStore((s) => s.shellSurface);
  const averaging = useModelStore((s) => s.resultAveraging);
  const locale = useLocale();
  return useMemo((): ProbeReadings => {
    if (error !== null && result)
      return {
        placed: probes.map((probe) => ({
          probe,
          reading: { kind: "unreadable", reason: error },
        })),
        extremes: { kind: "unreadable", reason: error },
      };
    if (!result || !ready)
      return {
        placed: probes.map((probe) => ({ probe, reading: null })),
        extremes: null,
      };
    const model = {
      nodes,
      elements,
      properties,
      surfaceTriangles,
      surfaceFaceIds,
      result,
    };
    const readings = readProbes(
      probes,
      model,
      resultType,
      shellSurface,
      averaging,
    );
    let extremes: ProbeReadings["extremes"];
    try {
      extremes = {
        kind: "value",
        ...fieldExtremes(model, resultType, shellSurface, averaging),
      };
    } catch (err) {
      extremes = {
        kind: "unreadable",
        reason: err instanceof Error ? err.message : String(err),
      };
    }
    return {
      placed: probes.map((probe, i) => ({ probe, reading: readings[i] })),
      extremes,
    };
  }, [
    ready,
    error,
    probes,
    nodes,
    elements,
    properties,
    surfaceTriangles,
    surfaceFaceIds,
    result,
    resultType,
    shellSurface,
    averaging,
    locale,
  ]);
}
