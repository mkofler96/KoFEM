// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The engine's check of a region as a beam (KOF-552), shared by the Geometry
// panel's Beam choice and the viewport's beam preview (KOF-582), so both ask
// the worker once per region.

import { useCallback } from "react";
import { useModelStore } from "../store/modelStore";
import { isCadBody } from "../store/geometrySlice";
import { sendToWorker } from "../workers/sharedWorker";
import { sharedFacesOf, type BeamCheck } from "../lib/beamBodies";
import { tr } from "../i18n/useLocale";
import { beamMessages } from "../i18n/messages/beams";

// The check reads the geometry, the region and the faces it shares, so a
// suppressed body or a removed interface asks again.
const checks = new WeakMap<Uint8Array, Map<string, Promise<BeamCheck>>>();

export function useBeamCheckRequest(): (body: number) => Promise<BeamCheck> {
  const stepBytes = useModelStore((s) => s.stepBytes);
  const format = useModelStore((s) => s.geometryFormat);
  const interfaces = useModelStore((s) => s.interfaces);
  const properties = useModelStore((s) => s.properties);
  return useCallback(
    (body: number) => {
      if (stepBytes === null)
        throw new Error(
          `Cannot check body ${body} for a beam: the model has no CAD geometry`,
        );
      if (interfaces === null)
        return Promise.resolve<BeamCheck>({
          kind: "refused",
          message: tr(beamMessages).interfacesUnknown,
        });
      const suppressed = new Set(
        properties.filter((p) => isCadBody(p) && p.suppressed).map((p) => p.id),
      );
      const sharedFaces = sharedFacesOf(body, interfaces, suppressed);
      const key = `${body}:${sharedFaces.join(",")}`;
      let byInput = checks.get(stepBytes);
      if (byInput === undefined) {
        byInput = new Map();
        checks.set(stepBytes, byInput);
      }
      const cached = byInput.get(key);
      if (cached !== undefined) return cached;
      const request = sendToWorker<{ check: BeamCheck }>("beam_check", {
        bytes: stepBytes,
        format,
        body,
        sharedFaces,
      }).then((reply) => reply.check);
      byInput.set(key, request);
      request.catch(() => byInput.delete(key));
      return request;
    },
    [stepBytes, format, interfaces, properties],
  );
}
