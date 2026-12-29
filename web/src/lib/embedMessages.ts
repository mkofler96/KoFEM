// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Embedding: `/app/?embed` in an iframe of another page, such as a PDM or PLM
// tool. The host hands over a part and stores the analysis; KoFEM itself
// still keeps no file. The two talk through window.postMessage, and `kofem`
// names each message:
//
//   KoFEM → host   { kofem: "ready" }              waits for a part
//   host  → KoFEM  { kofem: "open", name, step, materials?,
//                    bolts?, analysis?, loads? }
//                                                  a STEP file (bytes), and
//                                                  the analysis (.vtu text)
//                                                  saved for it before. The
//                                                  rest is what a new analysis
//                                                  starts with; a saved one has
//                                                  its own. Materials: one for
//                                                  each body, in the file's
//                                                  order, null where the user
//                                                  has to choose. Bolts: those
//                                                  left out of the file, which
//                                                  become rigid couplings
//                                                  (lib/hostBolts). Loads: what
//                                                  acts on the part
//                                                  (lib/hostLoads); KoFEM
//                                                  meshes it and puts them on
//   KoFEM → host   { kofem: "work", unsaved }      whether leaving loses work
//   host  → KoFEM  { kofem: "save" }               the user pressed Save, which
//                                                  the host has on its page
//   KoFEM → host   { kofem: "save", analysis }     the analysis, to store
//   host  → KoFEM  { kofem: "saved" }              the host has stored it
//
// The frame has no bar of its own. `/app/?embed&lang=de` opens it in the host's
// language. A host that cannot store the analysis says so itself and sends no "saved".
// Only the page around the frame is heard, and once it has opened a part,
// everything but "ready" goes to that page's origin alone.

import type { Material } from "../store/materialSlice";
import type { HostBolt } from "./hostBolts";
import type { HostJoint, HostLoads } from "./hostLoads";
import { bodyAccelerationOf } from "./solve/bodyLoad";

/** In KoFEM's units: MPa, t/mm³ and 1/°C (store/materialSlice). */
export type HostMaterial = Pick<
  Material,
  "name" | "young" | "poisson" | "density" | "expansion" | "yieldStrength"
>;

export type HostMessage =
  | {
      kofem: "open";
      name: string;
      step: Uint8Array<ArrayBuffer>;
      analysis: string | null;
      materials: (HostMaterial | null)[] | null;
      bolts: HostBolt[];
      loads: HostLoads | null;
    }
  | { kofem: "save" }
  | { kofem: "saved" };

function parseMaterial(data: unknown): HostMaterial {
  if (typeof data !== "object" || data === null)
    throw new Error("the material is not an object");
  const sent = data as Record<string, unknown>;
  const { name } = sent;
  if (typeof name !== "string" || name === "")
    throw new Error("the material has no name");
  const number = (key: string, allowed: (value: number) => boolean): number => {
    const value = sent[key];
    if (typeof value !== "number" || !Number.isFinite(value) || !allowed(value))
      throw new Error(`the material's ${key} cannot be ${String(value)}`);
    return value;
  };
  const positive = (value: number) => value > 0;
  return {
    name,
    young: number("young", positive),
    poisson: number("poisson", (value) => value > -1 && value < 0.5),
    density: number("density", positive),
    expansion:
      sent.expansion === undefined
        ? undefined
        : number("expansion", () => true),
    yieldStrength:
      sent.yieldStrength === undefined
        ? undefined
        : number("yieldStrength", positive),
  };
}

type Vec3 = HostJoint["at"];

function object(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null)
    throw new Error(`${what} is not an object`);
  return value as Record<string, unknown>;
}

function vector(value: unknown, what: string): Vec3 {
  if (
    !Array.isArray(value) ||
    value.length !== 3 ||
    !value.every((entry) => typeof entry === "number" && isFinite(entry))
  )
    throw new Error(`${what} is not three numbers`);
  const [x, y, z] = value as number[];
  return [x, y, z];
}

function parseBolt(data: unknown): HostBolt {
  const { name, radius, ...ends } = object(data, "a bolt");
  if (typeof name !== "string" || name.trim() === "")
    throw new Error("a bolt has no name");
  const from = vector(ends.from, `the start of ${name}`);
  const to = vector(ends.to, `the end of ${name}`);
  if (from.every((value, i) => value === to[i]))
    throw new Error(`${name} has no length`);
  if (typeof radius !== "number" || !(radius > 0) || !isFinite(radius))
    throw new Error(`the radius of ${name} cannot be ${String(radius)}`);
  return { name, from, to, radius };
}

function list<T>(data: unknown, what: string, read: (value: unknown) => T) {
  if (!Array.isArray(data)) throw new Error(`the ${what} are not a list`);
  return data.map(read);
}

function parseLoads(data: unknown): HostLoads {
  const joint = (sent: Record<string, unknown>): HostJoint => {
    const { name } = sent;
    if (typeof name !== "string" || name.trim() === "")
      throw new Error("a joint has no name");
    const axis = vector(sent.axis, `the axis of ${name}`);
    if (axis.every((value) => value === 0))
      throw new Error(`the axis of ${name} has no direction`);
    return { name, at: vector(sent.at, `the place of ${name}`), axis };
  };
  const { held, acting, acceleration } = object(data, "what acts on the part");
  if (!Array.isArray(acting))
    throw new Error("the loads on the part are not a list");
  const felt = bodyAccelerationOf(acceleration);
  if (felt === null)
    throw new Error("the part's acceleration is not 3 and 9 numbers");
  return {
    held: joint(object(held, "the held joint")),
    acting: acting.map((each) => {
      const sent = object(each, "a load");
      const at = joint(sent);
      return {
        ...at,
        force: vector(sent.force, `the force at ${at.name}`),
        moment: vector(sent.moment, `the moment at ${at.name}`),
      };
    }),
    acceleration: felt,
  };
}

/** The host's message in `data`, or null for one that is not to KoFEM. */
export function parseHostMessage(data: unknown): HostMessage | null {
  if (typeof data !== "object" || data === null || !("kofem" in data))
    return null;
  const message = data as Record<string, unknown>;
  if (message.kofem === "saved" || message.kofem === "save")
    return { kofem: message.kofem };
  if (message.kofem !== "open")
    throw new Error(`unknown message ${JSON.stringify(message.kofem)}`);
  const {
    name,
    step,
    analysis = null,
    materials = null,
    bolts = [],
    loads = null,
  } = message;
  if (typeof name !== "string" || name === "")
    throw new Error("the part has no name");
  if (!(step instanceof Uint8Array) || step.length === 0)
    throw new Error("the part has no STEP file");
  if (analysis !== null && typeof analysis !== "string")
    throw new Error("the saved analysis is not text");
  if (analysis !== null && loads !== null)
    throw new Error("a saved analysis has its own loads");
  return {
    kofem: "open",
    name,
    step: new Uint8Array(step),
    analysis,
    materials:
      materials === null
        ? null
        : list(materials, "materials", (each) =>
            each === null ? null : parseMaterial(each),
          ),
    bolts: list(bolts, "bolts", parseBolt),
    loads: loads === null ? null : parseLoads(loads),
  };
}
