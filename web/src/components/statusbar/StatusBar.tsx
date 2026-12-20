// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useMeshNodeCount } from "../../hooks/useMeshStatistics";
import { Fragment } from "react";
import { useModelStore, loadKind } from "../../store/modelStore";
import { APP_VERSION } from "../../lib/version";
import { consentBanner } from "../../lib/analytics";
import { showStartScreen, type ViewRepr } from "../../store/viewSlice";
import type { Projection } from "../../lib/projection";
import { EngineStatus } from "./EngineStatus";
import { useIntlTag, useT } from "../../i18n/useLocale";
import { statusMessages } from "../../i18n/messages/shell";
import { modelSummaryMessages } from "../../i18n/messages/viewport";
import { loadCounts } from "../../lib/modelDisplay";
import type { ElementType } from "../../store/geometrySlice";
import {
  isPicking,
  pickedCadFaceId,
  stepCounts,
} from "../../lib/statusContext";
import type { CountKind } from "../../lib/statusContext";
import { cadFaceLabel } from "../../lib/cadFaceProperties";
import type { CadFaceProperties } from "../../lib/cadFaceProperties";
import { MODEL_UNITS } from "../../lib/modelUnits";
import styles from "./StatusBar.module.css";

type StatusText = (typeof statusMessages)["en"];
type LoadText = (typeof modelSummaryMessages)["en"];

// A count as the status bar shows it, and for an element count the element
// type's exact name, shown on hover.
function countLabel(
  text: StatusText,
  loadText: LoadText,
  kind: CountKind,
  value: number,
): { label: string; term?: ElementType } {
  return {
    nodes: () => ({ label: text.nodes(value) }),
    hexes: () => ({ label: text.hexahedra(value), term: "CHEXA" as const }),
    tets: () => ({ label: text.tetrahedra(value), term: "CTETRA" as const }),
    shells: () => ({
      label: text.shellTriangles(value),
      term: "CTRIA3" as const,
    }),
    beams: () => ({ label: text.beamElements(value), term: "CBEAM" as const }),
    planes: () => ({
      label: text.planeTriangles(value),
      term: "CPLANE3" as const,
    }),
    fixedNodes: () => ({ label: text.nodesFixed(value) }),
    faceLoads: () => ({ label: loadText.faceLoads(value) }),
    edgeLoads: () => ({ label: loadText.edgeLoads(value) }),
    pointLoads: () => ({ label: loadText.pointLoads(value) }),
  }[kind]();
}

function pickedCadFace(
  faces: CadFaceProperties[] | null,
  cadFaceId: number | undefined,
): { id: number; face: CadFaceProperties } | null {
  if (faces === null || cadFaceId === undefined) return null;
  const face = faces[cadFaceId - 1];
  if (face === undefined)
    throw new Error(
      `Picked CAD face ${cadFaceId}, but the geometry has ${faces.length} faces`,
    );
  return { id: cadFaceId, face };
}

function reprLabels(
  text: StatusText,
  id: ViewRepr,
): { label: string; tooltip: string } {
  return {
    geometry: { label: text.reprGeometry, tooltip: text.reprGeometryTip },
    surface: { label: text.reprSurface, tooltip: text.reprSurfaceTip },
    wireframe: { label: text.reprWireframe, tooltip: text.reprWireframeTip },
  }[id];
}

const REPR_BUTTONS: {
  id: ViewRepr;
  icon: React.ReactNode;
}[] = [
  {
    id: "geometry",
    icon: (
      <svg viewBox="0 0 16 16" fill="none" width="13" height="13">
        <path
          d="M8 2L13 5v6L8 14L3 11V5z"
          fill="currentColor"
          fillOpacity="0.25"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinejoin="round"
        />
        <path
          d="M8 2L8 14M3 5l5 3.5M13 5l-5 3.5"
          stroke="currentColor"
          strokeWidth="1.1"
          strokeLinecap="round"
        />
      </svg>
    ),
  },
  {
    id: "surface",
    icon: (
      <svg viewBox="0 0 16 16" fill="none" width="13" height="13">
        <path
          d="M8 2L13 5v6L8 14L3 11V5z"
          fill="currentColor"
          fillOpacity="0.18"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinejoin="round"
        />
        <path
          d="M3 5l5 3.5M13 5l-5 3.5M8 2l-3 5.5M8 2l3 5.5M3 11l5-2M13 11l-5-2"
          stroke="currentColor"
          strokeWidth="0.9"
          strokeLinecap="round"
        />
      </svg>
    ),
  },
  {
    id: "wireframe",
    icon: (
      <svg viewBox="0 0 16 16" fill="none" width="13" height="13">
        <path
          d="M8 2L13 5v6L8 14L3 11V5z"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinejoin="round"
        />
        <path
          d="M8 2L8 14M3 5l5 3.5M13 5l-5 3.5"
          stroke="currentColor"
          strokeWidth="1.1"
          strokeLinecap="round"
          strokeDasharray="2 1.5"
        />
      </svg>
    ),
  },
];

// The projection toggle (KOF-429): what each projection looks like, a box
// whose far face shrinks or keeps its size.
const PROJECTION_ICON: Record<Projection, React.ReactNode> = {
  perspective: (
    <svg viewBox="0 0 16 16" fill="none" width="13" height="13">
      <path
        d="M2 5h9v9H2zM8 2h6v6H8zM2 5l6-3M11 5l3-3M11 14l3-6M2 14l6-6"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinejoin="round"
      />
    </svg>
  ),
  orthographic: (
    <svg viewBox="0 0 16 16" fill="none" width="13" height="13">
      <path
        d="M2 5h9v9H2zM5 2h9v9H5zM2 5l3-3M11 5l3-3M11 14l3-3M2 14l3-3"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinejoin="round"
      />
    </svg>
  ),
};

function projectionLabels(
  text: StatusText,
  projection: Projection,
): { label: string; tooltip: string } {
  return {
    perspective: {
      label: text.projectionPerspective,
      tooltip: text.projectionPerspectiveTip,
    },
    orthographic: {
      label: text.projectionOrthographic,
      tooltip: text.projectionOrthographicTip,
    },
  }[projection];
}

export function StatusBar() {
  const nodes = useModelStore((s) => s.nodes);
  const elements = useModelStore((s) => s.elements);
  const constraints = useModelStore((s) => s.constraints);
  const couplingGroups = useModelStore((s) => s.couplingGroups);
  const result = useModelStore((s) => s.result);
  const mode = useModelStore((s) => s.mode);
  const picking = useModelStore(isPicking);
  const treeGroup = useModelStore((s) => s.treeSelection.group);
  const pickedFaceId = useModelStore(pickedCadFaceId);
  const viewRepr = useModelStore((s) => s.viewRepr);
  const setViewRepr = useModelStore((s) => s.setViewRepr);
  const projection = useModelStore((s) => s.projection);
  const setProjection = useModelStore((s) => s.setProjection);
  const showUndeformedOverlay = useModelStore((s) => s.showUndeformedOverlay);
  const setShowUndeformedOverlay = useModelStore(
    (s) => s.setShowUndeformedOverlay,
  );
  const loadGroups = useModelStore((s) => s.loadGroups);
  const loadDisplay = useModelStore((s) => s.loadDisplay);
  const setLoadDisplay = useModelStore((s) => s.setLoadDisplay);
  const stepSurface = useModelStore((s) => s.stepSurface);
  const cadFaces = useModelStore((s) => s.cadFaces);
  const onStartScreen = useModelStore(showStartScreen);
  const text = useT(statusMessages);
  const loadText = useT(modelSummaryMessages);
  const intl = useIntlTag();
  const picked = pickedCadFace(cadFaces, pickedFaceId);
  const pickedLabel =
    picked &&
    cadFaceLabel(picked.id, picked.face, text, intl, MODEL_UNITS.length);

  const nodeCount = useMeshNodeCount();
  const hasGeometry = nodes.length > 0 || !!stepSurface;
  const hasSurface = nodes.length > 0;

  function isDisabled(id: ViewRepr) {
    if (id === "geometry" || id === "wireframe") return !hasGeometry;
    return !hasSurface;
  }

  const ofType = (type: ElementType) =>
    elements.filter((e) => e.type === type).length;
  const loaded = loadCounts(loadGroups, couplingGroups);
  const counts = stepCounts(treeGroup, {
    ...(nodeCount?.kind === "value" && { nodes: nodeCount.nodes }),
    hexes: ofType("CHEXA"),
    tets: ofType("CTETRA"),
    shells: ofType("CTRIA3"),
    beams: ofType("CBEAM"),
    planes: ofType("CPLANE3"),
    fixedNodes: new Set(constraints.map((c) => c.nodeId)).size,
    faceLoads: loaded.face,
    edgeLoads: loaded.edge,
    pointLoads: loaded.point,
  }).map(({ kind, value }) => countLabel(text, loadText, kind, value));

  // Load glyphs are only drawn outside the deformed-result view. Moment arrows
  // look identical in both display modes (they have no per-node form), so the
  // resultant/nodal toggle is offered only when a force/pressure arrow — the
  // kind the toggle actually changes — is on screen.
  const showingResult = !!result && mode === "results";
  const showLoadDisplayToggle =
    !showingResult && loadGroups.some((g) => loadKind(g) !== "moment");

  return (
    <div className={styles.bar} data-testid="status-bar">
      {/* Left: the face being picked while a tool picks, else the step's counts */}
      <div className={styles.left}>
        {onStartScreen
          ? null
          : picking
            ? pickedLabel && (
                <span
                  className={styles.faceInfo}
                  title={pickedLabel}
                  data-testid="picked-face"
                >
                  {pickedLabel}
                </span>
              )
            : counts.map(({ label, term }, i) => (
                <Fragment key={label}>
                  {i > 0 && <span className={styles.sep}>·</span>}
                  <span className={styles.stat} title={term}>
                    {label}
                  </span>
                </Fragment>
              ))}
      </div>

      {/* Center — repr toolbar + undeformed overlay toggle; the start screen
          has nothing to view yet, so it keeps the version and the disclaimer
          only (KOF-529). */}
      {!onStartScreen && (
        <div
          role="toolbar"
          aria-label={text.viewToolbar}
          style={{ display: "flex", alignItems: "center", gap: 6 }}
        >
          <div className={styles.reprGroup}>
            {REPR_BUTTONS.map(({ id, icon }, i) => (
              <button
                key={id}
                disabled={isDisabled(id)}
                onClick={() => setViewRepr(id)}
                className={`${styles.reprBtn} ${viewRepr === id ? styles.reprBtnActive : ""}`}
                aria-label={reprLabels(text, id).label}
                data-tooltip={reprLabels(text, id).tooltip}
                style={{ borderLeft: i > 0 ? "1px solid #e2e5ea" : "none" }}
              >
                {icon}
              </button>
            ))}
            <button
              onClick={() =>
                setProjection(
                  projection === "perspective" ? "orthographic" : "perspective",
                )
              }
              className={styles.reprBtn}
              aria-label={projectionLabels(text, projection).label}
              data-tooltip={projectionLabels(text, projection).tooltip}
              style={{ borderLeft: "1px solid #e2e5ea" }}
            >
              {PROJECTION_ICON[projection]}
            </button>
          </div>
          {result && (
            <button
              onClick={() => setShowUndeformedOverlay(!showUndeformedOverlay)}
              className={`${styles.reprBtn} ${showUndeformedOverlay ? styles.reprBtnActive : ""}`}
              aria-label={text.undeformedToggle}
              data-tooltip={text.undeformedTip}
              style={{
                width: "auto",
                padding: "0 7px",
                borderRadius: 5,
                border: "1px solid #e2e5ea",
              }}
            >
              <svg
                viewBox="0 0 16 16"
                fill="none"
                width="13"
                height="13"
                style={{ marginRight: 4 }}
              >
                <path
                  d="M8 2L13 5v6L8 14L3 11V5z"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.3"
                  strokeLinejoin="round"
                  strokeDasharray="2.5 1.5"
                />
              </svg>
              <span className={styles.toggleLabel}>{text.undeformed}</span>
            </button>
          )}
          {showLoadDisplayToggle && (
            <button
              onClick={() =>
                setLoadDisplay(loadDisplay === "nodal" ? "resultant" : "nodal")
              }
              className={`${styles.reprBtn} ${loadDisplay === "nodal" ? styles.reprBtnActive : ""}`}
              aria-label={text.nodalToggle}
              data-tooltip={text.nodalTip}
              style={{
                width: "auto",
                padding: "0 7px",
                borderRadius: 5,
                border: "1px solid #e2e5ea",
              }}
            >
              <svg
                viewBox="0 0 16 16"
                fill="none"
                width="13"
                height="13"
                style={{ marginRight: 4 }}
              >
                {/* three small down-arrows — the per-node load field */}
                <path
                  d="M3 2v8M3 10l-1.6-1.8M3 10l1.6-1.8M8 2v9M8 11l-1.6-1.8M8 11l1.6-1.8M13 2v8M13 10l-1.6-1.8M13 10l1.6-1.8"
                  stroke="currentColor"
                  strokeWidth="1.1"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              <span className={styles.toggleLabel}>{text.nodalLoads}</span>
            </button>
          )}
        </div>
      )}

      {/* Right */}
      <div className={styles.right}>
        <EngineStatus failureOnly={onStartScreen} />
        <span className={styles.muted}>
          {!onStartScreen && (
            <>
              {MODEL_UNITS.length} · {MODEL_UNITS.force} · {MODEL_UNITS.stress}{" "}
              ·{" "}
            </>
          )}
          <span data-testid="app-version">{APP_VERSION}</span>
        </span>
        <a
          className={styles.discLink}
          href="https://github.com/mkofler96/KoFEM/blob/main/DISCLAIMER.md"
          target="_blank"
          rel="noopener"
          title={text.noWarrantyTip}
        >
          {text.noWarranty}
        </a>
        {consentBanner() && (
          <a
            className={styles.discLink}
            href="#cookie-settings"
            onClick={(e) => {
              e.preventDefault();
              consentBanner()?.removeAttribute("hidden");
            }}
          >
            {text.cookieSettings}
          </a>
        )}
      </div>
    </div>
  );
}
