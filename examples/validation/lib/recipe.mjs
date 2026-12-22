// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The recipe of an example (KOF-322): the steps a user takes in the KoFEM GUI
// to build it from one STEP file — import, optional splits, mesh, material,
// supports, loads, optional ties between bodies, solve — and the Results-panel
// read-out that gives the number on its page. One recipe drives three things:
//
//   1. the node-side build (lib/pipeline.mjs): STEP → OCCT → split_geometry →
//      Netgen → app BCs on whole CAD faces → solve, which writes the analysis
//      file, the .step and the published number;
//   2. the GUI test (web/tests/examples-by-hand.spec.ts), which performs the
//      same steps with real clicks and reads the same number in the Results
//      panel;
//   3. the rule check (CI): every example has a recipe, a .step, no hexahedra,
//      every BC on whole CAD faces, and a read-out the Results panel shows.
//
// Units are the app's: N · mm · MPa · tonne.
//
// Faces are named by a point on them (`at`), never by an id: an id depends on
// OCCT's numbering after a split, a point is what a user clicks. Both the
// build and the GUI test resolve `at` with resolveFaceAt() below: the CAD face
// of the display tessellation's triangles nearest the point, within the
// tessellation's chordal deflection (the worker's deflection_relative 0.001 ×
// model size, the bounding-box diagonal of the tessellation — so a point on
// the true surface of a curved face resolves even where the facets cut inside
// it). Exactly one face may lie within that tolerance; none, or two (a point
// on or near an edge), throws. Keep `at` well inside its face, farther than
// that tolerance from every edge. The GUI test clicks the screen projection of
// the same point.
//
// @typedef {[number, number, number]} Point
//
// @typedef {{ at: Point }} FaceRef
//
// @typedef {object} Split               the "Split faces or bodies with a plane…" tool
// @property {"faces" | "bodies"} mode
// @property {FaceRef[]} [faces]         mode "faces": the faces to cut
// @property {Point} origin              a point on the cutting plane
// @property {Point} normal              the plane normal (an axis in the GUI)
//
// @typedef {object} MeshStep            the mesher options a user sets
// @property {number} maxElementSize     mm
// @property {number} [minElementSize]   mm; absent: maxElementSize / 10 (the
//                                       worker's default; the GUI test types
//                                       it into the Mesh panel's min field)
// @property {1 | 2} order               linear or quadratic elements
// @property {{ faces: FaceRef[], size: number }[]} [localSizes]
//                                       element sizes on faces (mm), as the
//                                       Mesh step's face sizes set them
// @property {{ faces: FaceRef[], size: number }[]} [regionSizes]
//                                       max element sizes of regions (mm), as
//                                       a region's row in the Mesh step sets
//                                       them; a region is named by a face on it
//
// @typedef {{ kind: "solid" } | { kind: "shell", thickness: number } | PlaneDiscretization | MixedDiscretization} Discretization
//   "solid", "shell" and the 2D kinds give every body that element type;
//   "mixed" gives each body its own.
//
// @typedef {object} MixedDiscretization  Geometry → Body → Element type, set
//                                       body by body (KOF-396)
// @property {"mixed"} kind
// @property {BodyType[]} bodies         every CAD body once, after the splits
//
// @typedef {object} BodyType            one body's element type
// @property {FaceRef} body              a point on one of the body's faces:
//                                       the body that face belongs to
// @property {"solid" | "shell"} kind
// @property {number} [thickness]        mm, kind "shell": the wall the app
//                                       measures (it has no thickness input)
//
// @typedef {object} PlaneDiscretization  Geometry / Body → Element type 2D
//                                       (KOF-522): the body's section in a
//                                       plane, meshed as 2D triangles
// @property {"planeStress" | "planeStrain"} kind
// @property {PlaneBasis} basis          the basis prompt's choice
// @property {number} thickness          mm: the thickness (plane stress) or
//                                       depth (plane strain) the body's field
//                                       holds; typed when it differs from the
//                                       depth the prompt measured
//
// @typedef {{ kind: "face", at: Point }
//         | { kind: "plane", normal: Point, offset: number }} PlaneBasis
//   "face": the planar face of the body that `at` lies on, picked in the view;
//   "plane": the cut plane normal·p = offset, normal +x, +y or +z (the
//   prompt's Normal X, Y or Z) and the offset in mm (its Offset field).
//
// @typedef {object} Material
// @property {string} name
// @property {number} young              MPa
// @property {number} poisson
// @property {number} density            tonne/mm³
// @property {number} [expansion]        thermal expansion coefficient α (1/°C),
//                                       required with a temperature change
//
// @typedef {object} RegionMaterial      Geometry → Body → Material, set on
//                                       one region (KOF-544)
// @property {FaceRef} region            a point on one of the region's faces:
//                                       the CAD solid that face belongs to
// @property {Material} material
//
// @typedef {object} Support
// @property {string} name
// @property {FaceRef[]} faces
// @property {(0|1|2)[]} dofs            Ux Uy Uz (shells may add 3 4 5 if the app offers them)
// @property {number} value              prescribed displacement, usually 0
//
// @typedef {object} Load
// @property {string} name
// @property {"force" | "pressure" | "moment"} kind
// @property {FaceRef[]} faces
// @property {Point} [components]        kind "force": total force [Fx, Fy, Fz] in N,
//                                       not all zero
// @property {number} [value]            kind "pressure": MPa along the inward normal;
//                                       kind "moment": N·mm about `axis`; non-zero
// @property {0 | 1 | 2} [axis]          kind "moment"
//
// @typedef {object} Tie                 a tie connection between two bodies (the
//                                       Constraints panel's Add → Tie): every
//                                       face of A, then every face of B, picked
//                                       with the other body hidden when it
//                                       stands in front of the face
// @property {string} name
// @property {FaceRef[]} facesA
// @property {FaceRef[]} facesB
// @property {"full" | "region"} extent
// @property {number} [searchDistance]   mm, extent "region" only, positive
// @property {"mpc" | "merge"} method    constraint (MPC) or node merge
//
// @typedef {object} Contact             a frictionless contact between two
//                                       surfaces (Boundary conditions → + Add →
//                                       Contact): every face of A, then every
//                                       face of B, picked as for a tie. The
//                                       solve finds where they touch; only
//                                       its sliding is set. Linear elements
//                                       only.
// @property {string} name
// @property {FaceRef[]} facesA
// @property {FaceRef[]} facesB
// @property {"finite"} [sliding]       paired anew on the displaced surfaces,
//                                       as the contact's Finite sliding sets
//                                       it; absent: small sliding
//
// @typedef {object} Probe               what the Results panel's hand check reads
//   One of:
//   { kind: "displacement", component: 0|1|2, faces: FaceRef[] }
//       mean displacement component over the nodes of the faces (mm) — the
//       distinct mesh vertices of the faces' surface triangles
//   { kind: "displacement", component: 0|1|2, at: Point }
//       the displacement component at the mesh node nearest `at` (mm)
//   { kind: "twist", axis: 0|1|2, faces: FaceRef[] }
//       mean rotation about `axis` through the faces' node centroid:
//       mean over nodes off the axis of (r × u)_axis / |r⊥|² (rad), where a
//       node is off the axis when |r⊥| exceeds 1e-6 of the largest |r⊥|
//   { kind: "stress", field: "vonMises", stat: "max", faces?: FaceRef[] }
//       the largest nodal von Mises stress (averaged to the nodes as the app
//       averages it), over the faces' nodes or the whole model (MPa)
//   { kind: "stress", field: StressField, surface?: ShellSurface, at: Point }
//       a stress component or principal stress (the Results field of that
//       name, e.g. "Normal stress σyy") at the surface point nearest `at`, as
//       a probe placed there by its coordinates reads it (MPa). `surface`
//       ("top", "middle" or "bottom") is required on a shell model and
//       absent on a solid one.
//   { kind: "contactForce", contact: string, unit: "N" }
//       the normal force the recipe's contact of that name carries (N), as
//       its Contact section shows it: pressure × area summed over its
//       conditions (KOF-660)
//   Any probe may carry `divideBy` (a positive number, e.g. the nominal
//   stress, to read Kt) and must carry `unit` ("mm", "rad", "MPa", "N", "").
//
//   A topology optimisation (`optimize`) is read out by one more kind:
//   { kind: "compliance", unit: "N·mm" }
//       the final compliance F·u of the run: the last iteration's compliance,
//       which the Results panel's Run summary shows as "Final compliance".
//       An optimum has no closed form, so this read-out carries no formula
//       and no reference; the page publishes the app's own value.
//
// @typedef {object} Readout             the hand check on the example's page
// @property {string} [quantityKey]      key in web/src/i18n/messages/handCheck.ts,
//                                       e.g. "tipDeflection"; every read-out but compliance
// @property {string} [quantity]         compliance only: "Final compliance",
//                                       a run summary, not a hand check
// @property {Probe} probe
// @property {string} [formula]          e.g. "−P·L³ / (3·E·I)"; none for compliance
// @property {number} [reference]        signed like the probe, in its unit;
//                                       none for compliance
//
// @typedef {object} Optimize            the Optimize panel of a topology-optimisation
//                                       study (SIMP, minimum compliance): the values
//                                       a user types. The run takes the place of the
//                                       static solve.
// @property {"min_compliance"} objective
// @property {number} volumeFraction     "Volume fraction", in (0, 1)
// @property {number} penalty            "Penalty p", ≥ 1
// @property {number} filterRadius       "Filter radius", mm, > 0
// @property {number} moveLimit          Advanced → "Move limit", in (0, 1]
// @property {number} maxIterations      Advanced → "Max iters", a whole number > 0
// @property {number} tolerance          Advanced → "Tolerance", > 0
// @property {boolean} projection        "Crisp design": the Heaviside projection
// @property {boolean} keepLoadsAndSupportsSolid  "Keep loads and supports solid"
//
// @typedef {object} Recipe
// @property {() => string} step         the STEP text of the geometry file the
//                                       page links (written as site/<id>.step)
// @property {Split[]} splits            applied in order, after import
// @property {Discretization} discretization
// @property {MeshStep} mesh
// @property {Material} material        every region's material, except those
//                                       regionMaterials names
// @property {RegionMaterial[]} [regionMaterials]
//                                       regions of a material of their own,
//                                       each named once; absent: none
// @property {Support[]} supports
// @property {Load[]} loads
// @property {Tie[]} [ties]              absent: the model has no tie
// @property {Contact[]} [contacts]      absent: the model has no contact
// @property {{ increments: number }} [largeDeformation]
//                                       solved with large deformation over
//                                       that many load increments, every
//                                       material linear elastic (St. Venant–
//                                       Kirchhoff), as the Solve panel's
//                                       Large deformation sets it; absent:
//                                       small deformation
// @property {{ formula: string }} [temperature]
//                                       a temperature change ΔT (°C) over the
//                                       model, a formula in x, y, z (mm), as
//                                       Boundary conditions → + Add →
//                                       Temperature change takes it; absent:
//                                       none
// @property {Optimize} [optimize]       a topology optimisation instead of the
//                                       static solve; read out by "compliance"
// @property {Readout} [readout]       the hand check; absent: none, for a model
//                                       its own test checks, not a published one

import {
  isStressField,
  SHELL_SURFACES,
  STRESS_FIELDS,
} from "../../../web/src/lib/stressFields.ts";
import { inLocale } from "../../../web/src/i18n/messages.ts";
import { handCheckMessages } from "../../../web/src/i18n/messages/handCheck.ts";

const HAND_CHECK_QUANTITIES = inLocale(handCheckMessages, "en");

/**
 * What a read-out compares, in English: the page's wording and the analysis
 * file's legacy `quantity`. A hand check's is the English of its catalog entry
 * (`quantityKey`), so the page, the file and the app name it alike.
 */
// The minimum element size: the recipe's, or max / 10 — the worker's default,
// which the GUI test types into the Mesh panel's min field.
export function minSizeOf(recipe) {
  const { maxElementSize, minElementSize } = recipe.mesh;
  return minElementSize === undefined ? maxElementSize / 10 : minElementSize;
}

export function readoutQuantity(readout) {
  if (readout.quantityKey === undefined) return readout.quantity;
  if (!Object.hasOwn(HAND_CHECK_QUANTITIES, readout.quantityKey))
    throw new Error(
      `readout.quantityKey "${readout.quantityKey}" has no entry in web/src/i18n/messages/handCheck.ts`,
    );
  return HAND_CHECK_QUANTITIES[readout.quantityKey];
}

/** Steel as the app seeds it (web/src/store/materialSlice.ts DEFAULT_MATERIAL). */
export const APP_STEEL = Object.freeze({
  name: "Steel",
  young: 210000,
  poisson: 0.3,
  density: 7.85e-9,
});

/**
 * A benchmark's material: E and ν as the benchmark sets them, typed into the
 * material form, which keeps its default density. The density does not enter
 * a static solve, and a weight a benchmark prescribes is entered as a load.
 */
export function benchmarkMaterial(name, young, poisson) {
  return { name, young, poisson, density: APP_STEEL.density };
}

// ── Resolving a face from a point ─────────────────────────────────────────────

/** The worker's tessellation chord tolerance, relative to the model size. */
export const DEFLECTION_RELATIVE = 0.001;

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/**
 * Distance from p to triangle abc (closest point by Voronoi region, Ericson,
 * Real-Time Collision Detection §5.1.5).
 */
export function triangleDistance(p, a, b, c) {
  const ab = sub(b, a),
    ac = sub(c, a),
    ap = sub(p, a);
  const d1 = dot(ab, ap),
    d2 = dot(ac, ap);
  const bp = sub(p, b);
  const d3 = dot(ab, bp),
    d4 = dot(ac, bp);
  const cp = sub(p, c);
  const d5 = dot(ab, cp),
    d6 = dot(ac, cp);
  const vc = d1 * d4 - d3 * d2;
  const vb = d5 * d2 - d1 * d6;
  const va = d3 * d6 - d5 * d4;
  const along = (o, d, t) => [
    o[0] + t * d[0],
    o[1] + t * d[1],
    o[2] + t * d[2],
  ];
  let q;
  if (d1 <= 0 && d2 <= 0) q = a;
  else if (d3 >= 0 && d4 <= d3) q = b;
  else if (d6 >= 0 && d5 <= d6) q = c;
  else if (vc <= 0 && d1 >= 0 && d3 <= 0) q = along(a, ab, d1 / (d1 - d3));
  else if (vb <= 0 && d2 >= 0 && d6 <= 0) q = along(a, ac, d2 / (d2 - d6));
  else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0)
    q = along(b, sub(c, b), (d4 - d3) / (d4 - d3 + (d5 - d6)));
  else {
    const denom = 1 / (va + vb + vc);
    q = along(along(a, ab, vb * denom), ac, vc * denom);
  }
  return Math.sqrt(dot(sub(p, q), sub(p, q)));
}

/** Bounding-box diagonal of points: the "model size". */
export function modelSize(points) {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const p of points)
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], p[k]);
      hi[k] = Math.max(hi[k], p[k]);
    }
  return Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
}

/**
 * The distance from `at` to the nearest triangle of every face, nearest
 * first: [[faceId, distance], …]. `surface` is { points: Point[], triangles:
 * [i, j, k][], faceIds: number[] } — a display tessellation as the store holds
 * it (stepSurface), or a mesh's surface triangles with their CAD face ids.
 */
export function faceDistances(surface, at) {
  const { points, triangles, faceIds } = surface;
  if (triangles.length !== faceIds.length)
    throw new Error(
      `faceDistances: ${triangles.length} triangles but ${faceIds.length} face ids`,
    );
  const best = new Map();
  triangles.forEach(([i, j, k], t) => {
    const d = triangleDistance(at, points[i], points[j], points[k]);
    const prev = best.get(faceIds[t]);
    if (prev === undefined || d < prev) best.set(faceIds[t], d);
  });
  return [...best].sort((x, y) => x[1] - y[1]);
}

/**
 * The CAD face (its 1-based id in `tess.faceIds`) a recipe's `at` names: the
 * one face of the display tessellation within its chordal deflection
 * (DEFLECTION_RELATIVE × model size) of the point. The facets of a curved face
 * cut inside it by up to that deflection, so on a large model they can pass
 * within it of a narrow face beside them (the 40 mm rim of a 10 m shell);
 * faces more than half the deflection farther than the nearest one do not
 * count. Throws when no face, or more than one (a point on or near an edge),
 * is left.
 * @param {{ points: Point[], triangles: [number, number, number][], faceIds: number[] }} tess
 * @param {Point} at
 * @returns {number}
 */
export function resolveFaceAt(tess, at) {
  if (!isPoint(at))
    throw new Error(
      `resolveFaceAt: expected a point, got ${JSON.stringify(at)}`,
    );
  const tol = DEFLECTION_RELATIVE * modelSize(tess.points);
  const dist = faceDistances(tess, at);
  const closest = dist.length > 0 ? dist[0][1] : Infinity;
  const near = dist
    .filter(([, d]) => d <= tol && d <= closest + tol / 2)
    .map(([id]) => id);
  if (near.length !== 1) {
    const nearest = dist
      .slice(0, 3)
      .map(([id, d]) => `face ${id} at ${d.toPrecision(3)} mm`)
      .join(", ");
    throw new Error(
      `the point [${at.join(", ")}] must lie on exactly one CAD face (within ${tol.toPrecision(3)} mm), ` +
        `found ${near.length ? `faces [${near.join(", ")}]` : "none"}; nearest: ${nearest}`,
    );
  }
  return near[0];
}

/** The element types a recipe may give its bodies. */
const DISCRETIZATIONS = [
  "solid",
  "shell",
  "planeStress",
  "planeStrain",
  "mixed",
];

/** Whether any body of the recipe is a Shell. */
export const hasShellBodies = (r) =>
  r.discretization.kind === "shell" ||
  (r.discretization.kind === "mixed" &&
    r.discretization.bodies.some((b) => b.kind === "shell"));

/** Whether any region of the recipe is a Beam (KOF-553). */
export const hasBeamBodies = (r) =>
  r.discretization.kind === "mixed" &&
  r.discretization.bodies.some((b) => b.kind === "beam");

// A mixed recipe's regions: each named by a point on one of its faces, Solid,
// Shell or Beam (the element types a mixed 3D model solves; a 2D body is
// never mixed with a 3D one), a shell with the thickness the app will
// measure. A region is a CAD solid: the Body panel sets the element type of
// each region of a split body on its own. Whether they name every region of
// the geometry once is checked when it is built.
function validateMixedDiscretization(at, d) {
  if (!Array.isArray(d.bodies) || d.bodies.length === 0)
    throw new Error(
      `${at}: a mixed discretization lists its bodies, each { body: { at }, kind }`,
    );
  d.bodies.forEach((b, i) => {
    const w = `${at}.discretization.bodies[${i}]`;
    if (!b || !isPoint(b.body?.at))
      throw new Error(
        `${w}: names its body by a point on one of its faces, body: { at: [x, y, z] }`,
      );
    if (b.kind !== "solid" && b.kind !== "shell" && b.kind !== "beam")
      throw new Error(`${w}: kind must be "solid", "shell" or "beam"`);
    if (b.kind === "shell" && !(b.thickness > 0))
      throw new Error(`${w}: a shell needs a positive thickness`);
    if (b.kind !== "shell" && b.thickness !== undefined)
      throw new Error(`${w}: a ${b.kind} region takes no thickness`);
  });
}

/** Whether a discretization makes the bodies 2D (plane stress or plane strain). */
export const isPlaneDiscretization = (d) =>
  d?.kind === "planeStress" || d?.kind === "planeStrain";

/** Whether the recipe's bodies are 2D. */
export const isPlaneRecipe = (r) => isPlaneDiscretization(r.discretization);

/**
 * The axis (0, 1, 2) of a unit axis normal [1, 0, 0], [0, 1, 0] or [0, 0, 1],
 * or undefined: the planes the split tool and the basis prompt's Normal X, Y
 * and Z offer.
 */
export function axisOfNormal(normal) {
  return [0, 1, 2].find((k) => normal.every((v, j) => v === (j === k ? 1 : 0)));
}

// A 2D body's basis and thickness, as the basis prompt and the body's
// thickness field take them.
function validatePlaneDiscretization(at, d) {
  const b = d.basis;
  if (!b || (b.kind !== "face" && b.kind !== "plane"))
    throw new Error(
      `${at}: a 2D body needs a basis, { kind: "face", at } or { kind: "plane", normal, offset }`,
    );
  if (b.kind === "face" && !isPoint(b.at))
    throw new Error(`${at}: a face basis names its face by a point, at`);
  if (b.kind === "plane") {
    if (!isPoint(b.normal) || axisOfNormal(b.normal) === undefined)
      throw new Error(
        `${at}: a cut plane's normal must be x, y or z ([1, 0, 0], [0, 1, 0] or [0, 0, 1]), as the basis prompt offers`,
      );
    if (!Number.isFinite(b.offset))
      throw new Error(`${at}: a cut plane needs an offset (mm)`);
  }
  if (!(d.thickness > 0))
    throw new Error(
      `${at}: a 2D body needs a positive thickness (plane stress) or depth (plane strain)`,
    );
}

const isPoint = (p) =>
  Array.isArray(p) && p.length === 3 && p.every((v) => Number.isFinite(v));

function faceRefs(refs, where) {
  if (!Array.isArray(refs) || refs.length === 0)
    throw new Error(`${where}: needs at least one face ({ at: [x, y, z] })`);
  refs.forEach((r, i) => {
    if (!r || !isPoint(r.at))
      throw new Error(`${where}.faces[${i}]: expected { at: [x, y, z] }`);
  });
}

/**
 * A material as the material form takes it; under a temperature change it
 * needs its expansion coefficient, which the thermal load reads.
 */
function validateMaterial(m, at, heated) {
  if (!m || typeof m.name !== "string" || !(m.young > 0) || !(m.density > 0))
    throw new Error(`${at} needs name, young > 0 and density > 0`);
  if (!(m.poisson > -1 && m.poisson < 0.5))
    throw new Error(`${at}.poisson must lie in (−1, 0.5)`);
  if (m.expansion !== undefined && !Number.isFinite(m.expansion))
    throw new Error(`${at}.expansion must be a number`);
  if (heated && !Number.isFinite(m.expansion))
    throw new Error(
      `${at}: a temperature change needs the expansion coefficient (expansion)`,
    );
}

// Every key a recipe may have (the Recipe typedef above): a key the pipeline
// does not build would otherwise be left out of the model without a word.
const RECIPE_KEYS = new Set([
  "step",
  "splits",
  "discretization",
  "mesh",
  "material",
  "regionMaterials",
  "supports",
  "loads",
  "ties",
  "contacts",
  "largeDeformation",
  "temperature",
  "optimize",
  "readout",
]);

/**
 * Checks a recipe's shape and throws a precise error on the first problem.
 * The build and the GUI test both call it, so neither guesses a default.
 * @param {string} id
 * @param {Recipe} r
 */
export function validateRecipe(id, r) {
  const at = `recipe "${id}"`;
  if (!r || typeof r !== "object") throw new Error(`${at}: missing`);
  const unknown = Object.keys(r).filter((key) => !RECIPE_KEYS.has(key));
  if (unknown.length > 0)
    throw new Error(`${at}: unknown key ${unknown.join(", ")}`);
  if (typeof r.step !== "function")
    throw new Error(`${at}: step must be a function returning STEP text`);
  if (!Array.isArray(r.splits))
    throw new Error(`${at}: splits must be an array`);
  r.splits.forEach((s, i) => {
    if (s.mode !== "faces" && s.mode !== "bodies")
      throw new Error(`${at}.splits[${i}]: mode must be "faces" or "bodies"`);
    if (s.mode === "faces") faceRefs(s.faces, `${at}.splits[${i}]`);
    if (!isPoint(s.origin) || !isPoint(s.normal))
      throw new Error(`${at}.splits[${i}]: origin and normal must be points`);
  });
  const d = r.discretization;
  if (!d || !DISCRETIZATIONS.includes(d.kind))
    throw new Error(
      `${at}: discretization.kind must be one of ${DISCRETIZATIONS.join(", ")}`,
    );
  if (d.kind === "shell" && !(d.thickness > 0))
    throw new Error(`${at}: a shell needs a positive thickness`);
  if (isPlaneRecipe(r)) validatePlaneDiscretization(at, d);
  if (d.kind === "mixed") validateMixedDiscretization(at, d);
  if (!(r.mesh?.maxElementSize > 0))
    throw new Error(`${at}: mesh.maxElementSize must be positive`);
  if (
    r.mesh.minElementSize !== undefined &&
    !(
      r.mesh.minElementSize >= 0 &&
      r.mesh.minElementSize <= r.mesh.maxElementSize
    )
  )
    throw new Error(
      `${at}: mesh.minElementSize must lie in [0, maxElementSize]`,
    );
  if (r.mesh.order !== 1 && r.mesh.order !== 2)
    throw new Error(`${at}: mesh.order must be 1 or 2`);
  if (r.mesh.regionSizes !== undefined) {
    if (!Array.isArray(r.mesh.regionSizes))
      throw new Error(
        `${at}: mesh.regionSizes must be an array (absent for none)`,
      );
    r.mesh.regionSizes.forEach((region, i) => {
      faceRefs(region.faces, `${at}.mesh.regionSizes[${i}]`);
      if (!(region.size > 0))
        throw new Error(`${at}.mesh.regionSizes[${i}]: size must be positive`);
    });
  }
  const m = r.material;
  validateMaterial(m, `${at}: material`, r.temperature !== undefined);
  if (r.regionMaterials !== undefined) {
    if (!Array.isArray(r.regionMaterials) || r.regionMaterials.length === 0)
      throw new Error(
        `${at}: regionMaterials must be a non-empty array (absent for none)`,
      );
    const names = new Set([m.name]);
    r.regionMaterials.forEach((entry, i) => {
      const w = `${at}.regionMaterials[${i}]`;
      faceRefs([entry?.region], `${w}.region`);
      validateMaterial(
        entry.material,
        `${w}.material`,
        r.temperature !== undefined,
      );
      // The Materials panel lists materials by name: two of one name could
      // not be told apart when a region's material is picked.
      if (names.has(entry.material.name))
        throw new Error(
          `${w}.material: another material is already called "${entry.material.name}"`,
        );
      names.add(entry.material.name);
    });
  }
  if (r.largeDeformation !== undefined) {
    const increments = r.largeDeformation?.increments;
    if (!Number.isInteger(increments) || increments < 1 || increments > 100)
      throw new Error(
        `${at}: largeDeformation.increments must be a whole number from 1 to 100, as the Solve panel takes it`,
      );
    if (r.contacts?.some((c) => c.sliding !== undefined))
      throw new Error(
        `${at}: a contact's sliding is for small deformation; large deformation always slides finitely`,
      );
  }
  if (!Array.isArray(r.supports) || r.supports.length === 0)
    throw new Error(`${at}: needs at least one support`);
  r.supports.forEach((s, i) => {
    faceRefs(s.faces, `${at}.supports[${i}]`);
    if (!Array.isArray(s.dofs) || s.dofs.length === 0)
      throw new Error(`${at}.supports[${i}]: dofs must be a non-empty array`);
    if (!Number.isFinite(s.value))
      throw new Error(`${at}.supports[${i}]: value must be a number`);
  });
  if (
    r.temperature !== undefined &&
    (typeof r.temperature?.formula !== "string" ||
      r.temperature.formula.trim() === "")
  )
    throw new Error(`${at}: temperature needs a formula`);
  if (
    !Array.isArray(r.loads) ||
    (r.loads.length === 0 && r.temperature === undefined)
  )
    throw new Error(`${at}: needs at least one load or a temperature change`);
  // A load the app's Load panel would refuse is refused here too, by the same
  // rule (web/src/components/panel/bcFormUtils.ts): a pressure must be non-zero
  // (parsePressure), a force or moment vector must not be all zero
  // (parseLoadVector) — a recipe's moment is one non-zero component.
  r.loads.forEach((l, i) => {
    const w = `${at}.loads[${i}]`;
    faceRefs(l.faces, w);
    if (l.kind === "force" && !isPoint(l.components))
      throw new Error(`${w}: a force needs components [Fx, Fy, Fz]`);
    if (l.kind === "force" && l.components.every((v) => v === 0))
      throw new Error(`${w}: an all-zero force — the app rejects it`);
    if (l.kind === "pressure" && !Number.isFinite(l.value))
      throw new Error(`${w}: a pressure needs a value`);
    if (l.kind === "pressure" && l.value === 0)
      throw new Error(`${w}: a zero pressure — the app rejects it`);
    if (
      l.kind === "moment" &&
      (![0, 1, 2].includes(l.axis) || !Number.isFinite(l.value))
    )
      throw new Error(`${w}: a moment needs an axis (0, 1, 2) and a value`);
    if (l.kind === "moment" && l.value === 0)
      throw new Error(`${w}: a zero moment — the app rejects it`);
    if (!["force", "pressure", "moment"].includes(l.kind))
      throw new Error(`${w}: kind must be force, pressure or moment`);
  });
  if (r.ties !== undefined) {
    if (!Array.isArray(r.ties))
      throw new Error(`${at}: ties must be an array (absent for none)`);
    r.ties.forEach((t, i) => {
      const w = `${at}.ties[${i}]`;
      if (typeof t?.name !== "string" || !t.name)
        throw new Error(`${w}: needs a name`);
      faceRefs(t.facesA, `${w}.facesA`);
      faceRefs(t.facesB, `${w}.facesB`);
      if (t.extent !== "full" && t.extent !== "region")
        throw new Error(`${w}: extent must be "full" or "region"`);
      if (t.extent === "region" && !(t.searchDistance > 0))
        throw new Error(`${w}: a region tie needs a positive searchDistance`);
      if (t.extent === "full" && t.searchDistance !== undefined)
        throw new Error(`${w}: a full tie takes no searchDistance`);
      if (t.method !== "mpc" && t.method !== "merge")
        throw new Error(`${w}: method must be "mpc" or "merge"`);
    });
  }
  if (r.contacts !== undefined) {
    if (!Array.isArray(r.contacts))
      throw new Error(`${at}: contacts must be an array (absent for none)`);
    r.contacts.forEach((c, i) => {
      const w = `${at}.contacts[${i}]`;
      if (typeof c?.name !== "string" || !c.name)
        throw new Error(`${w}: needs a name`);
      faceRefs(c.facesA, `${w}.facesA`);
      faceRefs(c.facesB, `${w}.facesB`);
      if (c.sliding !== undefined && c.sliding !== "finite")
        throw new Error(
          `${w}: sliding must be "finite" (absent for small sliding)`,
        );
      const extra = Object.keys(c).filter(
        (key) => !["name", "facesA", "facesB", "sliding"].includes(key),
      );
      if (extra.length > 0)
        throw new Error(
          `${w}: a contact has nothing to set but its name, faces and sliding, got ${extra.join(", ")}`,
        );
    });
  }
  const ro = r.readout;
  // A model checked by its own test has no hand check; a published example
  // needs one (cases/index.mjs, simulations/summary.mjs).
  if (ro === undefined && r.optimize === undefined) return;
  if (r.optimize !== undefined || ro?.probe?.kind === "compliance")
    return validateOptimization(at, r);
  if (
    !ro ||
    typeof ro.quantityKey !== "string" ||
    typeof ro.formula !== "string"
  )
    throw new Error(`${at}: readout needs quantityKey and formula`);
  if (ro.quantity !== undefined)
    throw new Error(
      `${at}: a hand check names its quantity by quantityKey; its English is the catalog's (web/src/i18n/messages/handCheck.ts), so readout.quantity is not set`,
    );
  readoutQuantity(ro);
  if (!Number.isFinite(ro.reference))
    throw new Error(`${at}: readout.reference must be a number`);
  const p = ro.probe;
  if (!p || typeof p.unit !== "string")
    throw new Error(`${at}: readout.probe needs a unit`);
  if (p.divideBy !== undefined && !(p.divideBy > 0))
    throw new Error(`${at}: readout.probe.divideBy must be positive`);
  if (p.kind === "displacement") {
    if (![0, 1, 2].includes(p.component))
      throw new Error(`${at}: displacement probe needs component 0, 1 or 2`);
    if ((p.faces === undefined) === (p.at === undefined))
      throw new Error(
        `${at}: displacement probe needs exactly one of faces or at`,
      );
    if (p.faces) faceRefs(p.faces, `${at}.readout.probe`);
    else if (!isPoint(p.at)) throw new Error(`${at}: probe.at must be a point`);
  } else if (p.kind === "twist") {
    if (![0, 1, 2].includes(p.axis))
      throw new Error(`${at}: twist probe needs axis 0, 1 or 2`);
    faceRefs(p.faces, `${at}.readout.probe`);
  } else if (p.kind === "stress" && p.at !== undefined) {
    if (!isStressField(p.field))
      throw new Error(
        `${at}: a stress probe at a point needs field one of ${STRESS_FIELDS.join(", ")}`,
      );
    if (!isPoint(p.at)) throw new Error(`${at}: probe.at must be a point`);
    const shell = hasShellBodies(r);
    if (shell && !SHELL_SURFACES.includes(p.surface))
      throw new Error(
        `${at}: a stress probe on a shell needs surface "top", "middle" or "bottom"`,
      );
    if (!shell && p.surface !== undefined)
      throw new Error(
        `${at}: a solid has one stress per element; its stress probe takes no surface`,
      );
    if (p.faces !== undefined || p.stat !== undefined)
      throw new Error(
        `${at}: a stress probe at a point takes no faces or stat`,
      );
  } else if (p.kind === "stress") {
    if (p.field !== "vonMises" || p.stat !== "max")
      throw new Error(
        `${at}: stress probe supports field "vonMises", stat "max"`,
      );
    if (p.faces !== undefined) faceRefs(p.faces, `${at}.readout.probe`);
  } else if (p.kind === "contactForce") {
    if (p.unit !== "N")
      throw new Error(`${at}: a contact force probe reads newtons, unit "N"`);
    if (!(r.contacts ?? []).some((c) => c.name === p.contact))
      throw new Error(
        `${at}: the contact force probe names contact ${JSON.stringify(p.contact)}, which the recipe does not have`,
      );
    if (p.faces !== undefined || p.at !== undefined)
      throw new Error(
        `${at}: a contact force probe names its contact, not faces or a point`,
      );
  } else throw new Error(`${at}: unknown probe kind "${p.kind}"`);
}

// A topology-optimisation recipe: the Optimize panel's settings, read out by
// the final compliance, and nothing a static read-out has.
function validateOptimization(at, r) {
  const o = r.optimize;
  if (!o || typeof o !== "object")
    throw new Error(
      `${at}: a compliance read-out needs an optimize step (the Optimize panel's settings)`,
    );
  if (o.objective !== "min_compliance")
    throw new Error(
      `${at}: optimize.objective must be "min_compliance", the objective a compliance read-out reports`,
    );
  const check = (key, ok, requirement) => {
    if (typeof o[key] !== "number" || !ok(o[key]))
      throw new Error(`${at}: optimize.${key} must be ${requirement}`);
  };
  check("volumeFraction", (v) => v > 0 && v < 1, "in (0, 1)");
  check("penalty", (v) => v >= 1, "≥ 1");
  check("filterRadius", (v) => v > 0, "positive");
  check("moveLimit", (v) => v > 0 && v <= 1, "in (0, 1]");
  check(
    "maxIterations",
    (v) => Number.isInteger(v) && v > 0,
    "a whole number > 0",
  );
  check("tolerance", (v) => v > 0, "positive");
  if (typeof o.projection !== "boolean")
    throw new Error(
      `${at}: optimize.projection must be true or false, the "Crisp design" box`,
    );
  if (typeof o.keepLoadsAndSupportsSolid !== "boolean")
    throw new Error(
      `${at}: optimize.keepLoadsAndSupportsSolid must be true or false, the "Keep loads and supports solid" box`,
    );
  if (r.mesh.order !== 1)
    throw new Error(
      `${at}: the optimizer runs on linear tetrahedra; mesh.order must be 1`,
    );
  const ro = r.readout;
  if (!ro || typeof ro.quantity !== "string")
    throw new Error(`${at}: readout needs a quantity`);
  if (ro.quantityKey !== undefined)
    throw new Error(
      `${at}: a compliance read-out is no hand check and takes no quantityKey`,
    );
  if (ro.probe?.kind !== "compliance" || ro.probe.unit !== "N·mm")
    throw new Error(
      `${at}: an optimisation is read out by its final compliance, probe { kind: "compliance", unit: "N·mm" }`,
    );
  if (ro.probe.divideBy !== undefined)
    throw new Error(`${at}: a compliance probe takes no divideBy`);
  if (ro.formula !== undefined || ro.reference !== undefined)
    throw new Error(
      `${at}: an optimum has no closed form, so a compliance read-out carries no formula or reference`,
    );
}
