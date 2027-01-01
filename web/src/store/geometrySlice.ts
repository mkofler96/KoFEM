// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Geometry slice: FEM nodes/elements, the imported CAD geometry (tessellation
// + retained source bytes), and the meshing pipeline state.

import {
  NOTHING_WAITS,
  nextReferenceNodeId,
  restoreWaiting,
} from "../lib/waitingGroups";
import { groupsAfterEdit } from "../lib/editGroups";
import { current } from "immer";
import { validGroupName } from "./boundaryGroups";
import type { ModelState, SliceCreator } from "./modelStore";
import { rebuildShownLoads } from "./boundaryRebuild";
import { resetLoadCases } from "../lib/loadCases";
import { invalidateDesign, invalidateResults } from "./invalidateResults";
import { addSelection, noHiddenBoundary } from "./viewSlice";
import { carryGroupsToMesh, remeshNotice } from "../lib/remeshGroups";
import { modelShellRim } from "../lib/shellRim";
import {
  isPlaneDiscretization,
  planeMeshModel,
  type BodyPlaneBasis,
  type PlaneDiscretization,
} from "../lib/planeModel";
import type { PlaneBasis, PlaneBasisMesh, PlaneFrame } from "../lib/planeBasis";
import type { PlaneEdge } from "../lib/planeLoads";
import { freeBeamEndFaceNodes, type BeamBody } from "../lib/beamBodies";
import { placeReferenceOnBeam } from "../lib/beamReference";
import {
  faceSizesMatch,
  removeFaceRefinement,
  saveFaceRefinement,
} from "../lib/faceSizes";
import { tr } from "../i18n/useLocale";
import { parseStored } from "../i18n/numbers";
import { meshMessages } from "../i18n/messages/mesh";
import { editEveryView } from "./plotView";
import {
  bodyGroupOf,
  nextBodyNumber,
  propertiesAfterEdit,
  roleOf,
  solidName,
  type OptimizationRole,
} from "../lib/regions";
import {
  DEFAULT_MAX_ELEMENT_SIZE,
  DEFAULT_MIN_ELEMENT_SIZE,
  suggestElementSizes,
} from "../lib/meshSizing";
import type { MeshOverlap, ShellRoute } from "../wasm/pkg/kofem_wasm";
import { shellFaceNodes, type MidSurfaceLinks } from "../lib/cadShell";
import type { CadFaceProperties } from "../lib/cadFaceProperties";
import type { GeometryEdit } from "../lib/geometryEdits";
import {
  detectInterfaces,
  INTERFACE_TYPES,
  interfaceMismatchMessage,
  removedAfterMesh,
  isInternalInterface,
  type BodyInterface,
  type InterfaceType,
} from "../lib/interfaces";
import { rebuildConstraints } from "./boundaryRebuild";

export interface Node {
  id: number;
  x: number;
  y: number;
  z: number;
}

// Solid elements from the OCCT → Netgen meshing pipeline: tetrahedra
// (CTETRA) and hexahedra (CHEXA). CTRIA3 is a 3-node Kirchhoff shell triangle
// (DKT bending + OPT drilling membrane, 6 DOF/node) solved by the Rust shell solve;
// shell models currently enter the app via saved analyses (.vtu), not the
// meshing pipeline. CPLANE3 is a 3-node triangle of a 2D model (KOF-522),
// two in-plane DOFs per node, solved by the Rust plane solve. CBEAM is a
// two-node beam element on a Beam body's axis (KOF-552).
export type ElementType = "CTETRA" | "CHEXA" | "CTRIA3" | "CPLANE3" | "CBEAM";

// Body → material mapping (#317/#353). One property per body of the imported
// assembly: the property id is the 1-based body (CAD solid) index — the same
// index Netgen assigns the body's tets as their mesh domain, carried on each
// element as `propertyId` — and `materialId` names the material the body is
// made of. The solver resolves every element's material through this mapping.
// For shell (CTRIA3) elements the property additionally carries the shell
// `thickness` (mm) — PSHELL semantics: thickness is a section property of the
// idealised wall, not a material constant. Required on properties referenced
// by shell elements; meaningless (and absent) on solid bodies.
// How a body is discretised for the solve, chosen per body before meshing.
// "solid" meshes the body as tetrahedra (linear or quadratic per the global
// element order); "shell" idealises thin walls as Kirchhoff shells on the
// mid-surface, retaining solid sections at planar joints. Every body
// starts "solid"; a part that is only partly thin is split into bodies first.
// "planeStrain" and "planeStress" make the body a 2D model (KOF-522): its
// section in a plane (Property.planeBasis), meshed as CPLANE3 triangles.
// "beam": CBEAM elements on a straight region's axis (lib/beamBodies).
export type BodyDiscretization =
  "shell" | "solid" | "beam" | PlaneDiscretization;

// Every body starts solid, so a property whose discretization nobody set is
// a solid body.
export function isSolidBody(
  property: Pick<Property, "discretization">,
): boolean {
  return (
    property.discretization === undefined || property.discretization === "solid"
  );
}

export interface Property {
  id: number;
  materialId: number;
  thickness?: number;
  discretization?: BodyDiscretization;
  // A suppressed CAD body is treated as deleted — not drawn, not meshed, not
  // analysed — but keeps its place, material and settings, so un-suppressing
  // brings it back exactly as it was. Takes effect in the mesh at the next mesh.
  suppressed?: boolean;
  // Set only on the PSHELL properties the mesh-time shell idealisation derives:
  // the id of the CAD body whose thin walls they replace. Absent on the CAD
  // bodies themselves, whose own id already is the body id. The geometry view
  // needs it because a derived PSHELL has no tessellation of its own.
  sourceBodyId?: number;
  // CAD solids only (KOF-257, lib/regions). The body this solid is a region
  // of; absent, the solid is a body of its own. A body split keeps the pieces
  // in their body; promoting a region gives it a new number.
  body?: number;
  // The region's max element size in mm, as typed; absent or blank meshes it at
  // the global size. Validated when meshing starts.
  maxElementSize?: string;
  // What topology optimization may do with the region; absent is "design".
  optimizationRole?: OptimizationRole;
  // A 2D body's basis, as measured when it was set (lib/planeModel), and its
  // thickness (plane stress) or depth (plane strain) in mm, as typed;
  // validated when meshing starts. Absent on every other body.
  planeBasis?: BodyPlaneBasis;
  planeThickness?: string;
  // The element type the current mesh was made with, once the user has set
  // another: only a re-mesh makes the mesh the model again (KOF-665). Absent
  // while the mesh, if any, has the body as `discretization` says.
  meshedAs?: BodyDiscretization;
  // Set by the mesh: absent until a mesh made the body a beam.
  beamBody?: BeamBody;
  // Set on a body the mesh contained but the body table did not (meshing split
  // a domain of an imported part, KOF-413), and on one whose material a host
  // does not know (lib/hostMaterials). Its materialId is only the offer of
  // the first material: nobody chose it, so the solve waits until the user
  // picks a material or keeps the offered one (confirmBodyMaterial).
  materialUnconfirmed?: true;
}

// A property the user owns: one CAD body of the imported file. Everything else
// in `properties` is a section property the mesh derived from such a body — one
// PSHELL per wall thickness — which is part of the discretisation, not a body.
// The Bodies list, the shell-body selection and thin-wall detection all speak
// in CAD bodies; only the solver and the mesh see the derived properties.
export function isCadBody(prop: Property): boolean {
  return prop.sourceBodyId === undefined;
}

// Where the current mesh and the bodies' suppression disagree: bodies
// suppressed after the mesh was made (still in it), and bodies restored after
// it (left out of it). Either way the mesh is not the model, and solving it
// would silently analyse the wrong assembly — it must be re-meshed first.
export function suppressionMismatch(
  properties: Property[],
  meshSuppressedIds: number[],
  hasMesh: boolean,
): { stillMeshed: number[]; missing: number[] } {
  if (!hasMesh) return { stillMeshed: [], missing: [] };
  const bodies = properties.filter(isCadBody);
  const now = new Set(bodies.filter((p) => p.suppressed).map((p) => p.id));
  const atMesh = new Set(meshSuppressedIds);
  return {
    stillMeshed: [...now].filter((id) => !atMesh.has(id)).sort((a, b) => a - b),
    missing: bodies
      .filter((p) => atMesh.has(p.id) && !now.has(p.id))
      .map((p) => p.id),
  };
}

// The bodies whose material nobody has chosen yet (Property.materialUnconfirmed).
// A suppressed body is not in the model, so it needs none.
export function unconfirmedMaterialBodies(properties: Property[]): number[] {
  return properties
    .filter((p) => p.materialUnconfirmed && !p.suppressed)
    .map((p) => p.id)
    .sort((a, b) => a - b);
}

// The pre-flight line for bodies whose material is not confirmed, or null.
export function unconfirmedMaterialMessage(ids: number[]): string | null {
  if (ids.length === 0) return null;
  return tr(meshMessages).unconfirmedMaterial(ids.length, ids.join(", "));
}

// The pre-flight line for a mesh that disagrees with the suppression, or null.
export function suppressionMismatchMessage(
  m: {
    stillMeshed: number[];
    missing: number[];
  },
  properties: Property[],
): string | null {
  const bodies = (ids: number[]) =>
    ids.map((id) => solidName(properties, id)).join(", ");
  const text = tr(meshMessages);
  if (m.stillMeshed.length > 0)
    return text.suppressedStillMeshed(bodies(m.stillMeshed));
  if (m.missing.length > 0) return text.restoredNotMeshed(bodies(m.missing));
  return null;
}

// Why the current mesh is not the model, or null when it is (or there is
// none): a body suppressed or restored after meshing, or an interface removed
// after meshing (KOF-541). Solving such a mesh would analyse
// another assembly, so the solve, the optimization and the tree's mesh row
// all ask here.
export function meshStaleMessage(s: {
  nodes: unknown[];
  properties: Property[];
  meshSuppressedIds: number[];
  interfaces: BodyInterface[] | null;
  meshRemovedInterfaceIds: number[];
}): string | null {
  const hasMesh = s.nodes.length > 0;
  return (
    suppressionMismatchMessage(
      suppressionMismatch(s.properties, s.meshSuppressedIds, hasMesh),
      s.properties,
    ) ??
    interfaceMismatchMessage(
      removedAfterMesh(s.interfaces, s.meshRemovedInterfaceIds, hasMesh),
      s.properties,
    ) ??
    elementTypeMessage(s.properties, hasMesh)
  );
}

// The bodies whose element type the user changed after meshing. A suppressed
// body is not in the model, whatever it was meshed as.
function elementTypeMessage(
  properties: Property[],
  hasMesh: boolean,
): string | null {
  const changed = properties.filter(
    (p) => p.meshedAs !== undefined && !p.suppressed,
  );
  if (!hasMesh || changed.length === 0) return null;
  return tr(meshMessages).elementTypeChanged(
    changed.map((p) => solidName(properties, p.id)).join(", "),
  );
}

// What a mesh is made of: tetrahedra (and hexahedra) only, shell triangles
// only, or both — a model with some bodies idealised as shells.
// A 2D model's mesh is its CPLANE3 triangles alone ("plane").
export type MeshKind = "volume" | "shell" | "mixed" | "plane";

export function meshKind(elements: { type: ElementType }[]): MeshKind {
  if (elements.length > 0 && elements[0].type === "CPLANE3") return "plane";
  let shell = false;
  let solid = false;
  for (const e of elements) {
    if (e.type === "CTRIA3") shell = true;
    else solid = true;
    if (shell && solid) return "mixed";
  }
  return shell ? "shell" : "volume";
}

// Element size on selected CAD faces (KOF-394), as typed: Netgen meshes the
// faces at `size` and grades out to the body size. Face ids are 1-based CAD
// face indices of the current geometry.
export interface FaceSize {
  faceIds: number[];
  size: string;
}

// The element sizes a mesh was made with, in mm.
export interface MeshSizes {
  max: number;
  min: number;
  // The regions meshed at a size of their own, by solid id.
  regions: Record<number, number>;
  // The CAD faces meshed at a size of their own, by face id.
  faces: Record<number, number>;
}

// Whether the sizes typed in the mesh settings differ from the ones the current
// mesh was made with — the mesh then no longer shows what the settings say, and
// Regenerate applies them. False without a mesh or when its sizes are unknown
// (an analysis file that does not record them). Text that is not a number
// counts as changed: meshing rejects it with its own message.
export function meshSizesChanged(
  meshSizes: MeshSizes | null,
  maxElementSize: string,
  minElementSize: string,
  properties: Property[],
  faceSizes: FaceSize[],
): boolean {
  if (!meshSizes) return false;
  if (
    parseStored(maxElementSize) !== meshSizes.max ||
    parseStored(minElementSize) !== meshSizes.min ||
    !faceSizesMatch(faceSizes, meshSizes.faces)
  )
    return true;
  const typed = new Map<number, number>();
  for (const p of properties.filter(isCadBody)) {
    const raw = p.maxElementSize?.trim();
    if (raw !== undefined && raw !== "") typed.set(p.id, parseStored(raw));
  }
  const meshed = Object.entries(meshSizes.regions);
  return (
    typed.size !== meshed.length ||
    meshed.some(([id, size]) => typed.get(Number(id)) !== size)
  );
}

// Start the mesh settings at the sizes a new geometry suggests (KOF-222): a
// 1 mm cube and a 2 m weldment need element sizes three orders of magnitude
// apart, so the previous part's numbers are never right. A geometry the
// estimate cannot measure keeps the sizes it had.
export function suggestSizes(
  s: ModelState,
  tessellation: StepTessellation | null,
): void {
  const suggestion = tessellation
    ? suggestElementSizes(tessellation.points, tessellation.triangles)
    : null;
  if (!suggestion) return;
  s.maxElementSize = suggestion.max;
  s.minElementSize = suggestion.min;
}

// The section properties the mesh derived from `bodyId`, in id order.
export function shellSectionsOf(
  properties: Property[],
  bodyId: number,
): Property[] {
  return properties.filter((p) => p.sourceBodyId === bodyId);
}

export interface Element {
  id: number;
  type: ElementType;
  nodeIds: number[];
  propertyId: number;
}

// CAD geometry source format. The import pipeline reads STEP and IGES into the
// same OCCT shape, but a re-mesh reloads the file (the worker is torn down after
// each mesh), so the reader needs to know which format the retained bytes are.
export type GeometryFormat = "step" | "iges";

// The faces of a file that bound no closed solid, and where they do not meet
// (KOF-669).
export interface OpenSurface {
  // The open edges as line segments: xyz of both ends, in mm.
  edges: number[];
  // How far apart the faces are where they do not meet, in mm. 0 when no edge
  // is open, null when the opening is a missing face.
  gap: number | null;
  // The faces' display triangles (xyz of three corners each) when the file
  // also holds closed bodies: the tessellation and the mesh are then of those
  // alone. Empty when the whole part is open; its faces are the tessellation.
  leftOut: number[];
}

export interface StepTessellation {
  points: [number, number, number][];
  triangles: [number, number, number][];
  // 1-based body (CAD solid) index of each triangle, aligned with `triangles`
  // (issue #353) — lets the geometry view colour, highlight and hide each body.
  // Absent on analyses saved before per-body colours; the viewer then treats
  // every triangle as body 1.
  bodyIds?: number[];
  // 1-based CAD face id of each triangle, aligned with `triangles` — the ids the
  // split tool picks and the engine's split_geometry takes, numbered like the
  // mesh's surfaceFaceIds. Absent on analyses saved before the split tool: such
  // a tessellation draws fine but its faces cannot be picked for a split.
  faceIds?: number[];
  // Set when some faces bound no closed solid, null when all do. Absent on
  // analyses saved before KOF-669; the engine then refuses the mesh.
  openSurface?: OpenSurface | null;
}

// The 1-based body of triangle `t` of the tessellation: one accessor for the
// one rule a tessellation saved without bodyIds follows.
export function bodyOfTriangle(surface: StepTessellation, t: number): number {
  // eslint-disable-next-line kofem/no-silent-fallback -- bodyIds is absent on analyses saved before per-body colours; StepTessellation documents body 1 for the whole tessellation in that case
  return surface.bodyIds?.[t] ?? 1;
}

// A geometry the split tool can return to: the file, its view, and the body
// table that went with it (a body split renumbers the bodies).
export interface GeometryVersion {
  stepBytes: Uint8Array;
  geometryFormat: GeometryFormat;
  stepSurface: StepTessellation;
  cadFaces: CadFaceProperties[];
  properties: Property[];
  interfaces: BodyInterface[] | null;
  faceSizes: FaceSize[];
}

// How the split tool cuts: imprint the plane on the picked faces (the part stays
// one body, the faces become several), or cut the bodies themselves in two.
export type SplitMode = "faces" | "bodies";

// What the 2D mesh is a section of (KOF-522): the bodies, their plane, and
// the section's boundary edges on the CAD faces they lie on. The mesh's nodes
// and elements are numbered from 0, so an edge's node ids are vertex indices
// too.
export interface PlaneMesh {
  bodyIds: number[];
  // The basis each body was meshed on, by the index of bodyIds: a basis
  // changed since needs a new mesh.
  bases: PlaneBasis[];
  frame: PlaneFrame;
  edges: PlaneEdge[];
  // The point of its CAD edge each mesh edge on one takes its quadratic
  // midpoint at, so the triangles follow a curved edge (KOF-635).
  edgeMidpoints: PlaneEdgeMidpoint[];
}

export interface PlaneEdgeMidpoint {
  a: number;
  b: number;
  point: [number, number, number];
}

export interface VolMesh {
  points: [number, number, number][];
  edges: [number, number][];
}

export interface GeometrySlice {
  nodes: Node[];
  elements: Element[];
  properties: Property[];
  // The name the user knows the model by: the imported CAD file's, an
  // example's title or a saved analysis's. Downloads start with it.
  modelName: string;
  stepSurface: StepTessellation | null;
  // Raw bytes of the imported STEP file, retained so the geometry can be
  // reloaded into the mesher for a re-mesh. The worker is torn down after every
  // mesh (restartWorker), discarding the OCCT shape it held, so re-meshing must
  // re-supply the original file. Not persisted in saved analyses (no STEP there).
  stepBytes: Uint8Array | null;
  // Format of the retained stepBytes — selects the OCCT reader on re-mesh.
  geometryFormat: GeometryFormat;
  // What each CAD face of stepBytes is (lib/cadFaceProperties), by face id − 1.
  cadFaces: CadFaceProperties[] | null;
  volMesh: VolMesh | null;
  // Netgen surface element vertex indices (0-based, same node IDs as the volume
  // mesh) and their OCC face indices (1-based).  Both arrays have one entry per
  // surface triangle and are in Netgen surface-element order — NOT in the order
  // produced by the frontend's tet boundary extraction.  MeshScene builds a
  // sorted-vertex-key lookup to match them to tet boundary triangles correctly.
  surfaceTriangles: [number, number, number][] | null;
  surfaceFaceIds: number[] | null;
  // The links of a Shell body's CAD mid-surface (lib/cadShell, KOF-498): each
  // facet's top and bottom CAD face, each rim edge's side face. null when no
  // Shell body took the CAD path.
  midSurfaceLinks: MidSurfaceLinks | null;
  // How the mesh meshed each body marked Shell: the CAD path, or the
  // mesh-based one and why (empty without Shell bodies).
  shellRoutes: ShellRoute[];
  stepImportError: string | null;
  // The body-to-body interfaces of the geometry (lib/interfaces), detected
  // whenever the geometry changes; each carries the user's interface type.
  // null when the geometry cannot tell (a tessellation saved without face ids).
  interfaces: BodyInterface[] | null;
  // Geometry edits (the split tool), newest last — each entry is the geometry
  // as it was BEFORE that edit, so undo pops one. Cleared by an import or a
  // loaded analysis, which start a new geometry history.
  geometryHistory: GeometryVersion[];
  // What was done to the CAD file to get the geometry. An analysis is saved
  // with them, so that it finds its faces on the file again
  // (lib/geometryEdits).
  geometryEdits: GeometryEdit[];
  // Split-tool face picking: while on, a click on the geometry view toggles a
  // CAD face in `splitFaceIds` (the faces the next split cuts). Transient.
  splitPicking: boolean;
  splitFaceIds: number[];
  // The cut the split tool would make right now (`axis = position`, axis 0–2),
  // drawn as a plane in the geometry view while the tool is open. Transient.
  splitDraft: { axis: 0 | 1 | 2; position: number } | null;
  // Why the last split failed. In the store, not the panel: a split answers
  // after an await, and its error must still reach the user when they closed
  // the tool or left the Geometry step meanwhile.
  splitError: string | null;
  // What the last mesh did with the existing supports/loads/ties: which it
  // carried over on their CAD faces and which the user has to pick again.
  // Null when the mesh had nothing to carry. Shown by the mesh panel.
  remeshNotice: string | null;
  // Where the last mesh attempt found the surface overlapping itself. Drawn in
  // the viewport and offered for repair by the mesh panel; empty otherwise.
  meshOverlaps: MeshOverlap[];
  // The CAD bodies that were suppressed when the current mesh was made — and
  // so are missing from it. Compared with the bodies' suppression now to tell
  // whether the mesh still matches the model (suppressionMismatch).
  meshSuppressedIds: number[];
  // The interfaces that were removed when the current mesh was made — and so
  // are open in it, each body on its own nodes there (KOF-541). Compared with
  // the interfaces now to tell whether the mesh still matches the model
  // (lib/interfaces interfaceMeshMismatch).
  meshRemovedInterfaceIds: number[];
  // The element sizes in the mesh settings, held as typed text: a 1 mm part
  // needs 0.1 mm elements and a 2 m weldment 80 mm ones, so there is no range
  // to clamp typing to (KOF-222). Validated when meshing starts. A new geometry
  // starts them at its own suggestion (lib/meshSizing).
  maxElementSize: string;
  minElementSize: string;
  // The sizes the current mesh was made with, to tell when the settings have
  // moved on (meshSizesChanged). Null without a mesh, and for a mesh opened
  // from an analysis file that does not record them.
  meshSizes: MeshSizes | null;
  // Element sizes on selected CAD faces (KOF-394). Saved with the analysis;
  // dropped with the geometry they number the faces of.
  faceSizes: FaceSize[];
  // Face-size picking in the Mesh step: while on, a click on the geometry
  // view toggles a CAD face in `faceSizePickIds`. Transient.
  faceSizePicking: boolean;
  faceSizePickIds: number[];
  // Body picking for a new body refinement (KOF-560): while on, a click on
  // the geometry view picks the clicked body as `bodySizePickId`, replacing
  // the one picked before. Transient.
  bodySizePicking: boolean;
  bodySizePickId: number | null;
  // Set while the mesh is a 2D model's (applyPlaneMesh); null otherwise.
  planeMesh: PlaneMesh | null;

  addNode(node: Node): void;
  addElement(el: Element): void;
  addProperty(prop: Property): void;
  // Rebuild the body list after a CAD import: one property per body, all
  // defaulting to the first material (#353). Assignments are per-import —
  // body indices from different files don't correspond. Every body starts
  // Solid; Shell is the user's choice per body.
  setBodies(count: number): void;
  assignBodyMaterial(propertyId: number, materialId: number): void;
  // Keep the material a body was offered when the mesh added it (KOF-413).
  confirmBodyMaterial(propertyId: number): void;
  // Leave the body the material it is offered, for the user to choose one: a
  // host did not know it (lib/hostMaterials).
  leaveBodyMaterialOpen(propertyId: number): void;
  setBodySuppressed(propertyId: number, suppressed: boolean): void;
  // Leaving the 2D types drops the body's basis and thickness.
  setBodyDiscretization(propertyId: number, disc: BodyDiscretization): void;
  // Set a 2D body's basis; the thickness becomes the measured depth, or
  // empty when the body is no prism along the plane's normal.
  setBodyPlaneBasis(propertyId: number, basis: BodyPlaneBasis): void;
  setBodyPlaneThickness(propertyId: number, thickness: string): void;
  setRegionMaxElementSize(propertyId: number, size: string): void;
  setRegionOptimizationRole(propertyId: number, role: OptimizationRole): void;
  // Make a region of a body with several regions a body of its own: its cut
  // then becomes an interface between two bodies.
  promoteRegion(propertyId: number): void;
  setInterfaceType(interfaceId: number, type: InterfaceType): void;
  // Stop joining the interface's bodies across its faces, for good (KOF-541).
  // Takes effect in the mesh at the next mesh.
  removeInterface(interfaceId: number): void;
  // Give the interface the user's name (KOF-627). Throws on a blank name
  // (validGroupName) or an unknown interface.
  renameInterface(interfaceId: number, name: string): void;
  setStepSurface(tessellation: StepTessellation | null): void;
  setStepBytes(bytes: Uint8Array, cadFaces: CadFaceProperties[]): void;
  setModelName(name: string): void;
  setGeometryFormat(format: GeometryFormat): void;
  setVolMesh(mesh: VolMesh | null): void;
  setSurfaceFaceIds(ids: number[] | null): void;
  setMaxElementSize(size: string): void;
  setMinElementSize(size: string): void;
  // Pick faces for a refinement (KOF-517), starting from `faceIds` (the faces
  // of the refinement being edited, or none for a new one).
  startFaceSizePicking(faceIds: number[]): void;
  // End the picking and drop the faces picked so far.
  stopFaceSizePicking(): void;
  toggleFaceSizePick(faceId: number): void;
  startBodySizePicking(): void;
  stopBodySizePicking(): void;
  pickBodySize(bodyId: number): void;
  // Give the picked faces the element size `size`, as a new refinement (`key`
  // null) or in place of the refinement `key` names, and end the picking.
  saveFaceRefinement(key: number | null, size: string): void;
  deleteFaceRefinement(key: number): void;
  setStepImportError(msg: string | null): void;
  // Replace the geometry with the result of an edit (a split): the new file and
  // its tessellation. The mesh, groups and results of the old geometry are
  // dropped — they no longer describe it. The body table survives when the body
  // count is unchanged (a face split); a body split renumbers the bodies and
  // rebuilds it as an import would.
  applyGeometryEdit(
    edit: GeometryEdit,
    bytes: Uint8Array,
    cadFaces: CadFaceProperties[],
    tessellation: StepTessellation,
    bodyCount: number,
    // For an edit that knows where each new body came from (a split, a
    // Boolean, a hinge repair): entry j is the old id of new solid j+1, whose
    // settings it inherits.
    bodySources?: number[],
    // What the pieces of one solid become: regions of its body (a body split —
    // they stay connected at the cut), or bodies of their own (a hinge repair
    // that separates them).
    piecesAs?: "regions" | "bodies",
    // For an edit that knows which faces it left unchanged (a split): entry j
    // is the old id of new face j+1, or 0. The supports, loads and
    // connections on those faces are kept (lib/editGroups).
    faceSources?: number[],
  ): void;
  undoGeometryEdit(): void;
  setSplitPicking(on: boolean): void;
  toggleSplitFace(faceId: number): void;
  clearSplitFaces(): void;
  setSplitDraft(draft: { axis: 0 | 1 | 2; position: number } | null): void;
  setSplitError(message: string | null): void;
  setRemeshNotice(notice: string | null): void;
  setMeshOverlaps(overlaps: MeshOverlap[]): void;
  applyMeshResult(
    nodes: Node[],
    elements: Element[],
    // The element sizes the mesh request used.
    meshSizes: MeshSizes,
    surfaceTriangles?: [number, number, number][] | null,
    surfaceFaceIds?: number[] | null,
    // Property table returned by a mesh that idealised thin walls as shells
    // (#397): the solid bodies' own properties plus one PSHELL per distinct wall
    // thickness. Absent for a mesh that derived nothing from the bodies: the
    // table is then the CAD bodies alone (withoutMeshDerivations).
    properties?: Property[] | null,
    // The bodies the mesh request left out as suppressed.
    meshSuppressedIds?: number[],
    // The Shell bodies' routes and, on the CAD path, the mid-surface links.
    // Absent for a mesh without Shell bodies, which clears both.
    shell?: {
      midSurfaceLinks: MidSurfaceLinks | null;
      shellRoutes: ShellRoute[];
    },
    // The interfaces the mesh opened (lib/interfaceSplit).
    meshRemovedInterfaceIds?: number[],
  ): void;
  // Make the 2D mesh of the 2D bodies (lib/planeBasis) the model's mesh, each
  // triangle on its body, carrying the groups on CAD faces over to the
  // section's edges on them.
  applyPlaneMesh(mesh: PlaneBasisMesh, meshSizes: MeshSizes): void;
}

// One property per body, all made of the first material — the body table of a
// freshly loaded geometry (#353). A surface-only geometry reports 0 bodies;
// keep one property so the material UI stays functional (meshing fails loudly on
// its own).
function freshBodies(s: ModelState, count: number): Property[] {
  const mat = s.materials[0];
  if (!mat) throw new Error("Cannot list bodies: the model has no materials");
  return Array.from({ length: Math.max(1, count) }, (_, i) => ({
    id: i + 1,
    materialId: mat.id,
    discretization: "solid" as BodyDiscretization,
  }));
}

// A model built without a CAD import (a test or a script driving the store)
// has no body table from an import and nobody to ask: its bodies take the
// first material, as a fresh import's do.
function defaultBodiesOfModelWithoutImport(
  properties: Property[],
  bodyIds: number[],
  materialId: number,
): void {
  for (const id of bodyIds) properties.push({ id, materialId });
}

// The remesh-notice sentence for bodies the mesh added to an imported part.
function newBodiesNotice(ids: number[]): string {
  return tr(meshMessages).newBodies(ids.length, ids.join(", "));
}

// Everything built ON the geometry — mesh, groups, results, transient body view
// state — which a new or edited geometry invalidates.
function dropAnalysis(s: ModelState): void {
  s.volMesh = null;
  s.viewRepr = "geometry";
  s.stepImportError = null;
  s.highlightBodyId = null;
  s.highlightInterfaceId = null;
  s.highlightTreeItem = null;
  s.hiddenBodyIds = [];
  s.hiddenBoundary = noHiddenBoundary();
  s.nodes = [];
  s.elements = [];
  s.meshSuppressedIds = [];
  s.meshRemovedInterfaceIds = [];
  s.meshSizes = null;
  s.surfaceTriangles = null;
  s.surfaceFaceIds = null;
  s.midSurfaceLinks = null;
  s.shellRoutes = [];
  s.planeMesh = null;
  // A basis face or cut plane being placed belongs to the geometry that is gone.
  s.planeBasisPick = null;
  s.planeCutDraft = null;
  s.bcGroups = [];
  s.loadGroups = [];
  s.tieGroups = [];
  s.contactGroups = [];
  s.couplingGroups = [];
  s.waitingGroups = NOTHING_WAITS;
  s.constraints = [];
  s.loads = [];
  s.surfaceLoads = [];
  resetLoadCases(s);
  s.nextBcGroupId = 1;
  s.nextLoadGroupId = 1;
  s.nextTieGroupId = 1;
  s.nextContactGroupId = 1;
  s.nextCouplingGroupId = 1;
  s.nextFaceEntryId = 1;
  invalidateResults(s);
  // The study's levels were meshes of the geometry that is gone.
  s.refinementStudy = null;
  // New or edited geometry renumbers the CAD faces the probes are on.
  editEveryView(s, (view) => {
    view.probes = [];
  });
  s.probing = false;
  s.splitPicking = false;
  s.splitFaceIds = [];
  s.splitError = null;
  // Face sizes name faces of the geometry that is gone.
  s.faceSizes = [];
  s.faceSizePicking = false;
  s.faceSizePickIds = [];
  // The bodies are renumbered with the geometry.
  s.bodySizePicking = false;
  s.bodySizePickId = null;
  s.remeshNotice = null;
  s.meshOverlaps = [];
  // A pick session picks on the mesh that is now gone — and an edit can land
  // while one is open on the Constraints step (a split answers after an
  // await), whose BC/load sections then unmount and could no longer end it.
  s.selectedFace = null;
  s.pendingFaces = [];
  s.pickMode = null;
  s.pickTargetGroupId = null;
  s.pickTieSide = "a";
  s.tieDraft = { a: [], b: [] };
  s.couplingDraft = null;
}

export const createGeometrySlice: SliceCreator<GeometrySlice> = (set) => ({
  nodes: [],
  elements: [],
  properties: [{ id: 1, materialId: 1 }],
  modelName: "",
  stepSurface: null,
  stepBytes: null,
  geometryFormat: "step",
  cadFaces: null,
  volMesh: null,
  surfaceTriangles: null,
  surfaceFaceIds: null,
  midSurfaceLinks: null,
  shellRoutes: [],
  stepImportError: null,
  interfaces: [],
  geometryHistory: [],
  geometryEdits: [],
  splitPicking: false,
  splitFaceIds: [],
  splitDraft: null,
  splitError: null,
  remeshNotice: null,
  meshOverlaps: [],
  meshSuppressedIds: [],
  meshRemovedInterfaceIds: [],
  maxElementSize: String(DEFAULT_MAX_ELEMENT_SIZE),
  minElementSize: String(DEFAULT_MIN_ELEMENT_SIZE),
  meshSizes: null,
  faceSizes: [],
  faceSizePicking: false,
  faceSizePickIds: [],
  bodySizePicking: false,
  bodySizePickId: null,
  planeMesh: null,

  addNode: (node) =>
    set((s) => {
      s.nodes.push(node);
    }),
  addElement: (el) =>
    set((s) => {
      s.elements.push(el);
    }),
  addProperty: (prop) =>
    set((s) => {
      s.properties.push(prop);
    }),
  setBodies: (count) =>
    set((s) => {
      s.properties = freshBodies(s, count);
    }),
  setBodySuppressed: (propertyId, suppressed) =>
    set((s) => {
      const prop = s.properties.find((p) => p.id === propertyId);
      if (!prop || !isCadBody(prop))
        throw new Error(`Cannot suppress: body ${propertyId} does not exist`);
      if (suppressed !== (prop.suppressed === true)) invalidateResults(s);
      if (suppressed) prop.suppressed = true;
      else delete prop.suppressed;
    }),
  setBodyDiscretization: (propertyId, disc) =>
    set((s) => {
      const prop = s.properties.find((p) => p.id === propertyId);
      if (!prop)
        throw new Error(
          `Cannot set element type: body ${propertyId} does not exist`,
        );
      if (disc !== prop.discretization) invalidateResults(s);
      // eslint-disable-next-line kofem/no-silent-fallback -- absent is solid: every body starts solid (Property.discretization)
      const meshed = prop.meshedAs ?? prop.discretization ?? "solid";
      if (s.nodes.length === 0 || disc === meshed) delete prop.meshedAs;
      else prop.meshedAs = meshed;
      prop.discretization = disc;
      if (!isPlaneDiscretization(disc)) {
        delete prop.planeBasis;
        delete prop.planeThickness;
      }
    }),
  setBodyPlaneBasis: (propertyId, basis) =>
    set((s) => {
      const prop = s.properties.find((p) => p.id === propertyId);
      if (!prop || !isPlaneDiscretization(prop.discretization))
        throw new Error(
          `Cannot set a 2D basis: body ${propertyId} is not a 2D body`,
        );
      prop.planeBasis = basis;
      prop.planeThickness = basis.depth === null ? "" : String(basis.depth);
      invalidateResults(s);
    }),
  setBodyPlaneThickness: (propertyId, thickness) =>
    set((s) => {
      const prop = s.properties.find((p) => p.id === propertyId);
      if (!prop || !isPlaneDiscretization(prop.discretization))
        throw new Error(
          `Cannot set a thickness: body ${propertyId} is not a 2D body`,
        );
      if (thickness !== prop.planeThickness) invalidateResults(s);
      prop.planeThickness = thickness;
    }),
  setRegionMaxElementSize: (propertyId, size) =>
    set((s) => {
      const prop = s.properties.find((p) => p.id === propertyId);
      if (!prop || !isCadBody(prop))
        throw new Error(
          `Cannot set the element size: region ${propertyId} does not exist`,
        );
      if (size.trim() === "") delete prop.maxElementSize;
      else prop.maxElementSize = size;
    }),
  setRegionOptimizationRole: (propertyId, role) =>
    set((s) => {
      const prop = s.properties.find((p) => p.id === propertyId);
      if (!prop || !isCadBody(prop))
        throw new Error(
          `Cannot set the optimization role: region ${propertyId} does not exist`,
        );
      // The static solve does not read the role.
      if (role !== roleOf(prop)) invalidateDesign(s);
      if (role === "design") delete prop.optimizationRole;
      else prop.optimizationRole = role;
    }),
  promoteRegion: (propertyId) =>
    set((s) => {
      const group = bodyGroupOf(s.properties, propertyId);
      if (group.regions.length < 2)
        throw new Error(
          `Cannot promote: Body ${group.body} has only one region — it is a body already`,
        );
      const prop = s.properties.find((p) => p.id === propertyId);
      if (!prop)
        throw new Error(`Cannot promote: region ${propertyId} does not exist`);
      prop.body = nextBodyNumber(s.properties);
    }),
  setInterfaceType: (interfaceId, type) =>
    set((s) => {
      const iface = s.interfaces?.find((i) => i.id === interfaceId);
      if (!iface)
        throw new Error(
          `Cannot set interface type: interface ${interfaceId} does not exist`,
        );
      if (!INTERFACE_TYPES.includes(type))
        throw new Error(`Cannot set interface type: unknown type "${type}"`);
      iface.type = type;
    }),
  removeInterface: (interfaceId) =>
    set((s) => {
      const iface = s.interfaces?.find((i) => i.id === interfaceId);
      if (!iface)
        throw new Error(
          `Cannot remove interface: interface ${interfaceId} does not exist`,
        );
      if (iface.removed)
        throw new Error(
          `Cannot remove interface: interface ${interfaceId} is removed already`,
        );
      // The cut between two regions of one body joins them by construction.
      if (isInternalInterface(iface, s.properties))
        throw new Error(
          `Cannot remove interface: interface ${interfaceId} is the cut between two regions of one body`,
        );
      iface.removed = true;
      invalidateResults(s);
      s.highlightInterfaceId = null;
      s.highlightTreeItem = null;
    }),
  // A name is not physics: the mesh and the result stand.
  renameInterface: (interfaceId, name) => {
    const valid = validGroupName(name);
    set((s) => {
      const iface = s.interfaces?.find((i) => i.id === interfaceId);
      if (!iface)
        throw new Error(
          `Cannot rename interface: interface ${interfaceId} does not exist`,
        );
      iface.name = valid;
    });
  },
  assignBodyMaterial: (propertyId, materialId) =>
    set((s) => {
      const prop = s.properties.find((p) => p.id === propertyId);
      if (!prop)
        throw new Error(
          `Cannot assign material: body ${propertyId} does not exist`,
        );
      if (!s.materials.some((m) => m.id === materialId))
        throw new Error(
          `Cannot assign material: material ${materialId} does not exist`,
        );
      if (prop.materialId !== materialId) invalidateResults(s);
      prop.materialId = materialId;
      delete prop.materialUnconfirmed;
      // A shell-idealised body owns no elements after meshing — its walls became
      // PSHELLs, and the solve resolves their material through those. Assigning
      // to the body alone would silently leave the shells on the old material.
      for (const section of s.properties)
        if (section.sourceBodyId === propertyId)
          section.materialId = materialId;
    }),
  confirmBodyMaterial: (propertyId) =>
    set((s) => {
      const prop = s.properties.find((p) => p.id === propertyId);
      if (!prop)
        throw new Error(
          `Cannot confirm material: body ${propertyId} does not exist`,
        );
      delete prop.materialUnconfirmed;
    }),
  leaveBodyMaterialOpen: (propertyId) =>
    set((s) => {
      const prop = s.properties.find((p) => p.id === propertyId);
      if (!prop)
        throw new Error(
          `Cannot leave material open: body ${propertyId} does not exist`,
        );
      prop.materialUnconfirmed = true;
    }),
  setModelName: (name) =>
    set((s) => {
      s.modelName = name;
    }),
  setStepBytes: (bytes, cadFaces) =>
    set((s) => {
      s.stepBytes = bytes;
      s.cadFaces = cadFaces;
    }),
  setGeometryFormat: (format) =>
    set((s) => {
      s.geometryFormat = format;
    }),
  setStepSurface: (tessellation) =>
    set((s) => {
      s.stepSurface = tessellation;
      s.interfaces = detectInterfaces(tessellation);
      // Clearing the geometry also drops the retained STEP bytes — keeping the
      // invariant "no surface ⇒ nothing left to re-mesh from".
      if (!tessellation) {
        s.stepBytes = null;
        s.geometryFormat = "step";
        s.cadFaces = null;
      }
      // New (or cleared) geometry: body ids, the mesh and everything on it no
      // longer apply (issue #353), and the edits of the previous geometry are
      // not this one's to undo.
      dropAnalysis(s);
      s.geometryHistory = [];
      s.geometryEdits = [];
      suggestSizes(s, tessellation);
      if (tessellation) {
        // A new part is a new model: an example's hand check no longer applies.
        s.handCheck = null;
        s.fitViewTrigger++;
        s.hasStarted = true;
        s.mode = "geometry";
        // Next step after an import: the mesh controls.
        s.treeSelection = addSelection("mesh");
      }
    }),
  setVolMesh: (mesh) =>
    set((s) => {
      s.volMesh = mesh;
      if (mesh) s.viewRepr = "surface";
    }),
  setSurfaceFaceIds: (ids) =>
    set((s) => {
      s.surfaceFaceIds = ids;
    }),
  setMaxElementSize: (size) =>
    set((s) => {
      s.maxElementSize = size;
    }),
  setMinElementSize: (size) =>
    set((s) => {
      s.minElementSize = size;
    }),
  startFaceSizePicking: (faceIds) =>
    set((s) => {
      s.faceSizePicking = true;
      s.faceSizePickIds = [...faceIds];
      s.bodySizePicking = false;
      s.bodySizePickId = null;
      s.splitPicking = false;
    }),
  stopFaceSizePicking: () =>
    set((s) => {
      s.faceSizePicking = false;
      s.faceSizePickIds = [];
    }),
  toggleFaceSizePick: (faceId) =>
    set((s) => {
      s.faceSizePickIds = s.faceSizePickIds.includes(faceId)
        ? s.faceSizePickIds.filter((id) => id !== faceId)
        : [...s.faceSizePickIds, faceId];
    }),
  startBodySizePicking: () =>
    set((s) => {
      s.bodySizePicking = true;
      s.bodySizePickId = null;
      s.faceSizePicking = false;
      s.faceSizePickIds = [];
      s.splitPicking = false;
    }),
  stopBodySizePicking: () =>
    set((s) => {
      s.bodySizePicking = false;
      s.bodySizePickId = null;
    }),
  pickBodySize: (bodyId) =>
    set((s) => {
      if (!s.bodySizePicking)
        throw new Error(`Body ${bodyId} picked while no body is being picked`);
      s.bodySizePickId = bodyId;
    }),
  saveFaceRefinement: (key, size) =>
    set((s) => {
      s.faceSizes = saveFaceRefinement(
        s.faceSizes,
        key,
        s.faceSizePickIds,
        size,
      );
      s.faceSizePickIds = [];
      s.faceSizePicking = false;
    }),
  deleteFaceRefinement: (key) =>
    set((s) => {
      s.faceSizes = removeFaceRefinement(s.faceSizes, key);
    }),
  setStepImportError: (msg) =>
    set((s) => {
      s.stepImportError = msg;
    }),
  applyGeometryEdit: (
    edit,
    bytes,
    cadFaces,
    tessellation,
    bodyCount,
    bodySources,
    piecesAs,
    faceSources,
  ) =>
    set((s) => {
      if (!s.stepBytes || !s.cadFaces || !s.stepSurface)
        throw new Error(
          "Cannot apply a geometry edit: no geometry is loaded to edit",
        );
      const cadBodies = s.properties.filter(isCadBody);
      s.geometryHistory.push({
        stepBytes: s.stepBytes,
        geometryFormat: s.geometryFormat,
        stepSurface: s.stepSurface,
        cadFaces: s.cadFaces,
        properties: cadBodies,
        interfaces: s.interfaces,
        faceSizes: s.faceSizes,
      });
      s.geometryEdits.push(edit);
      s.stepBytes = bytes;
      s.cadFaces = cadFaces;
      // The engine writes every edit as STEP, whatever the source format was.
      s.geometryFormat = "step";
      s.stepSurface = tessellation;
      // The edit changed the faces, so the interfaces are detected afresh and
      // start bonded: like the supports and loads, which go with the analysis
      // below, a removal named faces and bodies the edit renumbers.
      s.interfaces = detectInterfaces(tessellation);
      // An edit that maps its bodies (a Boolean, a hinge repair) carries each
      // body's settings to its new id. A face split keeps the bodies, so their
      // materials and element types stay; only the shell sections a mesh derived
      // go, with the mesh. A body split renumbers the bodies — start the table
      // over, as an import would.
      if (bodySources) {
        // Where the pieces of one solid go is the edit's to say (KOF-432).
        if (piecesAs === undefined)
          throw new Error(
            "Geometry edit: body sources given without saying whether the pieces of a solid become regions or bodies",
          );
        if (bodySources.length !== Math.max(1, bodyCount))
          throw new Error(
            `Geometry edit: ${bodySources.length} body sources for ${bodyCount} bodies`,
          );
        s.properties = propertiesAfterEdit(
          cadBodies,
          bodySources,
          piecesAs,
          freshBodies(s, bodyCount),
        );
      } else
        s.properties =
          cadBodies.length === Math.max(1, bodyCount)
            ? cadBodies
            : freshBodies(s, bodyCount);
      const before = current(s);
      dropAnalysis(s);
      if (faceSources) keepGroupsOnUnchangedFaces(s, before, faceSources);
      // An edit renumbers the CAD faces an example's hand check is written on.
      s.handCheck = null;
      suggestSizes(s, tessellation);
    }),
  undoGeometryEdit: () =>
    set((s) => {
      const previous = s.geometryHistory.pop();
      if (!previous)
        throw new Error("Cannot undo: there is no geometry edit to undo");
      s.geometryEdits.pop();
      s.stepBytes = previous.stepBytes;
      s.geometryFormat = previous.geometryFormat;
      s.stepSurface = previous.stepSurface;
      s.cadFaces = previous.cadFaces;
      s.properties = previous.properties;
      s.interfaces = previous.interfaces;
      dropAnalysis(s);
      s.faceSizes = previous.faceSizes;
      suggestSizes(s, previous.stepSurface);
    }),
  setSplitPicking: (on) =>
    set((s) => {
      s.splitPicking = on;
      if (on) {
        s.faceSizePicking = false;
        s.bodySizePicking = false;
        s.bodySizePickId = null;
      }
    }),
  toggleSplitFace: (faceId) =>
    set((s) => {
      s.splitFaceIds = s.splitFaceIds.includes(faceId)
        ? s.splitFaceIds.filter((id) => id !== faceId)
        : [...s.splitFaceIds, faceId];
    }),
  clearSplitFaces: () =>
    set((s) => {
      s.splitFaceIds = [];
    }),
  setSplitDraft: (draft) =>
    set((s) => {
      s.splitDraft = draft;
    }),
  setSplitError: (message) =>
    set((s) => {
      s.splitError = message;
    }),
  setRemeshNotice: (notice) =>
    set((s) => {
      s.remeshNotice = notice;
    }),
  setMeshOverlaps: (overlaps) =>
    set((s) => {
      s.meshOverlaps = overlaps;
    }),

  applyMeshResult: (
    nodes,
    elements,
    meshSizes,
    surfaceTriangles,
    surfaceFaceIds,
    properties,
    meshSuppressedIds,
    shell,
    meshRemovedInterfaceIds,
  ) =>
    set((s) => {
      applyMesh(s, {
        nodes,
        elements,
        meshSizes,
        surfaceTriangles: surfaceTriangles ?? null,
        surfaceFaceIds: surfaceFaceIds ?? null,
        properties: properties ?? null,
        meshSuppressedIds: meshSuppressedIds ?? [],
        meshRemovedInterfaceIds: meshRemovedInterfaceIds ?? [],
        midSurfaceLinks: shell?.midSurfaceLinks ?? null,
        shellRoutes: shell?.shellRoutes ?? [],
        planeMesh: null,
      });
    }),
  applyPlaneMesh: (mesh, meshSizes) =>
    set((s) => {
      const model = planeMeshModel(mesh, s.properties);
      applyMesh(s, {
        ...model,
        meshSizes,
        properties: null,
        meshSuppressedIds: s.properties
          .filter((p) => isCadBody(p) && p.suppressed)
          .map((p) => p.id),
        meshRemovedInterfaceIds: [],
        midSurfaceLinks: null,
        shellRoutes: [],
      });
    }),
});

interface MeshToApply {
  nodes: Node[];
  elements: Element[];
  meshSizes: MeshSizes;
  surfaceTriangles: [number, number, number][] | null;
  surfaceFaceIds: number[] | null;
  properties: Property[] | null;
  meshSuppressedIds: number[];
  meshRemovedInterfaceIds: number[];
  midSurfaceLinks: MidSurfaceLinks | null;
  shellRoutes: ShellRoute[];
  planeMesh: PlaneMesh | null;
}

// After an edit that dropped the analysis: the groups on the faces it left
// unchanged, back on their new face numbers and named in the notice with
// what was cleared (lib/editGroups). The counters run on, so no id is reused.
function keepGroupsOnUnchangedFaces(
  s: ModelState,
  before: ModelState,
  faceSources: number[],
): void {
  const kept = groupsAfterEdit(
    restoreWaiting(
      {
        bcGroups: before.bcGroups,
        loadGroups: before.loadGroups,
        tieGroups: before.tieGroups,
        contactGroups: before.contactGroups,
        couplingGroups: before.couplingGroups,
      },
      before.waitingGroups,
    ),
    faceSources,
  );
  s.bcGroups = kept.bcGroups;
  s.loadGroups = kept.loadGroups;
  s.loadCases = before.loadCases;
  s.activeLoadCaseId = before.activeLoadCaseId;
  s.nextLoadCaseId = before.nextLoadCaseId;
  s.tieGroups = kept.tieGroups;
  s.contactGroups = kept.contactGroups;
  s.couplingGroups = kept.couplingGroups;
  s.nextBcGroupId = before.nextBcGroupId;
  s.nextLoadGroupId = before.nextLoadGroupId;
  s.nextTieGroupId = before.nextTieGroupId;
  s.nextContactGroupId = before.nextContactGroupId;
  s.nextCouplingGroupId = before.nextCouplingGroupId;
  s.nextFaceEntryId = before.nextFaceEntryId;
  s.remeshNotice = remeshNotice(kept);
}

// The bodies each CAD face of the tessellation belongs to: one, or two for a
// face between bodies.
export function cadFaceBodies(
  surface: StepTessellation | null,
): Map<number, number[]> {
  const out = new Map<number, number[]>();
  const faceIds = surface?.faceIds;
  if (!surface || !faceIds) return out;
  faceIds.forEach((face, t) => {
    const body = bodyOfTriangle(surface, t);
    const bodies = out.get(face);
    if (!bodies) out.set(face, [body]);
    else if (!bodies.includes(body)) bodies.push(body);
  });
  return out;
}

// The CAD bodies without what a mesh derived from them: the shell sections,
// the beam data (KOF-628) and the element type it was made with (KOF-665). A
// mesh replaces them all, so a mesh that derives nothing leaves none of the
// previous mesh's behind.
export function withoutMeshDerivations(properties: Property[]): Property[] {
  return properties.filter(isCadBody).map((p) => {
    if (p.beamBody === undefined && p.meshedAs === undefined) return p;
    const { beamBody: _derived, meshedAs: _previous, ...body } = p;
    return body;
  });
}

// Make `mesh` the model's mesh: a volume, shell or mixed mesh
// (applyMeshResult) or a 2D model's (applyPlaneMesh).
function applyMesh(s: ModelState, mesh: MeshToApply): void {
  const { nodes, elements, surfaceTriangles, surfaceFaceIds } = mesh;
  s.nodes = nodes;
  s.meshSizes = mesh.meshSizes;
  s.meshSuppressedIds = mesh.meshSuppressedIds;
  s.meshRemovedInterfaceIds = mesh.meshRemovedInterfaceIds;
  s.elements = elements;
  s.properties = mesh.properties ?? withoutMeshDerivations(s.properties);
  s.surfaceTriangles = surfaceTriangles;
  s.surfaceFaceIds = surfaceFaceIds;
  s.midSurfaceLinks = mesh.midSurfaceLinks;
  s.shellRoutes = mesh.shellRoutes;
  s.planeMesh = mesh.planeMesh;
  // Groups picked on whole CAD faces follow those faces onto the new mesh
  // (lib/remeshGroups); the rest are cleared and named in the notice. The
  // id counters run on, so a carried group's id is never handed out again.
  const before = current(s);
  const rim = modelShellRim(
    {
      nodes,
      elements,
      surfaceTriangles,
      surfaceFaceIds,
      midSurfaceLinks: mesh.midSurfaceLinks,
      planeEdges: mesh.planeMesh?.edges ?? null,
    },
    before.stepSurface,
  ).nodesByFace;
  // What waited for a suppressed body goes back where it was, and waits
  // again only if its body is still left out (lib/waitingGroups).
  const carried = carryGroupsToMesh(
    restoreWaiting(
      {
        bcGroups: before.bcGroups,
        loadGroups: before.loadGroups,
        tieGroups: before.tieGroups,
        couplingGroups: before.couplingGroups,
        contactGroups: before.contactGroups,
      },
      before.waitingGroups,
    ),
    surfaceTriangles,
    surfaceFaceIds,
    new Set(nodes.map((n) => n.id)),
    rim,
    new Map([
      ...(mesh.midSurfaceLinks
        ? shellFaceNodes(mesh.midSurfaceLinks, elements)
        : // A face picked on the 3D part acts in 2D on its edges in the
          // section (lib/planeLoads): its entry moves to those edges' nodes.
          mesh.planeMesh
          ? rim
          : new Map<number, number[]>()),
      ...freeBeamEndFaceNodes(
        { nodes, elements, surfaceFaceIds },
        s.properties,
      ),
    ]),
    elements,
    {
      bodies: new Set(mesh.meshSuppressedIds),
      faceBodies: cadFaceBodies(before.stepSurface),
    },
  );
  s.waitingGroups = carried.waiting;
  // A carried coupling's reference point is a node of the new mesh too, and
  // of the beam it lies on (lib/beamReference).
  const placed = carried.couplingGroups.reduce(
    (model, coupling) =>
      placeReferenceOnBeam(
        model,
        coupling,
        carried.couplingGroups,
        s.properties,
        nextReferenceNodeId(
          model.nodes.map((node) => node.id),
          carried.waiting.couplings.map((w) => w.group),
        ),
      ),
    { nodes: [...nodes, ...carried.referenceNodes], elements },
  );
  s.nodes = placed.nodes;
  s.elements = placed.elements;
  s.bcGroups = carried.bcGroups;
  s.loadGroups = carried.loadGroups;
  s.tieGroups = carried.tieGroups;
  s.contactGroups = carried.contactGroups;
  s.couplingGroups = carried.couplingGroups;
  s.constraints = rebuildConstraints(carried.bcGroups);
  rebuildShownLoads(s);
  s.remeshNotice = remeshNotice(carried);
  // A mesh of its own is no refinement level: invalidateResults closes one.
  invalidateResults(s);
  // Probes on CAD faces follow them onto the new mesh (lib/resultProbe);
  // one on a triangle without a CAD face is gone with its mesh.
  editEveryView(s, (view) => {
    view.probes = view.probes.filter((p) => p.cadFaceId !== undefined);
  });
  s.probing = false;
  s.selectedFace = null;
  s.pendingFaces = [];
  s.pickMode = null;
  s.pickTargetGroupId = null;
  s.pickTieSide = "a";
  s.tieDraft = { a: [], b: [] };
  s.couplingDraft = null;
  s.viewRepr = "surface";
  s.fitViewTrigger++;
  // Every body present in the mesh needs a material assignment. The bodies
  // were listed at import (setBodies), so a body the table does not know
  // came from meshing splitting a domain (KOF-413). Nobody chose its
  // material: it is offered the first one, marked unconfirmed, and named
  // in the notice, and the solve waits until the user chooses.
  const knownBodies = new Set(s.properties.map((p) => p.id));
  const newBodies = [...new Set(elements.map((e) => e.propertyId))]
    .filter((id) => !knownBodies.has(id))
    .sort((a, b) => a - b);
  if (newBodies.length === 0) return;
  const mat = s.materials[0];
  if (!mat)
    throw new Error(
      `Cannot create a material assignment for body ${newBodies.join(", ")}: the model has no materials`,
    );
  if (s.stepBytes === null) {
    defaultBodiesOfModelWithoutImport(s.properties, newBodies, mat.id);
    return;
  }
  for (const bodyId of newBodies)
    s.properties.push({
      id: bodyId,
      materialId: mat.id,
      materialUnconfirmed: true,
    });
  s.remeshNotice = [s.remeshNotice, newBodiesNotice(newBodies)]
    .filter((line) => line !== null)
    .join(" ");
}
