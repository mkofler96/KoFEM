// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useT } from "../../i18n/useLocale";
import { loadCaseMessages } from "../../i18n/messages/loadCases";
import { casesOfLoad } from "../../lib/loadCases";
import {
  loadKind,
  useModelStore,
  type NamedLoadGroup,
} from "../../store/modelStore";
import { BoundarySymbolIcon } from "./BoundarySymbolIcon";
import styles from "./Panel.module.css";

// Which load cases a load applies in (KOF-685), as checkboxes: in the load's
// form one per case, in a case's form one per load. A load's only case stays
// checked.

export function CasesOfLoad({ group }: { group: NamedLoadGroup }) {
  const loadCases = useModelStore((s) => s.loadCases);
  const text = useT(loadCaseMessages);
  if (loadCases.length === 0) return null;
  return (
    <>
      <div className={styles.sectionLabel}>{text.loadCases}</div>
      {loadCases.map(({ id, name }) => (
        <Check
          key={id}
          group={group}
          loadCaseId={id}
          testId={`case-of-load-${id}`}
        >
          {name}
        </Check>
      ))}
    </>
  );
}

export function LoadsOfCase({ loadCaseId }: { loadCaseId: number }) {
  const loadGroups = useModelStore((s) => s.loadGroups);
  const text = useT(loadCaseMessages);
  if (loadGroups.length === 0) return null;
  return (
    <>
      <div className={styles.sectionLabel}>{text.loads}</div>
      {loadGroups.map((group) => (
        <Check
          key={group.id}
          group={group}
          loadCaseId={loadCaseId}
          testId={`load-in-case-${group.id}`}
        >
          <BoundarySymbolIcon symbol={loadKind(group)} />
          {group.name}
        </Check>
      ))}
    </>
  );
}

function Check({
  group,
  loadCaseId,
  testId,
  children,
}: {
  group: NamedLoadGroup;
  loadCaseId: number;
  testId: string;
  children: React.ReactNode;
}) {
  const setLoadInCase = useModelStore((s) => s.setLoadInCase);
  const text = useT(loadCaseMessages);
  const cases = casesOfLoad(group);
  const checked = cases.includes(loadCaseId);
  const only = checked && cases.length === 1;
  return (
    <label
      className={styles.formRow}
      title={only ? text.atLeastOne : undefined}
    >
      <input
        type="checkbox"
        data-testid={testId}
        checked={checked}
        disabled={only}
        onChange={(e) => setLoadInCase(group.id, loadCaseId, e.target.checked)}
      />
      {children}
    </label>
  );
}
