// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The engine's check of a region as a beam (KOF-552), shared by the Geometry
// panel's Beam choice and the viewport's beam preview (KOF-582), so both ask
// the worker once per region (lib/beamCheckRequest).

import { useCallback } from "react";
import { useModelStore } from "../store/modelStore";
import { sendToWorker } from "../workers/sharedWorker";
import type { BeamCheck } from "../lib/beamBodies";
import { requestBeamCheck } from "../lib/beamCheckRequest";

export function useBeamCheckRequest(): (body: number) => Promise<BeamCheck> {
  const stepBytes = useModelStore((s) => s.stepBytes);
  const format = useModelStore((s) => s.geometryFormat);
  const interfaces = useModelStore((s) => s.interfaces);
  const properties = useModelStore((s) => s.properties);
  return useCallback(
    (body: number) =>
      requestBeamCheck(
        { stepBytes, format, interfaces, properties },
        body,
        (type, payload) =>
          sendToWorker<{ check: BeamCheck }>(type, payload, "geometry"),
      ),
    [stepBytes, format, interfaces, properties],
  );
}
