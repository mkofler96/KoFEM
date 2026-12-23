// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The contact regression cases from GitHub #654 (KOF-590): what each one
// checks is in examples/validation/README.md (`contact-hooks.test.mjs`).

import { describe, expect, test } from "bun:test";
import { contactSummaryOf } from "../../src/lib/contact.ts";
import { buildFromRecipe } from "../../../examples/validation/lib/pipeline.mjs";
import { buildAnalysisFile } from "../../../examples/validation/lib/app-model.mjs";
import {
  HANGER_CONTACTS,
  HANGER_GAP,
  HANGER_LOAD,
  HANGER_PULLED_REFUSAL,
  INTERLOCK_CONTACTS,
  INTERLOCK_GAP,
  INTERLOCK_LOAD,
  hangerHanging,
  hangerPulled,
  interlockHanging,
} from "../../../examples/validation/contact-hooks.mjs";

// lib/analysisFile reaches the model store, which reads the window and its
// storage when it is created.
import "../support/browser-globals.mjs";

const { parseAnalysisFile } = await import("../../src/lib/analysisFile.ts");
const { topOptContactRefusal } =
  await import("../../src/lib/solve/refusals.ts");

// Load balance. The plate's only loads are the contact forces of the hook,
// so its clamp's reaction is the total contact force on it: where the hook
// is held by contact alone, that force must equal the load. Its vertical
// component is the vertical contact force; the horizontal ones must vanish.
// The CG stops at a force residual ‖f − K·u‖ of 1e-6 of ‖f‖
// (RELATIVE_TOLERANCE in web/src/lib/solve/amg.ts), and the out-of-balance it
// leaves in the plate's resultant was at most 1.4e-6 of the load on 0.5, 0.6
// and 0.8 mm meshes. 1e-4 of the load is two orders above that, and a
// contact that let part of the load bypass it (into the weak springs that
// hold a body only contact supports) or lost a touching node would leave
// far more. Under large deformation the weak springs that stabilise a body
// contact alone holds are part of the solution, up to a share of its load
// the solve states (KOF-597): that share bypasses the contacts on top.
const BALANCE = 1e-4;

// The share of the load the stabilising springs carry, checked against the
// limit the solve states; 0 where they carry nothing.
function springShare(build) {
  const held = build.result.contact.stabilisation;
  if (held === null) return 0;
  expect(held.share).toBeLessThanOrEqual(held.limit);
  return held.share;
}

// The clamp's reaction balances the load, but for what the springs carry.
function expectClampCarries(build, load) {
  const [clamp] = build.result.reactions.supports;
  const applied = appliedForce(build);
  expect(applied).toEqual([0, 0, -load]);
  for (let k = 0; k < 3; k++)
    expect(Math.abs(clamp.force[k] + applied[k]) / load).toBeLessThan(
      BALANCE + springShare(build),
    );
}

// No penetration: no node lies behind the displaced surface it faces by more
// than 1 % of the contact's initial gap (3 µm of the 0.3 mm). The dual mortar
// condition closes a touching node's weighted gap, an average over the
// surface around it, so the gap at the node itself is not exactly zero. A
// node that slipped through the condition would sit up to a whole gap behind
// it. The hanging models solve with large deformation, the contacts paired
// anew on the displaced surfaces, so the plate's slot edge behind the hook
// tip, which entered the tip under small sliding (KOF-597), is held like
// every node.
const PENETRATION_OF_GAP = 0.01;

const nodesOf = (faces) => new Set(faces.flatMap((face) => face.nodeIds));

// How deep each slave node of `group` lies behind the other side's displaced
// surface, along `normal` (side B's outward normal, pointing at side A), in
// mm: positive behind, negative in front. Only nodes over the other side's
// surface are measured. The contact surfaces are flat, so the node and the
// displaced triangles are compared in the plane across `normal`. A side can
// be several faces in line along `normal` (both slots' sides at once), so a
// node faces, of the triangles over it, the one nearest it along `normal`
// before loading: the face it was meshed against, whatever its depth now.
function depthsBehind(build, group, normal) {
  const { nodes, surfaceTriangles, surfaceFaceIds, result } = build;
  const index = new Map(nodes.map((node, i) => [node.id, i]));
  const placed = (id) => {
    const i = index.get(id);
    return [nodes[i].x, nodes[i].y, nodes[i].z];
  };
  const displaced = (id) => {
    const i = index.get(id);
    const shift = result.displacements;
    return placed(id).map((value, k) => value + shift[3 * i + k]);
  };
  const n = normal.findIndex((c) => Math.abs(c) > 0.5);
  const [s, t] = [0, 1, 2].filter((axis) => axis !== n);
  const slaves = new Set(result.contact.nodeIds);
  const depths = [];
  for (const [own, other, toward] of [
    [group.facesA, group.facesB, normal[n]],
    [group.facesB, group.facesA, -normal[n]],
  ]) {
    const otherFaces = new Set(other.map((face) => face.cadFaceId));
    const triangles = surfaceTriangles
      .filter((_, k) => otherFaces.has(surfaceFaceIds[k]))
      .map((triangle) => ({
        corners: triangle.map(displaced),
        // The flat face's place along `normal` before loading.
        level: placed(triangle[0])[n],
      }));
    for (const id of nodesOf(own)) {
      if (!slaves.has(id)) continue;
      const point = displaced(id);
      const level = placed(id)[n];
      let facing = null;
      for (const { corners, level: faceLevel } of triangles) {
        const [a, b, c] = corners;
        const det =
          (b[s] - a[s]) * (c[t] - a[t]) - (c[s] - a[s]) * (b[t] - a[t]);
        const l1 =
          ((point[s] - a[s]) * (c[t] - a[t]) -
            (c[s] - a[s]) * (point[t] - a[t])) /
          det;
        const l2 =
          ((b[s] - a[s]) * (point[t] - a[t]) -
            (point[s] - a[s]) * (b[t] - a[t])) /
          det;
        const l0 = 1 - l1 - l2;
        if (Math.min(l0, l1, l2) < -1e-9) continue;
        const depth =
          -toward * (point[n] - (l0 * a[n] + l1 * b[n] + l2 * c[n]));
        const apart = Math.abs(level - faceLevel);
        if (facing === null || apart < facing.apart) facing = { apart, depth };
      }
      if (facing !== null)
        depths.push({ node: nodes[index.get(id)], depth: facing.depth });
    }
  }
  return depths;
}

// No node of `contacts` behind the surface it faces by more than
// PENETRATION_OF_GAP of `gap`.
function expectNoPenetration(solved, contacts, gap) {
  for (const { name, normal } of contacts) {
    const group = solved.contactGroups.find((g) => g.name === name);
    const depths = depthsBehind(solved, group, normal);
    expect(depths.length).toBeGreaterThan(0);
    for (const { depth } of depths)
      expect(depth).toBeLessThan(PENETRATION_OF_GAP * gap);
  }
}

function appliedForce(build) {
  const force = [0, 0, 0];
  for (const { dof, value } of build.solvePayload.loads) force[dof] += value;
  for (const load of build.solvePayload.surfaceLoads) {
    if (load.type !== "force")
      throw new Error(`a ${load.type} load: only forces are summed here`);
    for (let k = 0; k < 3; k++) force[k] += load.force[k];
  }
  return force;
}

// The force each of `contacts` exerts on its side A (the hook or clip, which
// contact alone holds), as a vector on the displaced geometry: a condition
// pushes its node with −pressure·area·normal and the other side with the
// opposite. Under large deformation the normals turn with the bodies, so a
// contact's share of the load is this vector, not the scalar sum of its
// pressures.
function forcesOnSideA(build, contacts) {
  const { contact } = build.result;
  return contacts.map(({ name }) => {
    const index = build.contactGroups.findIndex((g) => g.name === name);
    const sideA = nodesOf(build.contactGroups[index].facesA);
    const force = [0, 0, 0];
    contact.contactIndex.forEach((own, node) => {
      if (own !== index) return;
      const push = contact.pressure[node] * contact.area[node];
      const sign = sideA.has(contact.nodeIds[node]) ? -1 : 1;
      for (let k = 0; k < 3; k++)
        force[k] += sign * push * contact.normal[3 * node + k];
    });
    return force;
  });
}

// The contacts' forces on side A add up to minus the load on it: side A is
// held by contact alone, so no part of the load bypasses them but what the
// stabilising springs carry, `share`.
function expectContactsCarry(forces, applied, load, share) {
  for (let k = 0; k < 3; k++) {
    const carried = forces.reduce((sum, force) => sum + force[k], 0);
    expect(Math.abs(carried + applied[k]) / load).toBeLessThan(BALANCE + share);
  }
}

// The angle side A turns through as it settles, in radians: the
// least-squares rigid rotation ω of its contact nodes' displacements u about
// their centroid, Σ (|r|² I − r rᵀ) ω = Σ r × (u − ū) with r the node's
// offset from the centroid (`arm`) and u − ū its displacement less the mean
// (`relative`).
function turnOf(build, contacts) {
  const { nodes, result } = build;
  const index = new Map(nodes.map((node, i) => [node.id, i]));
  const ids = new Set(
    contacts.flatMap(({ name }) => [
      ...nodesOf(build.contactGroups.find((g) => g.name === name).facesA),
    ]),
  );
  const points = [...ids].map((id) => {
    const i = index.get(id);
    return {
      at: [nodes[i].x, nodes[i].y, nodes[i].z],
      moved: [0, 1, 2].map((k) => result.displacements[3 * i + k]),
    };
  });
  const mean = (pick) =>
    [0, 1, 2].map(
      (k) => points.reduce((sum, p) => sum + pick(p)[k], 0) / points.length,
    );
  const [centre, shift] = [mean((p) => p.at), mean((p) => p.moved)];
  const matrix = [0, 1, 2].map(() => [0, 0, 0]);
  const rhs = [0, 0, 0];
  for (const { at, moved } of points) {
    const arm = at.map((value, k) => value - centre[k]);
    const relative = moved.map((value, k) => value - shift[k]);
    const rr = arm[0] * arm[0] + arm[1] * arm[1] + arm[2] * arm[2];
    for (let a = 0; a < 3; a++) {
      for (let b = 0; b < 3; b++)
        matrix[a][b] += (a === b ? rr : 0) - arm[a] * arm[b];
      rhs[a] +=
        arm[(a + 1) % 3] * relative[(a + 2) % 3] -
        arm[(a + 2) % 3] * relative[(a + 1) % 3];
    }
  }
  const det = (m) =>
    m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) -
    m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) +
    m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const whole = det(matrix);
  const spin = [0, 1, 2].map(
    (col) =>
      det(
        matrix.map((row, k) =>
          row.map((value, c) => (c === col ? rhs[k] : value)),
        ),
      ) / whole,
  );
  return Math.hypot(...spin);
}

const length = (vector) => Math.hypot(...vector);

// The pressure each contact condition reports is its force over the area
// its node stands for on its own surface, a third of each of the node's
// triangles there (KOF-664): never the sliver of that area the other
// surface happens to cover, which made a 7 N force read 3.9e9 MPa on the
// hook interlock. The state is at the solve's last settled iterate, which
// its last correction moved by far less than LAST_CORRECTION of an area.
// A closed condition presses: its force is not below −PULL of the largest.
const LAST_CORRECTION = 1e-3;
const PULL = 1e-6;

function expectPressureOverNodalArea(build, contacts) {
  const { nodes, surfaceTriangles, surfaceFaceIds, result } = build;
  const { contact } = result;
  const index = new Map(nodes.map((node, i) => [node.id, i]));
  const displaced = (id) => {
    const i = index.get(id);
    return [nodes[i].x, nodes[i].y, nodes[i].z].map(
      (value, k) => value + result.displacements[3 * i + k],
    );
  };
  // ∫ Nⱼ over each side's displaced triangles, by node, per contact.
  const shares = build.contactGroups.map((group) =>
    [group.facesA, group.facesB].map((faces) => {
      const own = new Set(faces.map((face) => face.cadFaceId));
      const share = new Map();
      surfaceTriangles.forEach((triangle, k) => {
        if (!own.has(surfaceFaceIds[k])) return;
        const [corner, ...others] = triangle.map(displaced);
        const [first, second] = others.map((point) =>
          point.map((value, k) => value - corner[k]),
        );
        const area =
          Math.hypot(
            first[1] * second[2] - first[2] * second[1],
            first[2] * second[0] - first[0] * second[2],
            first[0] * second[1] - first[1] * second[0],
          ) / 2;
        for (const id of triangle)
          share.set(id, (share.get(id) ?? 0) + area / 3);
      });
      return share;
    }),
  );
  const largest = contact.pressure.reduce(
    (most, pressure, c) => Math.max(most, Math.abs(pressure * contact.area[c])),
    0,
  );
  const names = new Set(contacts.map(({ name }) => name));
  let checked = 0;
  contact.nodeIds.forEach((id, c) => {
    const pair = contact.contactIndex[c];
    if (!names.has(build.contactGroups[pair].name)) return;
    const [onA, onB] = shares[pair];
    const share = onA.get(id) ?? onB.get(id);
    expect(share).toBeDefined();
    expect(Math.abs(contact.area[c] - share) / share).toBeLessThan(
      LAST_CORRECTION,
    );
    if (contact.closed[c] === 1)
      expect(contact.pressure[c] * contact.area[c]).toBeGreaterThanOrEqual(
        -PULL * largest,
      );
    checked++;
  });
  expect(checked).toBeGreaterThan(0);
}

// How the load splits between the floor, the front and back walls and any
// further `others`. Before loading the floor's normal is Z and the walls'
// X: the floor would carry the whole load and the walls an equal and
// opposite couple. Side A turns by `turn` as it settles and the normals turn
// with it, so a wall's force has at most its length times sin(turn) along
// Z and the floor's at most its length times sin(turn) along X; the others
// carry what they carry. Beyond that, BALANCE and the springs' `share`.
function expectSplit([floor, front, back, ...others], load, turn, share) {
  const tilt = Math.sin(turn);
  const rest = others.reduce((sum, force) => sum + length(force), 0);
  const slack = (BALANCE + share) * load + rest;
  expect(Math.abs(floor[2] - load)).toBeLessThanOrEqual(
    (length(front) + length(back)) * tilt + slack,
  );
  expect(Math.abs(front[0] + back[0])).toBeLessThanOrEqual(
    length(floor) * tilt + slack,
  );
}

describe("hanger hook", () => {
  let hanging = null;
  const build = () =>
    (hanging ??= buildFromRecipe("hanger-hook/hanging", hangerHanging));

  test("hanging load: the contacts carry it to the clamp", async () => {
    expectClampCarries(await build(), HANGER_LOAD);
  });

  test("hanging load: each contact carries its share, and they add up", async () => {
    const solved = await build();
    const { contact } = solved.result;
    const forces = forcesOnSideA(solved, HANGER_CONTACTS);
    expectContactsCarry(
      forces,
      appliedForce(solved),
      HANGER_LOAD,
      springShare(solved),
    );
    // The slot floor holds the hook up; the two walls press it in opposite
    // directions along X, the couple of the load's offset from the floor.
    const [, front, back] = forces;
    expect(front[0]).toBeGreaterThan(0);
    expect(back[0]).toBeLessThan(0);
    const turn = turnOf(solved, HANGER_CONTACTS);
    expectSplit(forces, HANGER_LOAD, turn, springShare(solved));
    // Each node counts in one contact (KOF-592), so the three are the total
    // force's own per-node sum in another order: equal to round-off.
    const [floorSum, frontSum, backSum] = HANGER_CONTACTS.map(({ name }) =>
      contactSummaryOf(
        solved.contactGroups.findIndex((g) => g.name === name),
        contact,
      ),
    );
    expect(
      Math.abs(
        floorSum.force + frontSum.force + backSum.force - contact.force,
      ) / contact.force,
    ).toBeLessThan(1e-12);
  });

  test("hanging load: no node penetrates the surface it faces", async () => {
    const solved = await build();
    expectNoPenetration(solved, HANGER_CONTACTS, HANGER_GAP);
  });

  test("hanging load: the analysis file opens with its contacts", async () => {
    const solved = await build();
    const state = parseAnalysisFile(buildAnalysisFile(solved, "Hanger hook"));
    expect(state.contactGroups).toEqual(solved.contactGroups);
    expect(state.nextContactGroupId).toBe(HANGER_CONTACTS.length + 1);
  });

  // A finer mesh puts more of the hook's nodes on its contacts and turns
  // it on them as large deformation follows; the contacts must still carry
  // the load, and no node may slip through them (KOF-604).
  describe("on a 0.45 mm mesh", () => {
    let fine = null;
    const buildFine = () =>
      (fine ??= buildFromRecipe("hanger-hook/hanging-0.45", {
        ...hangerHanging,
        mesh: { ...hangerHanging.mesh, maxElementSize: 0.45 },
      }));

    test("hanging load: the contacts carry it to the clamp", async () => {
      expectClampCarries(await buildFine(), HANGER_LOAD);
    });

    test("hanging load: no node penetrates the surface it faces", async () => {
      expectNoPenetration(await buildFine(), HANGER_CONTACTS, HANGER_GAP);
    });
  });

  test("optimized with its contacts: refused as the app refuses it", async () => {
    // The optimizer takes no contact (route.ts routeTopOpt): the recipe's
    // contacts must reach that refusal, not be left out of the optimized
    // model.
    const optimized = {
      ...hangerHanging,
      optimize: {
        objective: "min_compliance",
        volumeFraction: 0.5,
        penalty: 3,
        filterRadius: 1.5,
        moveLimit: 0.2,
        maxIterations: 10,
        tolerance: 0.01,
        keepLoadsAndSupportsSolid: false,
        projection: false,
      },
      readout: {
        quantity: "Final compliance",
        probe: { kind: "compliance", unit: "N·mm" },
      },
    };
    await expect(
      buildFromRecipe("hanger-hook/optimized", optimized),
    ).rejects.toThrow(topOptContactRefusal(hangerHanging.contacts));
  });

  test("pulled off the plate with one contact: refused as a rotation about Y", async () => {
    const refusal = await buildFromRecipe(
      "hanger-hook/pulled",
      hangerPulled,
    ).then(
      () => null,
      (err) => err.message,
    );
    expect(refusal).toBe(HANGER_PULLED_REFUSAL);
  });
});

describe("hook interlock", () => {
  let hanging = null;
  const build = () =>
    (hanging ??= buildFromRecipe("hook-interlock/hanging", interlockHanging));

  test("hanging load: the contacts carry it to the clamp", async () => {
    expectClampCarries(await build(), INTERLOCK_LOAD);
  });

  test("hanging load: each contact carries its share, and they add up", async () => {
    const solved = await build();
    const { contact } = solved.result;
    const forces = forcesOnSideA(solved, INTERLOCK_CONTACTS);
    expectContactsCarry(
      forces,
      appliedForce(solved),
      INTERLOCK_LOAD,
      springShare(solved),
    );
    // As on the hanger hook: the slot floors hold the clip up, and the
    // upright on the wall's front and the hook tips on its back press it in
    // opposite directions along X, the couple of the load's offset from the
    // hooks; the slots' sides carry next to nothing.
    const [, front, back] = forces;
    expect(front[0]).toBeGreaterThan(0);
    expect(back[0]).toBeLessThan(0);
    const turn = turnOf(solved, INTERLOCK_CONTACTS);
    expectSplit(forces, INTERLOCK_LOAD, turn, springShare(solved));
    const sums = INTERLOCK_CONTACTS.map(({ name }) =>
      contactSummaryOf(
        solved.contactGroups.findIndex((g) => g.name === name),
        contact,
      ),
    );
    expect(
      Math.abs(
        sums.reduce((sum, { force }) => sum + force, 0) - contact.force,
      ) / contact.force,
    ).toBeLessThan(1e-12);
  });

  test("hanging load: no node penetrates the surface it faces", async () => {
    const solved = await build();
    expectNoPenetration(solved, INTERLOCK_CONTACTS, INTERLOCK_GAP);
  });

  test("hanging load: each node's pressure is its force over its area, and none pulls", async () => {
    expectPressureOverNodalArea(await build(), INTERLOCK_CONTACTS);
  });
});
