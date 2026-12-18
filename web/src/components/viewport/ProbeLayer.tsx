// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// JS-0455 checks DOM attributes; these are Three.js objects whose properties
// are checked by React Three Fiber's TypeScript types. Annotate only those props.

// Result probes in the viewport (KOF-389): a marker at each probe on the
// deformed surface and a label with its name and value; the point and the
// displacement vector show when the label is hovered. The min and max probes
// mark where the plotted field peaks. Mounted only while a static result is
// shown.

import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  type SyntheticEvent,
} from "react";
import { Vector3 } from "three";
import { Html } from "@react-three/drei";
import { useFrame, useThree } from "@react-three/fiber";
import { useProbeReadings } from "../../hooks/useProbeReadings";
import { useModelStore } from "../../store/modelStore";
import { refinementChartVisible } from "../../store/studySlice";
import { probeLabel } from "../../lib/resultProbe";
import { formatHandCheckValue, formatVectorMm } from "../../lib/handCheck";
import { resultUnit, type ResultUnit } from "../../lib/resultField";
import { useIntlTag, useT } from "../../i18n/useLocale";
import { resultsMessages } from "../../i18n/messages/results";
import { ScreenSized } from "./ScreenSized";
import { viewCovers } from "./viewCovers";
import { placeLabels } from "../../lib/labelLayout";
import type { DrawnSection } from "./useResultSection";
import styles from "./ProbeLayer.module.css";

type Vec3 = [number, number, number];

// A label is hovered and focused, never a click on the model behind it: the
// viewport's pointer events listen on the canvas's parent, which the label's
// events would otherwise reach and place a probe under it.
const keepFromModel = (e: SyntheticEvent) => e.stopPropagation();

const MARKER_PIXELS = 5;

interface ProbeItem {
  testId: string;
  name: string;
  kind: "placed" | "min" | "max";
  at: Vec3;
  displacement: Vec3;
  value: number;
}

// Where the viewport draws a probe: on the deformed surface at the drawn
// scale.
function drawnAt({ at, displacement: u }: ProbeItem, scale: number): Vec3 {
  return [at[0] + u[0] * scale, at[1] + u[1] * scale, at[2] + u[2] * scale];
}

function ProbeMarker({
  item,
  deformScale,
}: {
  item: ProbeItem;
  deformScale: number;
}) {
  const color =
    item.kind === "min"
      ? "#2563eb"
      : item.kind === "max"
        ? "#dc2626"
        : "#0d1117";
  return (
    <group
      // skipcq: JS-0455 -- typed React Three Fiber property
      position={drawnAt(item, deformScale)}
    >
      <ScreenSized pixels={MARKER_PIXELS}>
        <mesh
          name={`probe-marker-${item.testId}`}
          // The report labels its figures' markers with this (ReportCapture).
          // skipcq: JS-0455 -- typed React Three Fiber property
          userData={{ reportLabel: item.name }}
          // skipcq: JS-0455 -- typed React Three Fiber property
          raycast={() => null}
        >
          <sphereGeometry
            // skipcq: JS-0455 -- typed React Three Fiber property
            args={[1, 12, 8]}
          />
          <meshBasicMaterial color={color} />
        </mesh>
      </ScreenSized>
    </group>
  );
}

function ProbeLabel({
  item,
  unit,
  register,
}: {
  item: ProbeItem;
  unit: ResultUnit;
  register: (testId: string, element: HTMLDivElement | null) => void;
}) {
  const text = useT(resultsMessages);
  const intl = useIntlTag();
  return (
    <div
      ref={(element) => register(item.testId, element)}
      className={`${styles.label} ${item.kind === "placed" ? "" : styles[item.kind]}`}
      data-testid={`probe-label-${item.testId}`}
      tabIndex={0}
      onPointerDown={keepFromModel}
      onPointerUp={keepFromModel}
      onClick={keepFromModel}
    >
      {item.name} {formatHandCheckValue(item.value, unit, intl)}
      <div
        className={styles.details}
        data-testid={`probe-label-details-${item.testId}`}
      >
        {text.probeAt(formatVectorMm(item.at, intl))}
        <br />U = {formatVectorMm(item.displacement, intl)}
      </div>
    </div>
  );
}

// The labels, in one layer over the whole canvas, placed every frame beside
// their markers, off the colour bar, the gizmo and the Fit view button and off
// each other (lib/labelLayout). Earlier labels choose first: Max,
// Min, then the probes.
function ProbeLabels({
  items,
  unit,
  deformScale,
}: {
  items: ProbeItem[];
  unit: ResultUnit;
  deformScale: number;
}) {
  const elements = useRef(new Map<string, HTMLDivElement>());
  const invalidate = useThree((state) => state.invalidate);
  const register = useCallback(
    (testId: string, element: HTMLDivElement | null) => {
      if (element) elements.current.set(testId, element);
      else elements.current.delete(testId);
      // A label drawn or resized after the last frame is placed in the next.
      invalidate();
    },
    [invalidate],
  );
  useLayoutEffect(() => invalidate(), [items, invalidate]);
  const point = useMemo(() => new Vector3(), []);
  useFrame(({ camera, size, gl }) => {
    const shown = items.flatMap((item) => {
      const element = elements.current.get(item.testId);
      return element ? [{ item, element }] : [];
    });
    if (shown.length === 0) return;
    const places = placeLabels(
      shown.map(({ item, element }) => {
        point.set(...drawnAt(item, deformScale)).project(camera);
        return {
          x: ((point.x + 1) / 2) * size.width,
          y: ((1 - point.y) / 2) * size.height,
          width: element.offsetWidth,
          height: element.offsetHeight,
        };
      }),
      size,
      viewCovers(gl.domElement),
    );
    shown.forEach(({ element }, i) => {
      element.style.transform = `translate(${places[i].left}px, ${places[i].top}px)`;
    });
  });
  return (
    <Html
      fullscreen
      // The layer covers the canvas from its top left corner.
      calculatePosition={(_, __, size) => [size.width / 2, size.height / 2]}
      zIndexRange={[20, 0]}
      style={{ pointerEvents: "none" }}
    >
      {items.map((item) => (
        <ProbeLabel
          key={item.testId}
          item={item}
          unit={unit}
          register={register}
        />
      ))}
    </Html>
  );
}

// How far behind the section plane a probe may lie and still count as on it,
// as a share of the plane's coordinate (at least 1 mm): round-off of the drawn
// position.
const ON_PLANE = 1e-9;

// Whether the section cut keeps the drawn point: a probe on the part it
// removed would float in the air beside the cut. One on the plane
// stays.
function keptBy(section: DrawnSection | null, point: Vec3): boolean {
  return (
    section === null ||
    section.clip.distanceToPoint(new Vector3(...point)) >=
      -ON_PLANE * Math.max(1, Math.abs(section.level))
  );
}

export function ProbeLayer({
  deformScale,
  section,
}: {
  deformScale: number;
  section: DrawnSection | null;
}) {
  const { placed, extremes } = useProbeReadings();
  const showExtremes = useModelStore((s) => s.showExtremeProbes);
  const resultType = useModelStore((s) => s.resultType);
  // The refinement chart covers the 3D view; its labels would float over it.
  const chartShown = useModelStore(refinementChartVisible);
  const text = useT(resultsMessages);
  const unit = resultUnit(resultType);
  const items = useMemo((): ProbeItem[] => {
    const ends: ProbeItem[] =
      showExtremes && extremes?.kind === "value"
        ? (["max", "min"] as const).map((end) => ({
            testId: end,
            name: text[end],
            kind: end,
            ...extremes[end],
          }))
        : [];
    const probes = placed.flatMap(({ probe, reading }): ProbeItem[] =>
      reading?.kind === "value"
        ? [
            {
              testId: String(probe.id),
              name: probeLabel(probe),
              kind: "placed",
              at: reading.at,
              displacement: reading.displacement,
              value: reading.value,
            },
          ]
        : [],
    );
    return [...ends, ...probes].filter((item) =>
      keptBy(section, drawnAt(item, deformScale)),
    );
  }, [showExtremes, extremes, placed, text, section, deformScale]);
  if (chartShown) return null;
  return (
    <group name="result-probes">
      {items.map((item) => (
        <ProbeMarker key={item.testId} item={item} deformScale={deformScale} />
      ))}
      <ProbeLabels items={items} unit={unit} deformScale={deformScale} />
    </group>
  );
}
