// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { formatSignificant } from "../../i18n/numbers";
import { geometryMessages } from "../../i18n/messages/geometry";
import { meshMessages } from "../../i18n/messages/mesh";
import { intlTag, useT } from "../../i18n/useLocale";
import { useGeometryEdit } from "../../hooks/useGeometryEdit";
import { useRunGate } from "../../hooks/useRunGate";
import { closableGap } from "../../lib/openSurface";
import type { OpenSurface } from "../../store/geometrySlice";
import styles from "./Panel.module.css";

// Some imported faces bound no closed solid (KOF-669), so no element size can
// mesh them: the whole part, or a body left out beside closed ones. They are
// marked in the viewport (OpenSurfaceLayer). Closing the gaps is a geometry
// edit like the repairs of MeshOverlapCard.
export function OpenSurfaceCard({
  openSurface,
  minElementSize,
}: {
  openSurface: OpenSurface;
  minElementSize: string;
}) {
  const gate = useRunGate("geometry");
  const { closeGaps, splitError, setSplitError } = useGeometryEdit();
  const text = useT(meshMessages);
  const geometryText = useT(geometryMessages);
  const gap = closableGap(openSurface, minElementSize);

  return (
    <div className={styles.inlineForm} data-testid="open-surface-card">
      {splitError && (
        <div className={styles.errorBanner} data-testid="open-surface-error">
          <span>{splitError}</span>
          <button
            aria-label={geometryText.close}
            onClick={() => setSplitError(null)}
          >
            ×
          </button>
        </div>
      )}
      <div className={styles.errorBanner} data-testid="open-surface-warning">
        <span>
          {openSurface.leftOut.length > 0
            ? text.leftOut
            : gap === null
              ? text.openSurface
              : text.openSurfaceGap(formatSignificant(gap, 2, intlTag()))}
        </span>
      </div>
      {gap !== null && (
        <div className={styles.formBtns}>
          <button
            className={styles.outlineBtn}
            data-testid="close-gaps"
            disabled={gate.blocked}
            title={text.closeGapsTip}
            onClick={() => closeGaps(minElementSize)}
          >
            {text.closeGaps}
          </button>
        </div>
      )}
    </div>
  );
}
