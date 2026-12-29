// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect, test } from "bun:test";
import { parseHostMessage } from "../../src/lib/embedMessages";

const step = new Uint8Array([1]);

test("a part with and without a saved analysis is read", () => {
  expect(parseHostMessage({ kofem: "open", name: "Finger", step })).toEqual({
    kofem: "open",
    name: "Finger",
    step,
    analysis: null,
    materials: null,
    bolts: [],
    loads: null,
  });
  expect(
    parseHostMessage({ kofem: "open", name: "Finger", step, analysis: "<x/>" }),
  ).toMatchObject({ analysis: "<x/>" });
});

const material = { name: "Oak", young: 11000, poisson: 0.3, density: 7e-10 };

test("each body's material is read, with what is known of it", () => {
  const read = (sent: unknown) =>
    parseHostMessage({ kofem: "open", name: "Leg", step, materials: sent });
  const whole = { ...material, expansion: 5e-6, yieldStrength: 40 };
  expect(read([material, null, whole])).toMatchObject({
    materials: [material, null, whole],
  });
  expect(() => read(material)).toThrow("not a list");
});

const bolt = { name: "Bolt M8", from: [0, 0, 0], to: [0, 0, 20], radius: 4 };

test("bolts are read, and refused with the reason when not whole", () => {
  const read = (sent: unknown) =>
    parseHostMessage({ kofem: "open", name: "Leg", step, bolts: sent });
  expect(read([bolt])).toMatchObject({ bolts: [bolt] });
  const wrong: [object, string][] = [
    [{ name: "" }, "no name"],
    [{ from: [0, 0] }, "start of Bolt M8"],
    [{ to: [0, 0, 0] }, "no length"],
    [{ radius: 0 }, "radius of Bolt M8"],
  ];
  for (const [part, reason] of wrong)
    expect(() => read([{ ...bolt, ...part }])).toThrow(reason);
});

test("the host asks for the analysis when its Save is pressed", () => {
  expect(parseHostMessage({ kofem: "save" })).toEqual({ kofem: "save" });
});

test("a material that cannot be calculated with is refused", () => {
  const wrong: [object, string][] = [
    [{ name: "" }, "no name"],
    [{ young: 0 }, "young"],
    [{ young: "11000" }, "young"],
    [{ poisson: 0.5 }, "poisson"],
    [{ density: -1 }, "density"],
    [{ yieldStrength: 0 }, "yieldStrength"],
    [{ expansion: Number.NaN }, "expansion"],
  ];
  for (const [part, reason] of wrong)
    expect(() =>
      parseHostMessage({
        kofem: "open",
        name: "Leg",
        step,
        materials: [{ ...material, ...part }],
      }),
    ).toThrow(reason);
});

test("a message that is not for KoFEM is left alone", () => {
  for (const other of [null, "text", 3, { type: "webpackOk" }])
    expect(parseHostMessage(other)).toBeNull();
});

test("an incomplete part is refused with the reason", () => {
  expect(() => parseHostMessage({ kofem: "open", step })).toThrow("no name");
  expect(() => parseHostMessage({ kofem: "open", name: "Finger" })).toThrow(
    "no STEP file",
  );
  expect(() =>
    parseHostMessage({ kofem: "open", name: "Finger", step, analysis: 3 }),
  ).toThrow("not text");
  expect(() => parseHostMessage({ kofem: "close" })).toThrow("close");
});

const loads = {
  held: { name: "Shoulder", at: [0, 0, 0], axis: [0, 1, 0] },
  acting: [
    {
      name: "Elbow",
      at: [475, 0, 0],
      axis: [0, 1, 0],
      force: [0, 0, -137],
      moment: [0, 22700, 0],
    },
  ],
  acceleration: { atOrigin: [0, 0, -9810], gradient: Array(9).fill(0) },
};
const withLoads = (sent: unknown, more: object = {}) =>
  parseHostMessage({ kofem: "open", name: "Arm", step, loads: sent, ...more });

test("what acts on the part is read", () => {
  expect(withLoads(loads)).toMatchObject({ loads });
});

test("loads that are not whole are refused with the reason", () => {
  const [elbow] = loads.acting;
  const wrong: [unknown, string][] = [
    [{ ...loads, held: undefined }, "held joint"],
    [{ ...loads, held: { ...loads.held, axis: [0, 0, 0] } }, "no direction"],
    [{ ...loads, acting: undefined }, "not a list"],
    [{ ...loads, acting: [{ ...elbow, name: " " }] }, "no name"],
    [{ ...loads, acting: [{ ...elbow, force: [1, 2] }] }, "force at Elbow"],
    [
      { ...loads, acting: [{ ...elbow, moment: [0, NaN, 0] }] },
      "moment at Elbow",
    ],
    [{ ...loads, acceleration: { atOrigin: [0, 0, 1] } }, "acceleration"],
  ];
  for (const [sent, reason] of wrong)
    expect(() => withLoads(sent)).toThrow(reason);
  expect(() => withLoads(loads, { analysis: "<x/>" })).toThrow("own loads");
});
