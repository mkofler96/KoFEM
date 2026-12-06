// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Results → a plot → Beam section forces (KOF-552): N, V, M and T along the
// Beam body picked in the view or here, from the Rust module's
// beam_force_diagram (lib/beamForces), and their values at both end faces.

import { useMemo, useState } from "react";
import { useModelStore } from "../../store/modelStore";
import { useFemModule } from "../../hooks/useFemModule";
import {
  beamEndForces,
  beamForceDiagrams,
  type BeamForceDiagram,
  type SectionForceValues,
} from "../../lib/beamForces";
import { solidName } from "../../lib/regions";
import { BEAM_THEORY_HREF } from "../../lib/siteLinks";
import { MODEL_UNITS } from "../../lib/modelUnits";
import { useIntlTag, useT } from "../../i18n/useLocale";
import { beamMessages } from "../../i18n/messages/beams";
import { namesMessages } from "../../i18n/messages/names";
import styles from "./Panel.module.css";
import chartStyles from "./BeamForcesSection.module.css";

type Key = keyof SectionForceValues;

interface Chart {
  id: "N" | "V" | "M" | "T";
  series: { key: Key; symbol: string }[];
  unit: string;
}

const FORCE = MODEL_UNITS.force;
const MOMENT = `${MODEL_UNITS.force}·${MODEL_UNITS.length}`;

const CHARTS: Chart[] = [
  { id: "N", series: [{ key: "axial", symbol: "N" }], unit: FORCE },
  {
    id: "V",
    series: [
      { key: "shearY", symbol: "Vy" },
      { key: "shearZ", symbol: "Vz" },
    ],
    unit: FORCE,
  },
  {
    id: "M",
    series: [
      { key: "momentY", symbol: "My" },
      { key: "momentZ", symbol: "Mz" },
    ],
    unit: MOMENT,
  },
  { id: "T", series: [{ key: "torque", symbol: "T" }], unit: MOMENT },
];

const COLUMNS: { key: Key; symbol: string }[] = [
  { key: "axial", symbol: "N" },
  { key: "shearY", symbol: "Vy" },
  { key: "shearZ", symbol: "Vz" },
  { key: "torque", symbol: "T" },
  { key: "momentY", symbol: "My" },
  { key: "momentZ", symbol: "Mz" },
];

// The chart's drawing box in SVG units; it scales to the panel's width.
const WIDTH = 280;
const HEIGHT = 72;
// Room on the left for the value labels.
const BOX = { left: 48, right: WIDTH - 4, top: 8, bottom: HEIGHT - 8 };

// The section forces come from K·u on displacements solved to a relative
// tolerance, so a force the loads do not cause is rounding, many orders below
// the beam's own forces. Below this share of them it is shown as zero, so a
// chart does not stretch rounding to its full height.
const ROUNDING = 1e-9;

const MOMENT_KEYS: readonly Key[] = ["torque", "momentY", "momentZ"];

// The diagram with every force below ROUNDING of the beam's largest force
// (moments over the beam's length) set to zero.
function withoutRounding(diagram: BeamForceDiagram): BeamForceDiagram {
  const length = diagram.stations[diagram.stations.length - 1];
  const forceScale = Math.max(
    ...diagram.forces
      .flat()
      .flatMap((end) =>
        (Object.keys(end) as Key[]).map((key) =>
          MOMENT_KEYS.includes(key)
            ? Math.abs(end[key]) / length
            : Math.abs(end[key]),
        ),
      ),
  );
  const clean = (end: SectionForceValues): SectionForceValues => {
    const out = { ...end };
    for (const key of Object.keys(end) as Key[]) {
      const scale = MOMENT_KEYS.includes(key)
        ? forceScale * length
        : forceScale;
      if (Math.abs(end[key]) < ROUNDING * scale) out[key] = 0;
    }
    return out;
  };
  return {
    ...diagram,
    forces: diagram.forces.map(([from, to]) => [clean(from), clean(to)]),
  };
}

type Diagrams =
  | { kind: "ready"; diagrams: BeamForceDiagram[] }
  | { kind: "failed"; reason: string };

export function BeamForcesSection() {
  const result = useModelStore((s) => s.result);
  const nodes = useModelStore((s) => s.nodes);
  const elements = useModelStore((s) => s.elements);
  const properties = useModelStore((s) => s.properties);
  const materials = useModelStore((s) => s.materials);
  const picked = useModelStore((s) => s.pickedBeam);
  const setPicked = useModelStore((s) => s.setPickedBeam);
  const { ready } = useFemModule();
  const text = useT(beamMessages);
  const names = useT(namesMessages);

  const computed = useMemo((): Diagrams => {
    if (!ready || !result) return { kind: "ready", diagrams: [] };
    try {
      return {
        kind: "ready",
        diagrams: beamForceDiagrams(result, {
          nodes,
          elements,
          properties,
          materials,
        }),
      };
    } catch (error) {
      return {
        kind: "failed",
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  }, [ready, result, nodes, elements, properties, materials]);

  if (computed.kind === "failed")
    return (
      <p className={styles.fieldError} data-testid="beam-forces-error">
        {text.forcesFailed(computed.reason)}
      </p>
    );
  const { diagrams } = computed;
  if (diagrams.length === 0) return null;
  const diagram = diagrams.find((d) => d.body === picked) ?? null;
  return (
    <div data-testid="beam-forces-section">
      <div className={styles.sectionLabel}>{text.sectionForces}</div>
      <select
        className={styles.formSelect}
        data-testid="beam-forces-pick"
        value={diagram === null ? "" : String(diagram.body)}
        onChange={(e) =>
          setPicked(e.target.value === "" ? null : Number(e.target.value))
        }
      >
        <option value="">{text.pickBeam}</option>
        {diagrams.map((d) => (
          <option key={d.body} value={d.body}>
            {solidName(properties, d.body)}
          </option>
        ))}
      </select>
      {diagram === null ? (
        <p className={styles.formNote}>{text.pickBeamHint}</p>
      ) : (
        <Diagram diagram={diagram} face={names.face} />
      )}
    </div>
  );
}

function Diagram({
  diagram,
  face,
}: {
  diagram: BeamForceDiagram;
  face: (n: number) => string;
}) {
  const text = useT(beamMessages);
  const intlTag = useIntlTag();
  const number = useMemo(
    () => (value: number) =>
      value.toLocaleString(intlTag, { maximumSignificantDigits: 4 }),
    [intlTag],
  );
  const vector = (v: readonly number[]) =>
    `(${v.map((c) => number(Math.abs(c) < 1e-12 ? 0 : c)).join(", ")})`;
  const shown = useMemo(() => withoutRounding(diagram), [diagram]);
  const [start, end] = beamEndForces(diagram);
  const [shownStart, shownEnd] = beamEndForces(shown);
  const titles: Record<Chart["id"], string> = {
    N: text.axialForce,
    V: text.shearForce,
    M: text.bendingMoment,
    T: text.torque,
  };
  return (
    <div data-testid="beam-forces" data-body={diagram.body}>
      {CHARTS.map((chart) => (
        <ForceChart
          key={chart.id}
          chart={chart}
          title={titles[chart.id]}
          diagram={shown}
          number={number}
        />
      ))}
      <div className={chartStyles.axisLabel}>
        {text.alongFrom(face(diagram.startFace))}
      </div>
      <div className={styles.sectionLabel}>{text.atEnds}</div>
      <EndForcesTable
        rows={[
          [face(diagram.startFace), diagram.startFace, start, shownStart],
          [face(diagram.endFace), diagram.endFace, end, shownEnd],
        ]}
        number={number}
      />
      <p className={`${styles.formNote} ${styles.formNoteFull}`}>
        {text.forcesAxes(
          face(diagram.startFace),
          vector(diagram.sectionY),
          vector(diagram.sectionZ),
        )}{" "}
        <a
          className={styles.linkBtn}
          data-testid="beam-theory-link"
          href={BEAM_THEORY_HREF}
          target="_blank"
          rel="noopener"
        >
          {text.beamTheory}
        </a>
      </p>
    </div>
  );
}

// The section forces at both end faces, in a table that scrolls sideways
// on a narrow panel.
function EndForcesTable({
  rows,
  number,
}: {
  rows: [string, number, SectionForceValues, SectionForceValues][];
  number: (value: number) => string;
}) {
  const text = useT(beamMessages);
  return (
    <table className={chartStyles.table}>
      <caption className={chartStyles.unit}>
        {text.endUnits(FORCE, MOMENT)}
      </caption>
      <thead>
        <tr>
          <th />
          {COLUMNS.map((c) => (
            <th key={c.key}>{c.symbol}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map(([label, at, forces, rounded]) => (
          <EndRow
            key={at}
            face={label}
            testId={`beam-forces-end-${at}`}
            forces={forces}
            rounded={rounded}
            number={number}
          />
        ))}
      </tbody>
    </table>
  );
}

// The section forces at one end face: the shown values, rounding as zero,
// with the computed ones in data-value.
function EndRow({
  face,
  testId,
  forces,
  rounded,
  number,
}: {
  face: string;
  testId: string;
  forces: SectionForceValues;
  rounded: SectionForceValues;
  number: (value: number) => string;
}) {
  return (
    <tr data-testid={testId}>
      <th scope="row">{face}</th>
      {COLUMNS.map((c) => (
        <td
          key={c.key}
          data-testid={`beam-force-${c.symbol}`}
          data-value={forces[c.key]}
        >
          {number(rounded[c.key])}
        </td>
      ))}
    </tr>
  );
}

// One quantity along the beam: each element's two end values joined, so a
// jump at a node shows as a vertical step. Hovering reads the values at the
// nearest station.
function ForceChart({
  chart,
  title,
  diagram,
  number,
}: {
  chart: Chart;
  title: string;
  diagram: BeamForceDiagram;
  number: (value: number) => string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const { stations, forces } = diagram;
  const length = stations[stations.length - 1];
  const points = chart.series.map(({ key }) =>
    forces.flatMap(([from, to], k) => [
      [stations[k], from[key]] as const,
      [stations[k + 1], to[key]] as const,
    ]),
  );
  const values = points.flat().map(([, v]) => v);
  const low = Math.min(0, ...values);
  const high = Math.max(0, ...values);
  // A quantity that is zero all along still draws its zero line mid-height.
  const span = high - low > 0 ? high - low : 1;
  const bottom = high - low > 0 ? low : -0.5;
  const toX = (s: number) =>
    BOX.left + ((BOX.right - BOX.left) * s) / (length > 0 ? length : 1);
  const toY = (v: number) =>
    BOX.bottom - ((BOX.bottom - BOX.top) * (v - bottom)) / span;
  const zero = toY(0);
  // Zero, and the largest and smallest values when they are not zero.
  const labels = [...new Set([0, high, low])].map((value) => ({
    value,
    at: toY(value),
  }));
  const station = hover === null ? null : stations[hover];
  // The value at a station: the end of the element before it, else the
  // start of the one after.
  const valueAt = (key: Key, index: number) =>
    index === 0 ? forces[0][0][key] : forces[index - 1][1][key];

  const onMove = (event: React.PointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const along =
      (((event.clientX - rect.left) / rect.width) * WIDTH - BOX.left) /
      (BOX.right - BOX.left);
    let best = 0;
    stations.forEach((s, k) => {
      if (
        Math.abs(s / length - along) < Math.abs(stations[best] / length - along)
      )
        best = k;
    });
    setHover(best);
  };

  return (
    <figure
      className={chartStyles.chart}
      data-testid={`beam-force-chart-${chart.id}`}
    >
      <figcaption className={chartStyles.caption}>
        <span>
          {title} {chart.series.map((s) => s.symbol).join(", ")} ({chart.unit})
        </span>
        {chart.series.length > 1 && (
          <span className={chartStyles.legend}>
            {chart.series.map((s, k) => (
              <span key={s.key} className={chartStyles.legendItem}>
                <svg width="16" height="6" aria-hidden="true">
                  <line
                    x1="0"
                    y1="3"
                    x2="16"
                    y2="3"
                    className={chartStyles[`series${k}`]}
                  />
                </svg>
                {s.symbol}
              </span>
            ))}
          </span>
        )}
      </figcaption>
      <div className={chartStyles.readout} aria-live="polite">
        {station === null || hover === null
          ? `${chart.series
              .map(
                (s) =>
                  `${s.symbol} ${number(valueAt(s.key, 0))} … ${number(valueAt(s.key, stations.length - 1))}`,
              )
              .join(" · ")}`
          : `${number(station)} mm: ${chart.series
              .map((s) => `${s.symbol} ${number(valueAt(s.key, hover))}`)
              .join(" · ")}`}
      </div>
      <svg
        className={chartStyles.plot}
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="img"
        aria-label={title}
        onPointerMove={onMove}
        onPointerLeave={() => setHover(null)}
      >
        <line
          className={chartStyles.zero}
          x1={BOX.left}
          x2={BOX.right}
          y1={zero}
          y2={zero}
        />
        {labels.map(({ value, at }) => (
          <text
            key={at}
            className={chartStyles.tick}
            x={BOX.left - 4}
            y={at}
            textAnchor="end"
            dominantBaseline="middle"
          >
            {number(value)}
          </text>
        ))}
        {points.map((line, k) => (
          <polyline
            key={chart.series[k].key}
            className={chartStyles[`series${k}`]}
            points={line.map(([s, v]) => `${toX(s)},${toY(v)}`).join(" ")}
          />
        ))}
        {station !== null && (
          <line
            className={chartStyles.crosshair}
            x1={toX(station)}
            x2={toX(station)}
            y1={BOX.top}
            y2={BOX.bottom}
          />
        )}
      </svg>
    </figure>
  );
}
