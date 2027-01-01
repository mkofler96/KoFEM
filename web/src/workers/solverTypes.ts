// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { PlaneSolveInput } from "../lib/solve/planeRust.js";
import type { PlaneBasis } from "../lib/planeBasis.js";
import type { BeamBody } from "../lib/beamBodies.js";
import type { Mesher } from "../lib/netgenRs.js";
import type {
  SplitGeometryOptions,
  BooleanGeometryOptions,
  RepairHingesOptions,
} from "../wasm/pkg/kofem_wasm.js";
import type { TopOptSettings } from "../lib/solve/contracts.js";
import type { TieDefinition } from "../lib/tie.js";
import type {
  ContactDefinition,
  GeneralContactSetting,
} from "../lib/contact.js";
import type { CouplingDefinition } from "../lib/coupling.js";
import type { Preconditioner } from "../lib/solve/amg.js";
import type { MaterialLaw } from "../lib/materialLaw.js";

export interface Node {
  id: number;
  x: number;
  y: number;
  z: number;
}
// `type`: CTETRA, CHEXA, CTRIA3 (shell facet), CPLANE3 (2D triangle) or
// CBEAM, a two-node beam on its region's centroidal axis whose property
// carries the section (Property.beam).
export interface Element {
  id: number;
  type: string;
  nodeIds: number[];
  propertyId: number;
}
export interface Material {
  id: number;
  name: string;
  young: number;
  poisson: number;
  density: number;
  // Coefficient of thermal expansion α (1/°C), KOF-449. Absent: the material
  // has none set; a temperature load on it is refused.
  expansion?: number;
  // Material law, KOF-503 (lib/materialLaw.ts).
  law: MaterialLaw;
}

// A temperature change ΔT (°C) over the whole model, from the stress-free
// state, as a formula in x, y, z (mm), evaluated at every node (KOF-449).
export interface TemperatureLoad {
  formula: string;
}

// What the material of the bodies feels, in mm/s² and 1/s²: gravity less the
// acceleration of the body it moves with, `atOrigin + gradient·x` with the
// gradient row by row. Its density makes it a load (lib/solve/bodyLoad.ts).
export interface BodyAcceleration {
  atOrigin: [number, number, number];
  gradient: number[];
}

// The section of a beam region (KOF-546), from its CAD cross-section: the
// area, the second moments about the centroid in the section's own y, z
// (mm⁴), the Saint-Venant torsion constant, the shear areas along the
// principal axes 1 and 2, and the section's y axis as a direction in the
// model (its part across the beam axis is the axis).
export interface BeamSection {
  area: number;
  iy: number;
  iz: number;
  iyz: number;
  torsionConstant: number;
  shearAreas: [number, number];
  sectionY: [number, number, number];
}

// A beam end joined to a solid face (KOF-550): the beam's end node and the
// solid's nodes on the face they share. The solve joins them by a
// distributing coupling (RBE3) from the end node over the face.
export interface BeamJoint {
  endNodeId: number;
  // The solid's triangles on the face, three node ids each: nodes alone would
  // also name a triangle inside a hollow section, its corners on the rim.
  faceTriangles: [number, number, number][];
}

// Body → material mapping (#317/#353): each body of the assembly is one
// property (property id = 1-based body index from Netgen's mesh domains), and
// the property names the material the body is made of. Properties referenced
// by shell (CTRIA3) elements also carry the shell thickness (PSHELL semantics).
export interface Property {
  id: number;
  materialId: number;
  thickness?: number;
  // Per-body discretisation chosen before meshing: "shell" idealises the body's
  // thin walls as shells, "solid" keeps it as tets. Undefined on legacy models
  // (no per-body choice) — the auto-shell path then auto-detects thin bodies.
  // "planeStrain" / "planeStress": a 2D body (KOF-522), solved as a
  // PlaneSolveModel.
  // "beam": the body's straight extruded region is CBEAM elements on its
  // centroidal axis, its section in `beam`.
  discretization?: "shell" | "solid" | "planeStrain" | "planeStress" | "beam";
  beam?: BeamSection;
  // The solve derives `beam` from it, for the body's material as it is then.
  beamBody?: BeamBody;
  // On a mesh-time PSHELL: the CAD body whose thin walls it replaces. Lets the
  // viewport map the derived property back to a body that has a tessellation.
  sourceBodyId?: number;
  // A suppressed body is not in the mesh, whatever its element type.
  suppressed?: boolean;
  // On a CAD solid that is a region of a split body: the body number it
  // belongs to (lib/regions.ts). Absent: the solid is a body of its own.
  body?: number;
}
export interface Constraint {
  nodeId: number;
  dof: number;
  prescribedValue?: number;
  // Index of the support (BC group) this DOF belongs to, for its reaction
  // (lib/solve/reactions.ts). Absent: the DOF is held but reported nowhere.
  group?: number;
}
export interface Load {
  nodeId: number;
  dof: number;
  value: number;
}
// A work-equivalent surface load applied by the engine's boundary integrator
// over the boundary elements covering `faces` (node-index lists — triangles for
// tets, quads for hexes).
//   force    — total force vector spread as a uniform traction over the face
//   pressure — scalar magnitude applied as -p·n̂ (outward normal; + pushes in)
//   traction — traction vector applied directly
//   moment   — moment vector, spread as the linear traction that carries it
// `name` (the load group's) and `unmatchedSelections` (selections that span no
// face of the mesh) let the solve refuse a load it cannot apply in full, by
// name (surfaceLoadRefusal, KOF-411).
export interface SurfaceLoad {
  type: "force" | "pressure" | "traction" | "moment";
  faces: number[][];
  force?: [number, number, number];
  pressure?: number;
  // A moment's vector (N·mm) about the faces' area centroid.
  moment?: [number, number, number];
  name?: string;
  unmatchedSelections?: number;
  // Per face: the area it stands for, per unit of its own area. A shell
  // facet loaded from a curved CAD face off the mid-surface carries that
  // face's area (KOF-498). Absent: every face its own area.
  areaScales?: number[];
}
export interface ParseStepPayload {
  bytes: Uint8Array;
  format?: string;
}
export interface SplitGeometryPayload {
  // The current geometry file and its format — reloaded before the split.
  bytes: Uint8Array;
  format: string;
  split: SplitGeometryOptions;
}
export interface BooleanGeometryPayload {
  // The current geometry file and its format — reloaded before the Boolean.
  bytes: Uint8Array;
  format: string;
  boolean: BooleanGeometryOptions;
}
export interface RepairHingesPayload {
  // The current geometry file and its format — reloaded before the repair.
  bytes: Uint8Array;
  format: string;
  repair: RepairHingesOptions;
}
export interface SplitConeTipsPayload {
  // The current geometry file and its format — reloaded before the split.
  bytes: Uint8Array;
  format: string;
  faceIds: number[];
}
export interface RepairFacesPayload {
  bytes: Uint8Array;
  format: string;
  faceIds: number[];
  // mm
  maxWidth: number;
}
export interface CloseGapsPayload {
  bytes: Uint8Array;
  format: string;
  // mm
  maxGap: number;
}
export interface VolumeMeshPayload {
  mesher: Mesher;
  bytes?: Uint8Array;
  format?: string;
  maxElementSize?: number;
  minElementSize?: number;
  // Per-region sizes (KOF-257): entry k is the max element size of CAD solid
  // k+1. Absent: every solid meshes at maxElementSize.
  solidMaxSizes?: number[];
  // Element sizes on CAD faces (KOF-394), face a 1-based CAD face index.
  // Absent or empty: no face is meshed finer than its solid.
  faceMaxSizes?: { face: number; max_size: number }[];
  // Bodies marked Shell (Property.discretization === "shell") and the current
  // property table. With these, meshing idealises those bodies' thin walls to a
  // mid-surface shell mesh and stores the MIXED CTRIA3 + CTETRA model, instead of
  // deriving it throwaway inside the solve (#397). Absent/empty ⇒ all-solid mesh.
  shellBodyIds?: number[];
  // Suppressed CAD bodies: meshed with the assembly (Netgen meshes the whole
  // imprinted shape) and then dropped — see dropSuppressedBodies.
  suppressedBodyIds?: number[];
  properties?: Property[];
  // Bodies set to Beam (KOF-552), found before Netgen ran.
  beamBodies?: { body: number; beam: BeamBody; maxSize: number }[];
}
// `sharedFaces`: the faces the body shares through interfaces that join it.
export interface BeamCheckPayload {
  bytes: Uint8Array;
  format: string;
  body: number;
  sharedFaces: number[];
}
export interface BeamBodiesPayload {
  bytes: Uint8Array;
  format: string;
  bodies: { body: number; sharedFaces: number[] }[];
}
// The 2D domain of the 2D bodies (KOF-522): their bases, meshed at the Mesh step's
// sizes — or measured only, to prefill the thickness, at the basis prompt.
export interface PlaneBasisPayload {
  // The current geometry file and its format — reloaded when this worker
  // holds no shape.
  bytes: Uint8Array;
  format: string;
  bodies: { body: number; basis: PlaneBasis }[];
  maxElementSize: number;
  minElementSize: number;
  solidMaxSizes?: number[];
  faceMaxSizes?: { face: number; max_size: number }[];
}
// Large deformation (KOF-486): the solids as Neo-Hookean, the loads applied
// over `increments` equal load increments.
export interface LargeDeformation {
  increments: number;
}

// What a model carries whatever its kind: its bodies and their materials.
interface ModelBase {
  /** Optional initial CG budget; absent uses each solver's built-in cap. */
  cgIterationLimit?: number;
  materials: Material[];
  properties: Property[];
}

// The loads of a model, or of one of its load cases.
export type ModelLoads = Pick<VolumeModelData, "loads" | "surfaceLoads">;

// A 3D model's volume (or shell) mesh, supports and loads (KOF-533),
// without its kind: the optimizer's payload shares the input builders.
export interface VolumeModelData extends ModelBase {
  nodes: Node[];
  elements: Element[];
  constraints: Constraint[];
  loads: Load[];
  surfaceLoads?: SurfaceLoad[];
  // A temperature change; absent: none. Only the solid path applies one.
  temperature?: TemperatureLoad | null;
  // The bodies' weight and inertia; absent: none. Only an all-solid model,
  // with or without couplings, takes it.
  acceleration?: BodyAcceleration | null;
  elementOrder?: number;
  // Tie (connector) conditions: each welds the nodes of two picked surfaces so
  // parts that touch without a shared face are joined (#359). Absent/empty =
  // no ties, and the mesh reaches the solver untouched.
  tieGroups?: TieDefinition[];
  // Surface-to-point couplings (KOF-208): each idealises a picked surface to one
  // reference point, either distributing (RBE3) or kinematic (RBE2). A model
  // carrying any of these solves through the COUPLED assembler, whether or not
  // it has shells. Absent/empty = no couplings, and the routing is unchanged.
  couplings?: CouplingDefinition[];
  // Where a beam region meets a solid region (KOF-550). Absent/empty: no
  // beam joins a solid.
  beamJoints?: BeamJoint[];
  // Frictionless contacts between picked surfaces (KOF-485): solved on the
  // all-solid path with linear elements only (routeSolve refuses the rest).
  // Absent/empty = no contact.
  contacts?: ContactDefinition[];
  // Absent or null: off.
  generalContact?: GeneralContactSetting | null;
  // Large deformation; absent or null: the linear solve. Only the solid path
  // solves it (routeSolve refuses the rest).
  largeDeformation?: LargeDeformation | null;
  // Surface mesh + per-triangle CAD face id (from meshing / the analysis file):
  // needed to detect thin-walled bodies and idealise them as shells (auto-shell).
  surfaceTriangles?: [number, number, number][] | null;
  surfaceFaceIds?: number[] | null;
}

export interface VolumeSolveModel extends VolumeModelData {
  kind: "volume";
}

// A 2D model (KOF-522, KOF-533): its plane holds the mesh, the element order,
// the supports and the loads, mapped to the section's edges. The rest is what
// the user can set on any model and the plane solve does not apply; it goes
// along for routeSolve to refuse by name.
export interface PlaneSolveModel extends ModelBase {
  kind: "plane";
  plane: PlaneSolveInput;
  temperature?: TemperatureLoad | null;
  acceleration?: BodyAcceleration | null;
  tieGroups?: TieDefinition[];
  couplings?: CouplingDefinition[];
  contacts?: ContactDefinition[];
  generalContact?: GeneralContactSetting | null;
  largeDeformation?: LargeDeformation | null;
}

// The model a solve (or a topology optimization) works on — everything in the
// solve request except the choice of solver. Readers narrow on `kind`.
export type SolveModel = VolumeSolveModel | PlaneSolveModel;

// A model reaches the worker in a message: one of no known kind is refused,
// not solved as either. `what` names the step that refuses it.
export function unknownSolveModelKind(what: string, model: never): never {
  throw new Error(
    `${what}: a solve model has kind "volume" or "plane"; this one has the fields ${JSON.stringify(Object.keys(model))}`,
  );
}

interface SolveRequest {
  // CG preconditioner; null = first the model runs (solverChoice).
  solverMethod: Preconditioner | null;
  // The load cases to solve (KOF-685), in place of the model's own loads,
  // which are the first one's. The answer then holds `cases`, a result each.
  loadCases?: CaseLoads[];
}

// What a load case has of its own.
export interface CaseLoads extends ModelLoads {
  // A 2D model's plane solve input under this case.
  plane?: PlaneSolveInput;
}

export type VolumeSolvePayload = VolumeSolveModel & SolveRequest;
export type PlaneSolvePayload = PlaneSolveModel & SolveRequest;
export type SolvePayload = VolumeSolvePayload | PlaneSolvePayload;

// Topology-optimization request: the same model the static solve takes (mesh +
// materials + BCs/loads + ties/couplings) plus the TO settings block. The design
// domain follows the element mix — all-solid, all-shell, or coupled shell/solid
// (KOF-237) — or is a 2D model's triangles (KOF-611). Couplings join the
// coupled design domain exactly as they do for the solve; a tie is refused in
// every domain (routeTopOpt). Element order applies to a 2D model only; the 3D
// domains take linear tets and DKT facets.
// One load case of an optimization and its weight (> 0) in the mean
// compliance that minimum compliance minimizes.
export interface TopOptLoadCase extends CaseLoads {
  weight: number;
  surfaceLoads: SurfaceLoad[];
}

export interface LoadPathCheckPayload extends TopOptPayload {
  // One per design element.
  density: Float64Array;
}

export interface TopOptPayload {
  nodes: Node[];
  elements: Element[];
  materials: Material[];
  properties: Property[];
  constraints: Constraint[];
  loads: Load[];
  surfaceLoads?: SurfaceLoad[];
  tieGroups?: TieDefinition[];
  couplings?: CouplingDefinition[];
  // Contacts; the optimizer refuses them, and contact between all bodies.
  contacts?: ContactDefinition[];
  generalContact?: GeneralContactSetting | null;
  // A temperature change; the optimizer refuses one.
  temperature?: TemperatureLoad | null;
  // Weight and inertia; the optimizer, whose part gets lighter, refuses them.
  acceleration?: BodyAcceleration | null;
  // Large deformation; the optimizer, which is linear, refuses it.
  largeDeformation?: LargeDeformation | null;
  // A 2D model's plane solve input (planeSolveInput), whose triangles are the
  // design domain (KOF-611); absent for a 3D model.
  plane?: PlaneSolveInput;
  // Every load case of a model with several (KOF-685), read in place of
  // `loads`, `surfaceLoads` and `plane` (lib/solve/topOptCases).
  loadCases?: TopOptLoadCase[];
  settings: TopOptSettings;
}

// The worker's { id, stageProgress } message for the progress card (KOF-540).
export type StageProgress =
  | { stage: "meshing"; step: number; steps: number }
  | { stage: "assembling" }
  | { stage: "preconditioner" }
  | {
      stage: "iterating";
      iteration: number;
      relativeResidual: number;
      tolerance: number;
    };
