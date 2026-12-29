// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What a page around `/app/?embed` and KoFEM say to each other through
// window.postMessage. For the page's side: docs/embedding.md.

import type { Material } from "../store/materialSlice";
import type { HostBolt } from "./hostBolts";
import type { HostJoint, HostLoads } from "./hostLoads";
import { isNumber, list, nameOf, record, vector } from "./checkedValues";
import { bodyAccelerationOf } from "./solve/bodyLoad";

/** In KoFEM's units: MPa, t/mm³ and 1/°C (store/materialSlice). */
export type HostMaterial = Pick<
  Material,
  "name" | "young" | "poisson" | "density" | "expansion" | "yieldStrength"
>;

export type HostMessage =
  /** Opens a part, as a new analysis or with the one saved for it. */
  | {
      kofem: "open";
      name: string;
      step: Uint8Array<ArrayBuffer>;
      analysis: string | null;
      /** One for each body of the file; null where the user has to choose. */
      materials: (HostMaterial | null)[] | null;
      bolts: HostBolt[];
      loads: HostLoads | null;
    }
  /** The user pressed Save on the host's page. */
  | { kofem: "save" }
  /** The host has stored the analysis it was handed. */
  | { kofem: "saved" };

export type MessageToHost =
  /** Waits for a part. */
  | { kofem: "ready" }
  /** Whether leaving loses work. */
  | { kofem: "work"; unsaved: boolean }
  /** The analysis (.vtu text), to store. */
  | { kofem: "save"; analysis: string };

function parseMaterial(data: unknown): HostMaterial {
  const sent = record(data, "the material");
  const number = (key: string, allowed: (value: number) => boolean): number => {
    const value = sent[key];
    if (!isNumber(value) || !allowed(value))
      throw new Error(`the material's ${key} cannot be ${String(value)}`);
    return value;
  };
  const positive = (value: number) => value > 0;
  return {
    name: nameOf(sent, "the material"),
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

function parseBolt(data: unknown): HostBolt {
  const sent = record(data, "a bolt");
  const name = nameOf(sent, "a bolt");
  const from = vector(sent.from, `the start of ${name}`);
  const to = vector(sent.to, `the end of ${name}`);
  if (from.every((value, i) => value === to[i]))
    throw new Error(`${name} has no length`);
  const { radius } = sent;
  if (!isNumber(radius) || radius <= 0)
    throw new Error(`the radius of ${name} cannot be ${String(radius)}`);
  return { name, from, to, radius };
}

function parseJoint(sent: Record<string, unknown>): HostJoint {
  const name = nameOf(sent, "a joint");
  const axis = vector(sent.axis, `the axis of ${name}`);
  if (axis.every((value) => value === 0))
    throw new Error(`the axis of ${name} has no direction`);
  return { name, at: vector(sent.at, `the place of ${name}`), axis };
}

function parseLoads(data: unknown): HostLoads {
  const sent = record(data, "what acts on the part");
  const acceleration = bodyAccelerationOf(sent.acceleration);
  if (acceleration === null)
    throw new Error("the part's acceleration is not 3 and 9 numbers");
  return {
    held: parseJoint(record(sent.held, "the held joint")),
    acting: list(sent.acting, "what acts on the joints", (each) => {
      const load = record(each, "a load");
      const joint = parseJoint(load);
      return {
        ...joint,
        force: vector(load.force, `the force at ${joint.name}`),
        moment: vector(load.moment, `the moment at ${joint.name}`),
      };
    }),
    acceleration,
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
    step,
    analysis = null,
    materials = null,
    bolts = [],
    loads = null,
  } = message;
  const name = nameOf(message, "the part");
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
        : list(materials, "the materials", (each) =>
            each === null ? null : parseMaterial(each),
          ),
    bolts: list(bolts, "the bolts", parseBolt),
    loads: loads === null ? null : parseLoads(loads),
  };
}
