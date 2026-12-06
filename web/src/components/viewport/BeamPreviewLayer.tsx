// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// JS-0455 checks DOM attributes; these are Three.js objects whose properties
// are checked by React Three Fiber's TypeScript types. Annotate only those props.

// A Beam region before meshing (KOF-582): the axis the engine put through it
// and the outline of the section the solve will use, drawn over the geometry
// so the user sees where KoFEM put the beam. Once a mesh has made the region
// a beam, BeamLayer draws its elements instead.

import { useEffect, useMemo, useState } from "react";
import { Line } from "@react-three/drei";
import { useModelStore } from "../../store/modelStore";
import { isCadBody } from "../../store/geometrySlice";
import { useBeamCheckRequest } from "../../hooks/useBeamCheck";
import { beamPreview, type BeamRegion } from "../../lib/beamPreview";

// BeamLayer's beam colour, so the preview and the beam elements read as one.
const BEAM_COLOR = "#2b6cb0";
// Screen-space widths, in pixels, as EdgeOverlay draws a picked edge.
const AXIS_WIDTH = 3;
const SECTION_WIDTH = 3;
// A centre line's long dash and short gap, per section size.
const DASH = 0.6;
const GAP = 0.25;
// Above the geometry and its face highlights.
const RENDER_ORDER = 30;

export function BeamPreviewLayer() {
  const properties = useModelStore((s) => s.properties);
  const stepSurface = useModelStore((s) => s.stepSurface);
  const hiddenBodyIds = useModelStore((s) => s.hiddenBodyIds);
  const check = useBeamCheckRequest();
  // Regions set to Beam that no mesh has made a beam yet.
  const bodiesKey = properties
    .filter(
      (p) =>
        isCadBody(p) &&
        p.discretization === "beam" &&
        p.beamBody === undefined &&
        !p.suppressed,
    )
    .map((p) => p.id)
    .join(",");
  const [regions, setRegions] = useState<BeamRegion[]>([]);
  useEffect(() => {
    const bodies = bodiesKey === "" ? [] : bodiesKey.split(",").map(Number);
    let live = true;
    // A region the engine refuses keeps its reason in the Geometry panel
    // (BeamChoiceNote); the viewport draws the regions it accepted.
    Promise.all(
      bodies.map((body) =>
        check(body).then(
          (result) => (result.kind === "beam" ? [result.region] : []),
          () => [],
        ),
      ),
    ).then((found) => {
      if (live) setRegions(found.flat());
    });
    return () => {
      live = false;
    };
  }, [bodiesKey, check]);

  const previews = useMemo(() => {
    if (stepSurface === null || regions.length === 0) return [];
    return regions.map((region) => ({
      region,
      ...beamPreview(region, stepSurface),
    }));
  }, [regions, stepSurface]);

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
              lineWidth={AXIS_WIDTH}
              dashed
              dashSize={region.sectionSize * DASH}
              gapSize={region.sectionSize * GAP}
              // skipcq: JS-0455 -- typed React Three Fiber property
              depthTest={false}
              // skipcq: JS-0455 -- typed React Three Fiber property
              renderOrder={RENDER_ORDER}
              // skipcq: JS-0455 -- typed React Three Fiber property
              userData={{ segments: 1, points: axis.flat() }}
            />
            <Line
              name="beam-preview-section"
              points={pointsOf(section)}
              segments
              color={BEAM_COLOR}
              lineWidth={SECTION_WIDTH}
              // skipcq: JS-0455 -- typed React Three Fiber property
              depthTest={false}
              // skipcq: JS-0455 -- typed React Three Fiber property
              renderOrder={RENDER_ORDER}
              // skipcq: JS-0455 -- typed React Three Fiber property
              userData={{
                segments: section.length / 6,
                points: Array.from(section),
              }}
            />
          </group>
        ))}
    </group>
  );
}

function pointsOf(flat: Float32Array): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (let k = 0; k < flat.length; k += 3)
    out.push([flat[k], flat[k + 1], flat[k + 2]]);
  return out;
}
