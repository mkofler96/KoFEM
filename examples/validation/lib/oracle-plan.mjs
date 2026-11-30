// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Matches oracle-reference.json, closed since KOF-309, against every example
// (README: oracle).

export const ADDED_AFTER_CPP =
  "none — added after the C++ solvers left the engine (KOF-309)";

// The methods a topology optimization is compared with, under the label its
// stored id carries.
const TOPOPT_METHODS = [
  { method: "simp", label: "SIMP" },
  { method: "level_set", label: "level set" },
];

/**
 * The oracle rows of example `id`: the topology method each compares (null for
 * a static example) and the id its stored result carries.
 */
export function oracleRows(id, recipe) {
  return recipe.optimize
    ? TOPOPT_METHODS.map(({ method, label }) => ({
        method,
        id: `${id} (${label})`,
      }))
    : [{ method: null, id }];
}

/**
 * Each example with its stored entries as `{ method, entry }`, one per oracle
 * row, or with `entries: null` when the record does not name it
 * (ADDED_AFTER_CPP).
 * Throws on a stored entry no example produces, on an example stored for only
 * some of its rows, and on two examples with one id.
 */
export function planOracle(examples, storedExamples) {
  const byId = new Map(storedExamples.map((entry) => [entry.id, entry]));
  const seen = new Set();
  const used = new Set();
  const plans = examples.map(({ id, recipe }) => {
    if (seen.has(id)) throw new Error(`two examples have the id "${id}"`);
    seen.add(id);
    const rows = oracleRows(id, recipe);
    const ids = rows.map((row) => row.id);
    const stored = ids.filter((rowId) => byId.has(rowId));
    if (stored.length === 0) return { id, recipe, entries: null };
    const missing = ids.filter((rowId) => !byId.has(rowId));
    if (missing.length > 0)
      throw new Error(
        `${id}: oracle-reference.json stores ${stored.map((s) => `"${s}"`).join(", ")} but not ${missing.map((m) => `"${m}"`).join(", ")}`,
      );
    for (const rowId of ids) used.add(rowId);
    return {
      id,
      recipe,
      entries: rows.map((row) => ({
        method: row.method,
        entry: byId.get(row.id),
      })),
    };
  });
  const orphans = storedExamples.filter((entry) => !used.has(entry.id));
  if (orphans.length > 0)
    throw new Error(
      `oracle-reference.json stores a C++ result for ${orphans.map((e) => `"${e.id}"`).join(", ")}, which no example produces: an example with a C++ result was renamed or removed. Rename the stored entry with the example, or remove it with the example.`,
    );
  return plans;
}
