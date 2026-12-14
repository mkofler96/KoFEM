// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A hidden body takes its support and load symbols with it (KOF-628): a
// selection is drawn when one of its nodes lies on shown bodies only. A node
// of no element (a coupling's reference point) belongs to no body and stays.

import { expect, test } from "bun:test";
import { nodeBodies, shownPart } from "../../src/lib/hiddenBodyBoundary";

// Body 1: nodes 1–4; body 2: nodes 4–7 (node 4 shared). Element 3 is a shell
// facet whose section (property 3) the mesh derived from body 2.
const elements = [
  { nodeIds: [1, 2, 3, 4], propertyId: 1 },
  { nodeIds: [4, 5, 6, 7], propertyId: 2 },
  { nodeIds: [5, 6, 8], propertyId: 3 },
];
const properties = [{ id: 1 }, { id: 2 }, { id: 3, sourceBodyId: 2 }];
const bodiesOf = nodeBodies(elements, properties);
const entry = (id: number, nodeIds: number[]) => ({
  id,
  label: `Face ${id}`,
  nodeIds,
});

test("a support on a hidden body is not drawn", () => {
  const group = { id: 1, faces: [entry(1, [5, 6, 7])] };
  expect(shownPart(group, bodiesOf, new Set([2]))).toBeNull();
});

test("a load on a shown and a hidden body keeps the shown part", () => {
  const group = { id: 1, faces: [entry(1, [1, 2]), entry(2, [6, 8])] };
  expect(shownPart(group, bodiesOf, new Set([2]))?.faces).toEqual([
    entry(1, [1, 2]),
  ]);
});

test("a face of the hidden body that meets a shown body at an edge is not drawn", () => {
  // Node 4 is on both bodies, node 5 on the hidden one only.
  const group = { id: 1, faces: [entry(1, [4, 5])] };
  expect(shownPart(group, bodiesOf, new Set([2]))).toBeNull();
});

test("a face of a shown body that meets the hidden one at an edge stays", () => {
  const group = { id: 1, faces: [entry(1, [3, 4])] };
  expect(shownPart(group, bodiesOf, new Set([2]))).toEqual(group);
});

test("a tie keeps each side's shown part and goes with a side", () => {
  const tie = {
    id: 1,
    facesA: [entry(1, [1, 2])],
    facesB: [entry(2, [6, 7])],
  };
  expect(shownPart(tie, bodiesOf, new Set([2]))).toBeNull();
  expect(shownPart(tie, bodiesOf, new Set([3]))).toEqual(tie);
});

test("a reference point belongs to no body and stays", () => {
  const group = { id: 1, faces: [entry(1, [900])] };
  expect(shownPart(group, bodiesOf, new Set([1, 2]))).toEqual(group);
});
