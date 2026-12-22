// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-632: a picked face is named as the status bar names it, by its CAD
// face, so a support and a load on different faces never read "Face 1"
// both, and the panel and the status bar agree. A picked node is named by
// its mesh node. Only a pick that is neither, an edge or a face flooded on
// a mesh without CAD faces, is numbered by its place in its group.

import { expect, test } from "bun:test";
import "../support/browser-globals.mjs";

const { faceEntryName } = await import("../../src/lib/facePick");

test("a whole CAD face is named by its CAD face id, wherever it is listed", () => {
  const support = {
    label: "Face 1",
    nodeIds: [1, 2],
    geometry: "face" as const,
    cadFaceId: 2,
  };
  const load = {
    label: "Face 1",
    nodeIds: [5, 6],
    geometry: "face" as const,
    cadFaceId: 7,
  };
  expect(faceEntryName(support, 0)).toBe("Face 2");
  expect(faceEntryName(load, 0)).toBe("Face 7");
});

test("a picked node is named by its mesh node", () => {
  expect(
    faceEntryName({ label: "Node 1", nodeIds: [57], geometry: "point" }, 0),
  ).toBe("Node 57");
});

test("an edge or a face without a CAD face is numbered in its group", () => {
  expect(
    faceEntryName({ label: "Edge 1", nodeIds: [1, 2], geometry: "edge" }, 1),
  ).toBe("Edge 2");
  expect(
    faceEntryName({ label: "Face 1", nodeIds: [1, 2, 3], geometry: "face" }, 2),
  ).toBe("Face 3");
});

test("a contact face says which body it is on", async () => {
  const { connectionFaceName } = await import("../../src/lib/regions");
  const properties = [
    { id: 1, materialId: 1 },
    { id: 2, materialId: 1 },
  ];
  const elements = [
    { nodeIds: [1, 2, 3, 4], propertyId: 1 },
    { nodeIds: [5, 6, 7, 8], propertyId: 2 },
  ];
  const onBody2 = {
    label: "Face 1",
    nodeIds: [6, 7],
    geometry: "face" as const,
    cadFaceId: 12,
  };
  expect(connectionFaceName(onBody2, 0, elements, properties)).toBe(
    "Face 12 · Body 2",
  );
  const between = { ...onBody2, nodeIds: [4], solidId: 1 };
  expect(connectionFaceName(between, 0, elements, properties)).toBe(
    "Face 12 · Body 1",
  );
});
