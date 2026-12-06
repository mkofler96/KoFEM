// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Beam element type of a region (KOF-552). Picking it asks the engine
// whether the region is a straight extrusion joined to the rest at its end
// faces only (lib/beamBodies checkBeamBody); a refusal keeps the region's
// element type and says why. A Beam region shows its axis' length and
// section, and warns when it is short for beam theory.

import { useCallback, useEffect, useState } from "react";
import { useModelStore } from "../../store/modelStore";
import { isCadBody, type Property } from "../../store/geometrySlice";
import { sendToWorker } from "../../workers/sharedWorker";
import {
  SHORT_BEAM_SLENDERNESS,
  sharedFacesOf,
  type BeamCheck,
} from "../../lib/beamBodies";
import { useIntlTag, useT } from "../../i18n/useLocale";
import { beamMessages } from "../../i18n/messages/beams";
import styles from "./Panel.module.css";

// One check per geometry and region: the geometry's bytes are replaced by
// every edit, so a new file is a new key.
const checks = new WeakMap<Uint8Array, Map<number, Promise<BeamCheck>>>();

function useBeamCheckRequest(): (body: number) => Promise<BeamCheck> {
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
      let byBody = checks.get(stepBytes);
      if (byBody === undefined) {
        byBody = new Map();
        checks.set(stepBytes, byBody);
      }
      const cached = byBody.get(body);
      if (cached !== undefined) return cached;
      const suppressed = new Set(
        properties.filter((p) => isCadBody(p) && p.suppressed).map((p) => p.id),
      );
      const request = sendToWorker<{ check: BeamCheck }>("beam_check", {
        bytes: stepBytes,
        format,
        body,
        sharedFaces: sharedFacesOf(body, interfaces ?? [], suppressed),
      }).then((reply) => reply.check);
      byBody.set(body, request);
      request.catch(() => byBody.delete(body));
      return request;
    },
    [stepBytes, format, interfaces, properties],
  );
}

type Pending =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "refused"; message: string };

// The Beam choice for the element type select: `choose("beam")` checks the
// region first and sets it only when it is a beam.
export function useBeamChoice(body: number): {
  choose(discretization: Property["discretization"]): boolean;
  pending: Pending;
} {
  const check = useBeamCheckRequest();
  const setBodyDiscretization = useModelStore((s) => s.setBodyDiscretization);
  const [pending, setPending] = useState<Pending>({ kind: "idle" });
  return {
    pending,
    // True when the caller should set the choice itself.
    choose(discretization) {
      if (discretization !== "beam") {
        setPending({ kind: "idle" });
        return true;
      }
      setPending({ kind: "checking" });
      check(body).then(
        (result) => {
          if (result.kind === "refused") {
            setPending({ kind: "refused", message: result.message });
            return;
          }
          setPending({ kind: "idle" });
          setBodyDiscretization(body, "beam");
        },
        (err: unknown) =>
          setPending({
            kind: "refused",
            message: err instanceof Error ? err.message : String(err),
          }),
      );
      return false;
    },
  };
}

export function BeamChoiceNote({
  prop,
  pending,
}: {
  prop: Property;
  pending: Pending;
}) {
  const text = useT(beamMessages);
  const tag = useIntlTag();
  const check = useBeamCheckRequest();
  const isBeam = prop.discretization === "beam";
  const [region, setRegion] = useState<BeamCheck | null>(null);
  useEffect(() => {
    if (!isBeam) return;
    let live = true;
    check(prop.id).then(
      (result) => {
        if (live) setRegion(result);
      },
      (err: unknown) => {
        if (live)
          setRegion({
            kind: "refused",
            message: err instanceof Error ? err.message : String(err),
          });
      },
    );
    return () => {
      live = false;
    };
  }, [isBeam, prop.id, check]);

  if (pending.kind === "checking")
    return <p className={styles.formNote}>{text.checking}</p>;
  if (pending.kind === "refused")
    return (
      <p className={styles.fieldError} data-testid={`beam-refusal-${prop.id}`}>
        {pending.message}
      </p>
    );
  if (!isBeam || region === null) return null;
  if (region.kind === "refused")
    return (
      <p className={styles.fieldError} data-testid={`beam-refusal-${prop.id}`}>
        {region.message}
      </p>
    );
  const { length, sectionSize, slenderness } = region.region;
  const number = (value: number) =>
    value.toLocaleString(tag, { maximumFractionDigits: 1 });
  return (
    <>
      <p className={styles.formNote} data-testid={`beam-axis-${prop.id}`}>
        {text.beamAxis(number(length), number(sectionSize))}
      </p>
      {slenderness < SHORT_BEAM_SLENDERNESS && (
        <p className={styles.fieldError} data-testid={`beam-short-${prop.id}`}>
          {text.shortBeam(number(slenderness))}
        </p>
      )}
    </>
  );
}
