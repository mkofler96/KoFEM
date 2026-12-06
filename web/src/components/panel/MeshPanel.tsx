// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useMemo } from "react";
import { useModelStore } from "../../store/modelStore";
import { useMesh } from "../../hooks/useMesh";
import {
  useMeshStatistics,
  type MeshStatisticsReading,
} from "../../hooks/useMeshStatistics";
import type { BodyMeshStatistics } from "../../lib/meshStatistics";
import { useEngineGate } from "../../store/engineStore";
import {
  meshSizesChanged,
  suppressionMismatch,
  type MeshSizes,
} from "../../store/geometrySlice";
import { estimateElementCount } from "../../lib/meshSizing";
import { listRefinements, type Refinement } from "../../lib/refinements";
import { solidName } from "../../lib/regions";
import { ADD_REFINEMENT, itemSelection } from "../../store/viewSlice";
import type { GeometryMeasure } from "../../lib/meshSizing";
import { ProgressCard } from "./ProgressCard";
import { MeshOverlapCard } from "./MeshOverlapCard";
import { useIntlTag, useT } from "../../i18n/useLocale";
import { meshMessages } from "../../i18n/messages/mesh";
import styles from "./Panel.module.css";
import { beamMessages } from "../../i18n/messages/beams";
import { beamSectionOfBody } from "../../lib/beamBodies";
import { useFemModule } from "../../hooks/useFemModule";
import { MODEL_UNITS } from "../../lib/modelUnits";

type MeshText = (typeof meshMessages)["en"];

// Rough element count the current max size implies, as "12K"/"1.2M" — the size
// fields are unbounded, so this is what tells the user a value is about to cost
// them minutes of meshing before they click.
function formatEstimate(measure: GeometryMeasure, size: string): string | null {
  const parsed = parseFloat(size);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  const count = estimateElementCount(measure, parsed);
  if (!Number.isFinite(count)) return null;
  if (count >= 1e6) return `${(count / 1e6).toPrecision(2)}M`;
  if (count >= 1e3) return `${Math.round(count / 1e3)}K`;
  return `${Math.round(count)}`;
}

function formatNumber(value: number, intlTag: string): string {
  return value.toLocaleString(intlTag, { maximumSignificantDigits: 3 });
}

// Mass from tonnes (the app's N·mm·t system) in kg, or in g below 1 kg.
function formatMass(tonnes: number, intlTag: string): string {
  const kg = tonnes * 1000;
  return kg >= 1
    ? `${formatNumber(kg, intlTag)} kg`
    : `${formatNumber(kg * 1000, intlTag)} g`;
}

function formatSizes({ max, min }: MeshSizes, text: MeshText): string {
  return text.sizes(String(max), String(min));
}

// The Mesh entry of the model tree: the mesh's size, its settings and
// refinements with the Generate (or Regenerate) action right below them, then
// the numbers of each meshed body.
export function MeshPanel() {
  const hasMesh = useModelStore((s) => s.nodes.length > 0);
  const remeshNotice = useModelStore((s) => s.remeshNotice);
  const setRemeshNotice = useModelStore((s) => s.setRemeshNotice);
  const { stepSurface, isMeshing, meshError, setMeshError, logs, ...mesh } =
    useMesh();
  const statistics = useMeshStatistics();
  const text = useT(meshMessages);

  return (
    <>
      {meshError && (
        <div className={styles.errorBanner} data-testid="meshing-error">
          <span>{meshError}</span>
          <button onClick={() => setMeshError(null)}>×</button>
        </div>
      )}

      <MeshOverlapCard
        maxElementSize={mesh.maxElementSize}
        minElementSize={mesh.minElementSize}
      />

      {hasMesh && <MeshCounts />}

      {stepSurface ? (
        <MeshSettings hasMesh={hasMesh} isMeshing={isMeshing} mesh={mesh} />
      ) : hasMesh ? (
        // A mesh with no geometry behind it (no example ships one; a model
        // opened from elsewhere can) cannot be re-meshed. Say so instead of
        // silently leaving out the mesh controls.
        <div className={styles.errorBanner} data-testid="mesh-no-geometry">
          <span>{text.noGeometryToRemesh}</span>
        </div>
      ) : (
        <div className={styles.empty}>{text.noMesh}</div>
      )}

      {hasMesh && <BodyStatistics statistics={statistics} />}
      {hasMesh && <BeamBodies />}

      {remeshNotice && (
        <div className={styles.inlineForm} data-testid="remesh-notice">
          <span className={styles.hint}>{remeshNotice}</span>
          <div className={styles.formBtns}>
            <button
              className={styles.cancelBtn}
              onClick={() => setRemeshNotice(null)}
            >
              {text.ok}
            </button>
          </div>
        </div>
      )}

      <ProgressCard channel="mesh" logs={logs} />
    </>
  );
}

function MeshCounts() {
  const nodeCount = useModelStore((s) => s.nodes.length);
  const elementCount = useModelStore((s) => s.elements.length);
  const text = useT(meshMessages);
  const intlTag = useIntlTag();
  return (
    <div className={styles.statTiles} data-testid="mesh-summary">
      <div className={styles.statTile}>
        <span className={styles.statTileKey}>{text.nodes}</span>
        <span className={styles.statTileVal}>
          {nodeCount.toLocaleString(intlTag)}
        </span>
      </div>
      <div className={styles.statTile}>
        <span className={styles.statTileKey}>{text.elements}</span>
        <span className={styles.statTileVal}>
          {elementCount.toLocaleString(intlTag)}
        </span>
      </div>
    </div>
  );
}

type MeshControls = Omit<
  ReturnType<typeof useMesh>,
  "stepSurface" | "isMeshing" | "meshError" | "setMeshError" | "logs"
>;

// The settings, refinements and the action that applies them: Generate before
// there is a mesh, Regenerate after — highlighted, with the reason, once the
// settings, the refinements or the bodies no longer match the mesh.
function MeshSettings({
  hasMesh,
  isMeshing,
  mesh,
}: {
  hasMesh: boolean;
  isMeshing: boolean;
  mesh: MeshControls;
}) {
  const isRunning = useModelStore((s) => s.isRunning);
  const meshSizes = useModelStore((s) => s.meshSizes);
  const properties = useModelStore((s) => s.properties);
  const meshSuppressedIds = useModelStore((s) => s.meshSuppressedIds);
  const faceSizes = useModelStore((s) => s.faceSizes);
  const engine = useEngineGate();
  const text = useT(meshMessages);
  const {
    elementOrder,
    setElementOrder,
    maxElementSize,
    setMaxElementSize,
    minElementSize,
    setMinElementSize,
    geometryMeasure,
    meshVolume,
  } = mesh;

  const sizesChanged =
    hasMesh &&
    meshSizesChanged(
      meshSizes,
      maxElementSize,
      minElementSize,
      properties,
      faceSizes,
    );
  const bodies = suppressionMismatch(properties, meshSuppressedIds, hasMesh);
  const bodiesChanged =
    bodies.stillMeshed.length > 0 || bodies.missing.length > 0;
  const estimate =
    geometryMeasure && formatEstimate(geometryMeasure, maxElementSize);

  return (
    <section className={styles.meshSection}>
      <div className={styles.sectionHead}>
        <h2 className={styles.sectionTitle}>{text.settings}</h2>
        {estimate && (
          <span className={styles.sectionAside} data-testid="mesh-estimate">
            {text.elementsEstimate(estimate)}
          </span>
        )}
      </div>
      <div className={styles.sizeGrid}>
        <SizeField
          label={text.maxSizeLabel}
          testId="max-element-size"
          value={maxElementSize}
          disabled={isMeshing}
          tip={text.maxElementSizeTip}
          onChange={setMaxElementSize}
        />
        <SizeField
          label={text.minSizeLabel}
          testId="min-element-size"
          value={minElementSize}
          disabled={isMeshing}
          tip={text.minElementSizeTip}
          onChange={setMinElementSize}
        />
      </div>
      <div className={styles.fieldLabel}>{text.elementOrder}</div>
      <div
        className={styles.segToggle}
        role="group"
        aria-label={text.elementOrder}
        title={text.elementOrderTip}
      >
        {[1, 2].map((order) => (
          <button
            key={order}
            type="button"
            data-testid={`element-order-${order}`}
            className={`${styles.segBtn} ${elementOrder === order ? styles.segBtnActive : ""}`}
            aria-pressed={elementOrder === order}
            onClick={() => setElementOrder(order)}
          >
            {order === 1 ? text.orderLinear : text.orderQuadratic}
          </button>
        ))}
      </div>
      <RefinementList />
      {sizesChanged && meshSizes && (
        <p className={styles.formNote} data-testid="mesh-sizes-changed">
          {text.sizesChanged(formatSizes(meshSizes, text))}
        </p>
      )}
      {bodiesChanged && (
        <p className={styles.formNote} data-testid="mesh-bodies-changed">
          {text.bodiesChanged}
        </p>
      )}
      <button
        className={
          hasMesh && !sizesChanged && !bodiesChanged
            ? styles.outlineBtn
            : styles.meshVolBtn
        }
        data-testid="mesh-generate"
        // A mesh queued behind a running import, split or solve would mesh
        // with settings from before it — and its worker reset would kill it.
        disabled={isMeshing || isRunning || engine.blocked}
        title={engine.reason}
        onClick={meshVolume}
      >
        {isMeshing
          ? text.meshing
          : hasMesh
            ? text.regenerateMesh
            : text.generateMesh}
      </button>
    </section>
  );
}

function SizeField({
  label,
  testId,
  value,
  disabled,
  tip,
  onChange,
}: {
  label: string;
  testId: string;
  value: string;
  disabled: boolean;
  tip: string;
  onChange(value: string): void;
}) {
  return (
    <label className={styles.sizeField} title={tip}>
      {label}
      <span className={styles.unitInput}>
        <input
          className={styles.unitInputField}
          data-testid={testId}
          type="number"
          step="any"
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
        />
        <span className={styles.unitSuffix}>mm</span>
      </span>
    </label>
  );
}

// The refinements (KOF-517), counted from the start: one row each, opening it,
// and + Add refinement.
function RefinementList() {
  const faceSizes = useModelStore((s) => s.faceSizes);
  const properties = useModelStore((s) => s.properties);
  const selectTreeNode = useModelStore((s) => s.selectTreeNode);
  const text = useT(meshMessages);
  const refinements = listRefinements(faceSizes, properties);

  const open = (r: Refinement) =>
    selectTreeNode(
      r.kind === "face"
        ? itemSelection("mesh", "faceRefinement", r.key)
        : itemSelection("mesh", "bodyRefinement", r.solidId),
    );

  return (
    <div className={styles.refineList} data-testid="mesh-refinements">
      <div className={styles.refineHead}>
        <span className={styles.fieldLabel}>
          {text.refinements}
          <span
            className={styles.countBadge}
            data-testid="mesh-refinement-count"
          >
            {refinements.length}
          </span>
        </span>
        <button
          type="button"
          className={styles.linkBtn}
          data-testid="mesh-refinement-add"
          onClick={() => selectTreeNode(ADD_REFINEMENT)}
        >
          + {text.addRefinement}
        </button>
      </div>
      {refinements.map((r) => (
        <button
          key={r.kind === "face" ? `face-${r.key}` : `body-${r.solidId}`}
          type="button"
          className={styles.refineRow}
          data-testid={
            r.kind === "face"
              ? `mesh-refinement-face-${r.key}`
              : `mesh-refinement-body-${r.solidId}`
          }
          onClick={() => open(r)}
        >
          <span>
            {r.kind === "face"
              ? text.faceCount(r.faceIds.length)
              : solidName(properties, r.solidId)}
          </span>
          <span className={styles.refineRowSize}>{text.sizeMm(r.size)} ›</span>
        </button>
      ))}
    </div>
  );
}

// Each meshed body's mean edge, volume and mass (KOF-497). A body without a
// density says so instead of showing a mass of zero.
function BodyStatistics({
  statistics,
}: {
  statistics: MeshStatisticsReading | null;
}) {
  const properties = useModelStore((s) => s.properties);
  const text = useT(meshMessages);
  const intlTag = useIntlTag();
  if (statistics === null) return null;
  if (statistics.kind === "unreadable")
    return (
      <p className={styles.formNote} data-testid="mesh-statistics-error">
        {text.statisticsUnreadable(statistics.reason)}
      </p>
    );
  return (
    <section className={styles.meshSection}>
      <h2 className={styles.sectionTitle}>{text.bodies}</h2>
      <table className={styles.bodyTable}>
        <thead>
          <tr>
            <th scope="col">{text.body}</th>
            <th scope="col" title={text.meanEdgeTip}>
              {text.meanEdge}
            </th>
            <th scope="col">{text.volume}</th>
            <th scope="col">{text.mass}</th>
          </tr>
        </thead>
        <tbody>
          {statistics.bodies.map((body) => (
            <BodyRow
              key={body.body}
              name={solidName(properties, body.body)}
              statistics={body}
              intlTag={intlTag}
              text={text}
            />
          ))}
        </tbody>
      </table>
    </section>
  );
}

function BeamBodies() {
  const properties = useModelStore((s) => s.properties);
  const materials = useModelStore((s) => s.materials);
  const elements = useModelStore((s) => s.elements);
  const text = useT(beamMessages);
  const intlTag = useIntlTag();
  const fem = useFemModule();
  const rows = useMemo(
    () =>
      properties.flatMap((p) => {
        if (p.beamBody === undefined) return [];
        const count = elements.filter(
          (e) => e.type === "CBEAM" && e.propertyId === p.id,
        ).length;
        return count === 0 ? [] : [{ id: p.id, count }];
      }),
    [properties, elements],
  );
  const sections = useMemo(() => {
    if (!fem.ready) return null;
    return new Map(
      rows.map(({ id }) => {
        const property = properties.find((p) => p.id === id);
        const beam = property?.beamBody;
        if (property === undefined || beam === undefined)
          throw new Error(`beam body ${id} is not in the model`);
        const material = materials.find((m) => m.id === property.materialId);
        if (material === undefined)
          throw new Error(
            `beam body ${id} names material ${property.materialId}, which the model does not have`,
          );
        return [id, beamSectionOfBody(beam, material)] as const;
      }),
    );
  }, [fem.ready, rows, properties, materials]);
  if (rows.length === 0) return null;
  const area = `${MODEL_UNITS.length}²`;
  const moment = `${MODEL_UNITS.length}⁴`;
  const number = (value: number) =>
    value.toLocaleString(intlTag, { maximumSignificantDigits: 4 });
  return (
    <section className={styles.meshSection}>
      {fem.error !== null && <p className={styles.fieldError}>{fem.error}</p>}
      {rows.map(({ id, count }) => {
        const section = sections?.get(id);
        return (
          <p
            key={id}
            className={styles.formNote}
            data-testid={`mesh-beam-${id}`}
          >
            <strong>{solidName(properties, id)}</strong>:{" "}
            {text.beamElements(count.toLocaleString(intlTag))}
            {section !== undefined &&
              (
                [
                  ["area", "A", text.sectionArea, section.area, area],
                  ["iy", "Iy", text.secondMomentY, section.iy, moment],
                  ["iz", "Iz", text.secondMomentZ, section.iz, moment],
                  [
                    "j",
                    "J",
                    text.torsionConstant,
                    section.torsionConstant,
                    moment,
                  ],
                ] as const
              ).map(([key, symbol, name, value, unit]) => (
                <span
                  key={key}
                  data-testid={`beam-section-${key}`}
                  data-value={value}
                >
                  {" · "}
                  <span className={styles.sectionValue}>
                    <abbr title={name}>{symbol}</abbr> {number(value)} {unit}
                  </span>
                </span>
              ))}
          </p>
        );
      })}
    </section>
  );
}

function BodyRow({
  name,
  statistics: { body, meanEdgeLength, volume, mass },
  intlTag,
  text,
}: {
  name: string;
  statistics: BodyMeshStatistics;
  intlTag: string;
  text: MeshText;
}) {
  return (
    <tr>
      <th scope="row">{name}</th>
      <td data-testid={`mesh-body-${body}-edge`}>
        {formatNumber(meanEdgeLength, intlTag)} mm
      </td>
      <td data-testid={`mesh-body-${body}-volume`}>
        {formatNumber(volume / 1000, intlTag)} cm³
      </td>
      <td
        data-testid={`mesh-body-${body}-mass`}
        className={mass === null ? styles.noDensity : undefined}
        title={mass === null ? text.noDensityTip : undefined}
      >
        {mass === null ? text.noDensity : formatMass(mass, intlTag)}
      </td>
    </tr>
  );
}
