// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Results → Save report (KOF-391): build the analysis report from the store
// and save it as one HTML file. Everything happens in this tab: the numbers
// come from the Rust module, the figures from the viewport's canvas, and the
// file goes to the browser's downloads. Analytics records that a report was
// saved, never what it says.

import { beamSurfaces } from "../beamSurface";
import { beamSections } from "../beamBodies";
import {
  useModelStore,
  type ModelState,
  type SolverResult,
} from "../../store/modelStore";
import {
  reportStats,
  reportStatsElementNodes,
} from "../../wasm/fem/kofem_wasm.js";
import { loadFemModule } from "../femModule";
import {
  nodeExtremes,
  plottedField,
  resultUnit,
  type PlottedField,
} from "../resultField";
import {
  fieldPeakLocation,
  fieldPercentiles,
  packElements,
  peakOnBoundaryNote,
  toFamilyOrder,
  type PackedElements,
} from "../resultStatistics";
import { probeLabel, readProbes } from "../resultProbe";
import { appliedDeformFactor, modelExtent } from "../deformScale";
import { loadsInCase, requireCase } from "../loadCases";
import { fieldLegend, reactionLegend } from "../legend";
import { APP_VERSION } from "../version";
import { track, workflowParams } from "../analytics";
import { captureViews, type FigureImage, type ReportFigures } from "./figures";
import { loadReportAssets } from "./assets";
import {
  buildReport,
  type ReportContactFigure,
  type ReportLoadCases,
  type ReportProbe,
  type ReportStats,
} from "./buildReport";
import { showPlot, type ResultPlot } from "../../store/studySlice";
import { CONTACT_PRESSURE } from "../contact";
import { safetyFactors, safetyModel } from "../safetyFactor";
import { meshNodeCount } from "../meshStatistics";
import { renderReport } from "./renderReport";
import { intlTag, tr } from "../../i18n/useLocale";
import { reportMessages } from "../../i18n/messages/report";
import { resultFieldMessages } from "../../i18n/messages/results";
import { downloadName } from "../downloadName";

// The report's numbers from the fields the app draws. The von Mises stress
// is taken as the Results panel takes it for its percentiles
// (fieldPercentiles): per node when the plot averages at the nodes, at each
// element's nodes otherwise, so the report states the panel's P99 (KOF-632).
function stats(
  displacements: Float64Array,
  vonMises: PlottedField,
  mesh: PackedElements,
): ReportStats {
  const [maxDisplacement, , maxVonMises, p99VonMises] = vonMises.nodeValues
    ? reportStats(
        displacements,
        vonMises.nodeValues,
        mesh.points,
        mesh.tets,
        mesh.tetNodes,
        mesh.hexes,
        mesh.shells,
        mesh.thicknesses,
      )
    : reportStatsElementNodes(
        displacements,
        mesh.points,
        mesh.tets,
        mesh.tetNodes,
        mesh.hexes,
        mesh.shells,
        mesh.thicknesses,
        toFamilyOrder(
          vonMises.elementValues,
          vonMises.offsets,
          mesh.familyOrder,
        ),
      );
  return { maxDisplacement, maxVonMises, p99VonMises };
}

// The stress as the app draws it, with the user's averaging.
function vonMisesPlot(result: SolverResult, state: ModelState): PlottedField {
  const plot = plottedField(
    result,
    "Von Mises stress",
    state.nodes,
    state.elements,
    state.properties,
    state.shellSurface,
    state.resultAveraging,
  );
  if (plot === null) throw new Error(tr(reportMessages).noStress);
  return plot;
}

function reportLoadCases(
  state: ModelState,
  mesh: PackedElements,
): ReportLoadCases | null {
  if (state.activeLoadCaseId === null) return null;
  return {
    shown: requireCase(state, state.activeLoadCaseId).name,
    rows: state.loadCases.map(({ id, name }) => {
      const solved = state.loadCaseResults.find((r) => r.loadCaseId === id);
      return {
        id,
        name,
        largest:
          solved === undefined
            ? null
            : stats(
                solved.result.displacements,
                vonMisesPlot(solved.result, state),
                mesh,
              ),
      };
    }),
  };
}

export const reportFileName = (modelName: string): string =>
  downloadName(modelName, "-report", "html");

// The density figure, when there is an optimized layout: the current view
// switched to the density for the capture and back, so the static figures
// show the static result whichever the user was looking at. The contact
// pressure plot is captured the same way, and the user's view is restored.
async function captureFigures(
  withDensity: boolean,
  contactPlot: ResultPlot | null,
): Promise<{
  figures: ReportFigures;
  density: FigureImage | null;
  contact: ReportContactFigure | null;
}> {
  const store = useModelStore;
  const now = store.getState();
  const view = {
    shownPlotId: now.shownPlotId,
    resultType: now.resultType,
    legendRange: now.legendRange,
    section: now.section,
    sectionRange: now.sectionRange,
    sectionError: now.sectionError,
    reactionsShown: now.reactionsShown,
  };
  const shown = now.activeResult;
  try {
    let density: FigureImage | null = null;
    if (withDensity) {
      store.setState({ activeResult: "density" });
      density = (await captureViews(false)).current;
    }
    let contact: ReportContactFigure | null = null;
    if (contactPlot !== null) {
      store.setState((s) => {
        showPlot(s, contactPlot);
        s.reactionsShown = false;
      });
      const state = store.getState();
      const { result } = state;
      if (result === null) throw new Error(tr(reportMessages).noResult);
      const legend = fieldLegend(
        result,
        CONTACT_PRESSURE,
        state.nodes,
        state.elements,
        state.properties,
        state.shellSurface,
        state.resultAveraging,
        // The range the viewport draws the plot in: the user's own limits
        // when the plot already showed with them.
        state.legendRange,
        beamSurfaces(result, state),
      )?.legend;
      if (legend === undefined)
        throw new Error(tr(reportMessages).noContactResult);
      contact = { figure: (await captureViews(false)).current, legend };
      store.setState(view);
    }
    store.setState({ activeResult: "static" });
    const { current, isometric } = await captureViews(true);
    if (isometric === null) throw new Error(tr(reportMessages).noViewport);
    return { figures: { current, isometric }, density, contact };
  } finally {
    store.setState({ ...view, activeResult: shown });
  }
}

// The note Results shows beside a von Mises peak on an idealised support or
// load (ResultsPanel PeakLocationRow, which shows it on the von Mises plot
// only), by the function the panel words it with.
function peakNotes(vonMises: PlottedField, state: ModelState): string[] {
  const { nodes, elements } = state;
  const peak = fieldPeakLocation(
    nodeExtremes(vonMises, nodes, elements, "max"),
    nodes,
    elements,
    state.bcGroups,
    loadsInCase(state.loadGroups, state.activeLoadCaseId),
    state.couplingGroups,
  );
  if (peak.on.length === 0) return [];
  const [p99] = fieldPercentiles(
    vonMises,
    nodes,
    elements,
    state.properties,
    [0.99],
  );
  return [peakOnBoundaryNote(peak.on, p99, resultUnit("Von Mises stress"))];
}

// The placed probes with what each reads of the plotted field, as Results
// lists them (useProbeReadings).
function probeRows(state: ModelState): ReportProbe[] {
  const { result } = state;
  if (result === null) return [];
  const readings = readProbes(
    state.probes,
    {
      nodes: state.nodes,
      elements: state.elements,
      properties: state.properties,
      surfaceTriangles: state.surfaceTriangles,
      surfaceFaceIds: state.surfaceFaceIds,
      result,
    },
    state.resultType,
    state.shellSurface,
    state.resultAveraging,
  );
  return state.probes.map((probe, i) => {
    const reading = readings[i];
    if (reading.kind !== "value")
      throw new Error(
        tr(reportMessages).probeUnreadable(probeLabel(probe), reading.reason),
      );
    return { name: probeLabel(probe), at: reading.at, value: reading.value };
  });
}

export async function saveReport(): Promise<void> {
  const text = tr(reportMessages);
  const state = useModelStore.getState();
  const { result, nodes, elements } = state;
  if (result === null) throw new Error(text.noResult);
  const [assets] = await Promise.all([loadReportAssets(), loadFemModule()]);
  const vonMises = vonMisesPlot(result, state);
  const legend = state.reactionsShown
    ? reactionLegend(result, state.reactionsDisplay)
    : (fieldLegend(
        result,
        state.resultType,
        nodes,
        elements,
        state.properties,
        state.shellSurface,
        state.resultAveraging,
        state.legendRange,
        beamSurfaces(result, state),
      )?.legend ?? null);
  if (legend === null) throw new Error(text.noStress);
  const solved = safetyModel(result.run, state.properties, state.materials);
  const { densityResult } = state;
  const contactPlot =
    result.contact === undefined || result.contact === null
      ? null
      : (state.resultPlots.find(
          (plot) => plot.source === "static" && plot.field === CONTACT_PRESSURE,
        ) ?? null);
  const { figures, density, contact } = await captureFigures(
    densityResult !== null,
    contactPlot,
  );
  // Over the bodies the panel reads its percentiles on.
  const packed = packElements(nodes, elements, state.properties);
  const doc = buildReport({
    modelName: state.modelName,
    createdAt: new Date().toLocaleString(intlTag(), {
      dateStyle: "long",
      timeStyle: "short",
    }),
    version: APP_VERSION,
    nodes,
    // The solve's own order; a result read from a file has no run, and the
    // model's order is its.
    nodeCount: meshNodeCount(
      nodes,
      elements,
      result.run?.elementOrder ?? state.elementOrder,
    ),
    elements,
    properties: state.properties,
    materials: state.materials,
    beamSections: beamSections(solved.properties, solved.materials),
    bcGroups: state.bcGroups,
    loadGroups: state.loadGroups,
    loadCases: reportLoadCases(state, packed),
    interfaces: state.interfaces,
    tieGroups: state.tieGroups,
    contactGroups: state.contactGroups,
    generalContact: state.generalContact,
    temperature: state.temperature,
    acceleration: state.acceleration,
    meshSizes: state.meshSizes,
    result,
    stats: stats(result.displacements, vonMises, packed),
    safety: safetyFactors(
      result,
      nodes,
      elements,
      solved.properties,
      solved.materials,
      state.resultAveraging,
    ),
    figures,
    assets,
    refinement: state.refinementStudy,
    topology:
      densityResult === null || density === null
        ? null
        : {
            result: densityResult,
            threshold: state.densityThreshold,
            figure: density,
          },
    contactFigure: contact,
    legend,
    figureField: state.reactionsShown
      ? text.reactionArrows
      : tr(resultFieldMessages)[state.resultType],
    averaging: state.resultAveraging,
    shellSurface: elements.some((e) => e.type === "CTRIA3")
      ? state.shellSurface
      : null,
    deformFactor: appliedDeformFactor(
      state.deformScale,
      result.displacements,
      modelExtent(nodes),
    ),
    resultNotes: peakNotes(vonMises, state),
    probes: probeRows(state),
    probeField: tr(resultFieldMessages)[state.resultType],
    probeUnit: resultUnit(state.resultType),
  });
  const url = URL.createObjectURL(
    new Blob([renderReport(doc)], { type: "text/html" }),
  );
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = reportFileName(doc.modelName);
  anchor.click();
  URL.revokeObjectURL(url);
  track("report_saved", workflowParams());
}
