// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useT } from "../../i18n/useLocale";
import { loadCaseMessages } from "../../i18n/messages/loadCases";
import { casesOfLoad, loadCaseDependents } from "../../lib/loadCases";
import { requestDelete } from "../../store/confirmDelete";
import { useModelStore } from "../../store/modelStore";
import { loadKind } from "../../store/boundaryGroups";
import { BoundarySymbolIcon } from "./BoundarySymbolIcon";
import { NameField } from "./GroupCard";
import styles from "./Panel.module.css";

// One load case (KOF-685): its name, and which of the model's loads act in
// it. A load may act in several.
export function LoadCaseSection({ id }: { id: number }) {
  const loadCase = useModelStore((s) => s.loadCases.find((c) => c.id === id));
  const loadGroups = useModelStore((s) => s.loadGroups);
  const renameLoadCase = useModelStore((s) => s.renameLoadCase);
  const setLoadInCase = useModelStore((s) => s.setLoadInCase);
  const deleteLoadCase = useModelStore((s) => s.deleteLoadCase);
  const text = useT(loadCaseMessages);
  // Deleted, and the tree has not moved on yet.
  if (loadCase === undefined) return null;
  return (
    <>
      <NameField
        name={loadCase.name}
        onRename={(name) => renameLoadCase(id, name)}
      />
      {loadGroups.length > 0 && (
        <div className={styles.sectionLabel}>{text.loads}</div>
      )}
      {loadGroups.map((group) => {
        const cases = casesOfLoad(group);
        const onlyHere = cases.length === 1 && cases[0] === id;
        return (
          <label
            key={group.id}
            className={styles.formRow}
            title={onlyHere ? text.onlyHere : undefined}
          >
            <input
              type="checkbox"
              data-testid={`load-in-case-${group.id}`}
              checked={cases.includes(id)}
              disabled={onlyHere}
              onChange={(e) => setLoadInCase(group.id, id, e.target.checked)}
            />
            <BoundarySymbolIcon symbol={loadKind(group)} />
            <span className={styles.bodyLabel}>{group.name}</span>
          </label>
        );
      })}
      <button
        className={styles.dangerLink}
        data-testid="delete-load-case"
        onClick={() =>
          requestDelete(
            loadCase.name,
            () => deleteLoadCase(id),
            loadCaseDependents(loadGroups, id),
          )
        }
      >
        {text.deleteCase}
      </button>
    </>
  );
}
