// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The weight and inertia a page around KoFEM gave the part (lib/hostLoads):
// what the material feels at the origin, and by how much more a millimetre
// further along each axis.

import { boundaryMessages } from "../../i18n/messages/boundary";
import { formatNumber } from "../../i18n/numbers";
import { useIntlTag, useT } from "../../i18n/useLocale";
import type { BodyAcceleration } from "../../workers/solverTypes";
import styles from "./Panel.module.css";

const AXES = ["x", "y", "z"] as const;

export function AccelerationTable({
  acceleration: { atOrigin, gradient },
}: {
  acceleration: BodyAcceleration;
}) {
  const text = useT(boundaryMessages);
  const intl = useIntlTag();
  // The gradient is stored row by row: its columns are the axes.
  const rows = [
    { label: "0, 0, 0", values: atOrigin },
    ...(gradient.every((value) => value === 0)
      ? []
      : AXES.map((axis, column) => ({
          label: `+1 mm ${axis}`,
          values: AXES.map((_, row) => gradient[3 * row + column]),
        }))),
  ];
  return (
    <table className={styles.reactionTable} data-testid="acceleration-values">
      <caption className={styles.sectionLabel}>
        {text.accelerationCaption}
      </caption>
      <thead>
        <tr>
          <th />
          {AXES.map((axis) => (
            <th key={axis}>{axis}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map(({ label, values }) => (
          <tr key={label}>
            <td>{label}</td>
            {values.map((value, i) => (
              <td key={AXES[i]}>
                {formatNumber(value, intl, { maximumSignificantDigits: 4 })}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
