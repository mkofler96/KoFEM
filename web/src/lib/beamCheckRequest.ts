// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The engine's check of a region as a beam (KOF-552), asked once per region
// and the faces it shares (hooks/useBeamCheck), and refused with the reason
// when the model lacks what the engine needs.

import {
  isCadBody,
  type GeometryFormat,
  type Property,
} from "../store/geometrySlice";
import { sharedFacesOf, type BeamCheck } from "./beamBodies";
import { tr } from "../i18n/useLocale";
import { beamMessages } from "../i18n/messages/beams";

export interface BeamCheckInput {
  stepBytes: Uint8Array | null;
  format: GeometryFormat;
  interfaces: Parameters<typeof sharedFacesOf>[1] | null;
  properties: readonly Property[];
}

export type Send = (
  type: "beam_check",
  payload: {
    bytes: Uint8Array;
    format: GeometryFormat;
    body: number;
    sharedFaces: number[];
  },
) => Promise<{ check: BeamCheck }>;

// The check reads the geometry, the region and the faces it shares, so a
// suppressed body or a removed interface asks again.
const checks = new WeakMap<Uint8Array, Map<string, Promise<BeamCheck>>>();

export function requestBeamCheck(
  { stepBytes, format, interfaces, properties }: BeamCheckInput,
  body: number,
  send: Send,
): Promise<BeamCheck> {
  // An analysis opened from a file keeps its tessellation but not its CAD
  // file, which the engine checks.
  if (stepBytes === null)
    return Promise.resolve({
      kind: "refused",
      message: tr(beamMessages).noCadFile,
    });
  if (interfaces === null)
    return Promise.resolve({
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
  const request = send("beam_check", {
    bytes: stepBytes,
    format,
    body,
    sharedFaces,
  }).then((reply) => reply.check);
  byInput.set(key, request);
  request.catch(() => byInput.delete(key));
  return request;
}
