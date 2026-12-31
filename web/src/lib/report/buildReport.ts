// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The analysis report (KOF-391): what it says, gathered from the model and
// its static result. The numbers come from the Rust module (reportStats) and
// the solve (reactions); this module only arranges them, and refuses the
// report when something it must state is missing, rather than print a
// placeholder. renderReport turns the document into the HTML file.

import { planeBasisLabel, planeThicknessOf } from "../planeModel";
import type {
  ContactGroup,
  Element,
  Material,
  MeshSizes,
  NamedBcGroup,
  NamedLoadGroup,
  Node,
  Property,
  SolverResult,
  SolveRun,
  TieGroup,
} from "../../store/modelStore";
import {
  loadComponents,
  loadKind,
  type BcFaceEntry,
} from "../../store/boundaryGroups";
import {
  contactSummaryOf,
  contactSummaryWhere,
  type ContactResult,
  type GeneralContactSetting,
} from "../contact";
import { bodyOfNode } from "../solve/rigidBody";
import { casesOfLoad } from "../loadCases";
import { tieMethod } from "../tie";
import type {
  BeamSection,
  BodyAcceleration,
  TemperatureLoad,
} from "../../workers/solverTypes";
import type { ReactionSummary, Vec3 } from "../solve/reactions";
import type { Legend } from "../legend";
import type { ResultAveraging } from "../resultAveraging";
import type { ShellSurface } from "../stressFields";
import type { FigureImage, ReportFigures } from "./figures";
import type { ReportAssets } from "./assets";
import type { RefinementStudyRun } from "../../store/studySlice";
import type { DensityResult } from "../../store/topOptSlice";
import { verdictLine, type StudyLevel } from "../refinementStudy";
import { safetyRowLabel, type SafetyFactorRow } from "../safetyFactor";
import { connectionFaceName, elementBodyName, solidName } from "../regions";
import { faceEntryName } from "../facePick";
import {
  interfaceBodies,
  interfaceLabel,
  interfaceTypeLabel,
  isInterfaceActive,
  listedInterfaces,
  type BodyInterface,
} from "../interfaces";
import { tr } from "../../i18n/useLocale";
import { reportMessages } from "../../i18n/messages/report";
import { boundaryMessages } from "../../i18n/messages/boundary";

// The report's result numbers, as reportStats returns them.
export interface ReportStats {
  maxDisplacement: number;
  maxVonMises: number;
  p99VonMises: number;
}

export interface ReportInput {
  modelName: string;
  createdAt: string;
  version: string;
  nodes: Node[];
  // The nodes the solve has unknowns at, as the Mesh panel counts them
  // (lib/meshStatistics meshNodeCount): with a quadratic mesh's edge nodes.
  nodeCount: number;
  elements: Element[];
  properties: Property[];
  materials: Material[];
  beamSections: ReadonlyMap<number, BeamSection>;
  bcGroups: NamedBcGroup[];
  loadGroups: NamedLoadGroup[];
  // Null in a model with one load case (KOF-685).
  loadCases: ReportLoadCases | null;
  // Null when the geometry cannot tell (lib/interfaces detectInterfaces).
  interfaces: BodyInterface[] | null;
  tieGroups: TieGroup[];
  contactGroups: ContactGroup[];
  generalContact: GeneralContactSetting | null;
  temperature: TemperatureLoad | null;
  acceleration: BodyAcceleration | null;
  meshSizes: MeshSizes | null;
  result: SolverResult | null;
  stats: ReportStats;
  safety: SafetyFactorRow[];
  figures: ReportFigures;
  assets: ReportAssets;
  // The mesh refinement study as the store holds it; reported once it is done.
  refinement: RefinementStudyRun | null;
  topology: ReportTopology | null;
  // The contact pressure as its result plot draws it; only when the model
  // has that plot.
  contactFigure: ReportContactFigure | null;
  // The legend of the view the figures show, and the field's name.
  legend: Legend;
  figureField: string;
  // What the Results view did and showed (KOF-632): its averaging, the shell
  // surface its stress is read on (null without shells), the factor the
  // figures draw the displacements at, the notes it showed beside the
  // result, and the probes with what each reads of `probeField`.
  averaging: ResultAveraging;
  shellSurface: ShellSurface | null;
  deformFactor: number;
  resultNotes: string[];
  probes: ReportProbe[];
  probeField: string;
  probeUnit: string;
}

// Every load case with the largest values of its result, null for one that is
// not solved, and the name of the case the rest of the report is about.
export interface ReportLoadCases {
  shown: string;
  rows: {
    id: number;
    name: string;
    largest: Pick<ReportStats, "maxDisplacement" | "maxVonMises"> | null;
  }[];
}

// A probe as the report lists it: its name, its point on the undeformed
// surface (mm) and the value it reads.
export interface ReportProbe {
  name: string;
  at: Vec3;
  value: number;
}

// The topology optimization's run, the density cutoff the view applies and
// the density field drawn in the current view.
export interface ReportTopology {
  result: DensityResult;
  threshold: number;
  figure: FigureImage;
}

export interface ReportContactFigure {
  figure: FigureImage;
  legend: Legend;
}

// One connection between two picked surfaces, a tie or a contact: the faces
// of each surface and how many nodes each holds.
export interface ConnectionRow {
  id: number;
  name: string;
  facesA: string[];
  facesB: string[];
  nodesA: number;
  nodesB: number;
}

// An interface that joins two bodies in the analysis, named as the model
// tree names it (KOF-627), with the bodies it joins and its type.
export interface InterfaceRow {
  id: number;
  name: string;
  bodies: string;
  type: string;
}

// How far a contact let its surfaces slide: as set on it, or finitely in a
// large-deformation solve, which always pairs on the deformed surfaces.
export type ReportSliding = "small" | "finite";

export interface ContactRow extends ConnectionRow {
  sliding: ReportSliding;
}

export interface TieRow extends ConnectionRow {
  method: string;
  extent: string;
}

// What one contact carried: the normal force over its slave nodes, how many
// of them touch, and the highest contact pressure on them (MPa).
export interface ContactResultRow {
  id: number;
  name: string;
  force: number;
  touching: number;
  total: number;
  peak: number;
}

// The contact solve's outcome: the total normal force across every contact
// and the active-set iterations until the touching nodes stopped changing.
export interface ReportContact {
  force: number;
  iterations: number;
  rows: ContactResultRow[];
  // What "Contact between all bodies" found besides the picked contacts: its
  // interfaces, how many touch, and what they carried together; null when
  // it was off.
  general: ReportGeneralContact | null;
  figure: ReportContactFigure | null;
  // The body whose stabilising springs carry the largest share of its load
  // under large deformation (KOF-597), and the most they may; null where
  // they carry nothing.
  stabilisation: { body: number; share: number; limit: number } | null;
}

export interface ReportGeneralContact {
  interfaces: number;
  touchingInterfaces: number;
  force: number;
  touching: number;
  total: number;
  peak: number;
}

export interface ReportRefinement {
  levels: StudyLevel[];
  converged: boolean;
  // The fit's observed order and extrapolated max displacement; null when
  // the levels were not extrapolated.
  observedOrder: number | null;
  extrapolated: number | null;
  // The verdict as the study panel words it.
  verdict: string;
}

export type ElementFamily = "solid" | "shell" | "mixed" | "plane" | "beam";

export interface BodyRow {
  propertyId: number;
  name: string;
  material: Material;
  family: ElementFamily;
  // The shell thickness in mm; only for shell elements that carry one.
  thickness: number | null;
  elementType: string;
  elementCount: number;
}

export interface SupportRow {
  name: string;
  faces: string[];
  dofs: string;
  // The value of each held direction, in the order of `dofs`.
  values: number[];
}

export interface LoadRow {
  id: number;
  name: string;
  // The cases it acts in; null in a model with one.
  loadCases: string[] | null;
  kind: string;
  faces: string[];
  // The pressure, or the force or moment vector, in `unit`.
  value: number[];
  unit: "MPa" | "N" | "N mm";
}

export interface ReportSafetyRow {
  key: string;
  body: string;
  maxFactor: number;
  p99Factor: number;
}

export interface ReportDocument {
  modelName: string;
  // When the report was made, as the user's locale writes it, and the
  // KoFEM version that made it.
  date: string;
  version: string;
  bodies: BodyRow[];
  solidStressOnly: boolean;
  supports: SupportRow[];
  loads: LoadRow[];
  loadCases: ReportLoadCases | null;
  interfaces: InterfaceRow[];
  ties: TieRow[];
  contacts: ContactRow[];
  generalContact: {
    limit: number | null;
    sliding: ReportSliding;
  } | null;
  temperature: string | null;
  acceleration: string | null;
  mesh: {
    nodes: number;
    elements: number;
    // [label, mm] of each size setting; null when the mesh does not record
    // them (a loaded analysis).
    sizes: [string, number][] | null;
  };
  // Null for a result that did not come from a solve here.
  run: SolveRun | null;
  stats: ReportStats;
  safety: ReportSafetyRow[];
  reactions: ReactionSummary | null;
  appliedTotal: Vec3 | null;
  figures: ReportFigures;
  assets: ReportAssets;
  refinement: ReportRefinement | null;
  topology: ReportTopology | null;
  // Null for a solve without contact.
  contact: ReportContact | null;
  legend: Legend;
  figureField: string;
  averaging: ResultAveraging;
  shellSurface: ShellSurface | null;
  deformFactor: number;
  resultNotes: string[];
  probes: ReportProbe[];
  probeField: string;
  probeUnit: string;
}

const DOF_NAMES = ["Ux", "Uy", "Uz", "Rx", "Ry", "Rz"];

// A number as the report prints it: four significant digits.
export const reportNumber = (value: number): string =>
  String(Number(value.toPrecision(4)));

function bodyRows(input: ReportInput, run: SolveRun | null): BodyRow[] {
  const text = tr(reportMessages);
  // The bodies and materials the solve used; a result loaded from a file has
  // no run, and the file's own are the model's.
  const { properties, materials } = run ?? input;
  const counts = new Map<number, Map<Element["type"], number>>();
  for (const element of input.elements) {
    const byType = counts.get(element.propertyId) ?? new Map();
    byType.set(element.type, (byType.get(element.type) ?? 0) + 1);
    counts.set(element.propertyId, byType);
  }
  return [...counts.entries()]
    .sort(([a], [b]) => a - b)
    .map(([propertyId, byType]) => {
      const property = properties.find((p) => p.id === propertyId);
      if (!property)
        throw new Error(
          `report: elements use property ${propertyId}, which the model does not have`,
        );
      const material = materials.find((m) => m.id === property.materialId);
      if (!material)
        throw new Error(
          `report: property ${propertyId} uses material ${property.materialId}, which the model does not have`,
        );
      const count = [...byType.values()].reduce((a, b) => a + b, 0);
      if (byType.has("CBEAM")) {
        const section = input.beamSections.get(propertyId);
        if (section === undefined)
          throw new Error(
            `report: the beam elements of property ${propertyId} have no section`,
          );
        return {
          propertyId,
          name: elementBodyName(properties, property),
          material,
          family: "beam" as const,
          thickness: null,
          elementType: text.beamBody(
            reportNumber(section.area),
            reportNumber(section.iy),
            reportNumber(section.iz),
            reportNumber(section.torsionConstant),
          ),
          elementCount: count,
        };
      }
      const types: string[] = [];
      let thickness: number | null = null;
      // A 2D body: its idealisation, its plane and its thickness or depth.
      if (byType.has("CPLANE3")) {
        const measured = planeThicknessOf(properties, property);
        if ("problem" in measured || !property.planeBasis)
          throw new Error(
            `report: the 2D elements of property ${propertyId} have no basis or thickness`,
          );
        thickness = measured.thickness;
        const plane = planeBasisLabel(property.planeBasis.basis);
        types.push(
          property.discretization === "planeStrain"
            ? text.planeStrainBody(plane, reportNumber(thickness))
            : text.planeStressBody(plane, reportNumber(thickness)),
        );
        return {
          propertyId,
          name: elementBodyName(properties, property),
          material,
          family: "plane" as const,
          thickness,
          elementType: types.join("; "),
          elementCount: count,
        };
      }
      if (byType.has("CTRIA3")) {
        if (property.thickness === undefined)
          throw new Error(
            `report: the shell elements of property ${propertyId} have no thickness`,
          );
        thickness = property.thickness;
        types.push(text.shell(reportNumber(thickness)));
      }
      // A body marked Shell on a solid mesh is idealised in the solve.
      const solidElements = byType.has("CTETRA") || byType.has("CHEXA");
      const shellAtSolve =
        solidElements &&
        run?.path === "auto-shell" &&
        property.discretization === "shell";
      if (shellAtSolve) types.push(text.shellAtSolve);
      else {
        if (byType.has("CTETRA")) types.push(text.solidTets);
        if (byType.has("CHEXA")) types.push(text.solidHexes);
      }
      const family: ElementFamily =
        shellAtSolve || !solidElements
          ? "shell"
          : byType.has("CTRIA3")
            ? "mixed"
            : "solid";
      return {
        propertyId,
        name: elementBodyName(properties, property),
        material,
        family,
        thickness,
        elementType: types.join("; "),
        elementCount: count,
      };
    });
}

function loadValue(
  group: NamedLoadGroup,
): Pick<LoadRow, "kind" | "value" | "unit"> {
  const text = tr(reportMessages);
  const kind = loadKind(group);
  if (kind === "pressure")
    return { kind: text.pressure, value: [group.totalForce], unit: "MPa" };
  if (kind === "moment")
    return { kind: text.moment, value: loadComponents(group), unit: "N mm" };
  return { kind: text.force, value: loadComponents(group), unit: "N" };
}

function loadCaseNames(
  group: NamedLoadGroup,
  loadCases: ReportLoadCases | null,
): string[] | null {
  if (loadCases === null) return null;
  const ids = casesOfLoad(group);
  return loadCases.rows.filter(({ id }) => ids.includes(id)).map((c) => c.name);
}

// A study still running, or one that failed, has no verdict to report; one
// level cannot be compared.
function refinement(study: RefinementStudyRun | null): ReportRefinement | null {
  if (study === null || study.status !== "done" || study.assessment === null)
    return null;
  const { converged, text } = verdictLine(
    study.assessment,
    study.settings.tolerance,
  );
  return {
    levels: study.levels,
    converged,
    observedOrder: study.assessment.observedOrder,
    extrapolated: study.assessment.extrapolated,
    verdict: text,
  };
}

const nodeCount = (faces: BcFaceEntry[]) =>
  new Set(faces.flatMap((face) => face.nodeIds)).size;

// A face of a tie or contact names the body it is on (KOF-632).
function connectionRow(
  group: {
    id: number;
    name: string;
    facesA: BcFaceEntry[];
    facesB: BcFaceEntry[];
  },
  input: ReportInput,
): ConnectionRow {
  const names = (faces: BcFaceEntry[]) =>
    faces.map((face, i) =>
      connectionFaceName(face, i, input.elements, input.properties),
    );
  return {
    id: group.id,
    name: group.name,
    facesA: names(group.facesA),
    facesB: names(group.facesB),
    nodesA: nodeCount(group.facesA),
    nodesB: nodeCount(group.facesB),
  };
}

function sliding(finite: boolean, run: SolveRun | null): ReportSliding {
  return finite || (run !== null && run.largeDeformation !== null)
    ? "finite"
    : "small";
}

function tieRow(group: TieGroup, input: ReportInput): TieRow {
  const text = tr(reportMessages);
  const boundary = tr(boundaryMessages);
  return {
    ...connectionRow(group, input),
    method:
      tieMethod(group) === "mpc" ? boundary.methodMpc : boundary.methodMerge,
    extent:
      group.extent === "full"
        ? boundary.extentFull
        : text.tieWithin(reportNumber(group.searchDistance)),
  };
}

// What general contact found on the interfaces it grew itself: every
// contact condition past the picked contacts (lib/contact ContactResult).
function generalOutcome(
  solved: ContactResult,
  picked: number,
): ReportGeneralContact | null {
  const general = solved.general;
  if (general === null) return null;
  // The conditions general contact grew follow the picked contacts.
  const found = contactSummaryWhere(solved, (contact) => contact >= picked);
  return {
    interfaces: general.interfaces,
    touchingInterfaces: general.touchingInterfaces,
    ...found,
  };
}

// A solve clears its result when a contact changes, so the two come together.
// "Contact between all bodies" finds its own interfaces (KOF-632), so its
// result needs no picked contact.
function contactOutcome(input: ReportInput): ReportContact | null {
  const text = tr(reportMessages);
  const solved = input.result?.contact ?? null;
  if (solved === null) {
    if (input.contactGroups.length > 0 || input.contactFigure !== null)
      throw new Error(text.noContactResult);
    return null;
  }
  if (input.contactGroups.length === 0 && solved.general === null)
    throw new Error(text.noContacts);
  return {
    force: solved.force,
    iterations: solved.iterations,
    rows: input.contactGroups.map((group, index) => ({
      id: group.id,
      name: group.name,
      ...contactSummaryOf(index, solved),
    })),
    general: generalOutcome(solved, input.contactGroups.length),
    figure: input.contactFigure,
    stabilisation:
      solved.stabilisation === null
        ? null
        : {
            body: bodyOfNode(
              solved.stabilisation.nodeId,
              input.elements,
              input.properties,
            ),
            share: solved.stabilisation.share,
            limit: solved.stabilisation.limit,
          },
  };
}

function topology(given: ReportTopology | null): ReportTopology | null {
  if (given === null) return null;
  if (given.result.history.length === 0)
    throw new Error(tr(reportMessages).noTopologyHistory);
  return given;
}

export function buildReport(input: ReportInput): ReportDocument {
  const text = tr(reportMessages);
  const { result } = input;
  if (result === null) throw new Error(text.noResult);
  const run = result.run ?? null;
  const reactions = result.reactions ?? null;
  return {
    modelName: input.modelName.trim() === "" ? text.untitled : input.modelName,
    date: input.createdAt,
    version: input.version,
    bodies: bodyRows(input, run),
    solidStressOnly: input.elements.some((e) => e.type === "CBEAM"),
    supports: input.bcGroups.map((group) => ({
      name: group.name,
      faces: group.faces.map((face, i) => faceEntryName(face, i)),
      dofs: group.dofs.map((dof) => DOF_NAMES[dof]).join(", "),
      values: group.values,
    })),
    loads: input.loadGroups.map((group) => ({
      id: group.id,
      name: group.name,
      loadCases: loadCaseNames(group, input.loadCases),
      faces: group.faces.map((face, i) => faceEntryName(face, i)),
      ...loadValue(group),
    })),
    loadCases: input.loadCases,
    interfaces: listedInterfaces(input.interfaces, input.properties)
      .filter((i) => isInterfaceActive(i, input.properties))
      .map((i) => ({
        id: i.id,
        name: interfaceLabel(i, input.properties),
        bodies: interfaceBodies(i, input.properties),
        type: interfaceTypeLabel(i.type),
      })),
    ties: input.tieGroups.map((group) => tieRow(group, input)),
    contacts: input.contactGroups.map((group) => ({
      ...connectionRow(group, input),
      sliding: sliding(group.finiteSliding, run),
    })),
    generalContact:
      input.generalContact === null
        ? null
        : {
            limit: input.generalContact.limit,
            sliding: sliding(input.generalContact.finiteSliding, run),
          },
    temperature:
      input.temperature === null
        ? null
        : text.temperature(input.temperature.formula),
    acceleration: input.acceleration === null ? null : text.acceleration,
    mesh: {
      nodes: input.nodeCount,
      elements: input.elements.length,
      sizes:
        input.meshSizes === null
          ? null
          : [
              [text.maxSize, input.meshSizes.max],
              [text.minSize, input.meshSizes.min],
              ...Object.entries(input.meshSizes.regions).map(
                ([solid, size]): [string, number] => [
                  text.regionSize(solidName(input.properties, Number(solid))),
                  size,
                ],
              ),
            ],
    },
    run,
    stats: input.stats,
    safety: input.safety.map((row) => ({
      key: row.propertyId === null ? "model" : String(row.propertyId),
      body: safetyRowLabel(
        row,
        (run ?? input).properties,
        (run ?? input).materials,
      ),
      maxFactor: row.maxFactor,
      p99Factor: row.p99Factor,
    })),
    reactions,
    appliedTotal: reactions?.applied ?? null,
    figures: input.figures,
    assets: input.assets,
    refinement: refinement(input.refinement),
    topology: topology(input.topology),
    contact: contactOutcome(input),
    legend: input.legend,
    figureField: input.figureField,
    averaging: input.averaging,
    shellSurface: input.shellSurface,
    deformFactor: input.deformFactor,
    resultNotes: input.resultNotes,
    probes: input.probes,
    probeField: input.probeField,
    probeUnit: input.probeUnit,
  };
}
