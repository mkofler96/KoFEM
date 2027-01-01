// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect, test } from "bun:test";
import {
  sameCadFaces,
  type CadFaceProperties,
} from "../../src/lib/cadFaceProperties";

const plane: CadFaceProperties = { kind: "plane", area: 50, normal: [0, 0, 1] };
const bore: CadFaceProperties = {
  ...{ kind: "cylinder", area: 300, axis: [1, 0, 0], radius: 5 },
};
const same = (a: CadFaceProperties, b: CadFaceProperties) =>
  sameCadFaces([plane, a], [plane, b]);

test("faces are the same but for rounding and the way an axis points", () => {
  expect(same(plane, { ...plane, area: 50 + 1e-9 })).toBe(true);
  expect(same(bore, { ...bore, axis: [-1, 0, 0] })).toBe(true);
});

test("another size, direction, surface or order is another file", () => {
  expect(same(plane, { ...plane, area: 50.1 })).toBe(false);
  expect(same(plane, { ...plane, normal: [0, 0, -1] })).toBe(false);
  expect(same(bore, { ...bore, radius: 5.1 })).toBe(false);
  expect(same(bore, { ...bore, axis: [0, 1, 0] })).toBe(false);
  expect(same(plane, { kind: "other", area: 50 })).toBe(false);
  expect(sameCadFaces([plane, bore], [bore, plane])).toBe(false);
  expect(sameCadFaces([plane], [plane, bore])).toBe(false);
});
