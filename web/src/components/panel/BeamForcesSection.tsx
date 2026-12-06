// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Results → a plot → Beam section forces (KOF-552).

import { useMemo, useState } from "react";
import { useModelStore } from "../../store/modelStore";
import { useFemModule } from "../../hooks/useFemModule";
import {
  beamEndForces,
  beamForceDiagrams,
  SECTION_FORCES,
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

const FORCE = MODEL_UNITS.force;
const MOMENT = `${MODEL_UNITS.force}·${MODEL_UNITS.length}`;
const unitOf = (moment: boolean) => (moment ? MOMENT : FORCE);

const symbolOf = new Map<Key, string>(
  SECTION_FORCES.map(({ key, symbol }) => [key, symbol]),
);

interface Chart {
  id: "N" | "V" | "M" | "T";
  keys: Key[];
  moment: boolean;
}

const CHARTS: Chart[] = [
  { id: "N", keys: ["axial"], moment: false },
  { id: "V", keys: ["shearY", "shearZ"], moment: false },
  { id: "M", keys: ["momentY", "momentZ"], moment: true },
  { id: "T", keys: ["torque"], moment: true },
];

// SVG units; the chart scales to the panel's width.
const WIDTH = 280;
const HEIGHT = 72;
// Room on the left for the value labels.
const BOX = { left: 48, right: WIDTH - 4, top: 8, bottom: HEIGHT - 8 };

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
      {diagram !== null && <Diagram diagram={diagram} face={names.face} />}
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
  const [start, end] = beamEndForces(diagram);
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
          diagram={diagram}
          number={number}
        />
      ))}
      <div className={chartStyles.axisLabel}>
        {text.alongFrom(face(diagram.startFace), MODEL_UNITS.length)}
      </div>
      <div className={styles.sectionLabel}>{text.atEnds}</div>
      <EndForcesTable
        rows={[
          [face(diagram.startFace), diagram.startFace, start],
          [face(diagram.endFace), diagram.endFace, end],
        ]}
        number={number}
      />
      <p className={`${styles.formNote} ${styles.formNoteFull}`}>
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

function EndForcesTable({
  rows,
  number,
}: {
  rows: [string, number, SectionForceValues][];
  number: (value: number) => string;
}) {
  return (
    <table className={chartStyles.table}>
      <thead>
        <tr>
          <th />
          {SECTION_FORCES.map((c) => (
            <th key={c.key}>
              {c.symbol}
              <span className={chartStyles.unit}>{unitOf(c.moment)}</span>
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map(([label, at, forces]) => (
          <EndRow
            key={at}
            face={label}
            testId={`beam-forces-end-${at}`}
            forces={forces}
            number={number}
          />
        ))}
      </tbody>
    </table>
  );
}

function EndRow({
  face,
  testId,
  forces,
  number,
}: {
  face: string;
  testId: string;
  forces: SectionForceValues;
  number: (value: number) => string;
}) {
  return (
    <tr data-testid={testId}>
      <th scope="row">{face}</th>
      {SECTION_FORCES.map((c) => (
        <td
          key={c.key}
          data-testid={`beam-force-${c.symbol}`}
          data-value={forces[c.key]}
        >
          {number(forces[c.key])}
        </td>
      ))}
    </tr>
  );
}

// Each element's two end values are joined, so a jump at a node shows as a
// vertical step.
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
  const series = chart.keys.map((key) => ({
    key,
    symbol: symbolOf.get(key) as string,
  }));
  const points = chart.keys.map((key) =>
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
  const labels = [...new Set([0, high, low])].map((value) => ({
    value,
    at: toY(value),
  }));
  const station = hover === null ? null : stations[hover];
  // A load at a node makes a jump there; the readout takes the value
  // arriving at the node.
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
          {title} {series.map((s) => s.symbol).join(", ")} (
          {unitOf(chart.moment)})
        </span>
        {series.length > 1 && (
          <span className={chartStyles.legend}>
            {series.map((s, k) => (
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
          ? `${series
              .map(
                (s) =>
                  `${s.symbol} ${number(valueAt(s.key, 0))} … ${number(valueAt(s.key, stations.length - 1))}`,
              )
              .join(" · ")}`
          : `${number(station)} ${MODEL_UNITS.length}: ${series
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
            key={chart.keys[k]}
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
