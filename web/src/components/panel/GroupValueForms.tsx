// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { formatExact, parseDecimal } from "../../i18n/numbers";
import { useEffect, useMemo, useState } from "react";
import {
  loadKind,
  loadComponents,
  referencePointOptions,
  useModelStore,
} from "../../store/modelStore";
import type {
  CouplingGroup,
  CouplingKind,
  LoadKind,
  NamedBcGroup,
  NamedLoadGroup,
  ReferencePointOption,
  TieExtent,
  TieGroup,
  TieMethod,
} from "../../store/modelStore";
import {
  DOF_LABELS,
  LOAD_VECTOR_DEFAULTS,
  PRESSURE_DEFAULT,
  parsePressure,
  parseLoadVector,
  parseTieDistance,
} from "./bcFormUtils";
import { sharedBeamPoint } from "../../lib/beamReference";
import {
  CouplingKindSelect,
  DofCheckboxes,
  LoadKindSelect,
  LoadVectorInputs,
  PressureInput,
  ReferencePointInputs,
  referencePointCoords,
  referencePointToApply,
  SupportDirections,
  TieExtentInputs,
} from "./BcLoadFormControls";
import { parseSupport, useSupportDirections } from "./supportForm";
import { intlTag, useLocale, useT } from "../../i18n/useLocale";
import { boundaryMessages } from "../../i18n/messages/boundary";
import styles from "./Panel.module.css";

// Inline editor for a BC group's constrained DOFs and prescribed values —
// opened by the group's ✎ button (issue #258: the values, not just the faces,
// must be editable after creation).
export function BcValueForm({
  group,
  onSave,
  onCancel,
}: {
  group: NamedBcGroup;
  onSave(dofs: number[], values: number[]): void;
  onCancel(): void;
}) {
  const [checkedDofs, setCheckedDofs] = useState<boolean[]>(
    DOF_LABELS.map((_, i) => group.dofs.includes(i)),
  );
  // Each held direction's stored value; a free one starts at 0 when ticked.
  const [dofValues, setDofValues] = useState<string[]>(
    DOF_LABELS.map((_, dof) => {
      const held = group.dofs.indexOf(dof);
      return held >= 0 ? formatExact(group.values[held], intlTag()) : "0";
    }),
  );
  const [error, setError] = useState<string | null>(null);
  const text = useT(boundaryMessages);
  const directions = useSupportDirections(group.faces, group.dofs);

  function handleSave() {
    const support = parseSupport(checkedDofs, dofValues, setError);
    if (support) onSave(support.dofs, support.values);
  }

  return (
    <div className={styles.inlineForm} data-testid="bc-edit-form">
      {error && (
        <div className={styles.errorBanner} data-testid="bc-edit-error">
          <span>{error}</span>
          <button onClick={() => setError(null)}>×</button>
        </div>
      )}
      <SupportDirections
        checkedDofs={checkedDofs}
        values={dofValues}
        directions={directions}
        onToggle={(index) =>
          setCheckedDofs((prev) =>
            prev.map((checked, i) => (i === index ? !checked : checked)),
          )
        }
        onValueChange={(index, raw) =>
          setDofValues((prev) =>
            prev.map((value, i) => (i === index ? raw : value)),
          )
        }
      />
      <div className={styles.formBtns}>
        <button className={styles.cancelBtn} onClick={onCancel}>
          {text.cancel}
        </button>
        <button className={styles.primaryBtn} onClick={handleSave}>
          {text.save}
        </button>
      </div>
    </div>
  );
}

// Inline editor for a tie connection's method, extent and search distance — opened by
// the connection's ✎ button. The picked surfaces are edited through the face
// rows, exactly as for a BC or a load.
export function TieValueForm({
  group,
  onSave,
  onCancel,
}: {
  group: TieGroup;
  onSave(extent: TieExtent, searchDistance: number, method: TieMethod): void;
  onCancel(): void;
}) {
  const [method, setMethod] = useState<TieMethod>(group.method);
  const [extent, setExtent] = useState<TieExtent>(group.extent);
  const [distance, setDistance] = useState(
    formatExact(group.searchDistance, intlTag()),
  );
  const [error, setError] = useState<string | null>(null);
  const text = useT(boundaryMessages);

  function handleSave() {
    if (extent === "full") {
      onSave("full", 0, method);
      return;
    }
    const searchDistance = parseTieDistance(distance, setError);
    if (searchDistance === null) return;
    onSave("region", searchDistance, method);
  }

  return (
    <div className={styles.inlineForm} data-testid="tie-edit-form">
      {error && (
        <div className={styles.errorBanner} data-testid="tie-edit-error">
          <span>{error}</span>
          <button onClick={() => setError(null)}>×</button>
        </div>
      )}
      <TieExtentInputs
        method={method}
        extent={extent}
        distance={distance}
        onMethodChange={setMethod}
        onExtentChange={setExtent}
        onDistanceChange={setDistance}
      />
      <div className={styles.formBtns}>
        <button className={styles.cancelBtn} onClick={onCancel}>
          {text.cancel}
        </button>
        <button className={styles.primaryBtn} onClick={handleSave}>
          {text.save}
        </button>
      </div>
    </div>
  );
}

// Inline editor for a load group's kind and values — componentwise force /
// moment vector or pressure magnitude — opened by the group's ✎ button
// (issue #258).
export function LoadValueForm({
  group,
  onSave,
  onCancel,
}: {
  group: NamedLoadGroup;
  onSave(
    kind: LoadKind,
    totalForce: number,
    components?: [number, number, number],
  ): void;
  onCancel(): void;
}) {
  const initialKind = loadKind(group);
  const [kindSel, setKindSel] = useState<LoadKind>(initialKind);
  // One vector per kind, the group's own in its kind's (see
  // LOAD_VECTOR_DEFAULTS).
  const [vectors, setVectors] = useState<
    Record<"force" | "moment", [string, string, string]>
  >(() => {
    const own = loadComponents(group).map((value) =>
      formatExact(value, intlTag()),
    ) as [string, string, string];
    return {
      force: initialKind === "force" ? own : [...LOAD_VECTOR_DEFAULTS.force],
      moment: initialKind === "moment" ? own : [...LOAD_VECTOR_DEFAULTS.moment],
    };
  });
  const [pressureVal, setPressureVal] = useState(
    initialKind === "pressure"
      ? formatExact(group.totalForce, intlTag())
      : PRESSURE_DEFAULT,
  );
  const [error, setError] = useState<string | null>(null);
  const text = useT(boundaryMessages);

  function handleSave() {
    if (kindSel === "pressure") {
      const pressure = parsePressure(pressureVal, setError);
      if (pressure === null) return;
      onSave("pressure", pressure);
      return;
    }
    const components = parseLoadVector(vectors[kindSel], kindSel, setError);
    if (components === null) return;
    onSave(kindSel, 0, components);
  }

  return (
    <div className={styles.inlineForm} data-testid="load-edit-form">
      {error && (
        <div className={styles.errorBanner} data-testid="load-edit-error">
          <span>{error}</span>
          <button onClick={() => setError(null)}>×</button>
        </div>
      )}
      <LoadKindSelect
        value={kindSel}
        onChange={setKindSel}
        hint={kindSel === "pressure" ? text.notePressure : undefined}
      />
      {kindSel === "pressure" ? (
        <PressureInput value={pressureVal} onChange={setPressureVal} />
      ) : (
        <LoadVectorInputs
          kind={kindSel}
          vec={vectors[kindSel]}
          onChange={(index, value) =>
            setVectors((prev) => {
              const next = [...prev[kindSel]] as [string, string, string];
              next[index] = value;
              return { ...prev, [kindSel]: next };
            })
          }
        />
      )}
      <div className={styles.formBtns}>
        <button className={styles.cancelBtn} onClick={onCancel}>
          {text.cancel}
        </button>
        <button className={styles.primaryBtn} onClick={handleSave}>
          {text.save}
        </button>
      </div>
    </div>
  );
}

// Inline editor for a coupling's kind, tied DOFs and reference point position —
// opened by the coupling's ✎ button. The gripped surface is edited through the
// face rows, exactly as for a BC or a load.
export function CouplingValueForm({
  group,
  onSave,
  onCancel,
}: {
  group: CouplingGroup;
  onSave(
    kind: CouplingKind,
    dofs: number[],
    point: [number, number, number],
  ): void;
  onCancel(): void;
}) {
  const nodes = useModelStore((s) => s.nodes);
  const elements = useModelStore((s) => s.elements);
  const properties = useModelStore((s) => s.properties);
  const setCouplingDraft = useModelStore((s) => s.setCouplingDraft);
  const [kind, setKind] = useState<CouplingKind>(group.kind);
  const [checkedDofs, setCheckedDofs] = useState<boolean[]>(
    DOF_LABELS.map((_, i) => group.dofs.includes(i)),
  );
  const [coords, setCoords] = useState<[string, string, string]>([
    formatExact(group.point[0], intlTag()),
    formatExact(group.point[1], intlTag()),
    formatExact(group.point[2], intlTag()),
  ]);
  // The option the boxes were last filled from, applied as it is; null while
  // they hold the coupling's own point or numbers the user typed.
  const [picked, setPicked] = useState<ReferencePointOption | null>(null);
  const couplingGroups = useModelStore((s) => s.couplingGroups);
  const [error, setError] = useState<string | null>(null);
  const text = useT(boundaryMessages);

  // Re-derived from the coupling's own surface, so a point can be re-centred
  // after the surface was extended or trimmed.
  const locale = useLocale();
  const options = useMemo(
    () => referencePointOptions(group.faces, nodes, elements, properties),
    [group.faces, nodes, elements, properties, locale],
  );

  // Preview the edited position in the viewport, alongside the coupling's
  // committed spider — so the point being moved is visible next to where it
  // currently is, which is the comparison the edit is about.
  const draftKey = coords.join(",");
  useEffect(() => {
    const intl = intlTag();
    const parsed = coords.map((coord) => parseDecimal(coord, intl));
    if (parsed.some((coord) => !isFinite(coord))) {
      setCouplingDraft(null);
      return;
    }
    setCouplingDraft({
      point: [parsed[0], parsed[1], parsed[2]],
      nodeIds: group.faces.flatMap((face) => face.nodeIds),
    });
    // Keyed on draftKey rather than `coords`, which is a fresh array on every
    // render: re-running on it would set a new draft object each time, which
    // re-renders, which re-runs.
  }, [draftKey, group.faces, setCouplingDraft]);

  // The preview belongs to this form; closing it must take the preview too.
  useEffect(() => () => setCouplingDraft(null), [setCouplingDraft]);

  function handleSave() {
    const point = referencePointToApply(coords, picked, intlTag());
    if (point === null) {
      setError(text.refPointInvalid);
      return;
    }
    const dofs = checkedDofs
      .map((checked, i) => (checked ? i : -1))
      .filter((i) => i >= 0);
    if (kind === "kinematic" && dofs.length === 0) {
      setError(text.kinematicNeedsDof);
      return;
    }
    const shared = sharedBeamPoint(
      point,
      group.refNodeId,
      couplingGroups,
      properties,
    );
    if (shared !== null) {
      setError(text.beamPointShared(shared));
      return;
    }
    onSave(kind, dofs, point);
  }

  return (
    <div className={styles.inlineForm} data-testid="coupling-edit-form">
      {error && (
        <div className={styles.errorBanner} data-testid="coupling-edit-error">
          <span>{error}</span>
          <button onClick={() => setError(null)}>×</button>
        </div>
      )}
      <CouplingKindSelect value={kind} onChange={setKind} />
      {kind === "kinematic" && (
        <DofCheckboxes
          checkedDofs={checkedDofs}
          showRotations
          onToggle={(index) =>
            setCheckedDofs((prev) =>
              prev.map((checked, i) => (i === index ? !checked : checked)),
            )
          }
        />
      )}
      <ReferencePointInputs
        options={options}
        coords={coords}
        onCoordChange={(index, value) => {
          setPicked(null);
          setCoords((prev) => {
            const next = [...prev] as [string, string, string];
            next[index] = value;
            return next;
          });
        }}
        onPickOption={(option) => {
          setPicked(option);
          setCoords(referencePointCoords(option, intlTag()));
        }}
      />
      <div className={styles.formBtns}>
        <button className={styles.cancelBtn} onClick={onCancel}>
          {text.cancel}
        </button>
        <button className={styles.primaryBtn} onClick={handleSave}>
          {text.save}
        </button>
      </div>
    </div>
  );
}
