// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useState } from "react";
import { useModelStore } from "../../store/modelStore";
import { usePickedFaces } from "../../hooks/usePickedFaces";
import { useFemModule } from "../../hooks/useFemModule";
import { groupArea, supportSummaryText } from "../../lib/groupSummary";
import { planeSupportProblem } from "../../lib/planeLoads";
import { usePlaneGroupInput } from "../../hooks/usePlaneGroupInput";
import { DOF_LABELS, supportGroupMeta, toFaceEntries } from "./bcFormUtils";
import {
  PickedFaceList,
  PickGeometryToggle,
  SupportDirections,
} from "./BcLoadFormControls";
import { BcValueForm } from "./GroupValueForms";
import { parseSupport, onlyShown, useSupportDirections } from "./supportForm";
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
  // A 2D model's supports act on its section's edges: picking starts there.
  function startSupportPick() {
    setPickMode("bc", null);
    if (plane !== null) setPickGeometry("edge");
  }
  useStartOnAdd(focus, startSupportPick);
  const directions = useSupportDirections(allPickedFaces);
  const [checkedDofs, setCheckedDofs] = useState(() =>
    onlyShown([true, true, true, false, false, false], directions),
  );
  // The value typed beside each direction's box, read for the ticked ones.
  const [dofValues, setDofValues] = useState(DOF_LABELS.map(() => "0"));
  // When the offered directions change (a pick with or without rotations),
  // the hidden boxes go and their ticks with them: the form holds only what
  // it shows.
  const directionsKey = directions.join(",");
  const [shownKey, setShownKey] = useState(directionsKey);
  if (directionsKey !== shownKey) {
    setShownKey(directionsKey);
    setCheckedDofs((prev) => onlyShown(prev, directions));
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
    const support = parseSupport(checkedDofs, dofValues, onError);
    if (!support) return;
    createBcGroup(
      toFaceEntries(allPickedFaces, 0, pickGeometry),
      support.dofs,
      support.values,
    );
    endPick();
  }

  return (
    <>
      {pickMode !== "bc" && focus.type === "add" && (
        <button className={styles.pickBtn} onClick={startSupportPick}>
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
              <SupportDirections
                checkedDofs={checkedDofs}
                values={dofValues}
                directions={directions}
                onToggle={(index) =>
                  setCheckedDofs((prev) =>
                    prev.map((checked, i) =>
                      i === index ? !checked : checked,
                    ),
                  )
                }
                onValueChange={(index, raw) =>
                  setDofValues((prev) =>
                    prev.map((value, i) => (i === index ? raw : value)),
                  )
                }
              />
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
            meta={supportGroupMeta(group)}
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
                  onSave={(dofs, values) => {
                    updateBcGroup(group.id, dofs, values);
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
