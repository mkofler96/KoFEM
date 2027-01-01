// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Reading values another program sent: a page around KoFEM (lib/embedMessages),
// a job (headless/setup) or an analysis file. Each refuses what it cannot be,
// saying what it is.

import type { Vec3 } from "./cadFaceProperties";

export const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

export const areNumbers = (value: unknown, count: number): value is number[] =>
  Array.isArray(value) && value.length === count && value.every(isNumber);

export function record(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error(`${what} is not an object`);
  return value as Record<string, unknown>;
}

/** Refuses a field that is not read: whoever sent it would take it as used. */
export function onlyKnown(
  sent: Record<string, unknown>,
  what: string,
  known: readonly string[],
): void {
  const unknown = Object.keys(sent).filter((key) => !known.includes(key));
  if (unknown.length > 0)
    throw new Error(`${what} has unknown fields: ${unknown.join(", ")}`);
}

export function list<T>(
  value: unknown,
  what: string,
  read: (each: unknown) => T,
): T[] {
  if (!Array.isArray(value)) throw new Error(`${what} is not a list`);
  return value.map(read);
}

export function vector(value: unknown, what: string): Vec3 {
  if (!areNumbers(value, 3)) throw new Error(`${what} is not three numbers`);
  const [x, y, z] = value;
  return [x, y, z];
}

export function nameOf(sent: Record<string, unknown>, what: string): string {
  const { name } = sent;
  if (typeof name !== "string" || name.trim() === "")
    throw new Error(`${what} has no name`);
  return name;
}
