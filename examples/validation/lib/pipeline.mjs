// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The node-side build of an example from its recipe (KOF-322): the steps a
// user takes in the KoFEM GUI, run through the same engine calls and the same
// app code, so the number this build publishes is the number the Results panel
// shows after a user rebuilds the example by hand.
//
//   import      tessellate_step on the recipe's STEP text (the worker's
//               loadGeometry), one property per CAD body, all Steel, each
//               Solid or Shell as the recipe's discretization says;
//   split       for each split: reload the current bytes, split_geometry with
//               the request the split tool sends, tessellate the new bytes;
//   mesh        generate_fem_mesh with the worker's exact options, in the same
//               engine instance, as the worker does after an import or edit;
//               a Shell body is then idealised to its mid-surface as the
//               worker does (buildMeshTimeShellModel), and the thickness it
//               measured is checked against the recipe's. A 2D body (KOF-522)
//               takes its basis as the basis prompt measures it (plane_basis
//               on a coarse section), its thickness as typed, and is meshed
//               in its plane as the Mesh step meshes it (the worker's
//               handlePlaneBasis, then the store's planeMeshModel);
//   material    the recipe's material, assigned to every region, then each
//               region material (KOF-544) to the region it names, as
//               Geometry → Body → Material assigns it;
//   supports,   one group per support / load, each face entry a whole CAD face
//   loads       (cadFaceId), its nodes those of the face on the mesh — or, for a
//               face a shell collapsed to its rim, an Edge entry with the rim
//               nodes of that face (web/src/lib/shellRim.ts); the solver
//               arrays are built by the app's own rebuildConstraints,
//               rebuildLoads and rebuildSurfaceLoads;
//   solve       the app's default solver: the all-solid AMG path of the worker
//               (weldTies → solveSolidInRust → expandTiedDisplacements) in the
//               Rust module, with the recipe's element order; an all-shell
//               model takes the worker's pure-shell path instead
//               (buildShellEngineInputs → solveShellInRust), and a 2D model
//               the plane solve (solvePayload → solvePlaneInRust), its
//               supports and loads acting on the section's edges of their
//               faces;
//   read-out    the recipe's probe, evaluated as lib/recipe.mjs defines it.
//
// A recipe with an `optimize` step runs the topology optimisation in place of
// the static solve, as the worker's handleTopOpt runs it: the app's optimizer
// in the Rust module (optimizeSolidInRust) with the Optimize panel's settings,
// read out by the final compliance.
//
// The app code is imported from web/src (bun runs TypeScript), so a change to
// how the app builds a load changes the published number with it — the build
// never re-implements it. Run under bun: `bun examples/validation/run.mjs`.

import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  axisOfNormal,
  hasBeamBodies,
  hasShellBodies,
  isPlaneRecipe,
  minSizeOf,
  readoutQuantity,
  validateRecipe,
} from "./recipe.mjs";
import {
  DEFLECTION_RELATIVE,
  faceDistances,
  modelSize,
  resolveFaceAt,
} from "../../../web/src/lib/faceAtPoint.ts";
import {
  rebuildConstraints,
  rebuildLoads,
  rebuildSurfaceLoads,
} from "../../../web/src/store/boundaryRebuild.ts";
import { summarizeComponents } from "../../../web/src/store/boundaryGroups.ts";
import { MATERIAL_PALETTE } from "../../../web/src/store/materialSlice.ts";
import { routeSolve, routeTopOpt } from "../../../web/src/lib/solve/route.ts";
import {
  amgUnavailableReason,
  modelAmgReason,
  solverChoice,
  solveSolidInRust,
} from "../../../web/src/lib/solve/amg.ts";
import {
  expandTiedDisplacements,
  weldTies,
} from "../../../web/src/lib/solve/solid.ts";
import { constraintTieCount } from "../../../web/src/lib/tie.ts";
import {
  modelRigidBodyInput,
  unheldBodiesMessage,
} from "../../../web/src/lib/solve/rigidBody.ts";
import { tieWeighting } from "../../../web/src/lib/solve/tieMortar.ts";
import {
  DEFAULT_AVERAGING,
  nodeExtremes,
  plottedField,
} from "../../../web/src/lib/resultField.ts";
import { anchorAtPoint, readProbes } from "../../../web/src/lib/resultProbe.ts";
import { contactSummaryOf } from "../../../web/src/lib/contact.ts";
import {
  shellMeshOptions,
  storedMesh,
} from "../../../web/src/lib/storedMesh.ts";
import { buildShellEngineInputs } from "../../../web/src/lib/solve/shell.ts";
import { solveShellInRust } from "../../../web/src/lib/solve/shellRust.ts";
import { optimizeSolidInRust } from "../../../web/src/lib/solve/topOptRust.ts";
import { modelShellRim } from "../../../web/src/lib/shellRim.ts";
import {
  freeBeamEndFaceNodes,
  meshBeamBodies,
  sharedFacesOf,
  withBeamModel,
  withBeamSections,
} from "../../../web/src/lib/beamBodies.ts";
import { beamSurfaces } from "../../../web/src/lib/beamSurface.ts";
import { detectInterfaces } from "../../../web/src/lib/interfaces.ts";
import { separateBodies } from "../../../web/src/lib/interfaceSplit.ts";
import { beamOrderRefusal } from "../../../web/src/lib/solve/refusals.ts";
import {
  propertiesAfterEdit,
  solidMaxSizes,
} from "../../../web/src/lib/regions.ts";
import {
  buildCoupledEngineInputs,
  coupledSupportOwners,
  mapMixedResult,
  mapMixedStress,
} from "../../../web/src/lib/solve/coupled.ts";
import { solveCoupledInRust } from "../../../web/src/lib/solve/coupledRust.ts";
import { NETGEN_OPTIONS } from "../../../web/src/lib/engineOptions.ts";
import {
  basisSectionSizes,
  meshPlaneBasisBodies,
} from "../../../web/src/lib/planeBasis.ts";
import { planeMeshModel } from "../../../web/src/lib/planeModel.ts";
import { solvePayload } from "../../../web/src/lib/solve/payload.ts";
import { solvePlaneInRust } from "../../../web/src/lib/solve/planeRust.ts";
import { planeSolveResult } from "../../../web/src/lib/planeResult.ts";

const here = dirname(fileURLToPath(import.meta.url));
const ENGINE = join(here, "../../../web/src/wasm/pkg");
const FEM = join(here, "../../../web/src/wasm/fem");

// The worker's tessellation options (solver.worker.ts loadGeometry): chord
// tolerance 0.1 % of the model's bounding-box diagonal.
const TESSELLATE = JSON.stringify({
  deflection_relative: DEFLECTION_RELATIVE,
  angular_deflection: 0.5,
  format: "step",
});

// ── Engines ───────────────────────────────────────────────────────────────────

let engineModule = null;
let engineFactory = null;

/**
 * A fresh instance of the C++ engine (OCCT + Netgen + MFEM). The 36 MB module
 * is compiled once; every call instantiates it anew, as the app's worker is
 * recreated, so no Netgen or OCCT state leaks from one build into the next.
 */
export async function freshEngine() {
  const wasm = join(ENGINE, "kofem_wasm_emcc.wasm");
  if (!existsSync(wasm))
    throw new Error(
      `${wasm} is missing: fetch the engine with scripts/fetch-wasm-engine.sh (cd web && bun run wasm:prepare)`,
    );
  engineModule ??= await WebAssembly.compile(readFileSync(wasm));
  engineFactory ??= (await import(join(ENGINE, "kofem_wasm_emcc.js"))).default;
  return engineFactory({
    print: () => {},
    printErr: () => {},
    instantiateWasm(imports, receive) {
      WebAssembly.instantiate(engineModule, imports).then((instance) =>
        receive(instance, engineModule),
      );
      return {};
    },
  });
}

let femModule = null;

/** The Rust finite-element module (web/src/wasm/fem), loaded once. */
export async function rustFem() {
  if (femModule) return femModule;
  const wasm = join(FEM, "kofem_wasm_bg.wasm");
  if (!existsSync(wasm))
    throw new Error(
      `${wasm} is missing: build it with bash scripts/build-fem-wasm.sh (cd web && bun run wasm:prepare)`,
    );
  const fem = await import(join(FEM, "kofem_wasm.js"));
  await fem.default({ module_or_path: readFileSync(wasm) });
  femModule = fem;
  return fem;
}

// ── Geometry helpers ──────────────────────────────────────────────────────────

const chunk3 = (flat) => {
  const out = new Array(flat.length / 3);
  for (let i = 0; i < out.length; i++)
    out[i] = [flat[3 * i], flat[3 * i + 1], flat[3 * i + 2]];
  return out;
};

const fmtPoint = (p) => `[${p.join(", ")}]`;

// The CAD face a point names on the display tessellation (lib/recipe.mjs
// resolveFaceAt, the function the GUI test uses too), with where it was named.
function resolveOnTessellation(at, tess, where) {
  try {
    return resolveFaceAt(tess, at);
  } catch (err) {
    throw new Error(`${where}: ${err.message}`);
  }
}

// ── The build ─────────────────────────────────────────────────────────────────

/**
 * Builds, meshes and solves an example from its recipe, as a user would in the
 * GUI. Throws on anything the GUI would not let the user do, or would do
 * differently, rather than guessing.
 *
 * @param {string} id
 * @param {import("./recipe.mjs").Recipe} recipe
 * @returns {Promise<RecipeBuild>}
 *
 * @typedef {object} RecipeBuild
 * @property {string} id
 * @property {string} stepText            the file the user imports (site/<id>.step)
 * @property {Uint8Array} stepBytes       the geometry after the splits
 * @property {{points, triangles, bodyIds, faceIds}} stepSurface
 *                                        the display tessellation, as the store holds it
 * @property {number} bodyCount
 * @property {{id, x, y, z}[]} nodes      node id = vertex index, as after meshing
 * @property {{id, type, nodeIds, propertyId}[]} elements   CTETRA (propertyId = CAD
 *                                        body), or CTRIA3 shell facets (propertyId =
 *                                        the PSHELL section of the idealised body)
 * @property {[number, number, number][]} surfaceTriangles
 * @property {number[]} surfaceFaceIds    CAD face of each surface triangle
 * @property {object | null} midSurfaceLinks the CAD mid-surface links (lib/cadShell), or null
 * @property {object[]} shellRoutes       one route per Shell body (KOF-498)
 * @property {{maxElementSize, minElementSize, order, localSizes, regionSizes}} meshSettings
 *                                        localSizes: [{faceIds, size}], the face sizes;
 *                                        regionSizes: {solidId: size}, the region sizes
 * @property {object[]} materials         the store's material table
 * @property {object[]} properties        one per CAD body
 * @property {object[]} bcGroups          NamedBcGroup[]
 * @property {object[]} loadGroups        NamedLoadGroup[]
 * @property {object[]} tieGroups         TieGroup[] (the recipe's ties)
 * @property {number} nextFaceEntryId
 * @property {object | null} handCheck    the analysis file's handCheck block
 *                                        (null for an optimisation)
 * @property {{displacements: Float64Array, vonMises: Float64Array} | null} result
 *                                        the static solve (null for an optimisation)
 * @property {{settings, density, history, seconds}} [optimization]
 *                                        the run, for a recipe with `optimize`
 * @property {object} solvePayload        the payload the worker's solve or
 *                                        optimize receives for this model
 * @property {{spec, divideBy?}} [probe]  the recipe's probe, resolved (static
 *                                        solves only), for evaluateProbe
 * @property {{body, section, surface}[]} [beams]
 *                                        each Beam region of a static solve:
 *                                        its section and its swept surface
 *                                        with displacement and stress
 * @property {number} fe                  the probe's value (÷ divideBy), or the
 *                                        final compliance of an optimisation
 *                                        (undefined with skipOptimization)
 *
 * With `skipOptimization`, a recipe with `optimize` stops once the model is
 * set up: no optimization runs, `optimization` and `fe` are left out, and the
 * caller optimizes `solvePayload` itself.
 */
export async function buildFromRecipe(
  id,
  recipe,
  { skipOptimization = false } = {},
) {
  validateRecipe(id, recipe);
  const where = `recipe "${id}"`;
  const shell = hasShellBodies(recipe);
  if (shell && recipe.mesh.order !== 1)
    throw new Error(
      `${where}: a shell facet, and a tetrahedron coupled to one, is linear whatever element order the mesh panel shows — give a recipe with a Shell body mesh.order 1`,
    );

  // The app joins beams to linear or quadratic tetrahedra (route.ts
  // routeBeams).
  const beamOrder = hasBeamBodies(recipe)
    ? beamOrderRefusal(recipe.mesh.order)
    : null;
  if (beamOrder !== null) throw new Error(`${where}: ${beamOrder}`);

  // ── Import ──────────────────────────────────────────────────────────────────
  const stepText = recipe.step();
  if (typeof stepText !== "string" || !stepText.startsWith("ISO-10303-21"))
    throw new Error(`${where}: step() must return ISO-10303-21 STEP text`);
  const mesher = await freshEngine();
  let stepBytes = new TextEncoder().encode(stepText);
  let tess = loadGeometry(mesher, stepBytes, `${where}: import`);
  // The store's property table: an import makes every solid a body of its
  // own; a split maps it as applyGeometryEdit does, the pieces of a split body
  // staying regions of it, connected at the cut (KOF-257).
  let cadProperties = Array.from(
    { length: Math.max(1, tess.bodyCount) },
    (_, i) => ({
      id: i + 1,
      materialId: 1,
      // A new body is Solid until the user picks its element type (bodyTypes).
      discretization:
        recipe.discretization.kind === "mixed"
          ? "solid"
          : recipe.discretization.kind,
    }),
  );

  // ── Splits (the worker's handleSplitGeometry) ──────────────────────────────
  recipe.splits.forEach((split, i) => {
    const at = `${where}.splits[${i}]`;
    const plane = splitPlane(split, at);
    const faceIds =
      split.mode === "faces"
        ? distinct(
            split.faces.map((f, k) =>
              resolveOnTessellation(f.at, tess, `${at}.faces[${k}]`),
            ),
            `${at}.faces`,
          )
        : [];
    engineCall(mesher, `${at}: reloading the geometry`, () =>
      mesher.tessellate_step(stepBytes, TESSELLATE),
    ); // reloadForEdit
    const { bytes, bodySources } = engineCall(
      mesher,
      `${at}: split_geometry`,
      () =>
        mesher.split_geometry(
          JSON.stringify({
            mode: split.mode,
            ...plane,
            ...(split.mode === "faces" ? { faceIds } : {}),
          }),
        ),
    );
    stepBytes = bytes;
    tess = loadGeometry(mesher, stepBytes, at);
    const sources = Array.from(bodySources);
    if (sources.length !== Math.max(1, tess.bodyCount))
      throw new Error(
        `${at}: split_geometry reports ${sources.length} body sources for ${tess.bodyCount} bodies`,
      );
    cadProperties = propertiesAfterEdit(cadProperties, sources, "regions");
  });

  // ── Element types, region by region (Geometry → Body → Element type) ─────
  const bodyTypes = bodyTypesOf(recipe, tess, cadProperties, where);
  cadProperties = cadProperties.map((p) => ({
    ...p,
    discretization: bodyTypes.get(p.id).kind,
  }));

  // ── Mesh (the worker's handleVolumeMesh) ───────────────────────────────────
  const maxElementSize = recipe.mesh.maxElementSize;
  const minElementSize = minSizeOf(recipe);
  // Face sizes (KOF-394), picked in the Mesh step on the geometry as it is now.
  const localSizes = (recipe.mesh.localSizes ?? []).map((local, k) => {
    const at = `${where}: mesh.localSizes[${k}]`;
    if (!(local.size > 0) || local.size < minElementSize)
      throw new Error(
        `${at}: size ${local.size} mm must be positive and at least the min element size ${minElementSize} mm`,
      );
    return {
      faceIds: local.faces.map((f, j) =>
        resolveOnTessellation(f.at, tess, `${at}.faces[${j}]`),
      ),
      size: local.size,
    };
  });
  // Region sizes (KOF-257), typed into a region's row of the Mesh step: the
  // region is the solid a picked face belongs to.
  const regionSizes = {};
  (recipe.mesh.regionSizes ?? []).forEach((region, k) => {
    const at = `${where}: mesh.regionSizes[${k}]`;
    if (!(region.size > 0) || region.size < minElementSize)
      throw new Error(
        `${at}: size ${region.size} mm must be positive and at least the min element size ${minElementSize} mm`,
      );
    region.faces.forEach((f, j) => {
      const face = resolveOnTessellation(f.at, tess, `${at}.faces[${j}]`);
      const solid = tess.bodyIds[tess.faceIds.indexOf(face)];
      if (
        regionSizes[solid] !== undefined &&
        regionSizes[solid] !== region.size
      )
        throw new Error(
          `${at}.faces[${j}]: region ${solid} already has the size ${regionSizes[solid]} mm`,
        );
      regionSizes[solid] = region.size;
    });
  });
  cadProperties = cadProperties.map((p) =>
    regionSizes[p.id] === undefined
      ? p
      : { ...p, maxElementSize: String(regionSizes[p.id]) },
  );
  // The store's material table: the recipe's material, then each region
  // material (KOF-544) in recipe order, as the Materials panel creates them.
  const regionMaterials = recipe.regionMaterials ?? [];
  const materials = [
    recipe.material,
    ...regionMaterials.map((entry) => entry.material),
  ].map((mat, i) => ({
    id: i + 1,
    name: mat.name,
    young: mat.young,
    poisson: mat.poisson,
    density: mat.density,
    // The law the Materials panel gives a new material (materialSlice).
    law: "linearElastic",
    ...(mat.expansion === undefined ? {} : { expansion: mat.expansion }),
    color: MATERIAL_PALETTE[i % MATERIAL_PALETTE.length],
  }));
  // Each region material on the region it names, as Geometry → Body →
  // Material assigns it on the geometry after the splits.
  const regionMaterialOf = new Map();
  regionMaterials.forEach((entry, k) => {
    const at = `${where}: regionMaterials[${k}]`;
    const face = resolveOnTessellation(entry.region.at, tess, `${at}.region`);
    const solid = tess.bodyIds[tess.faceIds.indexOf(face)];
    if (regionMaterialOf.has(solid))
      throw new Error(
        `${at}.region: region ${solid} already has a material ("${regionMaterialOf.get(solid).name}")`,
      );
    regionMaterialOf.set(solid, materials[k + 1]);
  });
  cadProperties = cadProperties.map((p) =>
    regionMaterialOf.has(p.id)
      ? { ...p, materialId: regionMaterialOf.get(p.id).id }
      : p,
  );
  const solidSizes = solidMaxSizes(
    cadProperties.map((p) => p.id),
    regionSizes,
    maxElementSize,
  );

  const plane = isPlaneRecipe(recipe);
  const meshed = plane
    ? await meshPlaneLikeTheApp({
        where,
        recipe,
        stepBytes,
        tess,
        cadProperties,
        maxElementSize,
        minElementSize,
        solidSizes,
        localSizes,
      })
    : await meshVolumeLikeTheApp({
        where,
        recipe,
        mesher,
        stepBytes,
        tess,
        cadProperties,
        bodyTypes,
        maxElementSize,
        minElementSize,
        solidSizes,
        localSizes,
      });
  const { nodes, elements, surfaceTriangles, surfaceFaceIds, properties } =
    meshed;
  const nNodes = nodes.length;
  // The faces a shell collapsed to the rim of its mid-surface, or whose edges
  // bound a 2D section (none for solids).
  const rim = modelShellRim(
    {
      nodes,
      elements,
      surfaceTriangles,
      surfaceFaceIds,
      midSurfaceLinks: meshed.midSurfaceLinks,
      planeEdges: meshed.planeMesh?.edges ?? null,
    },
    tess,
  );
  const meshSurface = {
    points: nodes.map((n) => [n.x, n.y, n.z]),
    triangles: surfaceTriangles,
    faceIds: surfaceFaceIds,
  };

  // Every face a recipe names is resolved on the display tessellation (what
  // the user clicks), then checked against the mesh: the nearest surface
  // triangle of the mesh must carry the same CAD face id, so the two
  // numberings cannot silently disagree.
  const nodesOfFace = new Map();
  // A 2D section on a cut plane lies on no CAD face: its surface names none.
  if (surfaceFaceIds !== null)
    surfaceTriangles.forEach((tri, t) => {
      const face = surfaceFaceIds[t];
      if (!nodesOfFace.has(face)) nodesOfFace.set(face, new Set());
      for (const v of tri) nodesOfFace.get(face).add(v);
    });
  const resolve = (refs, at, { rimFaces = false } = {}) =>
    distinct(
      refs.map((ref, k) => {
        const label = `${at}.faces[${k}]`;
        const face = resolveOnTessellation(ref.at, tess, label);
        // A face a shell collapsed to its rim, or a face a 2D section meets
        // in an edge: picked as an Edge selection.
        if (rimFaces && isRimFace(face)) return face;
        if (beamEndNodes.has(face)) return face;
        if (surfaceFaceIds === null)
          throw new Error(
            `${label}: CAD face ${face} does not meet the 2D section in an edge, and the section on a cut plane lies on no face`,
          );
        const nearest = faceDistances(meshSurface, ref.at)[0];
        if (!nearest || nearest[0] !== face)
          throw new Error(
            `${label}: the point ${fmtPoint(ref.at)} is on CAD face ${face} of the geometry, but the nearest surface triangle of the mesh is on face ${nearest?.[0]}`,
          );
        if (!nodesOfFace.has(face))
          throw new Error(
            `${label}: CAD face ${face} is not on the mesh's surface${shell ? " nor on the rim of its shell mid-surface" : plane ? " nor meets the 2D section in an edge" : ""}`,
          );
        return face;
      }),
      `${at}.faces`,
    );
  const faceNodes = (face) => [...nodesOfFace.get(face)].sort((a, b) => a - b);
  const isRimFace = (face) =>
    !nodesOfFace.has(face) && rim.nodesByFace.has(face);
  // A Beam region's end face that meets no solid: picked as a face, it is the
  // beam's end node (the store's freeBeamEndFaceNodes, KOF-552).
  const beamEndNodes = freeBeamEndFaceNodes(
    { nodes, elements, surfaceFaceIds },
    properties,
  );

  // ── Model: material, bodies, supports, loads (the store's groups) ──────────
  let nextFaceEntryId = 1;
  // toFaceEntries: one entry per pick, labelled "Face n" for a whole CAD face
  // on the mesh surface, "Edge n" for the rim a shell collapsed a face to or
  // the edges a 2D section meets a face in. A selection holds faces or edges,
  // not both: the panel picks one or the other.
  const entries = (faces, at) => {
    const edges = faces.filter(isRimFace);
    if (edges.length > 0 && edges.length !== faces.length)
      throw new Error(
        `${at}: mixes faces on the mesh surface with faces a shell collapsed to its rim — the panel picks Faces or Edges, not both`,
      );
    const geometry = edges.length > 0 ? "edge" : "face";
    return faces.map((cadFaceId, k) => ({
      id: nextFaceEntryId++,
      label: `${geometry === "edge" ? "Edge" : "Face"} ${k + 1}`,
      nodeIds:
        geometry === "edge"
          ? rim.nodesByFace.get(cadFaceId)
          : beamEndNodes.has(cadFaceId)
            ? beamEndNodes.get(cadFaceId)
            : faceNodes(cadFaceId),
      geometry,
      cadFaceId,
    }));
  };
  const supportFaces = recipe.supports.map((s, i) =>
    resolve(s.faces, `${where}.supports[${i}]`, { rimFaces: shell || plane }),
  );
  const loadFaces = recipe.loads.map((l, i) =>
    resolve(l.faces, `${where}.loads[${i}]`, { rimFaces: shell || plane }),
  );
  // The panel offers Rx, Ry, Rz on shell models only.
  const hasShells = elements.some((e) => e.type === "CTRIA3");
  const dofLimit = hasShells ? 5 : 2;
  const bcGroups = recipe.supports.map((s, i) => {
    if (!s.dofs.every((d) => Number.isInteger(d) && d >= 0 && d <= dofLimit))
      throw new Error(
        hasShells
          ? `${where}.supports[${i}]: a shell support fixes Ux … Rz (dofs 0 … 5), got [${s.dofs.join(", ")}]`
          : `${where}.supports[${i}]: a solid support fixes Ux, Uy, Uz (dofs 0, 1, 2) only, got [${s.dofs.join(", ")}]`,
      );
    return {
      id: i + 1,
      name: s.name,
      dofs: [...s.dofs],
      values: s.dofs.map(() => s.value),
      faces: entries(supportFaces[i], `${where}.supports[${i}]`),
    };
  });
  const loadGroups = recipe.loads.map((l, i) => {
    const faces = entries(loadFaces[i], `${where}.loads[${i}]`);
    const group = { id: i + 1, name: l.name };
    if (l.kind === "pressure")
      return { ...group, dof: 0, totalForce: l.value, faces, kind: "pressure" };
    const components =
      l.kind === "force"
        ? [...l.components]
        : [0, 1, 2].map((axis) => (axis === l.axis ? l.value : 0));
    // validateRecipe has refused a load the app rejects (a zero pressure, an
    // all-zero force or moment).
    return {
      ...group,
      ...summarizeComponents(components, l.kind),
      components,
      faces,
      kind: l.kind,
    };
  });

  // Ties as the Constraints panel makes them (tieSlice addTieGroup): the two
  // picked surfaces as face entries, numbered after the supports' and loads'.
  const tieGroups = (recipe.ties ?? []).map((t, i) => {
    const facesA = entries(
      resolve(t.facesA, `${where}.ties[${i}].facesA`),
      `${where}.ties[${i}].facesA`,
    );
    const facesB = entries(
      resolve(t.facesB, `${where}.ties[${i}].facesB`),
      `${where}.ties[${i}].facesB`,
    );
    return {
      id: i + 1,
      name: t.name,
      facesA,
      facesB,
      extent: t.extent,
      searchDistance: t.extent === "region" ? t.searchDistance : 0,
      method: t.method,
    };
  });

  // Contacts as the Contact panel makes them (contactSlice
  // createContactGroup): the two picked surfaces as face entries, numbered on
  // their own.
  const contactGroups = (recipe.contacts ?? []).map((c, i) => ({
    id: i + 1,
    name: c.name,
    facesA: entries(
      resolve(c.facesA, `${where}.contacts[${i}].facesA`),
      `${where}.contacts[${i}].facesA`,
    ),
    facesB: entries(
      resolve(c.facesB, `${where}.contacts[${i}].facesB`),
      `${where}.contacts[${i}].facesB`,
    ),
    finiteSliding: c.sliding === "finite",
  }));

  const elementOrder = recipe.mesh.order;
  const payload = {
    kind: "volume",
    nodes,
    elements,
    materials,
    properties,
    constraints: rebuildConstraints(bcGroups),
    loads: rebuildLoads(loadGroups, nodes, []),
    surfaceLoads: rebuildSurfaceLoads(loadGroups, elements, []),
    // The temperature change the recipe sets, as Boundary conditions → +Add →
    // Temperature change stores it.
    temperature: recipe.temperature
      ? { formula: recipe.temperature.formula }
      : null,
    tieGroups,
    couplings: [],
    contacts: contactGroups,
    // Large deformation as the Solve panel sets it (largeDeformationSetting).
    largeDeformation: recipe.largeDeformation
      ? { increments: recipe.largeDeformation.increments }
      : null,
    elementOrder,
    // Unchosen, as the app holds it until the user picks a solver: the solve
    // takes the first method the model runs (solverChoice).
    solverMethod: null,
  };
  // What the app holds once the model is set up, solved or not.
  const model = () => ({
    id,
    stepText,
    stepBytes,
    stepSurface: {
      points: tess.points,
      triangles: tess.triangles,
      bodyIds: tess.bodyIds,
      faceIds: tess.faceIds,
    },
    bodyCount: tess.bodyCount,
    nodes,
    elements,
    surfaceTriangles,
    surfaceFaceIds,
    midSurfaceLinks: meshed.midSurfaceLinks,
    shellRoutes: meshed.shellRoutes,
    planeMesh: meshed.planeMesh,
    meshSettings: {
      maxElementSize,
      minElementSize,
      order: elementOrder,
      localSizes,
      regionSizes,
    },
    materials,
    properties,
    bcGroups,
    loadGroups,
    tieGroups,
    contactGroups,
    temperature: payload.temperature,
    nextFaceEntryId,
  });

  // ── Optimize (the worker's handleTopOpt), in place of the static solve ─────
  if (recipe.optimize && skipOptimization)
    return {
      ...model(),
      handCheck: null,
      result: null,
      solvePayload: payload,
    };
  if (recipe.optimize) {
    const optimization = await optimizeLikeTheApp(
      where,
      payload,
      recipe.optimize,
    );
    return {
      ...model(),
      handCheck: null,
      result: null,
      optimization,
      solvePayload: payload,
      fe: optimization.history.at(-1).compliance,
    };
  }

  // ── Solve (the worker's handleSolve) ───────────────────────────────────────
  // A 2D model sends a plane model (solvePayload), with no 3D mesh.
  const solved = plane
    ? solvePayload({
        ...payload,
        planeMesh: meshed.planeMesh,
        bcGroups,
        loadGroups,
        couplingGroups: [],
        contactGroups,
        surfaceTriangles,
        surfaceFaceIds,
        largeDeformation: false,
        loadIncrements: 1,
      })
    : payload;
  const route = routeSolve(solved);
  // Excludes import and meshing.
  const solveStart = performance.now();
  const result =
    route.path === "shell"
      ? await solveShell(payload, where)
      : route.path === "coupled"
        ? await solveMixed(
            { ...payload, surfaceTriangles, surfaceFaceIds },
            route,
            where,
          )
        : route.path === "solid"
          ? await solveSolid(payload, where)
          : route.path === "plane"
            ? await solvePlane(solved.plane, solved, where)
            : unsupportedRoute(route.path, where);
  const solveSeconds = (performance.now() - solveStart) / 1000;
  if (result.displacements.length !== 3 * nNodes)
    throw new Error(
      `${where}: the solve returned ${result.displacements.length / 3} displacements for ${nNodes} nodes`,
    );

  const solvedModel = {
    ...model(),
    result,
    solvePayload: solved,
    solveSeconds,
    beams: solvedBeams({ nodes, elements, properties, materials, result }),
  };
  if (recipe.readout === undefined)
    return { ...solvedModel, handCheck: null, probe: null, fe: null };

  // ── Read-out ────────────────────────────────────────────────────────────────
  const ro = recipe.readout;
  const probeFaces = ro.probe.faces
    ? resolve(ro.probe.faces, `${where}.readout.probe`)
    : null;
  const probe =
    ro.probe.kind === "contactForce"
      ? contactForceProbe(ro.probe, contactGroups, `${where}.readout.probe`)
      : resolvedProbe(ro.probe, probeFaces);
  const fe = evaluateProbe(probe, {
    nodes,
    elements,
    properties,
    surfaceTriangles,
    surfaceFaceIds,
    result,
    contactGroups,
  });

  const handCheck = {
    quantityKey: ro.quantityKey,
    quantity: readoutQuantity(ro),
    formula: ro.formula,
    reference: ro.reference,
    unit: ro.probe.unit,
    ...(probe.divideBy !== undefined ? { divideBy: probe.divideBy } : {}),
    probe: probe.spec,
    assumes: {
      loads: loadGroups.map((g, i) => {
        const l = recipe.loads[i];
        const cadFaceIds = loadFaces[i];
        if (l.kind === "force")
          return { kind: "force", force: [...l.components], cadFaceIds };
        if (l.kind === "pressure")
          return { kind: "pressure", value: l.value, cadFaceIds };
        return { kind: "moment", axis: l.axis, value: l.value, cadFaceIds };
      }),
      supports: recipe.supports.map((s, i) => ({
        dofs: [...s.dofs],
        value: s.value,
        cadFaceIds: supportFaces[i],
      })),
      ...assumedMaterials(materials, properties),
      ...(payload.temperature ? { temperature: payload.temperature } : {}),
    },
  };

  return { ...solvedModel, handCheck, probe, fe };
}

// Each Beam region of a solved build (KOF-553): its section as the solve
// took it (withBeamSections) and its swept surface with the displacement and
// stress tensor at every vertex, as the Results view draws it (beamSurfaces).
// Empty without beams.
function solvedBeams(model) {
  const surfaces = beamSurfaces(model.result, model);
  const sections = withBeamSections(model.properties, model.materials);
  return surfaces.map((surface) => {
    const section = sections.find((p) => p.id === surface.body)?.beam;
    if (section === undefined)
      throw new Error(
        `beam region ${surface.body} is drawn on the results but has no section`,
      );
    return { body: surface.body, section, surface };
  });
}

// The material the hand check assumes: one material's E, ν (and α, when it
// has one) for a model of one material, else the material of every region
// (handCheck.ts AssumedMaterials). A shell section counts as the region it was
// derived from.
function assumedMaterials(materials, properties) {
  const alpha = (mat) =>
    mat.expansion === undefined ? {} : { expansion: mat.expansion };
  const used = new Set(properties.map((p) => p.materialId));
  if (used.size === 1) {
    const mat = materials.find((x) => used.has(x.id));
    return { young: mat.young, poisson: mat.poisson, ...alpha(mat) };
  }
  const regions = new Map();
  for (const p of properties) {
    const solid = p.sourceBodyId ?? p.id;
    const mat = materials.find((x) => x.id === p.materialId);
    const prev = regions.get(solid);
    if (prev && prev !== mat)
      throw new Error(
        `region ${solid}: its shell sections are of different materials`,
      );
    regions.set(solid, mat);
  }
  return {
    regions: [...regions]
      .sort(([a], [b]) => a - b)
      .map(([solid, mat]) => ({
        solid,
        young: mat.young,
        poisson: mat.poisson,
        ...alpha(mat),
      })),
  };
}

// The element type of every region (CAD solid), as the user sets it in
// Geometry → Body → Element type: the recipe's one type for all, or, for a
// mixed recipe, the type of the region each entry names by a point on one of
// its faces. Every region must be named exactly once.
function bodyTypesOf(recipe, tess, cadProperties, where) {
  const d = recipe.discretization;
  if (d.kind !== "mixed")
    return new Map(
      cadProperties.map((p) => [
        p.id,
        d.kind === "shell" ? { kind: d.kind, thickness: d.thickness } : d,
      ]),
    );
  const types = new Map();
  d.bodies.forEach((entry, i) => {
    const at = `${where}.discretization.bodies[${i}]`;
    const face = resolveOnTessellation(entry.body.at, tess, `${at}.body`);
    const solid = tess.bodyIds[tess.faceIds.indexOf(face)];
    if (!cadProperties.some((p) => p.id === solid))
      throw new Error(
        `${at}: CAD face ${face} is on solid ${solid}, which has no body`,
      );
    if (types.has(solid))
      throw new Error(`${at}: region ${solid} already has an element type`);
    types.set(
      solid,
      entry.kind === "shell"
        ? { kind: "shell", thickness: entry.thickness }
        : { kind: entry.kind },
    );
  });
  for (const p of cadProperties)
    if (!types.has(p.id))
      throw new Error(
        `${where}: region ${p.id} has no element type — a mixed recipe names every region (discretization.bodies)`,
      );
  return types;
}

// The worker's handleVolumeMesh: Netgen in the import's engine instance, then
// storedMesh. Each body has the element type the user gave it: on a Shell
// body the engine builds the mid-surface from the CAD faces where they pair
// (KOF-498), and storedMesh idealises the rest, as the worker does.
async function meshVolumeLikeTheApp({
  where,
  mesher,
  stepBytes,
  tess,
  cadProperties,
  bodyTypes,
  maxElementSize,
  minElementSize,
  solidSizes,
  localSizes,
}) {
  const shellBodyIds = new Set(
    cadProperties
      .filter((p) => bodyTypes.get(p.id).kind === "shell")
      .map((p) => p.id),
  );
  const shell = shellBodyIds.size > 0;
  if (shell) await rustFem(); // the thin-wall rule and idealisation run in Rust
  const beamBodies = await meshBeamBodiesLikeTheApp({
    where,
    stepBytes,
    tess,
    cadProperties,
    maxElementSize,
  });
  const dto = engineCall(
    mesher,
    `${where}: Netgen could not mesh the geometry at max element size ${maxElementSize} mm (min ${minElementSize} mm)`,
    () =>
      mesher.generate_fem_mesh(
        JSON.stringify({
          max_element_size: maxElementSize,
          min_element_size: minElementSize,
          ...shellMeshOptions(shellBodyIds),
          ...(solidSizes ? { solid_max_sizes: solidSizes } : {}),
          ...(localSizes.length > 0
            ? {
                face_max_sizes: localSizes.flatMap(({ faceIds, size }) =>
                  faceIds.map((face) => ({ face, max_size: size })),
                ),
              }
            : {}),
          ...NETGEN_OPTIONS,
        }),
      ),
  );
  if ("overlaps" in dto)
    throw new Error(
      `${where}: Netgen reports ${dto.overlaps.length} surface-mesh overlaps — the app would ask the user to repair the geometry`,
    );
  mesher.free_geometry_cache();
  const meshed = storedMesh(
    dto,
    { properties: cadProperties, shellBodyIds, beamBodies },
    () => {},
  );
  // As volumeMesh.ts; the examples remove no interface.
  const stored = await separateBodies(meshed, null, cadProperties, rustFem);
  if (shell && !stored.properties)
    throw new Error(
      `${where}: the body is marked Shell, but meshing did not idealise it`,
    );
  const properties = stored.properties ?? cadProperties;
  if (shell) checkShellThickness(properties, cadProperties, bodyTypes, where);
  return {
    nodes: stored.nodes,
    elements: stored.elements,
    surfaceTriangles: stored.surfaceTriangles,
    surfaceFaceIds: stored.surfaceFaceIds,
    properties,
    midSurfaceLinks: stored.midSurfaceLinks,
    shellRoutes: stored.shellRoutes,
    planeMesh: null,
  };
}

// The Mesh step's beam bodies (volumeMesh.ts meshBeamBodiesFirst, KOF-552):
// the engine checks each Beam region and finds its axis, end faces and
// section, which Netgen meshes as a 2D face (meshBeamBodies, the worker's
// handleBeamBodies), in a fresh engine as the worker reset gives it. A region
// without a size of its own spaces its beam nodes at the global size.
async function meshBeamBodiesLikeTheApp({
  where,
  stepBytes,
  tess,
  cadProperties,
  maxElementSize,
}) {
  const beams = cadProperties.filter((p) => p.discretization === "beam");
  if (beams.length === 0) return [];
  await rustFem(); // the section mesh and the axis points come from Rust
  const interfaces = detectInterfaces(tess);
  if (interfaces === null)
    throw new Error(`${where}: the tessellation names no CAD faces`);
  const engine = await freshEngine();
  engineCall(engine, `${where}: loading the geometry for the beams`, () =>
    engine.tessellate_step(stepBytes, TESSELLATE),
  );
  const meshed = engineCall(engine, `${where}: meshing the beam sections`, () =>
    meshBeamBodies(
      engine,
      beams.map((p) => ({
        body: p.id,
        sharedFaces: sharedFacesOf(p.id, interfaces, new Set()),
      })),
    ),
  );
  return beams.map((p) => ({
    body: p.id,
    beam: meshed.get(p.id),
    maxSize:
      p.maxElementSize === undefined
        ? maxElementSize
        : Number(p.maxElementSize),
  }));
}

// A 2D model as the app builds it (KOF-522). The basis prompt measures each
// body's basis on a coarse section of its own (basisSectionSizes) and
// prefills the thickness with
// the depth it measured, which the recipe's thickness replaces as typed. The
// Mesh step then meshes every body in the one plane (runPlaneMesh → the
// worker's handlePlaneBasis) and the store makes the model of it
// (planeMeshModel). Netgen runs in each request, so each gets a fresh engine
// that loads the geometry first, as the worker reset after a mesh does.
async function meshPlaneLikeTheApp({
  where,
  recipe,
  stepBytes,
  tess,
  cadProperties,
  maxElementSize,
  minElementSize,
  solidSizes,
  localSizes,
}) {
  if (recipe.optimize)
    throw new Error(
      `${where}: the optimizer takes solid, shell and coupled domains, not a 2D model`,
    );
  const d = recipe.discretization;
  const bodyIds = cadProperties.map((p) => p.id);
  const basis = planeBasisOf(d.basis, tess, bodyIds, where);
  const planeRequest = async (bodies, mesh, what) => {
    const engine = await freshEngine();
    engineCall(engine, `${what}: loading the geometry`, () =>
      engine.tessellate_step(stepBytes, TESSELLATE),
    );
    return engineCall(engine, what, () =>
      meshPlaneBasisBodies(engine, {
        bodies,
        mesh: {
          max_element_size: mesh.max,
          min_element_size: mesh.min,
          grading: NETGEN_OPTIONS.grading,
          elementsperedge: NETGEN_OPTIONS.elementsperedge,
          elementspercurve: NETGEN_OPTIONS.elementspercurve,
          optsteps_2d: NETGEN_OPTIONS.optsteps_2d,
          ...(mesh.solidSizes ? { solid_max_sizes: mesh.solidSizes } : {}),
          ...(mesh.faceSizes.length > 0
            ? { face_max_sizes: mesh.faceSizes }
            : {}),
        },
      }),
    );
  };

  const properties = [];
  for (const body of cadProperties) {
    const points = new Set();
    tess.triangles.forEach((tri, t) => {
      if (tess.bodyIds[t] === body.id) for (const v of tri) points.add(v);
    });
    const sizes = basisSectionSizes([...points].map((v) => tess.points[v]));
    const measured = await planeRequest(
      [{ body: body.id, basis }],
      {
        max: sizes.max,
        min: sizes.min,
        solidSizes: solidMaxSizes(bodyIds, sizes.regions, sizes.max),
        faceSizes: [],
      },
      `${where}: measuring the 2D basis of body ${body.id}`,
    );
    properties.push({
      ...body,
      planeBasis: { basis, frame: measured.frame, depth: measured.depth },
      planeThickness: String(d.thickness),
    });
  }

  const mesh = await planeRequest(
    properties.map((p) => ({ body: p.id, basis })),
    {
      max: maxElementSize,
      min: minElementSize,
      solidSizes,
      faceSizes: localSizes.flatMap(({ faceIds, size }) =>
        faceIds.map((face) => ({ face, max_size: size })),
      ),
    },
    `${where}: Netgen could not mesh the 2D section at max element size ${maxElementSize} mm (min ${minElementSize} mm)`,
  );
  const model = planeMeshModel(mesh, properties);
  return {
    ...model,
    properties,
    midSurfaceLinks: null,
    shellRoutes: [],
  };
}

// The basis a recipe gives its 2D bodies, as the basis prompt sets it: the
// planar face `at` lies on, picked in the view, or the cut plane through the
// point offset·normal along the axis normal (PlaneBasisSection applyCut). A
// face is one body's: a recipe naming a face has that one body.
function planeBasisOf(basis, tess, bodyIds, where) {
  if (basis.kind === "plane") {
    const axis = axisOfNormal(basis.normal);
    const normal = [0, 1, 2].map((k) => (k === axis ? 1 : 0));
    return {
      kind: "plane",
      origin: normal.map((v) => v * basis.offset),
      normal,
    };
  }
  if (bodyIds.length !== 1)
    throw new Error(
      `${where}: a face basis is one body's face, but the geometry has ${bodyIds.length} bodies — give each body its basis, or cut them all with one plane`,
    );
  return {
    kind: "face",
    face: resolveOnTessellation(basis.at, tess, `${where}: the 2D basis face`),
  };
}

// The worker's handlePlaneSolve: the plane solve in the Rust module, its
// result in the solid layout over the 2D mesh's vertices.
async function solvePlane(plane, payload, where) {
  const fem = await rustFem();
  const neverAsk = () => {
    throw new Error(`${where}: the 2D solve reached its iteration limit`);
  };
  const result = await solvePlaneInRust(
    { PlaneModel: fem.PlaneModel, PlaneSettings: fem.PlaneSettings },
    plane,
    payload.cgIterationLimit,
    neverAsk,
    () => {},
  );
  return planeSolveResult(plane, result);
}

/**
 * The topology optimisation as the app runs it (useTopOpt → the worker's
 * handleTopOpt): the settings object useTopOpt's parseSettings sends for a SIMP
 * minimum-compliance study, and the app's own optimizer in the Rust module
 * (optimizeSolidInRust), which is what the worker calls for a solid design
 * domain. Throws unless the run converges: a published optimum must be one.
 *
 * @returns {Promise<{settings: object, density: number[], history: {it, objective, compliance, volume, max_change}[], seconds: number}>}
 */
async function optimizeLikeTheApp(where, payload, optimize) {
  const settings = {
    method: "simp",
    objective: optimize.objective,
    constraints: { volumeFraction: optimize.volumeFraction },
    penalty: optimize.penalty,
    filterRadius: optimize.filterRadius,
    moveLimit: optimize.moveLimit,
    maxIterations: optimize.maxIterations,
    tolerance: optimize.tolerance,
    projection: optimize.projection,
    keepLoadsAndSupportsSolid: optimize.keepLoadsAndSupportsSolid,
  };
  const topOptPayload = {
    nodes: payload.nodes,
    elements: payload.elements,
    materials: payload.materials,
    properties: payload.properties,
    constraints: payload.constraints,
    loads: payload.loads,
    surfaceLoads: payload.surfaceLoads,
    tieGroups: payload.tieGroups,
    couplings: payload.couplings,
    // As useTopOpt sends them, so routeTopOpt refuses a model with contacts.
    contacts: payload.contacts,
    settings,
  };
  const domain = routeTopOpt(topOptPayload);
  if (domain !== "solid")
    throw new Error(
      `${where}: the app would optimize this model on the "${domain}" path; only solid design domains are built here`,
    );
  const fem = await rustFem();
  const start = performance.now();
  const result = optimizeSolidInRust(
    fem,
    topOptPayload,
    () => {}, // the app shows these lines in its log
    () => {}, // the app streams the density to the viewport
  );
  const seconds = (performance.now() - start) / 1000;
  const history = result.history.map((h) => ({ ...h }));
  const last = history.at(-1);
  if (!last) throw new Error(`${where}: the optimizer returned no iterations`);
  if (!result.converged)
    throw new Error(
      `${where}: the optimization did not converge in ${history.length} iterations (largest density change ${last.max_change}, tolerance ${optimize.tolerance})`,
    );
  return { settings, density: Array.from(result.density), history, seconds };
}

// The worker's handleSolidSolve on its default (AMG) path.
async function solveSolid(payload, where) {
  const { nodes, elements, properties, elementOrder } = payload;
  if (payload.solverMethod !== null)
    throw new Error(
      `${where}: the solver is chosen ("${payload.solverMethod}"); this build mirrors only the app's preselected one`,
    );
  const reason = amgUnavailableReason({
    elements,
    properties,
    elementOrder,
    couplingCount: 0,
  });
  if (reason !== null)
    throw new Error(
      `${where}: the app would not use AMG for this model (${reason})`,
    );
  const fem = await rustFem();
  // The worker's handleVolumeSolve refuses a body its supports (and
  // contacts) leave free to slide or spin before the solve.
  const unheld = unheldBodiesMessage(
    fem,
    modelRigidBodyInput(payload),
    properties,
  );
  if (unheld !== null) throw new Error(unheld);
  const log = () => {};
  const tied = weldTies(
    nodes,
    elements,
    payload.tieGroups,
    log,
    constraintTieCount(payload.tieGroups) > 0
      ? tieWeighting(elementOrder, fem)
      : null,
  );
  const neverAsk = () => {
    throw new Error(`${where}: the AMG solve reached its iteration limit`);
  };
  const solved = await solveSolidInRust(
    fem,
    {
      ...payload,
      nodes: tied.solveNodes,
      elements: tied.tiedElements,
      constraintTies: tied.constraintTies,
    },
    elementOrder,
    "amg",
    tied.vid,
    tied.vidTied,
    undefined, // the app sends no cgIterationLimit unless the user set one
    neverAsk,
    log,
  );
  return {
    displacements: expandTiedDisplacements(nodes, tied, solved.displacements),
    vonMises: solved.vonMises,
    stress: solved.stress,
    reactions: solved.reactions,
    contact: solved.contact,
  };
}

// The worker's handleShellSolve: an all-CTRIA3 model, packed by the app's
// buildShellEngineInputs and solved by the Rust shell solver. elementOrder does
// not apply to shells (a DKT facet is what it is).
async function solveShell(payload, where) {
  const fem = await rustFem();
  const neverAsk = () => {
    throw new Error(`${where}: the shell solve reached its iteration limit`);
  };
  const solved = await solveShellInRust(
    { ShellModel: fem.ShellModel },
    buildShellEngineInputs(payload),
    undefined, // the app sends no cgIterationLimit unless the user set one
    neverAsk,
    () => {},
  );
  return {
    displacements: solved.displacements,
    vonMises: solved.von_mises,
    stress: solved.stress,
  };
}

// The worker's handleMixedSolve for shells mixed with tetrahedra: the coupled
// inputs (buildCoupledEngineInputs, which joins the shell edges to the solid
// faces they meet) solved by the Rust mixed solve, with the preconditioner
// the Solve panel and the worker choose for it (solverChoice).
async function solveMixed(payload, route, where) {
  if (payload.solverMethod !== null)
    throw new Error(
      `${where}: the solver is chosen ("${payload.solverMethod}"); this build mirrors only the app's preselected one`,
    );
  const preconditioner = solverChoice(
    null,
    route,
    modelAmgReason(payload),
    payload.elements,
  ).selected.method;
  const fem = await rustFem();
  // The worker solves a model with beams with their sections and joints
  // (handleVolumeSolve).
  const model = withBeamModel(payload);
  const inputs = buildCoupledEngineInputs(model, () => {});
  if (inputs.shellElements.length === 0 && inputs.beamElements.length === 0)
    throw new Error(
      `${where}: the coupled path without shells or beams (an all-solid model with a coupling) is not built here`,
    );
  const neverAsk = () => {
    throw new Error(`${where}: the mixed solve reached its iteration limit`);
  };
  const solved = await solveCoupledInRust(
    { MixedModel: fem.MixedModel, Couplings: fem.Couplings },
    inputs,
    preconditioner,
    undefined, // the app sends no cgIterationLimit unless the user set one
    neverAsk,
    () => {},
    coupledSupportOwners(model, inputs.model),
  );
  const fields = mapMixedResult(model, inputs.model, solved);
  return {
    ...fields,
    stress: mapMixedStress(model, solved),
    reactions: solved.reactions,
  };
}

function unsupportedRoute(path, where) {
  throw new Error(
    `${where}: the app would solve this model on the "${path}" path; only all-solid, all-shell, and shell or beam with solid recipes are built here`,
  );
}

// The app measures a shell's thickness from the wall it idealises and offers no
// thickness input: every shell section the mesh made must have the thickness
// the recipe gives its body.
// A flat wall measures exactly; a curved one is measured on its faceted
// surface, where the chords of its two faces sag by slightly different amounts,
// so it may differ by up to 5e-4 of the thickness (a 1e-3 change in a bending
// stress): a tight torus, tube radius 6 t (NAFEMS LE8's knuckle), measures
// 3e-4 of t thick at 10 mm elements.
function checkShellThickness(properties, cadProperties, bodyTypes, where) {
  const sections = properties.filter((p) => p.sourceBodyId !== undefined);
  if (sections.length === 0)
    throw new Error(
      `${where}: the body is marked Shell but the mesh made no shell section`,
    );
  for (const s of sections) {
    const source = cadProperties.find((p) => p.id === s.sourceBodyId);
    const type = source && bodyTypes.get(source.id);
    if (type?.kind !== "shell")
      throw new Error(
        `${where}: the mesh made a shell section of solid ${s.sourceBodyId}, which is not marked Shell`,
      );
    const { thickness } = type;
    if (
      !(typeof s.thickness === "number") ||
      Math.abs(s.thickness - thickness) > 5e-4 * thickness
    )
      throw new Error(
        `${where}: the app measured a ${s.thickness} mm wall, the recipe says ${thickness} mm — the GUI has no thickness input to change it`,
      );
  }
}

// The worker's loadGeometry: tessellate the bytes and keep what the store keeps
// (stepSurface: nested points / triangles, a body and a face id per triangle).
function loadGeometry(engine, bytes, where) {
  const t = engineCall(engine, `${where}: tessellate_step`, () =>
    engine.tessellate_step(bytes, TESSELLATE),
  );
  return {
    points: chunk3(Array.from(t.vertices)),
    triangles: chunk3(Array.from(t.triangles)),
    bodyIds: Array.from(t.triangleBodyIds),
    faceIds: Array.from(t.triangleFaceIds),
    bodyCount: t.bodyCount,
  };
}

// An engine call whose C++ exception reaches JS readable. Emscripten
// (-fexceptions) throws an uncaught C++ exception into JS as the bare heap
// pointer of the exception object, a number such as 12584968; the worker
// decodes it with the engine's getExceptionMessage (solver.worker.ts
// describeError), and so does this build.
function engineCall(engine, what, call) {
  try {
    return call();
  } catch (err) {
    if (typeof err !== "number") throw err;
    throw new Error(`${what}: ${cxxExceptionText(engine, err)}`);
  }
}

/** "type: what()" of the C++ exception at heap pointer `ptr`. */
export function cxxExceptionText(engine, ptr) {
  if (typeof engine.getExceptionMessage !== "function")
    throw new Error(
      `the engine threw C++ exception ${ptr}, but this build exports no getExceptionMessage to decode it (-sEXPORT_EXCEPTION_HANDLING_HELPERS, engine/CMakeLists.txt)`,
    );
  const [type, message] = engine.getExceptionMessage(ptr);
  return message ? `${type}: ${message}` : type;
}

// The split tool cuts with an axis-aligned plane at a position along the axis
// (useGeometryEdit splitPlane); any other plane cannot be entered in the GUI.
function splitPlane(split, where) {
  const axis = axisOfNormal(split.normal);
  if (axis === undefined)
    throw new Error(
      `${where}: normal ${fmtPoint(split.normal)} — the split tool cuts along +x, +y or +z only ([1, 0, 0], [0, 1, 0], [0, 0, 1])`,
    );
  const position = split.origin[axis];
  const normal = [0, 1, 2].map((j) => (j === axis ? 1 : 0));
  return { origin: normal.map((v) => v * position), normal };
}

// The faces of one selection, each once: picking a face twice in the GUI
// toggles it off again, so a recipe naming one face twice is not a GUI action.
function distinct(faces, where) {
  const seen = new Set();
  for (const f of faces) {
    if (seen.has(f))
      throw new Error(
        `${where}: CAD face ${f} is named twice — a second click would deselect it`,
      );
    seen.add(f);
  }
  return faces;
}

// ── The probe ─────────────────────────────────────────────────────────────────

// A contact force probe: the recipe's contact of that name, by the CAD faces
// of its two sides, as the analysis file's handCheck.probe holds it.
function contactForceProbe(p, contactGroups, where) {
  const group = contactGroups.find((g) => g.name === p.contact);
  if (group === undefined)
    throw new Error(`${where}: the recipe has no contact "${p.contact}"`);
  const ids = (faces) => faces.map((f) => f.cadFaceId);
  return {
    spec: {
      kind: "contactForce",
      cadFaceIdsA: ids(group.facesA),
      cadFaceIdsB: ids(group.facesB),
    },
  };
}

// A recipe probe with its faces resolved: `spec` is what the analysis file's
// handCheck.probe holds.
function resolvedProbe(p, cadFaceIds) {
  const base = p.divideBy !== undefined ? { divideBy: p.divideBy } : {};
  if (p.kind === "displacement")
    return {
      ...base,
      spec: cadFaceIds
        ? { kind: "displacement", component: p.component, cadFaceIds }
        : { kind: "displacement", component: p.component, point: [...p.at] },
    };
  if (p.kind === "twist")
    return { ...base, spec: { kind: "twist", axis: p.axis, cadFaceIds } };
  if (p.kind === "stress" && p.at !== undefined)
    return {
      ...base,
      spec: {
        kind: "stress",
        field: p.field,
        // A solid element has the same stress on every "surface".
        surface: p.surface === undefined ? "middle" : p.surface,
        point: [...p.at],
      },
    };
  return {
    ...base,
    spec: {
      kind: "stress",
      field: p.field,
      stat: p.stat,
      ...(cadFaceIds ? { cadFaceIds } : {}),
    },
  };
}

/**
 * The value of a resolved probe on a solved model, as lib/recipe.mjs defines
 * it (and the Results panel's hand check reads it):
 *
 *   displacement on faces   mean component over the distinct nodes of the
 *                           faces' surface triangles
 *   displacement at point   the component at the mesh node nearest the point
 *                           (a tie closer than 1e-9 · model size throws)
 *   twist                   mean over the faces' nodes off the axis — |r⊥|
 *                           above 1e-6 of the largest |r⊥| — of
 *                           (r × u)_axis / |r⊥|², r from the nodes' centroid
 *   stress                  largest von Mises the app's default plot
 *                           shows (plottedField, by element type) over the
 *                           faces' nodes, or all nodes
 *   stress at point         the app's probe at those coordinates
 *                           (anchorAtPoint, readProbes): the plotted field
 *                           interpolated at the nearest surface point
 *   contact force           the normal force of the contact whose sides are
 *                           those CAD faces, as its Contact section shows it
 *                           (contactSummaryOf)
 *
 * then divided by `divideBy` when the probe has one.
 *
 * @param {{spec: object, divideBy?: number}} probe
 * @param {{nodes, elements, properties, surfaceTriangles, surfaceFaceIds, result, contactGroups?}} model
 */
export function evaluateProbe(probe, model) {
  const { spec } = probe;
  const { nodes, surfaceTriangles, surfaceFaceIds, result } = model;
  const u = result.displacements;
  const faceNodes = (ids) => {
    const want = new Set(ids);
    const set = new Set();
    surfaceTriangles.forEach((tri, t) => {
      if (want.has(surfaceFaceIds[t])) for (const v of tri) set.add(v);
    });
    if (!set.size)
      throw new Error(
        `probe: CAD faces [${ids.join(", ")}] have no nodes on the mesh`,
      );
    for (const id of ids)
      if (!surfaceFaceIds.includes(id))
        throw new Error(`probe: CAD face ${id} is not on the mesh's surface`);
    // Node ids equal indices (as after meshing).
    return [...set].sort((a, b) => a - b);
  };
  let value;
  if (spec.kind === "contactForce") {
    if (!result.contact)
      throw new Error("probe: the solve returned no contact forces");
    const same = (faces, ids) =>
      faces.length === ids.length &&
      ids.every((id) => faces.some((f) => f.cadFaceId === id));
    const index = (model.contactGroups ?? []).findIndex(
      (g) =>
        same(g.facesA, spec.cadFaceIdsA) && same(g.facesB, spec.cadFaceIdsB),
    );
    if (index < 0)
      throw new Error(
        `probe: no contact has side A on CAD faces [${spec.cadFaceIdsA.join(", ")}] and side B on [${spec.cadFaceIdsB.join(", ")}]`,
      );
    value = contactSummaryOf(index, result.contact).force;
  } else if (spec.kind === "displacement" && spec.cadFaceIds) {
    const ids = faceNodes(spec.cadFaceIds);
    value = ids.reduce((s, v) => s + u[3 * v + spec.component], 0) / ids.length;
  } else if (spec.kind === "displacement") {
    const size = modelSize(nodes.map((n) => [n.x, n.y, n.z]));
    let best = -1,
      bestD = Infinity,
      second = Infinity;
    nodes.forEach((n, i) => {
      const d = Math.hypot(
        n.x - spec.point[0],
        n.y - spec.point[1],
        n.z - spec.point[2],
      );
      if (d < bestD) {
        second = bestD;
        bestD = d;
        best = i;
      } else if (d < second) second = d;
    });
    if (second - bestD <= 1e-9 * size)
      throw new Error(
        `probe: two mesh nodes are equally near ${fmtPoint(spec.point)}`,
      );
    value = u[3 * best + spec.component];
  } else if (spec.kind === "twist") {
    const ids = faceNodes(spec.cadFaceIds);
    const c = [0, 1, 2].map(
      (k) =>
        ids.reduce((s, v) => s + [nodes[v].x, nodes[v].y, nodes[v].z][k], 0) /
        ids.length,
    );
    // (axis, a1, a2) cyclic, so (r × u)_axis = r_a1·u_a2 − r_a2·u_a1.
    const a1 = (spec.axis + 1) % 3,
      a2 = (spec.axis + 2) % 3;
    const arms = ids.map((v) => {
      const p = [nodes[v].x, nodes[v].y, nodes[v].z];
      const r1 = p[a1] - c[a1],
        r2 = p[a2] - c[a2];
      return { v, r1, r2, r2sum: r1 * r1 + r2 * r2 };
    });
    const maxArm = Math.sqrt(Math.max(...arms.map((a) => a.r2sum)));
    const off = arms.filter((a) => Math.sqrt(a.r2sum) > 1e-6 * maxArm);
    if (!off.length)
      throw new Error("probe: every node of the twist faces lies on the axis");
    value =
      off.reduce(
        (s, { v, r1, r2, r2sum }) =>
          s + (r1 * u[3 * v + a2] - r2 * u[3 * v + a1]) / r2sum,
        0,
      ) / off.length;
  } else if (spec.kind === "stress" && spec.point) {
    const [reading] = readProbes(
      [{ id: 0, ...anchorAtPoint(spec.point, model) }],
      model,
      spec.field,
      spec.surface,
      DEFAULT_AVERAGING,
    );
    if (reading.kind === "unreadable")
      throw new Error(`probe: ${reading.reason}`);
    value = reading.value;
  } else if (spec.kind === "stress") {
    const nodal = defaultVonMises(model);
    const ids = spec.cadFaceIds
      ? faceNodes(spec.cadFaceIds)
      : nodes.map((_, i) => i);
    value = Math.max(...ids.map((v) => nodal[v]));
  } else throw new Error(`probe: unknown kind "${spec.kind}"`);
  return probe.divideBy !== undefined ? value / probe.divideBy : value;
}

// The largest von Mises stress the app's default plot shows at each node.
function defaultVonMises({ result, nodes, elements, properties }) {
  const field = plottedField(
    result,
    "Von Mises stress",
    nodes,
    elements,
    properties,
    "top",
    DEFAULT_AVERAGING,
  );
  if (!field) throw new Error("the solve returned no von Mises stress");
  return nodeExtremes(field, nodes, elements, "max");
}

/** The nodal von Mises field of a build, as the app's default plot shows it. */
export function nodalVonMises(build) {
  try {
    return defaultVonMises(build);
  } catch (error) {
    throw new Error(`${build.id}: ${error.message}`);
  }
}

/**
 * The recipe with other mesher settings. Only the mesh changes, so the model
 * is the case's own.
 */
export function withMesh(recipe, mesh) {
  return { ...recipe, mesh: { ...recipe.mesh, ...mesh } };
}

/**
 * The recipe meshed at one element size everywhere: a convergence-study level.
 * The case's face and region sizes are dropped, so each level refines the
 * whole part and the levels differ only in that one size.
 */
export function studyLevelRecipe(recipe, maxElementSize, order) {
  return withMesh(recipe, {
    maxElementSize,
    order,
    localSizes: [],
    regionSizes: [],
  });
}
