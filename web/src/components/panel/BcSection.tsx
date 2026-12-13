// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useState } from "react";
import { useModelStore } from "../../store/modelStore";
import { usePickedFaces } from "../../hooks/usePickedFaces";
import { useFemModule } from "../../hooks/useFemModule";
import { groupArea, supportSummaryText } from "../../lib/groupSummary";
import { planeSupportProblem } from "../../lib/planeLoads";
import { usePlaneGroupInput } from "../../hooks/usePlaneGroupInput";
import { DOF_LABELS, toFaceEntries } from "./bcFormUtils";
import {
  DofCheckboxes,
  PickedFaceList,
  PickGeometryToggle,
} from "./BcLoadFormControls";
import { BcValueForm } from "./GroupValueForms";
import {
  parseSupport,
  useOffersRotations,
  withoutRotations,
} from "./supportForm";
import { GroupCard } from "./GroupCard";
import {
  focusedId,
  showsItem,
  showsPick,
  useStartOnAdd,
  type SectionFocus,
} from "./sectionFocus";
import { useIntlTag, useT } from "../../i18n/useLocale";
import { boundaryMessages } from "../../i18n/messages/boundary";
import styles from "./Panel.module.css";

// Fixed-displacement section: pick faces to create a BC group ("+ Add" in the
// model tree), or edit / extend one group (its tree entry) — see SectionFocus.
export function BcSection({
  onError,
  focus,
}: {
  onError(msg: string | null): void;
  focus: SectionFocus;
}) {
  const bcGroups = useModelStore((s) => s.bcGroups);
  const pickMode = useModelStore((s) => s.pickMode);
  const pickGeometry = useModelStore((s) => s.pickGeometry);
  const setPickGeometry = useModelStore((s) => s.setPickGeometry);
  // Edge picking grabs the rim of a flat sheet: a shell's, or a 2D model's
  // section, where supports act on edges (KOF-522).
  const hasRim = useModelStore((s) =>
    s.elements.some((el) => el.type === "CTRIA3" || el.type === "CPLANE3"),
  );
  const createBcGroup = useModelStore((s) => s.createBcGroup);
  const addFaceToBcGroup = useModelStore((s) => s.addFaceToBcGroup);
  const removeFaceFromBcGroup = useModelStore((s) => s.removeFaceFromBcGroup);
  const deleteBcGroup = useModelStore((s) => s.deleteBcGroup);
  const renameBcGroup = useModelStore((s) => s.renameBcGroup);
  const updateBcGroup = useModelStore((s) => s.updateBcGroup);
  const {
    pickTargetGroupId,
    setPickMode,
    allPickedFaces,
    removePickedFace,
    endPick,
    startPickForGroup,
  } = usePickedFaces(onError);
  const text = useT(boundaryMessages);
  const intl = useIntlTag();
  const cadFaces = useModelStore((s) => s.cadFaces);
  const { ready: femReady } = useFemModule();
  const plane = usePlaneGroupInput();

  // Group whose values are being edited inline (✎), if any.
  const [editingBcId, setEditingBcId] = useState<number | null>(
    focusedId(focus),
  );
  useStartOnAdd(focus, () => setPickMode("bc", null));
  const [checkedDofs, setCheckedDofs] = useState([
    true,
    true,
    true,
    false,
    false,
    false,
  ]);
  const [bcValue, setBcValue] = useState("0");
  const offersRotations = useOffersRotations(allPickedFaces);
  // When the pick changes to one without rotations, their boxes disappear and
  // their ticks go with them: the form holds only what it shows.
  const [shownRotations, setShownRotations] = useState(offersRotations);
  if (offersRotations !== shownRotations) {
    setShownRotations(offersRotations);
    if (!offersRotations) setCheckedDofs(withoutRotations);
  }

  const targetBcGroup =
    pickTargetGroupId !== null
      ? (bcGroups.find((group) => group.id === pickTargetGroupId) ?? null)
      : null;

  function applyBc() {
    if (allPickedFaces.length === 0) return;
    if (targetBcGroup) {
      for (const faceEntry of toFaceEntries(
        allPickedFaces,
        targetBcGroup.faces.length,
        pickGeometry,
      ))
        addFaceToBcGroup(targetBcGroup.id, faceEntry);
      endPick();
      return;
    }
    const support = parseSupport(checkedDofs, bcValue, onError);
    if (!support) return;
    createBcGroup(
      toFaceEntries(allPickedFaces, 0, pickGeometry),
      support.dofs,
      support.value,
    );
    endPick();
  }

  return (
    <>
      {pickMode !== "bc" && focus.type === "add" && (
        <button
          className={styles.pickBtn}
          onClick={() => setPickMode("bc", null)}
        >
          {text.addBc}
        </button>
      )}

      {pickMode === "bc" && showsPick(focus, pickTargetGroupId) && (
        <div className={styles.pickPanel}>
          <div className={styles.pickPanelHeader}>
            <span className={styles.pickPanelTitle}>
              {targetBcGroup ? text.addFaceTo(targetBcGroup.name) : text.newBc}
            </span>
            <button
              className={styles.iconBtn}
              onClick={endPick}
              title={text.cancel}
            >
              ✕
            </button>
          </div>

          {/* Point picking is offered so a coupling's REFERENCE POINT can be
              fixed — clicked in the viewport like any other selection, which is
              the only way to restrain a bolted hole without clamping every node
              of its bore. It also allows a single mesh node, which is a
              legitimate way to remove a rigid-body mode. */}
          <PickGeometryToggle
            value={pickGeometry}
            options={hasRim ? ["face", "edge", "point"] : ["face", "point"]}
            onChange={setPickGeometry}
          />

          <PickedFaceList
            faces={allPickedFaces}
            onRemove={removePickedFace}
            geometry={pickGeometry}
          />

          {allPickedFaces.length > 0 && !targetBcGroup && (
            <>
              <DofCheckboxes
                checkedDofs={checkedDofs}
                showRotations={offersRotations}
                onToggle={(index) =>
                  setCheckedDofs((prev) =>
                    prev.map((checked, i) =>
                      i === index ? !checked : checked,
                    ),
                  )
                }
              />
              <div className={styles.formRow}>
                <span className={styles.formLabel}>{text.value}</span>
                <input
                  className={styles.formInput}
                  type="number"
                  value={bcValue}
                  step="0.001"
                  onChange={(e) => setBcValue(e.target.value)}
                />
              </div>
              <button className={styles.primaryBtn} onClick={applyBc}>
                {text.applyBc}
              </button>
            </>
          )}

          {allPickedFaces.length > 0 && targetBcGroup && (
            <button className={styles.primaryBtn} onClick={applyBc}>
              {text.addFaces(allPickedFaces.length)}
            </button>
          )}
        </div>
      )}

      {bcGroups
        .filter((group) => showsItem(focus, group.id))
        .map((group) => (
          <GroupCard
            key={group.id}
            name={group.name}
            meta={`${group.dofs.map((dof) => DOF_LABELS[dof]).join(", ")} = ${group.value}`}
            summary={
              femReady
                ? supportSummaryText(
                    groupArea(group.faces, cadFaces, plane),
                    group.faces,
                    text,
                    intl,
                  )
                : undefined
            }
            planeWarning={
              plane?.context.section
                ? planeSupportProblem(group, plane.context.section)
                : null
            }
            symbol="support"
            editTitle={text.editBc}
            deleteTitle={text.deleteBc}
            faces={group.faces}
            editForm={
              editingBcId === group.id && (
                <BcValueForm
                  group={group}
                  onSave={(dofs, value) => {
                    updateBcGroup(group.id, dofs, value);
                    setEditingBcId(null);
                  }}
                  onCancel={() => setEditingBcId(null)}
                />
              )
            }
            onStartPick={() => startPickForGroup("bc", group.id)}
            onToggleEdit={() =>
              setEditingBcId(editingBcId === group.id ? null : group.id)
            }
            onDelete={() => deleteBcGroup(group.id)}
            onRemoveFace={(faceId) => removeFaceFromBcGroup(group.id, faceId)}
            onRename={(name) => renameBcGroup(group.id, name)}
          />
        ))}
    </>
  );
}
