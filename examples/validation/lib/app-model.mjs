// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// An example as the app holds it, and the things made from it: a STEP file
// meshed by Netgen, supports and loads on whole CAD faces, solved by the app's
// own code (lib/pipeline.mjs buildFromRecipe).
//
//   buildAnalysisFile()   the .vtu that /app/?example=<id> opens: geometry,
//                         mesh, groups and the static study, UNSOLVED, with
//                         the hand check the Results panel reads;
//   buildResultSurface()  the solved boundary surface, for the page's figure;
//   buildMeshStats()      elements, nodes and DOFs of the solved mesh;
//   appReadout()          a Result-summary line of the solved model.
//
// The structured hex adapter below (solveModel) is not an example: it serves
// the Theory Guide's axial-bar mesh study (../axial-bar-study.mjs), which
// needs meshes that halve exactly. A hex model, in the app's units
// (N · mm · MPa · tonne):
//
//   { title,                                  the model name
//     mesh: { vertices, hexahedra },          8-node hexahedra
//     material: { name, young_modulus, poisson_ratio, density },
//     order,                                  1 linear, 2 quadratic
//     support: { nodes, label },              Ux Uy Uz fixed
//     load: { kind, axis, value, nodes, label },
//     resultType }
//
// `load.kind` is "force" (value in N along `axis`), "moment" (N·mm about
// `axis`) or "pressure" (MPa, along the inward normal; no axis). Node lists are
// 0-based vertex indices.

// Steel as the app seeds it (web/src/store/modelStore.ts).
export const STEEL = {
  name: "Steel",
  young_modulus: 210000,
  poisson_ratio: 0.3,
  density: 7.85e-9,
};

const HEX_FACES = [
  [0, 1, 2, 3],
  [4, 5, 6, 7],
  [0, 1, 5, 4],
  [2, 3, 7, 6],
  [0, 3, 7, 4],
  [1, 2, 6, 5],
];

// Every hex face whose four nodes all belong to `nodes`, once each: the app's
// loadedFaces(). The engine matches them to its boundary elements by vertex
// set, so the winding does not matter.
export function facesOn(hexahedra, nodes) {
  const inSet = new Set(nodes);
  const seen = new Set();
  const faces = [];
  for (const hex of hexahedra)
    for (const local of HEX_FACES) {
      const face = local.map((i) => hex[i]);
      if (!face.every((v) => inSet.has(v))) continue;
      const key = [...face].sort((a, b) => a - b).join(",");
      if (seen.has(key)) continue;
      seen.add(key);
      faces.push(face);
    }
  if (!faces.length)
    throw new Error("the loaded node set spans no element face");
  return faces;
}

// The app's momentToNodalForces(): tangential forces F = (M/S)·(axis × r)
// about the centroid of the loaded nodes, S = Σ|r⊥|². Zero net force, net
// moment M.
function momentForces(vertices, nodes, axis, moment) {
  const c = [0, 1, 2].map(
    (k) => nodes.reduce((s, v) => s + vertices[v][k], 0) / nodes.length,
  );
  const r = (v) => [0, 1, 2].map((k) => vertices[v][k] - c[k]);
  const perp = ([x, y, z]) =>
    axis === 0 ? y * y + z * z : axis === 1 ? x * x + z * z : x * x + y * y;
  const S = nodes.reduce((s, v) => s + perp(r(v)), 0);
  if (S === 0) throw new Error("every loaded node lies on the moment axis");
  const k = moment / S;
  return nodes.map((vertex) => {
    const [x, y, z] = r(vertex);
    const force =
      axis === 0
        ? [0, -k * z, k * y]
        : axis === 1
          ? [k * z, 0, -k * x]
          : [-k * y, k * x, 0];
    return { vertex, force };
  });
}

/** The engine's boundary conditions for a model, built as the app builds them. */
export function solverBcs(model) {
  const { vertices, hexahedra } = model.mesh;
  const { kind, axis, value, nodes } = model.load;
  const bcs = { fixed_vertices: model.support.nodes };
  if (kind === "force") {
    const force = [0, 0, 0];
    force[axis] = value;
    bcs.surface_loads = [
      { type: "force", force, faces: facesOn(hexahedra, nodes) },
    ];
  } else if (kind === "pressure") {
    bcs.surface_loads = [
      { type: "pressure", pressure: value, faces: facesOn(hexahedra, nodes) },
    ];
  } else if (kind === "moment") {
    bcs.point_loads = momentForces(vertices, nodes, axis, value);
  } else throw new Error(`unknown load kind "${kind}"`);
  return bcs;
}

export function solveModel(solve, model) {
  return solve(model.mesh, model.material, solverBcs(model), model.order);
}

// ── The analysis file ─────────────────────────────────────────────────────────

function fieldData(json) {
  const data = Buffer.from(json, "utf8");
  const bytes = Buffer.alloc(4 + data.length);
  bytes.writeUInt32LE(data.length, 0);
  data.copy(bytes, 4);
  return { b64: bytes.toString("base64"), byteLength: data.length };
}

const dataArray = (type, name, body, components) =>
  `<DataArray type="${type}" Name="${name}"${components === undefined ? "" : ` NumberOfComponents="${components}"`} format="ascii">\n${body}\n</DataArray>`;

/** The setup block embedded in an analysis file. */
export function readAnalysisSetup(vtu) {
  const m = /<DataArray type="UInt8" Name="KoFEM"[^>]*>\n([^<\n]+)\n/.exec(vtu);
  if (!m) throw new Error("not a KoFEM analysis file: no KoFEM field data");
  const bytes = Buffer.from(m[1], "base64");
  return JSON.parse(
    bytes.subarray(4, 4 + bytes.readUInt32LE(0)).toString("utf8"),
  );
}

// ── What the app shows ────────────────────────────────────────────────────────

const COMPONENT = { Ux: 0, Uy: 1, Uz: 2 };

/**
 * A displacement read-out of the app's Min and max rows ("Max Ux", "Min Uy",
 * "Max |U|"), printed as the app prints it: toExponential(3) and the unit.
 */
export function appReadout(result, field, stat) {
  const d = result.displacements;
  const n = d.length / 3;
  const value = (i) =>
    field === "|U|"
      ? Math.hypot(d[3 * i], d[3 * i + 1], d[3 * i + 2])
      : d[3 * i + COMPONENT[field]];
  if (field !== "|U|" && COMPONENT[field] === undefined)
    throw new Error(`no app read-out for field "${field}"`);
  if (stat !== "Min" && stat !== "Max")
    throw new Error(`stat must be "Min" or "Max", got "${stat}"`);
  let out = stat === "Min" ? Infinity : -Infinity;
  for (let i = 0; i < n; i++)
    out = stat === "Min" ? Math.min(out, value(i)) : Math.max(out, value(i));
  return `${out.toExponential(3)} mm`;
}

// ── Builds from a recipe (lib/pipeline.mjs) ───────────────────────────────────

/**
 * The setup block of a recipe build's analysis file: what the app holds after
 * the recipe's steps (import, splits, mesh, material, supports, loads), opening
 * UNSOLVED on the static study, so the first thing to do is press Run. The
 * fields follow web/src/lib/analysisFile.ts.
 */
export function buildAnalysisSetup(build, title) {
  return {
    format: "kofem-analysis",
    version: 2,
    modelName: title,
    mode: "solve",
    viewRepr: "surface",
    resultType: "Displacement (magnitude)",
    elementTypes: build.elements.map((e) => e.type),
    // A material's law only when it is not linear elastic, as the app writes
    // it (lib/analysisFile.ts fileMaterial).
    materials: build.materials.map(({ law, ...material }) =>
      law === "linearElastic" ? material : { ...material, law },
    ),
    properties: build.properties,
    bcGroups: build.bcGroups,
    loadGroups: build.loadGroups,
    tieGroups: build.tieGroups,
    couplingGroups: [],
    temperature: build.temperature,
    nextBcGroupId: build.bcGroups.length + 1,
    nextLoadGroupId: build.loadGroups.length + 1,
    nextTieGroupId: build.tieGroups.length + 1,
    nextCouplingGroupId: 1,
    // Contacts (KOF-485), only with some, as the app writes them
    // (serializeAnalysis).
    ...(build.contactGroups.length > 0
      ? {
          contactGroups: build.contactGroups.map(
            ({ finiteSliding, ...group }) =>
              finiteSliding ? { ...group, sliding: "finite" } : group,
          ),
          nextContactGroupId: build.contactGroups.length + 1,
        }
      : {}),
    // The Solve panel's large deformation, only when on, as the app writes
    // it (serializeAnalysis).
    ...(build.solvePayload?.largeDeformation
      ? { largeDeformation: build.solvePayload.largeDeformation }
      : {}),
    nextFaceEntryId: build.nextFaceEntryId,
    nextMatId: build.materials.length + 1,
    stepSurface: build.stepSurface,
    volMesh: null,
    surfaceTriangles: build.surfaceTriangles,
    surfaceFaceIds: build.surfaceFaceIds,
    ...(build.midSurfaceLinks
      ? { midSurfaceLinks: build.midSurfaceLinks }
      : {}),
    ...(build.shellRoutes.length > 0 ? { shellRoutes: build.shellRoutes } : {}),
    // A 2D model's section (KOF-522): its bodies, plane and edges.
    ...(build.planeMesh ? { planeMesh: build.planeMesh } : {}),
    elementOrder: build.meshSettings.order,
    // The Mesh step's face sizes (KOF-394), as the store holds them, so a
    // re-mesh of the opened example keeps them. Only written when there are
    // some, as the app writes them.
    ...(build.meshSettings.localSizes.length > 0
      ? {
          faceSizes: build.meshSettings.localSizes.map(({ faceIds, size }) => ({
            faceIds,
            size: String(size),
          })),
        }
      : {}),
    ...(build.optimization
      ? optimizeSetup(build.optimization.settings)
      : build.handCheck
        ? { handCheck: build.handCheck }
        : {}),
    // The sizes the mesh was made with, as the store records them for a mesh
    // (lib/volumeMesh.ts parseMeshSizes), so the opened example's Mesh panel
    // shows them and Regenerate without changes makes the same mesh
    // (KOF-621).
    meshSizes: meshSizesOf(build.meshSettings),
  };
}

// The MeshSizes of a recipe build: the global max and min, each sized
// region's max by solid id and each picked face's size by CAD face id.
function meshSizesOf({
  maxElementSize,
  minElementSize,
  localSizes,
  regionSizes,
}) {
  return {
    max: maxElementSize,
    min: minElementSize,
    regions: { ...regionSizes },
    faces: Object.fromEntries(
      localSizes.flatMap(({ faceIds, size }) =>
        faceIds.map((face) => [face, size]),
      ),
    ),
  };
}

// A recipe with an optimize step opens on its optimization study instead,
// with the Optimize panel filled in as a user types it (strings, as the
// store holds them), ready to run; it carries no hand check.
function optimizeSetup(settings) {
  return {
    mode: "optimize",
    topOpt: {
      method: settings.method,
      objective: settings.objective,
      volumeFraction: String(settings.constraints.volumeFraction),
      complianceLimit: "",
      penalty: String(settings.penalty),
      filterRadius: String(settings.filterRadius),
      moveLimit: String(settings.moveLimit),
      maxIterations: String(settings.maxIterations),
      tolerance: String(settings.tolerance),
    },
  };
}

// The element types a recipe build makes: Netgen's tetrahedra, the shell
// facets the app idealises a Shell body into, the beam elements on a Beam
// region's axis and the triangles of a 2D model
// (web/src/lib/analysisFile.ts vtkCellType).
const VTK_CELL = {
  CTETRA: { nodes: 4, type: 10 }, // VTK_TETRA
  CTRIA3: { nodes: 3, type: 5 }, // VTK_TRIANGLE
  CBEAM: { nodes: 2, type: 3 }, // VTK_LINE
  CPLANE3: { nodes: 3, type: 5 }, // VTK_TRIANGLE
};

/** The .vtu of a recipe build, unsolved: no result arrays. */
export function buildAnalysisFile(build, title) {
  const { nodes, elements } = build;
  for (const e of elements)
    if (VTK_CELL[e.type]?.nodes !== e.nodeIds.length)
      throw new Error(
        `analysis file: element ${e.id} is a ${e.nodeIds.length}-node ${e.type}, not a 4-node tetrahedron, a 3-node shell facet, a 2-node beam or a 3-node 2D triangle`,
      );
  let offset = 0;
  const offsets = elements.map((e) => (offset += e.nodeIds.length));
  const encoded = fieldData(JSON.stringify(buildAnalysisSetup(build, title)));
  return [
    `<?xml version="1.0"?>`,
    `<VTKFile type="UnstructuredGrid" version="1.0" byte_order="LittleEndian" header_type="UInt32">`,
    `<UnstructuredGrid>`,
    `<FieldData>`,
    `<DataArray type="UInt8" Name="KoFEM" NumberOfTuples="${encoded.byteLength}" format="binary">`,
    encoded.b64,
    `</DataArray>`,
    `</FieldData>`,
    `<Piece NumberOfPoints="${nodes.length}" NumberOfCells="${elements.length}">`,
    `<Points>`,
    dataArray(
      "Float64",
      "Points",
      nodes.map((n) => `${n.x} ${n.y} ${n.z}`).join("\n"),
      3,
    ),
    `</Points>`,
    `<Cells>`,
    // Node ids equal point indices, as after meshing in the app.
    dataArray(
      "Int64",
      "connectivity",
      elements.map((e) => e.nodeIds.join(" ")).join("\n"),
    ),
    dataArray("Int64", "offsets", offsets.join(" ")),
    dataArray(
      "UInt8",
      "types",
      elements.map((e) => VTK_CELL[e.type].type).join(" "),
    ),
    `</Cells>`,
    `<PointData>`,
    dataArray("Int64", "NodeId", nodes.map((n) => n.id).join(" ")),
    `</PointData>`,
    `<CellData>`,
    dataArray("Int64", "ElementId", elements.map((e) => e.id).join(" ")),
    dataArray(
      "Int64",
      "PropertyId",
      elements.map((e) => e.propertyId).join(" "),
    ),
    `</CellData>`,
    `</Piece>`,
    `</UnstructuredGrid>`,
    `</VTKFile>`,
    ``,
  ].join("\n");
}

/**
 * The solved boundary of a recipe build for lib/render.mjs: the mesh's surface
 * triangles with the displacement magnitude, or the nodal von Mises stress the
 * caller averaged as the app does (pipeline nodalVonMises).
 */
export function buildResultSurface(build, field, nodalVonMises) {
  const d = build.result.displacements;
  let scalars;
  if (field === "displacement")
    scalars = build.nodes.map((_, i) =>
      Math.hypot(d[3 * i], d[3 * i + 1], d[3 * i + 2]),
    );
  else if (field === "vonMises") scalars = Array.from(nodalVonMises);
  else throw new Error(`unknown surface field "${field}"`);
  return {
    positions: build.nodes.flatMap((n) => [n.x, n.y, n.z]),
    displacements: Array.from(d),
    scalars,
    triangles: build.surfaceTriangles.flat(),
  };
}

// The distinct edges of elements with `corners` nodes, each edge between
// every two of its corners: where a quadratic element adds a node.
function edgeCount(elements, corners) {
  const edges = new Set();
  for (const { nodeIds: t } of elements)
    for (let i = 0; i < corners; i++)
      for (let j = i + 1; j < corners; j++)
        edges.add(t[i] < t[j] ? `${t[i]},${t[j]}` : `${t[j]},${t[i]}`);
  return edges.size;
}

// The element types whose nodes carry six DOFs, each with the name its count
// has in the mesh stats of a build that joins them to tetrahedra.
const SIX_DOF_ELEMENTS = { CTRIA3: "shellFacets", CBEAM: "beamElements" };

/**
 * Elements, nodes and DOFs of a recipe build — a quadratic tetrahedron or 2D
 * triangle adds a node on every edge, a shell node carries six DOFs, a 2D
 * node two — and the mesher settings, so the page states them.
 */
export function buildMeshStats(build) {
  const { order, maxElementSize, minElementSize } = build.meshSettings;
  const types = new Set(build.elements.map((e) => e.type));
  const sixDof = Object.keys(SIX_DOF_ELEMENTS).filter((type) =>
    types.has(type),
  );
  const mixed =
    types.has("CTETRA") &&
    sixDof.length > 0 &&
    types.size === 1 + sixDof.length;
  if (
    !mixed &&
    (types.size !== 1 ||
      !(types.has("CTETRA") || types.has("CTRIA3") || types.has("CPLANE3")))
  )
    throw new Error(
      `mesh stats: a recipe build is all tetrahedra, all shell facets, shell facets or beams with tetrahedra, or all 2D triangles, got ${[...types].join(", ")}`,
    );
  if (mixed) {
    // Shells or beams joined to tetrahedra, linear beside shells, linear or
    // quadratic beside beams: a node of a shell facet or a beam carries six
    // DOFs, any other three, and a quadratic tetrahedron adds a node on
    // every edge.
    const tets = build.elements.filter((e) => e.type === "CTETRA");
    const edgeNodes = order === 2 ? edgeCount(tets, 4) : 0;
    const sixDofNodes = new Set(
      build.elements
        .filter((e) => sixDof.includes(e.type))
        .flatMap((e) => e.nodeIds),
    );
    const count = (type) =>
      build.elements.filter((e) => e.type === type).length;
    return {
      order,
      elementType: ["CTETRA", ...sixDof].join("+"),
      elements: build.elements.length,
      tetrahedra: count("CTETRA"),
      ...Object.fromEntries(
        sixDof.map((type) => [SIX_DOF_ELEMENTS[type], count(type)]),
      ),
      vertices: build.nodes.length,
      nodes: build.nodes.length + edgeNodes,
      dofs: 3 * (build.nodes.length + edgeNodes) + 3 * sixDofNodes.size,
      maxElementSize,
      minElementSize,
    };
  }
  if (types.has("CPLANE3")) {
    const nodes =
      build.nodes.length + (order === 2 ? edgeCount(build.elements, 3) : 0);
    return {
      order,
      elementType: "CPLANE3",
      elements: build.elements.length,
      vertices: build.nodes.length,
      nodes,
      dofs: 2 * nodes,
      maxElementSize,
      minElementSize,
    };
  }
  if (types.has("CTRIA3")) {
    // A shell facet has corner nodes only, whatever order the mesh panel shows.
    const shellNodes = build.nodes.length;
    return {
      order: 1,
      elementType: "CTRIA3",
      elements: build.elements.length,
      vertices: shellNodes,
      nodes: shellNodes,
      dofs: 6 * shellNodes,
      maxElementSize,
      minElementSize,
    };
  }
  const nodes =
    build.nodes.length + (order === 2 ? edgeCount(build.elements, 4) : 0);
  return {
    order,
    elementType: "CTETRA",
    elements: build.elements.length,
    vertices: build.nodes.length,
    nodes,
    dofs: 3 * nodes,
    maxElementSize,
    minElementSize,
  };
}
