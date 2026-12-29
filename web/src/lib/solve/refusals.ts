// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What a solve path cannot apply yet, in words for the user (KOF-353). A path
// that cannot honour a tie or an element order refuses the model by name rather
// than solve a different model; the panels show the same words before the run.

import { tieMethod, type TieDefinition } from "../tie.js";
import type { ContactDefinition, GeneralContactSetting } from "../contact.js";
import type {
  Element,
  LargeDeformation,
  SurfaceLoad,
  TemperatureLoad,
} from "../../workers/solverTypes.js";
import { faceKey, loadableFaceKeys } from "../../store/boundaryRebuild.js";
import { tr } from "../../i18n/useLocale.js";
import { elementOrderOf } from "./messageDefaults.js";
import { refusalMessages } from "../../i18n/messages/refusals.js";

// What refuses a model, beside the words for it: a caller that routes a
// changed model (the thin-wall remedies) tells a refusal of its own from the
// model's by its kind, not by comparing text.
export type RefusalKind =
  | "plane-conflict"
  | "surface-load"
  | "large-deformation"
  | "temperature"
  | "acceleration"
  | "contact"
  | "general-contact"
  | "shell-coupling"
  | "shell-order"
  | "shell-tie"
  | "solid-model"
  | "several-shell-bodies"
  | "beam-shell"
  | "beam-only"
  | "beam-order"
  | "beam-end-load"
  | "top-opt-plane-level-set"
  | "top-opt-plane-stress"
  | "top-opt-beams"
  | "top-opt-ties"
  | "top-opt-contacts"
  | "top-opt-general-contact"
  | "top-opt-large-deformation"
  | "top-opt-shell-not-idealised"
  | "top-opt-level-set-shells"
  | "top-opt-level-set-couplings";

export class ModelRefusal extends Error {
  constructor(
    readonly kind: RefusalKind,
    message: string,
  ) {
    super(message);
    this.name = "ModelRefusal";
  }
}

// `tie "Tie1"`, or `2 ties ("Tie1", "Pin")`.
function namedTies(ties: TieDefinition[]): string {
  const text = tr(refusalMessages);
  return ties.length === 1
    ? text.namedTie(ties[0].name)
    : text.namedTies(
        ties.length,
        ties.map((tie) => `"${tie.name}"`).join(", "),
      );
}

// `contact "Contact1"`, or `2 contacts ("Contact1", "Lock")`.
function namedContacts(contacts: ContactDefinition[]): string {
  const text = tr(refusalMessages);
  return contacts.length === 1
    ? text.namedContact(contacts[0].name)
    : text.namedContacts(
        contacts.length,
        contacts.map((contact) => `"${contact.name}"`).join(", "),
      );
}

// Contact is solved by the solid solve only (KOF-485): neither the shell nor
// the coupled assembler carries its constraints. Null when the route takes the
// model's contacts.
export function contactRefusal(
  contacts: ContactDefinition[] | undefined,
  path: "solid" | "shell" | "coupled" | "auto-shell",
): string | null {
  if (!contacts || contacts.length === 0) return null;
  if (path === "solid") return null;
  return tr(refusalMessages).contactNotSolid(
    namedContacts(contacts),
    contacts.length,
  );
}

// General contact (KOF-502) is solved by the solid solve, as a picked
// contact is, but on linear elements only: its search and crossing check
// read linear faces. Null when it is off, or the route and the element order
// take it.
export function generalContactRefusal(
  general: GeneralContactSetting | null | undefined,
  path: "solid" | "shell" | "coupled" | "auto-shell",
  elementOrder: number,
): string | null {
  if (!general) return null;
  const text = tr(refusalMessages);
  if (path !== "solid") return text.generalContactNotSolid;
  if (elementOrder !== 1) return text.generalContactOrder(elementOrder);
  return null;
}

// Large deformation is solved by the solid solve only (KOF-486), which does
// not yet carry a constraint tie or a temperature change with it. Its contact
// (KOF-487) takes the mortar integrals over triangles, so a contact surface
// holding a whole boundary face of a hexahedron is refused. A
// node-merge tie only joins the mesh, so it solves. Null when the route and
// the model take it.
export function largeDeformationRefusal(
  model: {
    largeDeformation?: LargeDeformation | null;
    elements: readonly Element[];
    elementOrder?: number;
    contacts?: ContactDefinition[];
    generalContact?: GeneralContactSetting | null;
    tieGroups?: TieDefinition[];
    temperature?: TemperatureLoad | null;
  },
  path: "solid" | "shell" | "coupled" | "auto-shell",
): string | null {
  if (!model.largeDeformation) return null;
  const text = tr(refusalMessages);
  if (path !== "solid") return text.largeDeformationNotSolid;
  const quads = boundaryQuads(model.elements);
  const onHexahedra = (model.contacts ?? []).filter((contact) =>
    [contact.facesA, contact.facesB].some((side) => {
      const picked = new Set(side.flatMap((face) => face.nodeIds));
      return quads.some((quad) => quad.every((id) => picked.has(id)));
    }),
  );
  if (onHexahedra.length > 0)
    return text.largeDeformationContactHexahedra(
      namedContacts(onHexahedra),
      onHexahedra.length,
    );
  // Its mortar integrals are taken over linear triangles (KOF-487).
  const contacts = model.contacts ?? [];
  if (contacts.length > 0 && elementOrderOf(model) !== 1)
    return text.largeDeformationContactOrder(
      namedContacts(contacts),
      contacts.length,
    );
  if (model.generalContact) return text.largeDeformationGeneralContact;
  const constraintTies = (model.tieGroups ?? []).filter(
    (tie) => tieMethod(tie) === "mpc",
  );
  if (constraintTies.length > 0)
    return text.largeDeformationTies(
      namedTies(constraintTies),
      constraintTies.length,
    );
  if (model.temperature) return text.largeDeformationTemperature;
  return null;
}

// The corner faces of a CHEXA, by corner index.
const HEXAHEDRON_FACES = [
  [0, 1, 2, 3],
  [4, 5, 6, 7],
  [0, 1, 5, 4],
  [1, 2, 6, 5],
  [2, 3, 7, 6],
  [3, 0, 4, 7],
];

// The hexahedra's quadrilateral faces on the mesh boundary, as corner ids: a
// face no other hexahedron shares and no tetrahedron's face lies on (a
// hexahedron joined to tetrahedra meets them across two triangles).
function boundaryQuads(elements: readonly Element[]): number[][] {
  const faces = new Map<string, { corners: number[]; count: number }>();
  for (const element of elements) {
    if (element.type !== "CHEXA") continue;
    for (const face of HEXAHEDRON_FACES) {
      const corners = face.map((corner) => element.nodeIds[corner]);
      const key = [...corners].sort((a, b) => a - b).join(",");
      const known = faces.get(key);
      if (known) known.count += 1;
      else faces.set(key, { corners, count: 1 });
    }
  }
  const tetrahedra = elements.filter((element) => element.type === "CTETRA");
  return [...faces.values()]
    .filter(({ count }) => count === 1)
    .map(({ corners }) => corners)
    .filter((corners) => {
      const quad = new Set(corners);
      return !tetrahedra.some(
        (tet) =>
          tet.nodeIds.slice(0, 4).filter((id) => quad.has(id)).length === 3,
      );
    });
}

// The topology optimizer is linear: it refuses large deformation.
export function topOptLargeDeformationRefusal(
  largeDeformation: LargeDeformation | null | undefined,
): string | null {
  return largeDeformation ? tr(refusalMessages).topOptLargeDeformation : null;
}

// The topology optimizer solves no contact.
export function topOptContactRefusal(
  contacts: ContactDefinition[] | undefined,
): string | null {
  if (!contacts || contacts.length === 0) return null;
  return tr(refusalMessages).topOptContacts(
    namedContacts(contacts),
    contacts.length,
  );
}

// Nor contact between all bodies (KOF-502).
export function topOptGeneralContactRefusal(
  general: GeneralContactSetting | null | undefined,
): string | null {
  return general ? tr(refusalMessages).topOptGeneralContact : null;
}

// The topology optimizer applies no tie in any design domain: a tied assembly
// would be optimized as separate, disconnected parts.
export function topOptTieRefusal(
  ties: TieDefinition[] | undefined,
): string | null {
  if (!ties || ties.length === 0) return null;
  return tr(refusalMessages).topOptTies(namedTies(ties), ties.length);
}

// The Kirchhoff shell solver applies no tie: shell-to-shell ties need
// rotations and a mid-surface mapping of the picked faces.
export function shellTieRefusal(
  ties: TieDefinition[] | undefined,
): string | null {
  if (!ties || ties.length === 0) return null;
  return tr(refusalMessages).shellTies(namedTies(ties), ties.length);
}

// The element order of every model with shells: routeSolve refuses any
// other. The Rust mixed solve takes quadratic tetrahedra beside shells, but
// the shell paths build their loads, and the auto-shell path its model, for
// linear tetrahedra only (buildCoupledEngineInputs, prepareAutoCoupledSolve).
export const SHELL_MODEL_ORDER = 1;

export function shellOrderRefusal(elementOrder: number): string | null {
  if (elementOrder === SHELL_MODEL_ORDER) return null;
  return tr(refusalMessages).shellOrder(elementOrder);
}

// A model with beams and solids solves on linear or quadratic tetrahedra
// (KOF-553): the Rust mixed solve brings the edge nodes of a quadratic solid
// along with its supports and the beam joints (coupled_static.rs).
export function beamOrderRefusal(elementOrder: number): string | null {
  if (elementOrder === 1 || elementOrder === 2) return null;
  return tr(refusalMessages).beamOrder(elementOrder);
}

// A beam end face is one node, the beam's end node, which takes its load
// whole at every order; a solid face's load reaches a quadratic face's edge
// nodes only through Rust's integration over the 6-node face. One load over
// both has no such split at order 2 (a total force would be spread over each
// kind's area alone), so it is refused there.
export function beamEndLoadRefusal(
  surfaceLoads: readonly SurfaceLoad[] | undefined,
  elementOrder: number,
): string | null {
  if (elementOrder === 1) return null;
  const text = tr(refusalMessages);
  for (const [index, load] of (surfaceLoads ?? []).entries()) {
    const beamEnds = load.faces.filter((face) => face.length === 1).length;
    if (beamEnds === 0 || beamEnds === load.faces.length) continue;
    const name =
      load.name !== undefined
        ? text.namedLoad(load.name)
        : text.numberedLoad(index + 1);
    return text.beamEndAndSolidFaces(name, load.faces.length - beamEnds);
  }
  return null;
}

// A coupling is an RBE2/RBE3 constraint, and only the coupled assembler applies
// one — the pure Kirchhoff shell solver has no couplings, and the coupled
// assembler needs a solid domain to assemble. An all-shell model therefore
// cannot carry a coupling, in the solve or the optimizer.
export function shellCouplingRefusal(couplingCount: number): string {
  return tr(refusalMessages).shellCoupling(couplingCount);
}

// A solid model the Rust solver does not take (amgUnavailableReason).
export function solidModelRefusal(reason: string): string {
  return tr(refusalMessages).solidModel(reason);
}

// A surface load the solve cannot apply in full (KOF-411): a selection that
// spans no face of the mesh, or a face that is not on the mesh boundary (nor
// a shell facet or a shell edge). Applying the rest would put a total force
// on a smaller area than the user picked, or drop the load, while the result
// looks plausible. Every solve path and the optimizer route through here, so
// none can apply such a load (routeSolve, routeTopOpt).
//
// Checked on the store payload rather than in the Rust module: the Solve
// panel runs this routing on the main thread, which does not load the Rust
// module, and the shell paths build no solid boundary in Rust at all.
export function surfaceLoadRefusal(
  elements: readonly Element[],
  surfaceLoads: readonly SurfaceLoad[] | undefined,
): string | null {
  if (!surfaceLoads || surfaceLoads.length === 0) return null;
  const loadable = loadableFaceKeys(elements);
  const text = tr(refusalMessages);
  for (const [index, load] of surfaceLoads.entries()) {
    const name =
      load.name !== undefined
        ? text.namedLoad(load.name)
        : text.numberedLoad(index + 1);
    const stale =
      // eslint-disable-next-line kofem/no-silent-fallback -- counted only for loads rebuilt from groups (boundaryRebuild); a load built from faces directly has no selection that can have gone stale
      load.unmatchedSelections !== undefined ? load.unmatchedSelections : 0;
    if (stale === 0 && load.faces.length === 0)
      return text.loadMatchesNoFace(name);
    if (stale > 0)
      return load.faces.length === 0
        ? text.loadStaleNoLoad(name, stale)
        : text.loadStalePartial(name, stale);
    const off = load.faces.filter(
      (face) => !loadable.has(faceKey(face)),
    ).length;
    if (off > 0) return text.loadOffBoundary(name, off, load.faces.length);
  }
  return null;
}

// A temperature change on a model that is not solved on the solid path
// (KOF-449): the shell, coupled and auto-shell solves and the optimizer apply
// no thermal load yet, so they refuse it rather than solve without it.
export function temperatureRefusal(
  where: "shell" | "coupled" | "auto-shell" | "optimization",
): string {
  const text = tr(refusalMessages);
  return where === "optimization"
    ? text.temperatureOptimization
    : where === "shell"
      ? text.temperatureShell
      : where === "coupled"
        ? text.temperatureCoupled
        : text.temperatureAutoShell;
}
