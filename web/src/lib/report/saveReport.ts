// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Results → Save report (KOF-391): build the analysis report from the store
// and save it as one HTML file. Everything happens in this tab: the numbers
// come from the Rust module, the figures from the viewport's canvas, and the
// file goes to the browser's downloads. Analytics records that a report was
// saved, never what it says.

import { beamSurfaces, type SolvedModel } from "../beamSurface";
import { beamEndForces, beamForceDiagrams } from "../beamForces";
import { beamSectionOfBody } from "../beamBodies";
import type { SolverResult } from "../../store/resultsSlice";
import { useModelStore } from "../../store/modelStore";
import { reportStats } from "../../wasm/fem/kofem_wasm.js";
import { loadFemModule } from "../femModule";
import { nodeExtremes, plottedField } from "../resultField";
import { packElements, type PackedElements } from "../resultStatistics";
import { fieldLegend, reactionLegend } from "../legend";
import { APP_VERSION } from "../version";
import { track, workflowParams } from "../analytics";
import { captureViews, type FigureImage, type ReportFigures } from "./figures";
import { loadReportAssets } from "./assets";
import {
  buildReport,
  type ReportBeamInput,
  type ReportContactFigure,
  type ReportStats,
} from "./buildReport";
import { showPlot, type ResultPlot } from "../../store/studySlice";
import { CONTACT_PRESSURE } from "../contact";
import { safetyFactors, safetyModel } from "../safetyFactor";
import { renderReport } from "./renderReport";
import { intlTag, tr } from "../../i18n/useLocale";
import { reportMessages } from "../../i18n/messages/report";
import { resultFieldMessages } from "../../i18n/messages/results";
import { downloadName } from "../downloadName";

// The report's numbers from the nodal fields the app draws.
function stats(
  displacements: Float64Array,
  vonMises: Float64Array,
  mesh: PackedElements,
): ReportStats {
  const [maxDisplacement, , maxVonMises, p99VonMises] = reportStats(
    displacements,
    vonMises,
    mesh.points,
    mesh.tets,
    mesh.tetNodes,
    mesh.hexes,
    mesh.shells,
    mesh.thicknesses,
  );
  return { maxDisplacement, maxVonMises, p99VonMises };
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

// Each Beam body's section and its section forces at both end faces, from
// the bodies and materials the result was solved with.
function reportBeams(
  result: SolverResult,
  model: SolvedModel,
): ReportBeamInput[] {
  const { properties, materials } = result.run ?? model;
  return beamForceDiagrams(result, model).map((diagram) => {
    const property = properties.find((p) => p.id === diagram.body);
    const material = materials.find((m) => m.id === property?.materialId);
    if (property?.beamBody === undefined || material === undefined)
      throw new Error(
        `report: beam body ${diagram.body} has no beam axis or material in the solved model`,
      );
    const section = beamSectionOfBody(property.beamBody, material);
    const [start, end] = beamEndForces(diagram);
    return {
      propertyId: diagram.body,
      section: {
        area: section.area,
        iy: section.iy,
        iz: section.iz,
        torsionConstant: section.torsionConstant,
      },
      ends: [
        { face: diagram.startFace, forces: start },
        { face: diagram.endFace, forces: end },
      ],
    };
  });
}

export async function saveReport(): Promise<void> {
  const text = tr(reportMessages);
  const state = useModelStore.getState();
  const { result, nodes, elements } = state;
  if (result === null) throw new Error(text.noResult);
  const [assets] = await Promise.all([loadReportAssets(), loadFemModule()]);
  const vonMises = plottedField(
    result,
    "Von Mises stress",
    nodes,
    elements,
    state.properties,
    state.shellSurface,
    state.resultAveraging,
  );
  if (vonMises === null) throw new Error(text.noStress);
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
  const doc = buildReport({
    modelName: state.modelName,
    createdAt: new Date().toLocaleString(intlTag(), {
      dateStyle: "long",
      timeStyle: "short",
    }),
    version: APP_VERSION,
    nodes,
    elements,
    properties: state.properties,
    materials: state.materials,
    bcGroups: state.bcGroups,
    loadGroups: state.loadGroups,
    tieGroups: state.tieGroups,
    contactGroups: state.contactGroups,
    temperature: state.temperature,
    meshSizes: state.meshSizes,
    result,
    // The largest value the plot shows at each node; NaN at a node no
    // element uses, which the report's numbers leave out.
    stats: stats(
      result.displacements,
      nodeExtremes(vonMises, nodes, elements, "max"),
      packElements(nodes, elements, solved.properties),
    ),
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
    beams: reportBeams(result, state),
    figureField: state.reactionsShown
      ? text.reactionArrows
      : tr(resultFieldMessages)[state.resultType],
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
