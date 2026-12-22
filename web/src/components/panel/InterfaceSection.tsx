// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useModelStore } from "../../store/modelStore";
import {
  INTERFACE_TYPES,
  interfaceLabel,
  interfaceTypeLabel,
  isInterfaceActive,
  type InterfaceType,
} from "../../lib/interfaces";
import { requestDelete } from "../../store/confirmDelete";
import { useT } from "../../i18n/useLocale";
import { geometryMessages } from "../../i18n/messages/geometry";
import { HintIcon } from "./HintIcon";
import { NameField } from "./GroupCard";
import styles from "./Panel.module.css";

// One body-to-body interface, opened from Boundary conditions in the model
// tree: its shared faces (highlighted in the viewport while it is open) and its
// type. Interfaces are detected from the geometry, not created, so they exist
// before any mesh and have no "+ Add" form. Deleting one removes the bond for
// good (KOF-541): the bodies are no longer joined on these faces.
export function InterfaceSection({ id }: { id: number }) {
  const iface = useModelStore((s) => s.interfaces?.find((i) => i.id === id));
  const properties = useModelStore((s) => s.properties);
  const setInterfaceType = useModelStore((s) => s.setInterfaceType);
  const removeInterface = useModelStore((s) => s.removeInterface);
  const renameInterface = useModelStore((s) => s.renameInterface);
  const text = useT(geometryMessages);
  if (!iface || iface.removed) return null;
  const typeNotes: Record<InterfaceType, string> = {
    bonded: text.bondedNote,
  };
  const active = isInterfaceActive(iface, properties);
  const label = interfaceLabel(iface, properties);
  return (
    <>
      <NameField
        key={iface.id}
        name={label}
        onRename={(name) => renameInterface(iface.id, name)}
      />
      <div className={styles.formRow}>
        <span className={styles.formLabel}>{text.sharedFaces}</span>
        <span data-testid={`interface-faces-${iface.id}`}>
          {iface.faceIds.length}
        </span>
      </div>
      <div className={styles.formRow}>
        <span className={styles.formLabel}>
          {text.interfaceType}
          <HintIcon symbol="ⓘ" hint={typeNotes[iface.type]} tone="hint" />
        </span>
        <select
          className={styles.formSelect}
          aria-label={text.interfaceType}
          data-testid={`interface-type-${iface.id}`}
          value={iface.type}
          onChange={(e) =>
            setInterfaceType(iface.id, e.target.value as InterfaceType)
          }
        >
          {INTERFACE_TYPES.map((t) => (
            <option key={t} value={t}>
              {interfaceTypeLabel(t)}
            </option>
          ))}
        </select>
      </div>
      {!active && (
        <p className={styles.formNote} data-testid="interface-inactive-note">
          {text.interfaceInactive}
        </p>
      )}
      <button
        className={styles.dangerLink}
        title={text.deleteInterface}
        onClick={() => requestDelete(label, () => removeInterface(iface.id))}
      >
        {text.deleteInterface}
      </button>
    </>
  );
}
