// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A 2D body's basis and thickness in Geometry / Body (KOF-522). The basis is
// a flat face of the body, picked in the geometry view, or a cut plane through
// it, previewed on the part with the section's outline. Setting either asks
// the engine for the section (lib/planeBasis): it refuses a plane that misses
// the body, and measures the body's depth along the normal, which prefills
// the thickness — or the depth, under plane strain.

import { useCallback, useEffect, useMemo, useState } from "react";
import { useModelStore } from "../../store/modelStore";
import { bodyOfTriangle, type Property } from "../../store/geometrySlice";
import { basisSectionSizes, type PlaneBasis } from "../../lib/planeBasis";
import type { Vec3 } from "../../lib/cadFaceProperties";
import { planeBasisLabel } from "../../lib/planeModel";
import { frameAbout, offsetRange } from "../../lib/planeSection";
import { runPlaneMesh } from "../../lib/volumeMesh";
import { PLANE_THEORY_HREF } from "../../lib/siteLinks";
import { useIntlTag, useT } from "../../i18n/useLocale";
import { formatSignificant, parseDecimal } from "../../i18n/numbers";
import { planeMessages } from "../../i18n/messages/plane";
import { useShownText } from "../../hooks/useShownText";
import styles from "./Panel.module.css";

type Mode = "closed" | "choose" | "face" | "cut";
type Axis = "x" | "y" | "z" | "custom";

const AXIS_NORMALS: Record<Exclude<Axis, "custom">, Vec3> = {
  x: [1, 0, 0],
  y: [0, 1, 0],
  z: [0, 0, 1],
};

export function PlaneBasisSection({ body }: { body: Property }) {
  const stepSurface = useModelStore((s) => s.stepSurface);
  const stepBytes = useModelStore((s) => s.stepBytes);
  const geometryFormat = useModelStore((s) => s.geometryFormat);
  const properties = useModelStore((s) => s.properties);
  const pick = useModelStore((s) => s.planeBasisPick);
  const startPlaneBasisPick = useModelStore((s) => s.startPlaneBasisPick);
  const stopPlaneBasisPick = useModelStore((s) => s.stopPlaneBasisPick);
  const setPlaneCutDraft = useModelStore((s) => s.setPlaneCutDraft);
  const setBodyPlaneBasis = useModelStore((s) => s.setBodyPlaneBasis);
  const setBodyPlaneThickness = useModelStore((s) => s.setBodyPlaneThickness);
  const setViewRepr = useModelStore((s) => s.setViewRepr);
  const text = useT(planeMessages);
  const intl = useIntlTag();
  const formatMm = (value: number) => formatSignificant(value, 6, intl);

  // A body turned 2D asks for its basis right away; one that has a basis
  // shows it.
  const [mode, setMode] = useState<Mode>(
    body.planeBasis === undefined ? "choose" : "closed",
  );
  const [error, setError] = useState<string | null>(null);
  const [measuring, setMeasuring] = useState(false);
  const [axis, setAxis] = useState<Axis>("z");
  const [custom, setCustom] = useState<[string, string, string]>([
    "0",
    "0",
    "1",
  ]);

  // The body's own points of the display tessellation: where the slider runs
  // and how coarse the measuring mesh may be.
  const bodyPoints = useMemo((): Vec3[] => {
    if (!stepSurface) return [];
    const used = new Set<number>();
    stepSurface.triangles.forEach((triangle, t) => {
      if (bodyOfTriangle(stepSurface, t) === body.id)
        for (const corner of triangle) used.add(corner);
    });
    return [...used].map((i) => stepSurface.points[i]);
  }, [stepSurface, body.id]);

  const normal = useMemo((): Vec3 | null => {
    if (axis !== "custom") return AXIS_NORMALS[axis];
    const parsed = custom.map((c) => parseDecimal(c, intl));
    if (parsed.some((c) => !Number.isFinite(c)) || Math.hypot(...parsed) === 0)
      return null;
    return [parsed[0], parsed[1], parsed[2]];
  }, [axis, custom, intl]);
  const range = useMemo(
    () => (normal ? offsetRange(bodyPoints, normal) : null),
    [bodyPoints, normal],
  );
  // Through the middle of the body: a section to move from.
  const [offset, setOffset] = useState<string | null>(null);
  const middle = range ? formatMm((range.min + range.max) / 2) : "";
  const offsetText = offset ?? middle;
  const offsetValue = parseDecimal(offsetText, intl);

  // Preview the cut plane while it is being placed.
  useEffect(() => {
    if (mode !== "cut" || normal === null || !Number.isFinite(offsetValue)) {
      setPlaneCutDraft(null);
      return;
    }
    const { normal: unit } = frameAbout(normal);
    setPlaneCutDraft({
      bodyId: body.id,
      origin: [
        unit[0] * offsetValue,
        unit[1] * offsetValue,
        unit[2] * offsetValue,
      ],
      normal: unit,
    });
  }, [mode, normal, offsetValue, body.id, setPlaneCutDraft]);

  // Leaving the body ends the pick and the preview.
  useEffect(
    () => () => {
      stopPlaneBasisPick();
      setPlaneCutDraft(null);
    },
    [stopPlaneBasisPick, setPlaneCutDraft],
  );

  const measure = useCallback(
    async (basis: PlaneBasis) => {
      if (!stepBytes) return;
      setMeasuring(true);
      setError(null);
      try {
        const mesh = await runPlaneMesh({
          stepBytes,
          geometryFormat,
          properties,
          bodies: [{ body: body.id, basis }],
          sizes: basisSectionSizes(bodyPoints),
          log: "geometry",
        });
        setBodyPlaneBasis(body.id, {
          basis,
          frame: mesh.frame,
          depth: mesh.depth,
        });
        setMode("closed");
        stopPlaneBasisPick();
        setPlaneCutDraft(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setMeasuring(false);
      }
    },
    [
      stepBytes,
      bodyPoints,
      geometryFormat,
      properties,
      body.id,
      setBodyPlaneBasis,
      stopPlaneBasisPick,
      setPlaneCutDraft,
    ],
  );

  // A planar face of this body was picked in the view: measure it. The pick
  // starts over first, so a refused measurement leaves it open for another
  // click and the same face is measured once.
  const pickedFace =
    pick !== null && pick.bodyId === body.id ? pick.face : null;
  useEffect(() => {
    if (pickedFace === null) return;
    startPlaneBasisPick(body.id);
    void measure({ kind: "face", face: pickedFace });
  }, [pickedFace, measure, startPlaneBasisPick, body.id]);

  function choose(next: Mode) {
    setError(null);
    setMode(next);
    if (next === "face") {
      // Faces are picked on the CAD geometry, not on a mesh.
      setViewRepr("geometry");
      startPlaneBasisPick(body.id);
    } else stopPlaneBasisPick();
    if (next === "cut") setViewRepr("geometry");
  }

  function applyCut() {
    if (normal === null) {
      setError(text.normalInvalid);
      return;
    }
    const { normal: unit } = frameAbout(normal);
    void measure({
      kind: "plane",
      origin: [
        unit[0] * offsetValue,
        unit[1] * offsetValue,
        unit[2] * offsetValue,
      ],
      normal: unit,
    });
  }

  const pickError =
    pick !== null && pick.bodyId === body.id ? pick.error : null;
  const shownError = error ?? pickError;
  const thicknessLabel =
    body.discretization === "planeStrain" ? text.depth : text.thickness;
  const thicknessBlank = (body.planeThickness ?? "").trim() === "";
  const thickness = useShownText(body.planeThickness ?? "", (typed) =>
    setBodyPlaneThickness(body.id, typed),
  );

  return (
    <>
      <div className={styles.formRow}>
        <span className={styles.formLabel}>{text.basis}</span>
        <span
          className={styles.statVal}
          style={{ flex: 1 }}
          data-testid={`body-plane-basis-${body.id}`}
        >
          {body.planeBasis
            ? planeBasisLabel(body.planeBasis.basis)
            : text.noBasis}
        </span>
        {mode === "closed" && (
          <button
            className={styles.linkBtn}
            data-testid={`body-plane-basis-change-${body.id}`}
            disabled={stepBytes === null}
            onClick={() => choose("choose")}
          >
            {body.planeBasis ? text.change : text.setBasis}
          </button>
        )}
      </div>

      {mode !== "closed" && (
        <div className={styles.inlineForm} data-testid="plane-basis-prompt">
          <div
            className={styles.segToggle}
            role="group"
            aria-label={text.basis}
          >
            <button
              type="button"
              className={`${styles.segBtn} ${mode === "face" ? styles.segBtnActive : ""}`}
              data-testid="plane-basis-pick-face"
              aria-pressed={mode === "face"}
              disabled={measuring || stepBytes === null}
              onClick={() => choose("face")}
            >
              {text.pickFace}
            </button>
            <button
              type="button"
              className={`${styles.segBtn} ${mode === "cut" ? styles.segBtnActive : ""}`}
              data-testid="plane-basis-cut"
              aria-pressed={mode === "cut"}
              disabled={measuring || stepBytes === null}
              onClick={() => choose("cut")}
            >
              {text.cutPlane}
            </button>
          </div>

          {mode === "cut" && (
            <>
              <div className={styles.formRow}>
                <span className={styles.formLabel}>{text.normal}</span>
                <select
                  className={styles.formSelect}
                  data-testid="plane-cut-normal"
                  value={axis}
                  onChange={(e) => {
                    setAxis(e.target.value as Axis);
                    setOffset(null);
                  }}
                >
                  <option value="x">X</option>
                  <option value="y">Y</option>
                  <option value="z">Z</option>
                  <option value="custom">{text.custom}</option>
                </select>
              </div>
              {axis === "custom" && (
                <div className={styles.formRow}>
                  {custom.map((value, k) => (
                    <input
                      key={k}
                      className={styles.formInput}
                      type="text"
                      inputMode="decimal"
                      data-testid={`plane-cut-normal-${"xyz"[k]}`}
                      aria-label={`${text.normal} ${"xyz"[k]}`}
                      value={value}
                      onChange={(e) => {
                        const next = [...custom] as [string, string, string];
                        next[k] = e.target.value;
                        setCustom(next);
                        setOffset(null);
                      }}
                    />
                  ))}
                </div>
              )}
              {range && (
                <div className={styles.formRow}>
                  <span className={styles.formLabel}>{text.offset}</span>
                  <input
                    type="range"
                    style={{ flex: 1, minWidth: 0 }}
                    data-testid="plane-cut-offset"
                    aria-label={text.offset}
                    min={range.min}
                    max={range.max}
                    step={(range.max - range.min) / 200}
                    value={Number.isFinite(offsetValue) ? offsetValue : 0}
                    onChange={(e) =>
                      setOffset(formatMm(Number(e.target.value)))
                    }
                  />
                  <input
                    className={styles.formInput}
                    style={{ flex: "0 0 72px", minWidth: 0 }}
                    type="text"
                    inputMode="decimal"
                    data-testid="plane-cut-offset-value"
                    aria-label={`${text.offset} (mm)`}
                    value={offsetText}
                    onChange={(e) => setOffset(e.target.value)}
                  />
                </div>
              )}
              <button
                className={styles.pickBtn}
                data-testid="plane-cut-apply"
                disabled={
                  measuring || normal === null || !Number.isFinite(offsetValue)
                }
                onClick={applyCut}
              >
                {text.apply}
              </button>
            </>
          )}

          {measuring && (
            <p className={`${styles.formNote} ${styles.formNoteFull}`}>
              {text.measuring}
            </p>
          )}
          {shownError && (
            <p className={styles.fieldError} data-testid="plane-basis-error">
              {shownError}
            </p>
          )}
          {body.planeBasis && (
            <button
              className={styles.outlineBtn}
              data-testid="plane-basis-cancel"
              onClick={() => {
                setError(null);
                setMode("closed");
                stopPlaneBasisPick();
                setPlaneCutDraft(null);
              }}
            >
              {text.cancel}
            </button>
          )}
        </div>
      )}

      <a
        className={styles.linkBtn}
        style={{ display: "inline-block", marginBottom: 8 }}
        data-testid="plane-theory-link"
        href={PLANE_THEORY_HREF}
        target="_blank"
        rel="noopener"
      >
        {text.learnMore}
      </a>
      <label className={styles.formRow}>
        <span className={styles.formLabel}>{thicknessLabel}</span>
        <input
          className={styles.formInput}
          type="text"
          inputMode="decimal"
          aria-invalid={thicknessBlank}
          data-testid={`body-plane-thickness-${body.id}`}
          placeholder={text.required}
          value={thickness.value}
          onChange={(e) => thickness.onChange(e.target.value)}
          onBlur={thickness.onBlur}
        />
      </label>
    </>
  );
}
