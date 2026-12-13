// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The coupled crane assembly must not leave a solid body untied (KOF-214).
//
// THE BUG THIS GUARDS: #417 replaced auto-detected solid-solid ties with ties
// declared by the caller, and examples/shell-coupling/crane-holder-shell.mjs was
// not updated — it called buildCoupledModel without `ties`, so nothing joined the
// hook to the pin.
//
// Netgen meshes the hook as its own body across the pin/eye clearance, and the
// raw mesh happens to share exactly TWO nodes between it and the rest. Two shared
// nodes is a hinge, not a joint: the hook rotates freely about the line through
// them, and the crane's load has a moment about exactly that axis. K is then
// singular with a right-hand side outside its range, so CG descends to a relative
// residual of ~9e-2, floors, and diverges until pAp goes negative through
// cancellation — reported as a "CG breakdown ... not positive definite" 2205
// iterations in, which reads like a coupling-formulation fault and is not one.
//
// Two levels of check, cheapest first:
//   1. STRUCTURAL. Without the tie the retained solid is two face-connected
//      pieces sharing a couple of nodes, and the loaded piece is one of them.
//      With the tie, couplings bridge the two. This is the invariant that broke,
//      and it is a property of the model — no solve needed.
//   2. SOLVE. The tied model converges to a plausible displacement and stress;
//      the untied one does not converge at all. Both run on the app's Rust
//      coupled solve (lib/solve/coupledRust.ts, through
//      web/tests/support/rust-solvers.mjs) on AMG, as the app picks it for
//      tets and shells; the engine only meshes the STEP.

import { beforeAll, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { loadEngine } from "../support/wasm.mjs";
import { loadRustSolvers } from "../support/rust-solvers.mjs";
import {
  meshStep,
  extractThinWallShells,
  shellThinWallRule,
  shellWallTets,
  buildCoupledModel,
  dropCouplingsOnFixedNodes,
  surfaceVertices,
} from "../../../examples/shell-coupling/lib.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const STEP = join(here, "../../../test_files/full-crane-hook.step");
const STEEL = { young_modulus: 210000, poisson_ratio: 0.3 }; // MPa

// Mirrors examples/shell-coupling/crane-holder-shell.mjs. Face 7 is the holder
// mounting face; 66/67 are the loaded hook faces; face 65 is the hook eye and
// body 2 is the pin, the surfaces the tie joins.
const BC_FIXED_FACE = 7;
const LOAD_FACES = [66, 67];
const TIE_HOOK_FACE = 65;
const TIE_PIN_BODY = 2;
const TIE_CLEARANCE = 3.0; // mm

let solvers = null;
let mesh = null;
let shells = null;
let pinVerts = null;
let hookVerts = null;
let untied = null;
let tied = null;

// ── Face-connected pieces of a tet mesh ───────────────────────────────────────
// NODE connectivity hides this failure: two pieces meeting at a single node look
// like one component while carrying three rigid-body modes between them. Only
// shared FACES make a structural connection.
const TET_FACES = [
  [0, 1, 2],
  [0, 1, 3],
  [0, 2, 3],
  [1, 2, 3],
];
function facePieces(tets) {
  const nT = tets.length / 4;
  const byFaceKey = new Map();
  for (let e = 0; e < nT; e++)
    for (const f of TET_FACES) {
      const k = [tets[4 * e + f[0]], tets[4 * e + f[1]], tets[4 * e + f[2]]]
        .sort((a, b) => a - b)
        .join(",");
      (byFaceKey.get(k) ?? byFaceKey.set(k, []).get(k)).push(e);
    }
  const parent = [...Array(nT).keys()];
  const find = (start) => {
    let root = start;
    while (parent[root] !== root) {
      parent[root] = parent[parent[root]];
      root = parent[root];
    }
    return root;
  };
  const union = (first, second) => {
    const firstRoot = find(first);
    const secondRoot = find(second);
    if (firstRoot !== secondRoot) parent[firstRoot] = secondRoot;
  };
  for (const [, es] of byFaceKey)
    for (let i = 1; i < es.length; i++) union(es[0], es[i]);
  const pieces = new Map();
  for (let e = 0; e < nT; e++) {
    const root = find(e);
    const piece =
      pieces.get(root) ??
      pieces.set(root, { nodes: new Set(), tets: 0 }).get(root);
    piece.tets++;
    for (let k = 0; k < 4; k++) piece.nodes.add(tets[4 * e + k]);
  }
  return [...pieces.values()].sort((a, b) => b.tets - a.tets);
}

describe("the coupled crane assembly", () => {
  // Mesh once; both models are built from it.
  beforeAll(async () => {
    // The engine meshes; the Rust module is loaded before the shell
    // idealisation and solves.
    const Module = await loadEngine();
    solvers = await loadRustSolvers();
    mesh = meshStep(Module, STEP, { maxElementSize: 6 });
    shells = extractThinWallShells(mesh, {
      maxWall: shellThinWallRule().max_wall,
    });
    const wallTets = shellWallTets(mesh, shells);
    const { byBody, byFace } = surfaceVertices(mesh);
    pinVerts = byBody.get(TIE_PIN_BODY);
    hookVerts = byFace.get(TIE_HOOK_FACE);
    const ties = [
      {
        // A missing surface is reported by the first test, not by a TypeError here.
        verticesA: [...(pinVerts ?? [])],
        verticesB: [...(hookVerts ?? [])],
        maxSeparation: TIE_CLEARANCE,
      },
    ];
    untied = buildCoupledModel(mesh, shells, wallTets);
    tied = buildCoupledModel(mesh, shells, wallTets, { ties });
  });

  test("the tie names real surfaces", () => {
    expect(pinVerts?.size, `pin body ${TIE_PIN_BODY} verts`).toBeGreaterThan(0);
    expect(hookVerts?.size, `hook face ${TIE_HOOK_FACE} verts`).toBeGreaterThan(
      0,
    );
  });

  // ── 1. Structural: without a tie the hook is a hinge ────────────────────────
  describe("structure (no solve)", () => {
    let pieces = null;
    let bigPiece = null;
    let smallPiece = null;
    beforeAll(() => {
      pieces = facePieces(untied.tets);
      [bigPiece, smallPiece] = pieces;
    });

    test("the retained solid is more than one face-connected piece", () => {
      expect(
        pieces.length,
        pieces.map((piece) => `${piece.tets} tets`).join(" + "),
      ).toBe(2);
    });

    test("the pieces meet at only a couple of coincidental nodes — a hinge", () => {
      expect(pieces).toHaveLength(2);
      const shared = [...smallPiece.nodes].filter((node) =>
        bigPiece.nodes.has(node),
      );
      expect(shared.length, `${shared.length} shared node(s)`).toBeGreaterThan(
        0,
      );
      expect(
        shared.length,
        `${shared.length} shared node(s)`,
      ).toBeLessThanOrEqual(4);
    });

    // The small piece is the hook: it carries the load and nothing else grounds it.
    test("the loaded faces sit on the detached piece", () => {
      const loadPool = new Set();
      for (let tri = 0; tri < mesh.surfFace.length; tri++) {
        if (!LOAD_FACES.includes(mesh.surfFace[tri])) continue;
        for (const original of [
          mesh.surfTri[3 * tri],
          mesh.surfTri[3 * tri + 1],
          mesh.surfTri[3 * tri + 2],
        ]) {
          const pooled = untied.solidPool.get(original);
          if (pooled !== undefined) loadPool.add(pooled);
        }
      }
      expect(loadPool.size, "loaded nodes").toBeGreaterThan(0);
      for (const pooled of loadPool)
        expect(smallPiece.nodes.has(pooled), `loaded node ${pooled}`).toBe(
          true,
        );
    });

    // ── 2. Structural: the declared tie bridges the two pieces ────────────────
    test("the declared tie couples the hook to the rest", () => {
      const coupling = tied.coupling;
      let count = 0;
      for (let ref = 0; ref < coupling.ref.length; ref++) {
        const refSide = smallPiece.nodes.has(coupling.ref[ref]);
        for (let i = coupling.offsets[ref]; i < coupling.offsets[ref + 1]; i++)
          if (smallPiece.nodes.has(coupling.solid[i]) !== refSide) {
            count++;
            break;
          }
      }
      expect(
        count,
        `${count} of ${coupling.ref.length} couplings bridge the clearance`,
      ).toBeGreaterThan(0);
    });
  });

  // ── Solve helper ──────────────────────────────────────────────────────────────
  // Settles to the summary below, or { ok: false, error } with the Rust
  // path's refusal (a CG breakdown or a spent iteration budget).
  async function solve(model) {
    const fixedLocal = new Set();
    for (let t = 0; t < shells.shellTris.length / 3; t++)
      if (shells.shellTriSrc[t] === BC_FIXED_FACE)
        for (let k = 0; k < 3; k++) fixedLocal.add(shells.shellTris[3 * t + k]);
    const fixed = [];
    for (const s of fixedLocal)
      for (let c = 0; c < 6; c++) fixed.push(6 * model.shellPool[s] + c);

    const perFace = new Map(LOAD_FACES.map((f) => [f, new Set()]));
    for (let t = 0; t < mesh.surfFace.length; t++) {
      const faceId = mesh.surfFace[t];
      if (!perFace.has(faceId)) continue;
      for (const oi of [
        mesh.surfTri[3 * t],
        mesh.surfTri[3 * t + 1],
        mesh.surfTri[3 * t + 2],
      ]) {
        const pi = model.solidPool.get(oi);
        if (pi !== undefined) perFace.get(faceId).add(pi);
      }
    }
    const load_dofs = [],
      load_vals = [];
    for (const [, s] of perFace) {
      const ns = [...s];
      for (const pi of ns) {
        load_dofs.push(6 * pi + 1); // −1000 N in Y, spread over the face
        load_vals.push(-1000 / ns.length);
      }
    }
    // Resultant of what is actually handed to the solver. Splitting each face's
    // 1000 N over "the nodes still in the solid pool" is only −2000 N in total if
    // none were lost — a node that fell out (shelled away, merged) would silently
    // reduce the load rather than fail. The solver accumulates (F[dof] += val), so
    // a duplicated DOF would double its share instead of overwriting it.
    const resultant = [0, 0, 0];
    for (let i = 0; i < load_dofs.length; i++)
      resultant[load_dofs[i] % 6] += load_vals[i];

    const coupling = dropCouplingsOnFixedNodes(model.coupling, fixed);
    let result = null;
    try {
      result = await solvers.solve_coupled(
        {
          vertices: Float64Array.from(model.pool),
          tets: Int32Array.from(model.tets),
          triangles: Int32Array.from(model.triangles),
          thicknesses: Float64Array.from(model.thicknesses),
        },
        {
          ref: Int32Array.from(coupling.ref),
          offsets: Int32Array.from(coupling.offsets),
          solid: Int32Array.from(coupling.solid),
          mpc: Int32Array.from(coupling.mpc),
          // The engine's defaults for these, now explicit: all six DOFs tied,
          // no relaxation.
          dof_mask: Int32Array.from(coupling.ref, () => 0b111111),
          relaxation: 1.0,
        },
        {
          fixed_dofs: Int32Array.from(fixed),
          prescribed_dofs: new Int32Array(0),
          prescribed_vals: new Float64Array(0),
          load_dofs: Int32Array.from(load_dofs),
          load_vals: Float64Array.from(load_vals),
        },
        JSON.stringify({ solid: STEEL, shell: STEEL }),
        "amg",
      );
    } catch (error) {
      return { ok: false, error: error.message, resultant };
    }
    let maxU = 0;
    const disp = result.displacements;
    for (let i = 0; i < model.pool.length / 3; i++)
      maxU = Math.max(
        maxU,
        Math.hypot(disp[3 * i], disp[3 * i + 1], disp[3 * i + 2]),
      );
    return {
      ok: true,
      iterations: result.iterations,
      maxU,
      resultant,
      nLoads: load_dofs.length,
      distinctLoadDofs: new Set(load_dofs).size,
      vmSolid: Math.max(0, ...result.von_mises_tets),
      vmShell: Math.max(0, ...result.von_mises_tris),
    };
  }

  // ── 3. Solve: tied converges, untied does not ───────────────────────────────
  describe("solve", () => {
    let tiedResult = null;
    let untiedResult = null;
    beforeAll(async () => {
      tiedResult = await solve(tied);
      untiedResult = await solve(untied);
    });

    // 1000 N down on each of the two hook faces. Checked before the result is
    // read: a load that never reached −2000 N makes every displacement and
    // stress below meaningless, however plausible the numbers look.
    test("the applied load resultant is −2000 N in Y", () => {
      const [forceX, forceY, forceZ] = tiedResult.resultant;
      const detail = `Fx=${forceX} Fy=${forceY} Fz=${forceZ}`;
      expect(Math.abs(forceY + 2000), detail).toBeLessThan(1e-6);
      expect(Math.abs(forceX), detail).toBeLessThan(1e-9);
      expect(Math.abs(forceZ), detail).toBeLessThan(1e-9);
    });

    test("each loaded node is loaded once", () => {
      expect(tiedResult.nLoads, "load entries vs distinct DOFs").toBe(
        tiedResult.distinctLoadDofs,
      );
    });

    test("the tied assembly converges", () => {
      expect(tiedResult.ok, tiedResult.error).toBe(true);
    });

    // 2 kN on a steel crane hook: sub-millimetre and well under yield. Loose
    // bounds — this catches a diverged or garbage result, not a change in the
    // formulation.
    test("the tied result is physically plausible", () => {
      expect(tiedResult.ok, tiedResult.error).toBe(true);
      expect(tiedResult.maxU, "max |u| in mm").toBeGreaterThan(1e-2);
      expect(tiedResult.maxU, "max |u| in mm").toBeLessThan(5);
      expect(tiedResult.vmSolid, "solid von Mises in MPa").toBeGreaterThan(0);
      expect(tiedResult.vmSolid, "solid von Mises in MPa").toBeLessThan(500);
      expect(tiedResult.vmShell, "shell von Mises in MPa").toBeLessThan(500);
    });

    test("the untied assembly does NOT converge", () => {
      expect(
        untiedResult.ok,
        `converged in ${untiedResult.iterations} iterations — a mechanism must not solve`,
      ).toBe(false);
      // Refused because K is singular (the KOF-214 CG breakdown), or because
      // CG spent its budget without converging — not for malformed input.
      expect(untiedResult.error).toMatch(
        /not fully constrained|not positive definite|iteration budget ran out/,
      );
    });
  });
});
