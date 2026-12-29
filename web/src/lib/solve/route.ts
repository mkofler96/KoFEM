// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Which solver path a model takes, decided from its element mix, its couplings
// and the per-body Shell/Solid choice — shared by the static solve and the
// topology optimizer so both route the same model the same way.

import {
  unknownSolveModelKind,
  type PlaneSolveModel,
  type SolveModel,
  type TopOptPayload,
  type VolumeSolveModel,
} from "../../workers/solverTypes.js";
import { shellMarkedBodies, requireOneShellBody } from "./autoShell.js";
import { amgUnavailableReason } from "./amg.js";
import {
  contactRefusal,
  generalContactRefusal,
  ModelRefusal,
  largeDeformationRefusal,
  beamEndLoadRefusal,
  beamOrderRefusal,
  shellCouplingRefusal,
  solidModelRefusal,
  shellOrderRefusal,
  shellTieRefusal,
  surfaceLoadRefusal,
  temperatureRefusal,
  topOptContactRefusal,
  topOptGeneralContactRefusal,
  topOptLargeDeformationRefusal,
  topOptTieRefusal,
} from "./refusals.js";
import { elementOrderOf } from "./messageDefaults.js";
import type { PlaneSolveInput } from "./planeRust.js";
import { tr } from "../../i18n/useLocale.js";
import { planeMessages } from "../../i18n/messages/plane.js";
import {
  refusalMessages,
  type PlaneConflict,
} from "../../i18n/messages/refusals.js";

// The routes of a 3D model.
export type VolumeRoute =
  // All CTRIA3 → the Kirchhoff shell solve (shellRust.ts).
  | { path: "shell" }
  // CTRIA3 or CBEAM mixed with solids, or any surface-to-point coupling → the
  // coupled solve: the Rust mixed solve (coupledRust.ts) for shells or beams
  // with solids, the Rust solid solve with couplings for an all-solid model
  // (tets only).
  | { path: "coupled" }
  // All solid with a body marked Shell → idealised at solve time, coupled to the
  // solid bodies or as a pure shell.
  | { path: "auto-shell"; shellBodyIds: Set<number> }
  // All solid, no Shell body, no coupling → the Rust solid solve (amg.ts).
  | { path: "solid" };

export type SolveRoute =
  | VolumeRoute
  // A 2D model → the Rust plane solve (planeRust.ts).
  | { path: "plane" };

export function routeSolve(model: SolveModel): SolveRoute {
  switch (model.kind) {
    case "volume":
      return routeVolume(model);
    case "plane":
      return routePlane(model);
    default:
      return unknownSolveModelKind("routeSolve", model);
  }
}

// The plane solve applies the plane's supports and loads and nothing else.
export function routePlane(model: PlaneSolveModel): { path: "plane" } {
  const conflict = planeConflict(model);
  if (conflict !== null)
    throw new ModelRefusal(
      "plane-conflict",
      tr(refusalMessages).planeConflict(conflict),
    );
  return { path: "plane" };
}

export function routeVolume(payload: VolumeSolveModel): VolumeRoute {
  const route = routeModel(payload);
  // Large deformation is solved on the solid path alone (KOF-486); checked
  // first, as its refusal names the setting to turn off.
  const largeDeformation = largeDeformationRefusal(payload, route.path);
  if (largeDeformation !== null)
    throw new ModelRefusal("large-deformation", largeDeformation);
  // Only the solid solve applies a temperature change (KOF-449).
  if (payload.temperature && route.path !== "solid")
    throw new ModelRefusal("temperature", temperatureRefusal(route.path));
  // Weight and inertia go with solids and couplings alone.
  if (payload.acceleration && !takesAcceleration(payload, route.path))
    throw new ModelRefusal("acceleration", tr(refusalMessages).acceleration);
  // And only the solid solve solves contact (KOF-485).
  const refusal = contactRefusal(payload.contacts, route.path);
  if (refusal !== null) throw new ModelRefusal("contact", refusal);
  // Contact between all bodies goes where a picked contact goes, on linear
  // elements only (KOF-502).
  const general = generalContactRefusal(
    payload.generalContact,
    route.path,
    elementOrderOf(payload),
  );
  if (general !== null) throw new ModelRefusal("general-contact", general);
  return route;
}

function takesAcceleration(
  { elements }: VolumeSolveModel,
  path: VolumeRoute["path"],
): boolean {
  return (
    path === "solid" ||
    (path === "coupled" &&
      elements.every((e) => e.type === "CTETRA" || e.type === "CHEXA"))
  );
}

function planeConflict(payload: PlaneSolveModel): PlaneConflict | null {
  if ((payload.couplings ?? []).length > 0) return "couplings";
  if ((payload.tieGroups ?? []).length > 0) return "ties";
  if ((payload.contacts ?? []).length > 0) return "contacts";
  if (payload.generalContact) return "generalContact";
  if (payload.temperature) return "temperature";
  if (payload.acceleration) return "acceleration";
  if (payload.largeDeformation) return "largeDeformation";
  return null;
}

// routeSolve on the Solve panel's model: the route it takes, or the reason it
// is refused, in the worker's words. Null model (no mesh yet): neither.
export function routeOrRefusal(model: SolveModel | null): {
  route: SolveRoute | null;
  routeRefusal: string | null;
} {
  if (model === null) return { route: null, routeRefusal: null };
  try {
    return { route: routeSolve(model), routeRefusal: null };
  } catch (err) {
    if (!(err instanceof Error)) throw err;
    return { route: null, routeRefusal: err.message };
  }
}

function routeModel(payload: VolumeSolveModel): VolumeRoute {
  // A load no path can apply in full is refused on every path (KOF-411).
  const loadRefusal = surfaceLoadRefusal(
    payload.elements,
    payload.surfaceLoads,
  );
  if (loadRefusal !== null) throw new ModelRefusal("surface-load", loadRefusal);
  // Shell models route away from the all-solid path. A model that is ALL CTRIA3
  // solves via the Kirchhoff shell solver; a model that MIXES CTRIA3 shells with
  // solid elements solves via the coupled solid-shell solver (the shells are
  // explicit here, unlike the auto-shell path, which idealises thin SOLID
  // bodies itself).
  const nShells = payload.elements.filter((e) => e.type === "CTRIA3").length;
  const nCouplings = (payload.couplings ?? []).length;
  const elementOrder = elementOrderOf(payload);
  if (payload.elements.some((e) => e.type === "CBEAM"))
    return routeBeams(payload, nShells, elementOrder);
  // A shell or mixed model refuses any order but SHELL_MODEL_ORDER rather
  // than solve at another behind the user's back.
  const orderRefusal = shellOrderRefusal(elementOrder);
  if (nShells > 0) {
    // An all-shell model cannot carry a coupling; say so, rather than solve
    // it as if the coupling were not there.
    if (nShells === payload.elements.length && nCouplings > 0)
      throw new ModelRefusal(
        "shell-coupling",
        shellCouplingRefusal(nCouplings),
      );
    if (orderRefusal !== null)
      throw new ModelRefusal("shell-order", orderRefusal);
    if (nShells < payload.elements.length) return { path: "coupled" };
    // The coupled assembler joins ties; the pure shell solver has none.
    const tieRefusal = shellTieRefusal(payload.tieGroups);
    if (tieRefusal !== null) throw new ModelRefusal("shell-tie", tieRefusal);
    return { path: "shell" };
  }
  // An all-solid model that declares a surface-to-point coupling still needs
  // the coupled assembler — the plain solid solve has no notion of an RBE2/RBE3
  // constraint, and the reference point is not even a node it could carry.
  if (nCouplings > 0) {
    // The Rust solve takes these on tetrahedral meshes only.
    const reason = amgUnavailableReason({
      elements: payload.elements,
      properties: payload.properties,
      elementOrder,
      couplingCount: nCouplings,
    });
    if (reason !== null)
      throw new ModelRefusal("solid-model", solidModelRefusal(reason));
    return { path: "coupled" };
  }

  // A body marked "Shell" is idealised as shells and solved coupled to the solid
  // bodies — this converges where the all-solid solve of the thin part stalls
  // (#358). Which bodies are shells is the per-body Shell/Solid choice
  // (Property.discretization). No bodies marked Shell ⇒ the all-solid path.
  const shellBodyIds = new Set(
    shellMarkedBodies(payload.properties).map((p) => p.id),
  );
  if (shellBodyIds.size > 0) {
    requireOneShellBody(shellBodyIds);
    if (orderRefusal !== null)
      throw new ModelRefusal("shell-order", orderRefusal);
    return { path: "auto-shell", shellBodyIds };
  }
  const reason = amgUnavailableReason({
    elements: payload.elements,
    properties: payload.properties,
    elementOrder,
    couplingCount: 0,
  });
  if (reason !== null)
    throw new ModelRefusal("solid-model", solidModelRefusal(reason));
  return { path: "solid" };
}

// Beams join linear or quadratic solids in the Rust mixed solve (KOF-550,
// KOF-553). The solve also takes beams beside shells, but the app does not
// build that model yet; a beam-only model has its own solve (BeamModel) that
// the app does not run yet. Both, and any other order, are refused rather
// than solved as something else.
function routeBeams(
  payload: VolumeSolveModel,
  nShells: number,
  elementOrder: number,
): VolumeRoute {
  const text = tr(refusalMessages);
  if (nShells > 0 || shellMarkedBodies(payload.properties).length > 0)
    throw new ModelRefusal("beam-shell", text.beamShell);
  if (payload.elements.every((e) => e.type === "CBEAM"))
    throw new ModelRefusal("beam-only", text.beamOnly);
  const orderRefusal = beamOrderRefusal(elementOrder);
  if (orderRefusal !== null) throw new ModelRefusal("beam-order", orderRefusal);
  const loadRefusal = beamEndLoadRefusal(payload.surfaceLoads, elementOrder);
  if (loadRefusal !== null)
    throw new ModelRefusal("beam-end-load", loadRefusal);
  return { path: "coupled" };
}

export type TopOptDomain = "shell" | "coupled" | "solid" | "plane";

// The topology optimizer's design domain follows the element mix, exactly as
// the static solve routes: all CTRIA3 → shell; mixed shell/solid or any
// coupling → coupled; all solid → solid; a 2D model's CPLANE3 → plane. SIMP
// runs in Rust on all four (topOptRust.ts); the level-set method runs in Rust
// too, on solid models only. An all-shell model with a
// coupling is refused, as by the solve. Unlike the solve, the optimizer never idealises a Shell
// body itself, applies no tie, and runs the level-set method through the solid
// entry only — all three are refused here rather than optimizing the wrong
// model.
export function routeTopOpt(payload: TopOptPayload): TopOptDomain {
  const { elements, properties, settings } = payload;
  const shellElements = elements.filter((e) => e.type === "CTRIA3");
  const solidElements = elements.filter((e) => e.type !== "CTRIA3");
  const couplings = payload.couplings ?? [];

  // A 2D model's triangles are optimized in their plane (KOF-611).
  if (elements.some((e) => e.type === "CPLANE3"))
    return routePlaneTopOpt(payload);
  // No optimizer takes a beam (KOF-550).
  if (elements.some((e) => e.type === "CBEAM"))
    throw new ModelRefusal("top-opt-beams", tr(refusalMessages).topOptBeams);

  // A load no path can apply in full is refused here as by the solve (KOF-411).
  const loadRefusal = surfaceLoadRefusal(elements, payload.surfaceLoads);
  if (loadRefusal !== null) throw new ModelRefusal("surface-load", loadRefusal);

  // No optimizer applies a temperature change (KOF-449).
  if (payload.temperature)
    throw new ModelRefusal("temperature", temperatureRefusal("optimization"));
  if (payload.acceleration)
    throw new ModelRefusal("acceleration", tr(refusalMessages).acceleration);

  // No optimizer applies a tie (any design domain): a tied assembly would be
  // optimized as separate parts.
  const tieRefusal = topOptTieRefusal(payload.tieGroups);
  if (tieRefusal !== null) throw new ModelRefusal("top-opt-ties", tieRefusal);

  // Nor a contact (KOF-485).
  const contactsRefusal = topOptContactRefusal(payload.contacts);
  if (contactsRefusal !== null)
    throw new ModelRefusal("top-opt-contacts", contactsRefusal);
  const generalRefusal = topOptGeneralContactRefusal(payload.generalContact);
  if (generalRefusal !== null)
    throw new ModelRefusal("top-opt-general-contact", generalRefusal);

  // Nor large deformation: the optimizer is linear (KOF-486).
  const largeDeformation = topOptLargeDeformationRefusal(
    payload.largeDeformation,
  );
  if (largeDeformation !== null)
    throw new ModelRefusal("top-opt-large-deformation", largeDeformation);

  // A body marked "Shell" that has NOT been idealised into shell (CTRIA3)
  // elements would be turned into a mid-surface mesh only at solve time — the
  // optimizer never runs that idealisation, so it would silently optimize the
  // solid tets the user does not intend. Re-meshing idealises the shell bodies up
  // front (#397), so ask for that rather than optimize the wrong model.
  const shellBodies = shellMarkedBodies(properties);
  if (shellBodies.length > 0 && shellElements.length === 0)
    throw new ModelRefusal(
      "top-opt-shell-not-idealised",
      tr(refusalMessages).topOptShellNotIdealised(shellBodies.length),
    );

  // The level-set optimizer runs through the plain solid entry only; a model
  // with shells or with a coupling routes to the shell/coupled entries (which
  // refuse it too), so say so before building their inputs.
  if (settings.method === "level_set" && shellElements.length > 0)
    throw new ModelRefusal(
      "top-opt-level-set-shells",
      tr(refusalMessages).topOptLevelSetShells(shellElements.length),
    );
  if (settings.method === "level_set" && couplings.length > 0)
    throw new ModelRefusal(
      "top-opt-level-set-couplings",
      tr(refusalMessages).topOptLevelSetCouplings(couplings.length),
    );

  if (solidElements.length === 0 && couplings.length > 0)
    throw new ModelRefusal(
      "shell-coupling",
      shellCouplingRefusal(couplings.length),
    );
  if (solidElements.length === 0) return "shell";
  if (shellElements.length > 0 || couplings.length > 0) return "coupled";
  return "solid";
}

// The plane solve's input a 2D model's optimization request carries.
export function topOptPlaneInput(payload: TopOptPayload): PlaneSolveInput {
  if (payload.plane === undefined)
    throw new Error(
      "routeTopOpt: the 2D model's plane input is missing; build it with planeSolveInput",
    );
  return payload.plane;
}

// SIMP optimizes a 2D model on the plane solve's input, which applies the
// plane's supports and loads and nothing else: what the 2D solve refuses is
// refused here in its words, and so are the solid-only level-set method and
// stress limit.
function routePlaneTopOpt(payload: TopOptPayload): "plane" {
  const plane = topOptPlaneInput(payload);
  const conflict = planeConflict({
    kind: "plane",
    materials: payload.materials,
    properties: payload.properties,
    temperature: payload.temperature,
    acceleration: payload.acceleration,
    tieGroups: payload.tieGroups,
    couplings: payload.couplings,
    contacts: payload.contacts,
    generalContact: payload.generalContact,
    largeDeformation: payload.largeDeformation,
    plane,
  });
  if (conflict !== null)
    throw new ModelRefusal(
      "plane-conflict",
      tr(refusalMessages).planeConflict(conflict),
    );
  const text = tr(planeMessages);
  if (payload.settings.method === "level_set")
    throw new ModelRefusal(
      "top-opt-plane-level-set",
      text.topOptLevelSetRefusal,
    );
  if (payload.settings.constraints.maxStress !== undefined)
    throw new ModelRefusal("top-opt-plane-stress", text.topOptStressRefusal);
  return "plane";
}

// The "Starting … topology optimization" progress line.
export function topOptStartLog(
  payload: TopOptPayload,
  nElems: number,
  domain: TopOptDomain,
): string {
  const { settings } = payload;
  const { volumeFraction, complianceLimit, maxStress } = settings.constraints;
  const volfracNote =
    (volumeFraction !== undefined
      ? `, volume fraction ${volumeFraction}`
      : "") +
    (complianceLimit !== undefined ? `, compliance ≤ ${complianceLimit}` : "") +
    (maxStress !== undefined ? `, von Mises ≤ ${maxStress}` : "");
  return `Starting ${domain} topology optimization: ${payload.nodes.length} nodes, ${nElems} elements (${settings.objective}${volfracNote}, max ${settings.maxIterations} iterations)…`;
}
