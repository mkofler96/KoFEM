// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Beam element type of a region (KOF-552): a refusal keeps the region's
// element type, so the mesh never meets a region that is no beam.

import { useEffect, useState } from "react";
import { useModelStore } from "../../store/modelStore";
import type { BodyDiscretization, Property } from "../../store/geometrySlice";
import { SHORT_BEAM_SLENDERNESS, type BeamCheck } from "../../lib/beamBodies";
import { useBeamCheckRequest } from "../../hooks/useBeamCheck";
import { useIntlTag, useT } from "../../i18n/useLocale";
import { beamMessages } from "../../i18n/messages/beams";
import styles from "./Panel.module.css";

type Pending =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "refused"; message: string };

// Beam is set only once the engine has accepted the region.
export function useBeamChoice(body: number): {
  choose(discretization: BodyDiscretization): void;
  pending: Pending;
} {
  const check = useBeamCheckRequest();
  const setBodyDiscretization = useModelStore((s) => s.setBodyDiscretization);
  const [pending, setPending] = useState<Pending>({ kind: "idle" });
  return {
    pending,
    choose(discretization) {
      if (discretization !== "beam") {
        setPending({ kind: "idle" });
        setBodyDiscretization(body, discretization);
        return;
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
