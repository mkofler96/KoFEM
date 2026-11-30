// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Which stored C++ result each published example is compared with
// (../oracle.mjs). The C++ solvers left the engine with KOF-309, so
// oracle-reference.json is a closed record of the examples that existed then:
// an example it does not name was added later and has no C++ result to be
// compared with (a validation case is still checked against its closed-form or
// published reference by run.mjs). The other direction is the one that can go
// wrong unnoticed: a stored result that no example produces any more belonged
// to an example that was renamed or removed, so it is an error, never skipped.

export const ADDED_AFTER_CPP =
  "none — added after the C++ solvers left the engine (KOF-309)";

// The methods a topology optimization is compared with, under the label its
// stored id carries.
export const TOPOPT_METHODS = [
  { method: "simp", label: "SIMP" },
  { method: "level_set", label: "level set" },
];

/** The ids the stored results of example `id` carry, one per oracle row. */
export function oracleIds(id, recipe) {
  return recipe.optimize
    ? TOPOPT_METHODS.map(({ label }) => `${id} (${label})`)
    : [id];
}

/**
 * Each example with its stored entries, in the order of `oracleIds`, or with
 * `entries: null` when the record does not name it (ADDED_AFTER_CPP).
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
    const ids = oracleIds(id, recipe);
    const stored = ids.filter((rowId) => byId.has(rowId));
    if (stored.length === 0) return { id, recipe, entries: null };
    const missing = ids.filter((rowId) => !byId.has(rowId));
    if (missing.length > 0)
      throw new Error(
        `${id}: oracle-reference.json stores ${stored.map((s) => `"${s}"`).join(", ")} but not ${missing.map((m) => `"${m}"`).join(", ")}`,
      );
    for (const rowId of ids) used.add(rowId);
    return { id, recipe, entries: ids.map((rowId) => byId.get(rowId)) };
  });
  const orphans = storedExamples.filter((entry) => !used.has(entry.id));
  if (orphans.length > 0)
    throw new Error(
      `oracle-reference.json stores a C++ result for ${orphans.map((e) => `"${e.id}"`).join(", ")}, which no example produces: an example with a C++ result was renamed or removed. Rename the stored entry with the example, or remove it with the example.`,
    );
  return plans;
}
