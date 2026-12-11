// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the netgen-rs mesher (KOF-612) refuses before it runs: everything the
// engine's mesh request can ask that netgen-rs does not do yet. The request
// fails with the reason, never meshes with C++ Netgen instead.

import { expect, test } from "bun:test";
import { netgenRsRefusal } from "../../src/lib/netgenRs";
import type { BeamBody } from "../../src/lib/beamBodies";
import type { VolumeMeshPayload } from "../../src/workers/solverTypes";

const plain: VolumeMeshPayload = {
  mesher: "netgen-rs",
  format: "step",
  maxElementSize: 5,
  minElementSize: 0.5,
  solidMaxSizes: [5],
  faceMaxSizes: [],
  shellBodyIds: [],
  suppressedBodyIds: [],
  beamBodies: [],
};

test("a plain STEP volume mesh is not refused", () => {
  expect(netgenRsRefusal(plain)).toBeNull();
});

test("an IGES file is refused", () => {
  expect(netgenRsRefusal({ ...plain, format: "iges" })).toMatch(/STEP/);
});

test("a body marked Shell is refused", () => {
  expect(netgenRsRefusal({ ...plain, shellBodyIds: [1] })).toMatch(/Shell/);
});

test("a body set to Beam is refused", () => {
  const beam: BeamBody = {
    startFace: 1,
    endFace: 2,
    start: [0, 0, 0],
    end: [100, 0, 0],
    direction: [1, 0, 0],
    length: 100,
    sectionSize: 10,
    sectionVertices: [],
    sectionTriangles: [],
  };
  expect(
    netgenRsRefusal({ ...plain, beamBodies: [{ body: 1, beam, maxSize: 5 }] }),
  ).toMatch(/Beam/);
});

test("a face refinement is refused", () => {
  expect(
    netgenRsRefusal({ ...plain, faceMaxSizes: [{ face: 2, max_size: 1 }] }),
  ).toMatch(/face/);
});

test("a body refined below the global size is refused", () => {
  expect(netgenRsRefusal({ ...plain, solidMaxSizes: [2] })).toMatch(/body/);
});

test("a suppressed body is refused", () => {
  expect(netgenRsRefusal({ ...plain, suppressedBodyIds: [1] })).toMatch(
    /suppressed/,
  );
});
