// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A Beam region before meshing (KOF-582): the axis the engine put through it
// and the outline of the section the solve will use, drawn over the geometry
// so the user sees where KoFEM put the beam. Once a mesh has made the region
// a beam, BeamLayer draws its elements instead.

import { useEffect, useMemo, useState } from "react";
import { Html, Line } from "@react-three/drei";
import { useShallow } from "zustand/react/shallow";
import { useModelStore } from "../../store/modelStore";
import { isCadBody } from "../../store/geometrySlice";
import { useBeamCheckRequest } from "../../hooks/useBeamCheck";
import {
  foundRegions,
  previewsOn,
  type FoundRegions,
} from "../../lib/beamPreview";
import { solidName } from "../../lib/regions";
import { useT } from "../../i18n/useLocale";
import { beamMessages } from "../../i18n/messages/beams";
import { BEAM_COLOR } from "./BeamLayer";
import styles from "../panel/Panel.module.css";

const LINE_WIDTH = 3;
// A centre line's long dash and short gap, per section size.
const DASH = 0.6;
const GAP = 0.25;
// Seen through the geometry, above its face highlights.
const RENDER_ORDER = 30;

export function BeamPreviewLayer() {
  const properties = useModelStore((s) => s.properties);
  const stepSurface = useModelStore((s) => s.stepSurface);
  const hiddenBodyIds = useModelStore((s) => s.hiddenBodyIds);
  const text = useT(beamMessages);
  const check = useBeamCheckRequest();
  // Regions set to Beam that no mesh has made a beam yet.
  const bodies = useModelStore(
    useShallow((s) =>
      s.properties
        .filter(
          (p) =>
            isCadBody(p) &&
            p.discretization === "beam" &&
            p.beamBody === undefined &&
            !p.suppressed,
        )
        .map((p) => p.id),
    ),
  );
  const [found, setFound] = useState<FoundRegions>({
    surface: null,
    regions: [],
    failures: [],
  });
  useEffect(() => {
    let live = true;
    Promise.allSettled(bodies.map((body) => check(body))).then((results) => {
      if (live)
        setFound(
          foundRegions(
            stepSurface,
            results.map((result, k) => ({ body: bodies[k], result })),
          ),
        );
    });
    return () => {
      live = false;
    };
  }, [bodies, check, stepSurface]);

  const previews = useMemo(
    () => previewsOn(found, stepSurface),
    [found, stepSurface],
  );

  const hidden = new Set(hiddenBodyIds);
  return (
    <group name="beam-preview">
      {previews
        .filter(({ region }) => !hidden.has(region.body))
        .map(({ region, axis, section }) => (
          <group key={region.body}>
            <Line
              name="beam-preview-axis"
              points={axis}
              segments
              color={BEAM_COLOR}
              lineWidth={LINE_WIDTH}
              dashed
              dashSize={region.sectionSize * DASH}
              gapSize={region.sectionSize * GAP}
              depthTest={false}
              renderOrder={RENDER_ORDER}
              userData={{ segments: 1, points: axis.flat() }}
            />
            <Line
              name="beam-preview-section"
              points={pointsOf(section)}
              segments
              color={BEAM_COLOR}
              lineWidth={LINE_WIDTH}
              depthTest={false}
              renderOrder={RENDER_ORDER}
              userData={{
                segments: section.length / 6,
                points: Array.from(section),
              }}
            />
          </group>
        ))}
      {found.failures.length > 0 && (
        <Html fullscreen zIndexRange={[20, 0]}>
          <div role="alert" data-testid="beam-preview-error">
            {found.failures.map(({ body, message }) => (
              <p key={body} className={styles.fieldError}>
                {text.checkFailed(solidName(properties, body), message)}
              </p>
            ))}
          </div>
        </Html>
      )}
    </group>
  );
}

function pointsOf(flat: Float32Array): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (let k = 0; k < flat.length; k += 3)
    out.push([flat[k], flat[k + 1], flat[k + 2]]);
  return out;
}
