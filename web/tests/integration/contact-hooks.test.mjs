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
// far more.
const BALANCE = 1e-4;

// No penetration: no node lies behind the displaced surface it faces by more
// than 1 % of the contact's initial gap (3 µm of the 0.3 mm). The dual mortar
// condition closes a touching node's weighted gap, an average over the
// surface around it, so the gap at the node itself is not exactly zero; on
// the 0.6 mm mesh the deepest node, but for the slot edge below, is a
// touching tip node 0.65 µm behind its surface, a fifth of the band. A node
// that slipped through the condition would sit up to a whole gap behind it.
const PENETRATION_OF_GAP = 0.01;

// A known limitation (KOF-591), recorded as the validation cases record one
// (expectedFailure): the plate's slot edge behind the hook tip, x = 0 and
// z = 11, is on two picked contacts and is held by the slot-floor one only,
// so it enters the hook tip by 0.048 mm on this mesh. The check fails when
// that depth moves by more than `band`, so the limitation can neither grow
// nor disappear unnoticed; the fix for KOF-591 removes this entry.
const HANGER_SLOT_EDGE = {
  contact: "Hook tip on plate back",
  on: (node) => Math.abs(node.x) < 1e-9 && Math.abs(node.z - 11) < 1e-9,
  depth: 0.048,
  band: 0.005,
};

// The same limitation on the hook interlock: the slot floor's edge on the
// wall's back, x = 0 and z = 10, enters the hook tip by 0.009 mm on its
// 0.4 mm mesh. The band is the check's own, 1 % of the gap.
const INTERLOCK_SLOT_EDGE = {
  contact: "Hook tips on wall back",
  on: (node) => Math.abs(node.x) < 1e-9 && Math.abs(node.z - 10) < 1e-9,
  depth: 0.009,
  band: 0.002,
};

const nodesOf = (faces) => new Set(faces.flatMap((face) => face.nodeIds));

// How deep each slave node of `group` lies behind the other side's displaced
// surface, along `normal` (side B's outward normal, pointing at side A), in
// mm: positive behind, negative in front. Only nodes over the other side's
// surface are measured. The contact surfaces are flat, so the node and the
// displaced triangles are compared in the plane across `normal`.
function depthsBehind(build, group, normal) {
  const { nodes, surfaceTriangles, surfaceFaceIds, result } = build;
  const index = new Map(nodes.map((node, i) => [node.id, i]));
  const displaced = (id) => {
    const i = index.get(id);
    const shift = result.displacements;
    return [
      nodes[i].x + shift[3 * i],
      nodes[i].y + shift[3 * i + 1],
      nodes[i].z + shift[3 * i + 2],
    ];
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
      .map((triangle) => triangle.map(displaced));
    for (const id of nodesOf(own)) {
      if (!slaves.has(id)) continue;
      const point = displaced(id);
      for (const [a, b, c] of triangles) {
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
        const surface = l0 * a[n] + l1 * b[n] + l2 * c[n];
        depths.push({
          node: nodes[index.get(id)],
          depth: -toward * (point[n] - surface),
        });
        break;
      }
    }
  }
  return depths;
}

// No node of `contacts` behind the surface it faces by more than
// PENETRATION_OF_GAP of `gap`, but on the slot edge `edge`, whose deepest
// node stays within its band of the depth recorded.
function expectNoPenetration(solved, contacts, gap, edge) {
  const limitation = [];
  for (const { name, normal } of contacts) {
    const group = solved.contactGroups.find((g) => g.name === name);
    const depths = depthsBehind(solved, group, normal);
    expect(depths.length).toBeGreaterThan(0);
    for (const { node, depth } of depths) {
      if (name === edge.contact && edge.on(node)) {
        limitation.push(depth);
        continue;
      }
      expect(depth).toBeLessThan(PENETRATION_OF_GAP * gap);
    }
  }
  expect(limitation.length).toBeGreaterThan(0);
  expect(Math.abs(Math.max(...limitation) - edge.depth)).toBeLessThan(
    edge.band,
  );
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

describe("hanger hook", () => {
  let hanging = null;
  const build = () =>
    (hanging ??= buildFromRecipe("hanger-hook/hanging", hangerHanging));

  test("hanging load: the contacts carry it to the clamp", async () => {
    const solved = await build();
    const [clamp] = solved.result.reactions.supports;
    const applied = appliedForce(solved);
    expect(applied).toEqual([0, 0, -HANGER_LOAD]);
    for (let k = 0; k < 3; k++)
      expect(Math.abs(clamp.force[k] + applied[k]) / HANGER_LOAD).toBeLessThan(
        BALANCE,
      );
  });

  test("hanging load: each contact carries its share, and they add up", async () => {
    const solved = await build();
    const { contact } = solved.result;
    const [floor, front, back] = HANGER_CONTACTS.map(({ name }) =>
      contactSummaryOf(
        solved.contactGroups.findIndex((g) => g.name === name),
        contact,
      ),
    );
    // The slot floor is the only contact whose normal is vertical, so it
    // carries the whole hanging load; the two wall contacts form the couple
    // of the offset load and, with no load along X, cancel.
    expect(Math.abs(floor.force - HANGER_LOAD) / HANGER_LOAD).toBeLessThan(
      BALANCE,
    );
    expect(Math.abs(front.force - back.force) / HANGER_LOAD).toBeLessThan(
      BALANCE,
    );
    // Each node counts in one contact (KOF-592), so the three are the total
    // force's own per-node sum in another order: equal to round-off.
    expect(
      Math.abs(floor.force + front.force + back.force - contact.force) /
        contact.force,
    ).toBeLessThan(1e-12);
  });

  test("hanging load: no node penetrates the surface it faces", async () => {
    const solved = await build();
    expectNoPenetration(solved, HANGER_CONTACTS, HANGER_GAP, HANGER_SLOT_EDGE);
  });

  test("hanging load: the analysis file opens with its contacts", async () => {
    const solved = await build();
    const state = parseAnalysisFile(buildAnalysisFile(solved, "Hanger hook"));
    expect(state.contactGroups).toEqual(solved.contactGroups);
    expect(state.nextContactGroupId).toBe(HANGER_CONTACTS.length + 1);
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
    const solved = await build();
    const [clamp] = solved.result.reactions.supports;
    const applied = appliedForce(solved);
    expect(applied).toEqual([0, 0, -INTERLOCK_LOAD]);
    for (let k = 0; k < 3; k++)
      expect(
        Math.abs(clamp.force[k] + applied[k]) / INTERLOCK_LOAD,
      ).toBeLessThan(BALANCE);
  });

  test("hanging load: each contact carries its share, and they add up", async () => {
    const solved = await build();
    const { contact } = solved.result;
    const [floors, front, back] = INTERLOCK_CONTACTS.map(({ name }) =>
      contactSummaryOf(
        solved.contactGroups.findIndex((g) => g.name === name),
        contact,
      ),
    );
    // As on the hanger hook: the slot floors are the only contact whose
    // normal is vertical, so they carry the whole load, and the upright on
    // the wall's front and the hook tips on its back form the couple of
    // the load's offset from the hooks.
    expect(
      Math.abs(floors.force - INTERLOCK_LOAD) / INTERLOCK_LOAD,
    ).toBeLessThan(BALANCE);
    expect(front.force).toBeGreaterThan(0);
    expect(Math.abs(front.force - back.force) / INTERLOCK_LOAD).toBeLessThan(
      BALANCE,
    );
    expect(
      Math.abs(floors.force + front.force + back.force - contact.force) /
        contact.force,
    ).toBeLessThan(1e-12);
  });

  test("hanging load: no node penetrates the surface it faces", async () => {
    const solved = await build();
    expectNoPenetration(
      solved,
      INTERLOCK_CONTACTS,
      INTERLOCK_GAP,
      INTERLOCK_SLOT_EDGE,
    );
  });
});
