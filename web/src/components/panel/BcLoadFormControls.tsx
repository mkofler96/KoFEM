// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import type {
  CouplingKind,
  FaceSelection,
  LoadKind,
  PickGeometry,
  ReferencePointOption,
  TieExtent,
  TieMethod,
} from "../../store/modelStore";
import {
  DOF_LABELS,
  FORCE_LABELS,
  MOMENT_LABELS,
  faceKey,
} from "./bcFormUtils";
import { useModelStore } from "../../store/modelStore";
import { useIntlTag, useT } from "../../i18n/useLocale";
import { formatExact, parseDecimal } from "../../i18n/numbers";
import { roundedPoint } from "../../lib/coupling";
import { boundaryMessages } from "../../i18n/messages/boundary";
import { HintIcon } from "./HintIcon";
import styles from "./Panel.module.css";

// What a click selects. `options` is explicit because not every geometry suits
// every model or every condition: edge picking only means something on a shell
// (a closed solid boundary has no boundary polyline to walk), and a point pick
// is not offered where a single node would be the wrong thing to define.
// Rendered only when there is a genuine choice to make.
export function PickGeometryToggle({
  value,
  options,
  onChange,
}: {
  value: PickGeometry;
  options: PickGeometry[];
  onChange(geometry: PickGeometry): void;
}) {
  const text = useT(boundaryMessages);
  if (options.length < 2) return null;
  const label: Record<PickGeometry, string> = {
    face: text.geometryFace,
    edge: text.geometryEdge,
    point: text.geometryPoint,
  };
  return (
    <div
      className={styles.segToggle}
      role="group"
      aria-label={text.pickGeometry}
    >
      {options.map((geometry) => (
        <button
          key={geometry}
          type="button"
          data-testid={`pick-geometry-${geometry}`}
          className={`${styles.segBtn} ${value === geometry ? styles.segBtnActive : ""}`}
          aria-pressed={value === geometry}
          onClick={() => onChange(geometry)}
        >
          {label[geometry]}
        </button>
      ))}
    </div>
  );
}

export function PickedFaceList({
  faces,
  onRemove,
  geometry,
}: {
  faces: FaceSelection[];
  onRemove(index: number): void;
  geometry: PickGeometry;
}) {
  const text = useT(boundaryMessages);
  const refusal = useModelStore((s) => s.pickRefusal);
  const refused = refusal && (
    <p className={styles.fieldError} data-testid="pick-refusal">
      {refusal}
    </p>
  );
  if (faces.length === 0) {
    const hint: Record<PickGeometry, string> = {
      face: text.pickHintFace,
      edge: text.pickHintEdge,
      point: text.pickHintPoint,
    };
    return (
      <>
        {refused}
        <div className={styles.pickHint}>{hint[geometry]}</div>
      </>
    );
  }
  return (
    <div>
      {refused}
      {faces.map((face, i) => (
        <div key={faceKey(face)} className={styles.bcFaceRow}>
          <span className={styles.bcFaceName}>{face.label}</span>
          <button
            className={`${styles.iconBtn} ${styles.iconBtnDanger}`}
            title={text.removeFace}
            onClick={() => onRemove(i)}
          >
            ×
          </button>
        </div>
      ))}
    </div>
  );
}

export function PressureInput({
  value,
  onChange,
}: {
  value: string;
  onChange(value: string): void;
}) {
  const text = useT(boundaryMessages);
  return (
    <div className={styles.formRow}>
      <span className={styles.formLabel}>{text.pressureMpa}</span>
      <input
        className={styles.formInput}
        type="text"
        inputMode="decimal"
        aria-label={text.pressureMpa}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

export function LoadVectorInputs({
  kind,
  vec,
  onChange,
}: {
  kind: LoadKind;
  vec: [string, string, string];
  onChange(index: number, value: string): void;
}) {
  const labels = kind === "moment" ? MOMENT_LABELS : FORCE_LABELS;
  const unit = kind === "moment" ? "N·mm" : "N";
  return (
    <>
      {labels.map((label, i) => (
        <div className={styles.formRow} key={label}>
          <span className={styles.formLabel}>
            {label} ({unit})
          </span>
          <input
            className={styles.formInput}
            type="text"
            inputMode="decimal"
            data-testid={`load-component-${i}`}
            aria-label={`${label} (${unit})`}
            value={vec[i]}
            onChange={(e) => onChange(i, e.target.value)}
          />
        </div>
      ))}
    </>
  );
}

export function LoadKindSelect({
  value,
  onChange,
  hint,
}: {
  value: LoadKind;
  onChange(kind: LoadKind): void;
  hint?: string;
}) {
  const text = useT(boundaryMessages);
  return (
    <div className={styles.formRow}>
      <span className={styles.formLabel}>
        {text.type}
        {hint && (
          <HintIcon symbol="ⓘ" hint={hint} testId="load-hint" tone="hint" />
        )}
      </span>
      <select
        className={styles.formSelect}
        aria-label={text.type}
        value={value}
        onChange={(e) => onChange(e.target.value as LoadKind)}
      >
        <option value="force">{text.force}</option>
        <option value="moment">{text.moment}</option>
        <option value="pressure">{text.pressure}</option>
      </select>
    </div>
  );
}

// Method and extent of a tie connection: join the surfaces by constraint or by
// node-merge, and couple them whole or only where they come within a search
// distance of each other. The distance input appears only for the region
// extent — for a full coupling there is nothing to tune, and a stale number
// left visible reads as if it still applied.
export function TieExtentInputs({
  method,
  extent,
  distance,
  onMethodChange,
  onExtentChange,
  onDistanceChange,
}: {
  method: TieMethod;
  extent: TieExtent;
  distance: string;
  onMethodChange(method: TieMethod): void;
  onExtentChange(extent: TieExtent): void;
  onDistanceChange(distance: string): void;
}) {
  const text = useT(boundaryMessages);
  const methodHint: Record<TieMethod, string> = {
    mpc: text.methodMpcHint,
    merge: text.methodMergeHint,
  };
  return (
    <>
      <div className={styles.formRow}>
        <span className={styles.formLabel}>
          {text.method}
          <HintIcon symbol="ⓘ" hint={methodHint[method]} tone="hint" />
        </span>
        <select
          className={styles.formSelect}
          data-testid="tie-method"
          aria-label={text.method}
          value={method}
          onChange={(e) => onMethodChange(e.target.value as TieMethod)}
        >
          <option value="mpc">{text.methodMpc}</option>
          <option value="merge">{text.methodMerge}</option>
        </select>
      </div>
      <div className={styles.formRow}>
        <span className={styles.formLabel}>
          {text.extent}
          <HintIcon
            symbol="ⓘ"
            hint={extent === "full" ? text.noteTieFull : text.noteTieRegion}
            tone="hint"
          />
        </span>
        <select
          className={styles.formSelect}
          data-testid="tie-extent"
          aria-label={text.extent}
          value={extent}
          onChange={(e) => onExtentChange(e.target.value as TieExtent)}
        >
          <option value="full">{text.extentFull}</option>
          <option value="region">{text.extentRegion}</option>
        </select>
      </div>
      {extent === "region" && (
        <div className={styles.formRow}>
          <span className={styles.formLabel}>{text.searchDistance}</span>
          <input
            className={styles.formInput}
            data-testid="tie-distance"
            type="text"
            inputMode="decimal"
            aria-label={text.searchDistance}
            value={distance}
            onChange={(e) => onDistanceChange(e.target.value)}
          />
          <span className={styles.toleranceUnit}>mm</span>
        </div>
      )}
    </>
  );
}

// Checkbox row for the constrainable DOFs. Solid (H1 displacement) elements
// have only translational DOFs — Ux, Uy, Uz; rotational constraints carry no
// stiffness there and are not offered. Shell (CTRIA3) nodes carry six DOFs,
// so shell models also expose Rx, Ry, Rz (a translations-only fix is a hinged
// support; adding the rotations makes it clamped).
export function DofCheckboxes({
  checkedDofs,
  onToggle,
  showRotations,
}: {
  checkedDofs: boolean[];
  onToggle(index: number): void;
  showRotations: boolean;
}) {
  return (
    <div className={styles.dofGrid}>
      {DOF_LABELS.slice(0, showRotations ? 6 : 3).map((dofLabel, i) => (
        <label key={dofLabel} className={styles.dofCheck}>
          <input
            type="checkbox"
            checked={checkedDofs[i]}
            onChange={() => onToggle(i)}
          />
          {dofLabel}
        </label>
      ))}
    </div>
  );
}

// The directions a support holds, laid out as a force's components: one row
// per direction, its box, name and unit, then the value it is held at. An
// unticked direction is free and shows no value.
export function SupportDirections({
  checkedDofs,
  values,
  directions,
  onToggle,
  onValueChange,
}: {
  checkedDofs: boolean[];
  values: string[];
  // The DOF indices offered (useSupportDirections).
  directions: readonly number[];
  onToggle(index: number): void;
  onValueChange(index: number, raw: string): void;
}) {
  const text = useT(boundaryMessages);
  const shown = directions.map((i) => [DOF_LABELS[i], i] as const);
  return (
    <>
      {shown.map(([dofLabel, i]) => (
        <div key={dofLabel} className={styles.formRow}>
          <label className={`${styles.formLabel} ${styles.dofCheck}`}>
            <input
              type="checkbox"
              aria-label={dofLabel}
              checked={checkedDofs[i]}
              onChange={() => onToggle(i)}
            />
            {dofLabel} ({i < 3 ? "mm" : "rad"})
          </label>
          {checkedDofs[i] && (
            <input
              className={styles.formInput}
              type="text"
              inputMode="decimal"
              value={values[i]}
              aria-label={text.dofValue(dofLabel)}
              onChange={(e) => onValueChange(i, e.target.value)}
            />
          )}
        </div>
      ))}
    </>
  );
}

// How a surface-to-point coupling ties its surface to its reference point. The
// two kinds are not interchangeable — see lib/coupling.ts — so the difference
// is spelled out under the select rather than left to the two words.
export function CouplingKindSelect({
  value,
  onChange,
}: {
  value: CouplingKind;
  onChange(kind: CouplingKind): void;
}) {
  const text = useT(boundaryMessages);
  return (
    <>
      <div className={styles.formRow}>
        <span className={styles.formLabel}>{text.kind}</span>
        <select
          className={styles.formSelect}
          data-testid="coupling-kind"
          value={value}
          onChange={(e) => onChange(e.target.value as CouplingKind)}
        >
          <option value="distributing">{text.distributing}</option>
          <option value="kinematic">{text.kinematic}</option>
        </select>
      </div>
      <div className={styles.pickNote}>
        {value === "distributing" ? text.distributingHint : text.kinematicHint}
      </div>
    </>
  );
}

// Where the reference point sits: one of the positions derived from the picked
// surface (its centre, and the two ends of its axis when it is a cylinder), or
// coordinates typed in. Choosing a derived position fills the coordinate boxes,
// which stay editable — the derived positions are a starting point, not a
// constraint (KOF-208).
export function ReferencePointInputs({
  options,
  coords,
  onCoordChange,
  onPickOption,
}: {
  options: ReferencePointOption[];
  coords: [string, string, string];
  onCoordChange(index: number, value: string): void;
  onPickOption(option: ReferencePointOption): void;
}) {
  const text = useT(boundaryMessages);
  const intl = useIntlTag();
  // The option the boxes hold, as referencePointCoords fills them; custom
  // coordinates once they hold anything else (KOF-627).
  const placed = options.findIndex((option) =>
    referencePointCoords(option, intl).every(
      (coord, axis) => coord === coords[axis],
    ),
  );
  return (
    <>
      {options.length > 0 && (
        <div className={styles.formRow}>
          <span className={styles.formLabel}>{text.placeAt}</span>
          <select
            className={styles.formSelect}
            data-testid="coupling-place-at"
            value={placed === -1 ? "" : String(placed)}
            onChange={(e) => {
              const option = options[Number(e.target.value)];
              if (option) onPickOption(option);
            }}
          >
            <option value="">{text.customCoordinates}</option>
            {options.map((option, i) => (
              <option key={option.label} value={i}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
      )}
      {["X", "Y", "Z"].map((axis, i) => (
        <div className={styles.formRow} key={axis}>
          <span className={styles.formLabel}>{axis} (mm)</span>
          <input
            className={styles.formInput}
            data-testid={`coupling-point-${axis.toLowerCase()}`}
            type="text"
            inputMode="decimal"
            value={coords[i]}
            onChange={(e) => onCoordChange(i, e.target.value)}
          />
        </div>
      ))}
    </>
  );
}

// The reference point the coordinate boxes stand for: a point on a beam's
// axis exactly as derived, since rounding for display would move it off the
// axis and off the beam; any other point as typed. Null for coordinates that
// are not numbers.
export function referencePointOf(
  coords: [string, string, string],
  options: ReferencePointOption[],
  intl: string,
): [number, number, number] | null {
  const onBeam = options.find(
    (option) =>
      option.beam !== undefined &&
      referencePointCoords(option, intl).every(
        (coord, axis) => coord === coords[axis],
      ),
  );
  if (onBeam) return onBeam.point;
  const parsed = coords.map((coord) => parseDecimal(coord, intl));
  if (parsed.some((coord) => !isFinite(coord))) return null;
  return [parsed[0], parsed[1], parsed[2]];
}

// A derived reference point as the coordinate boxes hold it: rounded for
// display to its surface's scale (roundedPoint), in the app's language.
export function referencePointCoords(
  option: ReferencePointOption,
  intl: string,
): [string, string, string] {
  const [x, y, z] = roundedPoint(option.point, option.size);
  return [formatExact(x, intl), formatExact(y, intl), formatExact(z, intl)];
}
